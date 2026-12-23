// Wired 802.1X commands (the behaviour is engine/src/dot1x.js): the switch's port settings, a PC's supplicant, the VLAN a RADIUS
// account is given, their configuration lines and show output.
import * as M from "./model.js";
import {management as wire} from "./engine-modules.js";

const need = (cond, msg) => { if (!cond) throw new Error(msg); };
const KEY = "openpacketrouter:dot1x";
const DEFAULT_MODE = "openpacketrouter:default-port-mode";

/** The selected port, which must be an access port that is not part of a port-channel. */
function accessPort(ctx) {
  const name = ctx.s.iface;
  need(name, "No interface selected");
  need(!/^(vlan\d+|Po\d+)$/.test(name), "802.1X is for the physical access ports of a switch, not for a VLAN interface or a port-channel");
  const i = M.iface(ctx.model, name), sv = M.switchedVlan(i, false);
  need(!M.lagOf(i), `${name} is in a port-channel: 802.1X cannot run there`);
  need(!i["openpacketrouter:routed"], `${name} is a routed port: 802.1X applies after \`switchport\``);
  const mode = sv?.["interface-mode"] ?? (sv?.["access-vlan"] !== undefined ? "ACCESS" : ctx.model[DEFAULT_MODE]?.startsWith("dynamic") ? "DYNAMIC" : "ACCESS");
  need(mode !== "TRUNK", `${name} is a trunk port: 802.1X works on access ports only`);
  need(mode === "ACCESS", `${name} negotiates its mode: type "switchport mode access" first`);
  return i;
}
const NUMBERS = new Set(["reauthPeriod", "quiet", "txPeriod", "guestVlan", "authFailVlan", "criticalVlan"]);
const FLAGS = new Set(["mab", "reauth", "serverAlive"]);

const radiusConfig = ({model}) => {
  const config = M.services(model).radius;
  need(config, "Add accounts first with radius user");
  return config;
};
function account(ctx, user) {
  const config = radiusConfig(ctx);
  need(Object.hasOwn(config.users, user), `Add the user ${user} first`);
  return config;
}
function drop(config, field, user, message) {
  need(config[field] && Object.hasOwn(config[field], user), message);
  delete config[field][user];
  if (!Object.keys(config[field]).length) delete config[field];
}

export const DOT1X_HANDLERS = {
  "dot1x.method": ({model}) => {
    const aaa = model["openpacketrouter:management"]?.aaa;
    need(aaa, "Turn on aaa new-model first.");
    aaa.dot1x = {default: ["radius"]};
  },
  "dot1x.no-method": ({model}) => {
    const aaa = model["openpacketrouter:management"]?.aaa;
    need(aaa?.dot1x, "No 802.1X method list is set");
    delete aaa.dot1x;
  },
  "dot1x.system": ({model}, _, on) => { if (on === "on") M.services(model).dot1xSystem = true; else delete M.services(model).dot1xSystem; },
  "dot1x.set": (ctx, [value], param) => {
    const i = accessPort(ctx), [field, fixed] = param.split(":");
    const c = i[KEY] ||= {};
    c[field] = FLAGS.has(field) ? true : NUMBERS.has(field) ? +value : fixed;
    if (field === "control" && fixed !== "force-authorized" && !M.services(ctx.model).dot1xSystem)
      return {out: "802.1X is off on this switch until dot1x system-auth-control is set"};
  },
  "dot1x.unset": (ctx, _, field) => {
    need(ctx.s.iface, "No interface selected");
    const i = M.iface(ctx.model, ctx.s.iface);
    if (!i[KEY]) return;
    delete i[KEY][field];
    if (!Object.keys(i[KEY]).length) delete i[KEY];
  },
  "dot1x.key": ({model}, [username, value], param) => {
    M.services(model).supplicant = {username, password: param === "supplicant:encoded" ? wire.revealPassword(value) : value};
  },
  "dot1x.no-supplicant": ({model}) => {
    need(M.services(model).supplicant, "802.1X is not set up on this PC");
    delete M.services(model).supplicant;
  },
  "dot1x.user-vlan": (ctx, [user, vlan]) => { const c = account(ctx, user); c.vlan = {...c.vlan, [user]: vlan}; },
  "dot1x.no-user-vlan": (ctx, [user]) => drop(radiusConfig(ctx), "vlan", user, `No VLAN is set for ${user}`),
  "dot1x.user-voice": (ctx, [user]) => { const c = account(ctx, user); c.voice = {...c.voice, [user]: true}; },
  "dot1x.no-user-voice": (ctx, [user]) => drop(radiusConfig(ctx), "voice", user, `${user} is not marked as a telephone`),
};

// ---- the spec and the model
export function dot1xFromSpec(m, n) {
  if (n.dot1x?.system) M.services(m).dot1xSystem = true;
  for (const [p, c] of Object.entries(n.dot1x?.ports || {})) M.iface(m, p)[KEY] = {...c};
  if (n.supplicant) M.services(m).supplicant = {...n.supplicant};
}
export function dot1xToSpec(m, n) {
  const ports = Object.fromEntries(Object.entries(M.interfaces(m)).filter(([, i]) => i[KEY]).map(([p, i]) => [p, {...i[KEY]}]));
  const system = !!M.services(m).dot1xSystem;
  if (system || Object.keys(ports).length) n.dot1x = {...(system ? {system} : {}), ...(Object.keys(ports).length ? {ports} : {})};
  if (M.services(m).supplicant) n.supplicant = {...M.services(m).supplicant};
}

// ---- configuration lines
export function dot1xIfaceLines(ifc) {
  const c = ifc[KEY];
  if (!c) return [];
  const out = [], line = (field, text) => { if (c[field] !== undefined) out.push(` ${text(c[field])}`); };
  line("pae", v => `dot1x pae ${v}`);
  line("control", v => `authentication port-control ${v}`);
  line("mab", () => "mab");
  line("hostMode", v => `authentication host-mode ${v}`);
  line("violation", v => `authentication violation ${v}`);
  line("reauth", () => "authentication periodic");
  line("reauthPeriod", v => `authentication timer reauthenticate ${v}`);
  line("quiet", v => `authentication timer restart ${v}`);
  line("txPeriod", v => `dot1x timeout tx-period ${v}`);
  line("guestVlan", v => `authentication event no-response action authorize vlan ${v}`);
  line("authFailVlan", v => `authentication event fail action authorize vlan ${v}`);
  line("criticalVlan", v => `authentication event server dead action authorize vlan ${v}`);
  line("serverAlive", () => "authentication event server alive action reinitialize");
  return out;
}
/** Global lines: the switch's on/off switch, or a PC's supplicant (its password is written in a saved form, never as typed). */
export function dot1xLines(model) {
  const s = M.services(model), out = [];
  if (s.dot1xSystem) out.push("dot1x system-auth-control");
  if (s.supplicant) out.push(`dot1x supplicant username ${s.supplicant.username} password 7 ${wire.obscurePassword(s.supplicant.password)}`);
  return out.length ? [...out, "!"] : [];
}
export function radiusGrantLines(config) {
  return [...Object.entries(config.vlan || {}).map(([u, v]) => `radius user ${u} vlan ${v}`), ...Object.keys(config.voice || {}).map(u => `radius user ${u} voice`),
    ...Object.entries(config.privilege || {}).map(([u, level]) => `radius user ${u} privilege ${level}`)];
}

// ---- show and the exec actions
const live = ctx => {
  const node = ctx.backend.network?.()?.node(ctx.device);
  need(node, "There is no live network here.");
  return node.dot1x;
};
const table = rows => {
  const w = rows[0].map((h, i) => Math.max(...rows.map(r => String(r[i]).length)) + 2);
  return rows.map(r => r.map((c, i) => String(c).padEnd(w[i])).join("").trimEnd()).join("\n");
};
const STATUS = {authorized: "Authorized", unauthorized: "Refused", authenticating: "Running", waiting: "Waiting"};
const statusOf = s => s.noServer ? "No server" : STATUS[s.status];
const VIA = {server: "RADIUS server", guest: "guest VLAN", "auth-fail": "auth-fail VLAN", critical: "critical access (no server answered)"};
const matches = (name, port) => !name || name === port;

export const DOT1X_SHOWS = {
  "show.auth-sessions": (ctx, [name], param) => {
    const d = live(ctx), sessions = (d?.sessions() ?? []).filter(s => matches(name, s.interface));
    const guests = (d?.describePorts() ?? []).filter(p => p.guest && matches(name, p.interface));
    if (!sessions.length && !guests.length) return {json: [], text: "No authentication sessions."};
    if (param === "details") return {json: sessions, text: [...sessions.map(s => [`Interface      ${s.interface}`, `MAC address    ${s.mac}`, `User name      ${s.username ?? "-"}`,
      `Status         ${statusOf(s)}`, `Method         ${s.method}`, `Domain         ${s.domain}`, `VLAN           ${s.vlan ?? "-"}`, ...(s.via ? [`Authorized by  ${VIA[s.via]}`] : []), `Session ID     ${s.sessionId}`].join("\n")),
      ...guests.map(p => `Interface      ${p.interface}\nStatus         in the guest VLAN ${p.guestVlan} (no 802.1X supplicant)`)].join("\n\n")};
    return {json: sessions, text: table([["Interface", "MAC address", "Method", "Domain", "Status", "VLAN", "User name"],
      ...sessions.map(s => [s.interface, s.mac, s.method, s.domain, statusOf(s), s.vlan ?? "-", s.username ?? "-"]),
      ...guests.map(p => [p.interface, "any", "none", "data", "Guest VLAN", p.guestVlan, "-"])])};
  },
  "show.dot1x": (ctx, [name], param) => {
    const d = live(ctx), on = !!d?.config.system;
    const ports = (d?.describePorts() ?? []).filter(p => matches(name, p.interface));
    if (name && !ports.length) return {json: null, text: `802.1X is not configured on ${name}.`};
    const json = {systemAuthControl: on, ports};
    if (param === "summary") return {json, text: ports.length ? table([["Interface", "PAE", "Port control", "State"],
      ...ports.map(p => [p.interface, p.pae ?? "none", p.control ?? "force-authorized", p.authorized ? "authorized" : "unauthorized"])]) : "No port has 802.1X settings."};
    const sessions = d?.sessions() ?? [];
    const one = p => [`${p.interface}`, `  PAE                 ${p.pae ?? "none"}`, `  Port control        ${p.control ?? "force-authorized"}`, `  State               ${p.authorized ? "authorized" : "unauthorized"}`,
      `  Host mode           ${p.hostMode ?? "single-host"}`, `  MAC bypass          ${p.mab ? "on" : "off"}`, `  Re-authentication   ${p.reauth ? `every ${p.reauthPeriod ?? 3600} s` : "off"}`,
      `  Tx period           ${p.txPeriod ?? 30} s`, `  Quiet period        ${p.quiet ?? 60} s`, `  Guest VLAN          ${p.guestVlan ?? "none"}`, `  Auth-fail VLAN      ${p.authFailVlan ?? "none"}`,
      `  Critical VLAN       ${p.criticalVlan ?? "none"}`, ...(p.violations ? [`  Violations          ${p.violations}`] : []),
      ...(param === "details" ? sessions.filter(s => s.interface === p.interface).map(s => `  Client              ${s.mac}, ${statusOf(s).toLowerCase()} (${s.method})`) : [])].join("\n");
    return {json, text: [`802.1X on this switch: ${on ? "enabled" : "disabled"}`, ...ports.map(one)].join("\n\n")};
  },
};

/** `clear authentication sessions [interface IF]` and `dot1x re-authenticate interface IF`. */
export function dot1xExec(backend, device, action, name) {
  const d = live({backend, device});
  if (action === "clear") { d?.clear(name); return name ? `Sessions on ${name} cleared.` : "Authentication sessions cleared."; }
  if (!d?.sessions().some(s => s.interface === name)) return `% No authentication session on ${name}`;
  d.reauthenticatePort(name);
  return `Authenticating ${name} again.`;
}
