// The VLAN database, switch port modes (access, trunk, dynamic auto / desirable, nonegotiate), the voice VLAN, and their show output.
//
// teaching model for DTP and the voice VLAN (follows the published behaviour, not compared frame-for-frame with real equipment); the VLAN database is
// engine/src/vlandb.js. What the commands do:
//  - A switch without a hardware model starts with an implicit database (every VLAN a port or SVI mentions exists, how older specs behave; `vlan N`
//    and `name` only label). The first command that only an explicit database can do (`no vlan N`, `state`, `shutdown`, or selecting VLAN 1)
//    makes it explicit; a hardware-model switch starts explicit (VLAN 1 and 1002-1005 only, as a real switch does): the VLANs the ports already use are listed, and from then on only VLANs in the
//    database forward. `no vlan N` leaves the ports that use it assigned but inactive; the VLAN coming back brings them back.
//  - In an explicit database `switchport access vlan N` and `switchport voice vlan N` create the VLAN when it is missing (as a Catalyst does).
//  - VLAN 1 and 1002-1005 always exist and cannot be deleted or renamed. 1006-4094 are accepted unless the switch is a VTP server or client.
//    What VTP (vtp.js) changes: a client refuses these commands, and a server with a domain counts each change.
import {noFixedEntry} from "./switchport.js";
import * as M from "./model.js";
import {CLIENT_REFUSES, countingChanges, isVtpClient, noExtended, vtpHandlers} from "./vtp.js";
import {formatVlanList} from "./types.js";
import {models} from "./engine-modules.js";

const need = (cond, msg) => { if (!cond) throw new Error(msg); };
const curIface = ctx => {
  need(ctx.s.iface, "No interface selected");
  const i = M.iface(ctx.model, ctx.s.iface);
  need(!i["openpacketrouter:routed"], `${ctx.s.iface} is a routed port: switching settings apply after \`switchport\``);
  return i;
};
const routedIface = ctx => { need(ctx.s.iface, "No interface selected"); return M.iface(ctx.model, ctx.s.iface); };
const ALL = Array.from({length: 4094}, (_, i) => i + 1);
export const isBuiltin = id => id === 1 || (id >= 1002 && id <= 1005);
const BUILTIN_NAMES = {1: "default", 1002: "fddi-default", 1003: "token-ring-default", 1004: "fddinet-default", 1005: "trnet-default"};
const defaultName = id => BUILTIN_NAMES[id] ?? `VLAN${String(id).padStart(4, "0")}`;
const MODE_WORDS = {ACCESS: "access", TRUNK: "trunk", DYNAMIC_AUTO: "dynamic auto", DYNAMIC_DESIRABLE: "dynamic desirable"};

// ---------------------------------------------------------------- the database

/** The effective administrative mode of a port: its setting, else the device's default (dynamic auto on a hardware switch, else a static access port). */
export const modeOf = (m, sv) => sv?.["interface-mode"] ?? (M.defaultPortMode(m) ? "DYNAMIC_AUTO" : "ACCESS");
export const isDynamic = mode => mode === "DYNAMIC_AUTO" || mode === "DYNAMIC_DESIRABLE";
/** Does this port take part in DTP (its entry in the spec has a `mode`)? See portToSpec in backends/engine.js. */
export const takesPartInDtp = (m, sv) => M.defaultPortMode(m) !== null || isDynamic(modeOf(m, sv)) || !!sv?.["openpacketrouter:nonegotiate"];
export const allowedOf = sv => sv?.["trunk-vlans"] ?? ALL;
/** A trunk's native VLAN (1 unless set). Its data crosses only if the allowed list has it. */
export const nativeOf = sv => sv?.["native-vlan"] ?? 1;

/** Every VLAN the ports (access, native, voice, short allowed lists) and SVIs of the device use, plus VLAN 1. */
function usedVlans(m) {
  const ids = new Set([1]);
  for (const [name, ifc] of Object.entries(M.interfaces(m))) {
    const svi = /^vlan(\d+)$/.exec(name); if (svi) ids.add(+svi[1]);
    const sv = M.switchedVlan(ifc, false); if (!sv) continue;
    for (const k of ["access-vlan", "native-vlan", "openpacketrouter:voice-vlan"]) if (sv[k] !== undefined) ids.add(sv[k]);
    if (sv["trunk-vlans"] && sv["trunk-vlans"].length <= 100) for (const v of sv["trunk-vlans"]) ids.add(v);
  }
  return ids;
}
/** Make the VLAN database explicit (the first database command does it), listing what the ports already use. */
export function makeExplicit(m) {
  if (M.vlanDbExplicit(m)) return;
  for (const id of usedVlans(m)) if (!isBuiltin(id) && !M.vlans(m)[id]) M.vlans(m)[id] = {"vlan-id": id, config: {"vlan-id": id}};
  m["openpacketrouter:vlan-database"] = true;
}
/** Does VLAN `id` exist (in the explicit database, or always in an implicit one)? */
export const vlanExists = (m, id) => !M.vlanDbExplicit(m) || isBuiltin(id) || !!M.vlans(m)[id];
/** "active" | "suspend" | "act/lshut" | null (not in the database). */
export function vlanStatus(m, id) {
  if (isBuiltin(id) && !M.vlans(m)[id]) return "active";
  const v = M.vlans(m)[id];
  if (!v) return M.vlanDbExplicit(m) ? null : "active";
  return v.config.status === "SUSPENDED" ? "suspend" : v.config["openpacketrouter:shutdown"] ? "act/lshut" : "active";
}
export const vlanName = (m, id) => M.vlans(m)[id]?.config?.name ?? defaultName(id);
/** In an explicit database, create a VLAN a port command names; returns the line to tell the user, or nothing. */
function ensureVlan(ctx, id, what) {
  if (!M.vlanDbExplicit(ctx.model) || vlanExists(ctx.model, id)) return {};
  if (isVtpClient(ctx.model)) return {out: `${what} VLAN ${id} does not exist and a VTP client cannot create it: the port stays inactive until the server sends it`};
  if (id > 1005 && noExtended(ctx.model)) return {out: `${what} VLAN ${id} does not exist: a VLAN above 1005 needs vtp mode transparent, so the port stays inactive`};
  M.vlans(ctx.model)[id] = {"vlan-id": id, config: {"vlan-id": id}};
  return {out: `${what} VLAN ${id} does not exist: creating it`};
}

/** The VLANs config-vlan mode is working on. */
const selected = ctx => [ctx.s.vlan].flat();

const HANDLERS = {
  // `no switchport` / `switchport` on a Layer 3 switch: a physical port becomes a routed interface (an addressed port outside the bridge) and back.
  // The settings that only make sense on the other side are dropped, as the port starts clean in its new role (a real switch keeps some of them
  // stored but inactive; here they are removed, so the running configuration only shows what is in force).
  "switchport.routed": (ctx, args, mode) => {
    const i = routedIface(ctx), name = ctx.s.iface;
    need(!/^(?:vlan\d+|Po\d+)$|\./.test(name), `${name} is a logical interface: only a physical port can be a routed port`);
    need(i["openpacketrouter:media"] !== "serial", `${name} is not an Ethernet switch port`);
    if (mode === "on") {
      if (i["openpacketrouter:routed"]) return;   // saying it again changes nothing, so a saved configuration can be pasted back
      need(!i["openpacketrouter:dot1x"], `${name} has 802.1X settings: remove its 802.1X settings (\`no dot1x pae authenticator\`, \`no authentication port-control\`) before \`no switchport\``);
      need(!M.lagOf(i), `${name} is in a channel group: remove it with \`no channel-group\` before \`no switchport\``);
      noFixedEntry(ctx.model, name);
      if (i.ethernet) delete i.ethernet["switched-vlan"];
      delete i.portOptions;
      for (const k of ["openpacketrouter:port-security", "openpacketrouter:storm-control", "openpacketrouter:dhcp-snooping-trust"]) delete i[k];
      if (ctx.model.stp?.interfaces?.interface) delete ctx.model.stp.interfaces.interface[name];
      i["openpacketrouter:routed"] = true;
    } else {
      if (!i["openpacketrouter:routed"]) return;
      delete i["openpacketrouter:routed"];
      for (const k of ["openpacketrouter:acl", "openpacketrouter:acl6", "openpacketrouter:nat"]) delete i[k];
      delete i.subinterfaces; delete i[M.SECONDARY];   // its addresses
      const o = M.ospf(ctx.model); if (o) delete o.areas.area["0"].interfaces.interface[name];
    }
  },
  "vlan.select": (ctx, [ids]) => {
    need(!isVtpClient(ctx.model), CLIENT_REFUSES);
    const high = ids.find(id => id > 1005);
    need(!high || !noExtended(ctx.model), `VLAN ${high} is above 1005: set vtp mode transparent first`);
    for (const id of ids) {
      if (isBuiltin(id)) makeExplicit(ctx.model);   // `vlan 1` is what the running configuration of an explicit database starts with (so a replay is explicit too); other VLANs stay labels until a database-only command (no vlan, state, shutdown) is used
      else M.vlans(ctx.model)[id] ||= {"vlan-id": id, config: {"vlan-id": id}};
    }
    ctx.s.vlan = ids.length === 1 ? ids[0] : ids;   // several: the settings typed next apply to each of them
  },
  "vlan.no-vlan": (ctx, [ids]) => {
    need(!isVtpClient(ctx.model), CLIENT_REFUSES);
    for (const id of ids) {
      need(!isBuiltin(id), `VLAN ${id} is a default VLAN and cannot be deleted`);
      need(M.vlans(ctx.model)[id] || (!M.vlanDbExplicit(ctx.model) && usedVlans(ctx.model).has(id)), `VLAN ${id} is not defined`);
      makeExplicit(ctx.model);
      delete M.vlans(ctx.model)[id];   // the ports that use it keep their setting and go inactive; creating the VLAN again brings them back
    }
  },
  "vlan.name": (ctx, [name]) => {
    need(!isVtpClient(ctx.model), CLIENT_REFUSES);
    need(ctx.s.vlan, "No VLAN selected");
    need(!Array.isArray(ctx.s.vlan), "A name can be given to one VLAN at a time: select one VLAN first");
    need(!isBuiltin(ctx.s.vlan), `The name of VLAN ${ctx.s.vlan} cannot be changed`);
    need(name.length <= 32, "A VLAN name is at most 32 characters");
    const clash = Object.entries(M.vlans(ctx.model)).find(([id, v]) => +id !== ctx.s.vlan && v.config?.name === name);
    need(!clash, `VLAN ${clash?.[0]} already has the name ${name}: VLAN names are unique`);
    M.vlans(ctx.model)[ctx.s.vlan].config.name = name;
  },
  "vlan.no-name": ctx => { need(!isVtpClient(ctx.model), CLIENT_REFUSES); need(ctx.s.vlan, "No VLAN selected"); for (const id of selected(ctx)) if (!isBuiltin(id)) delete M.vlans(ctx.model)[id].config.name; },
  "vlan.state": (ctx, args, state) => {
    need(!isVtpClient(ctx.model), CLIENT_REFUSES);
    need(ctx.s.vlan, "No VLAN selected");
    for (const id of selected(ctx)) {
      need(!isBuiltin(id), `VLAN ${id} always exists and cannot be suspended`);
      makeExplicit(ctx.model);
      const c = M.vlans(ctx.model)[id].config;
      if (state === "suspend") c.status = "SUSPENDED"; else delete c.status;
    }
  },
  "vlan.shutdown": (ctx, args, on) => {
    need(ctx.s.vlan, "No VLAN selected");
    for (const id of selected(ctx)) {
      need(!isBuiltin(id), `VLAN ${id} always exists and cannot be shut down`);
      makeExplicit(ctx.model);
      const c = M.vlans(ctx.model)[id].config;
      if (on === "on") c["openpacketrouter:shutdown"] = true; else delete c["openpacketrouter:shutdown"];
    }
  },

  // ---- ports
  "switchport.mode": (ctx, args, mode) => {
    const c = M.switchedVlan(curIface(ctx)), hw = M.defaultPortMode(ctx.model) !== null, was = modeOf(ctx.model, c);
    const keep = hw || isDynamic(was) || c["openpacketrouter:nonegotiate"];   // a port that takes part in DTP keeps the settings of the mode it leaves (as the real switch does)
    if (mode === "access") { c["interface-mode"] = "ACCESS"; c["access-vlan"] ??= 1; if (!keep) { delete c["trunk-vlans"]; delete c["native-vlan"]; } }
    else if (mode === "trunk") { c["interface-mode"] = "TRUNK"; if (!keep) delete c["access-vlan"]; }
    else {
      need(!c["openpacketrouter:nonegotiate"], "This port has nonegotiate set, which a dynamic mode contradicts: remove it first (no switchport nonegotiate)");
      c["interface-mode"] = mode === "dynamic-auto" ? "DYNAMIC_AUTO" : "DYNAMIC_DESIRABLE";
      if (mode === "dynamic-auto" && M.defaultPortMode(ctx.model) === "dynamic-auto") delete c["interface-mode"];   // the device's own default is not a setting
    }
  },
  "switchport.access-vlan": (ctx, [v]) => {
    const c = M.switchedVlan(curIface(ctx)), mode = modeOf(ctx.model, c);
    need(mode !== "TRUNK", "This port is a trunk: set switchport mode access first");
    need(c["openpacketrouter:voice-vlan"] !== +v, `VLAN ${v} is this port's voice VLAN: a port's access and voice VLANs must differ`);
    if (!c["interface-mode"] && M.defaultPortMode(ctx.model) === null) c["interface-mode"] = "ACCESS";
    c["access-vlan"] = +v;
    return ensureVlan(ctx, +v, "Access");
  },
  "switchport.no-access-vlan": ctx => {
    const c = M.switchedVlan(curIface(ctx));
    if (modeOf(ctx.model, c) === "ACCESS" && M.defaultPortMode(ctx.model) === null) c["access-vlan"] = 1; else delete c["access-vlan"];
  },
  "switchport.trunk-allowed": (ctx, [list], op) => {
    const c = M.switchedVlan(curIface(ctx)), mode = modeOf(ctx.model, c);
    need(mode === "TRUNK" || isDynamic(mode), "Set switchport mode trunk first");
    const current = c["trunk-vlans"] ?? ALL;
    if (op === "all") c["trunk-vlans"] = [...ALL];
    else if (op === "none") c["trunk-vlans"] = [];
    else if (op === "add") c["trunk-vlans"] = [...new Set([...current, ...list])].sort((a, b) => a - b);
    else if (op === "remove") { const removed = new Set(list); c["trunk-vlans"] = current.filter(id => !removed.has(id)); }
    else c["trunk-vlans"] = list;
  },
  "switchport.trunk-native": (ctx, [v]) => {
    const c = M.switchedVlan(curIface(ctx)), mode = modeOf(ctx.model, c);
    need(mode === "TRUNK" || isDynamic(mode), "Set switchport mode trunk first");
    c["native-vlan"] = v;
  },
  "switchport.no-trunk-native": ctx => { delete M.switchedVlan(curIface(ctx))["native-vlan"]; },
  "switchport.nonegotiate": ctx => {
    const c = M.switchedVlan(curIface(ctx)), mode = modeOf(ctx.model, c);
    need(mode === "ACCESS" || mode === "TRUNK", `Conflict: ${MODE_WORDS[mode]} ports must negotiate. Set switchport mode access or switchport mode trunk first, then switchport nonegotiate`);
    c["openpacketrouter:nonegotiate"] = true;
  },
  "switchport.no-nonegotiate": ctx => { delete M.switchedVlan(curIface(ctx))["openpacketrouter:nonegotiate"]; },
  "switchport.voice": (ctx, [v]) => {
    const c = M.switchedVlan(curIface(ctx)), mode = modeOf(ctx.model, c);
    need(mode !== "TRUNK", "A voice VLAN belongs to an access port: this port is a trunk");
    need(+v !== (c["access-vlan"] ?? 1), `VLAN ${v} is this port's access VLAN: a port's access and voice VLANs must differ`);
    c["openpacketrouter:voice-vlan"] = +v;
    return ensureVlan(ctx, +v, "Voice");
  },
  "switchport.no-voice": ctx => { delete M.switchedVlan(curIface(ctx), false)?.["openpacketrouter:voice-vlan"]; },
  "switchport.remove": ctx => { const ifc = curIface(ctx); if (ifc.ethernet) delete ifc.ethernet["switched-vlan"]; },
};

const COUNTED = ["vlan.select", "vlan.no-vlan", "vlan.name", "vlan.no-name", "vlan.state", "switchport.access-vlan", "switchport.voice"];
export const VLAN_HANDLERS = {...HANDLERS, ...Object.fromEntries(COUNTED.map(name => [name, countingChanges(HANDLERS[name])])), ...vtpHandlers(makeExplicit)};

// ---------------------------------------------------------------- show

const pad = (s, n) => String(s ?? "").padEnd(n);
const table = (head, rows) => {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => String(r[i] ?? "").length)) + 2);
  return [head.map((h, i) => pad(h, w[i])).join("").trimEnd(), ...rows.map(r => r.map((c, i) => pad(c, w[i])).join("").trimEnd())].join("\n");
};
const physical = ctx => ctx.ports().filter(p => !/^vlan\d+$/.test(p));
/** The ports the switch bridges: a port-channel stands for its member ports. */
const bridged = ctx => physical(ctx).filter(p => !M.lagOf(M.iface(ctx.model, p, false)));

/** Everything the show commands need to know about one switch port: configuration (the model) and what DTP made of it (engine state). */
export function portView(ctx, port) {
  const m = ctx.model, ifc = M.iface(m, port, false), sv = ifc && M.switchedVlan(ifc, false) || {};
  const admin = modeOf(m, sv), dtp = (ctx.state().dtp || []).find(d => d.port === port);
  const link = (ctx.state().interfaces || []).find(i => i.name === port)?.status === "up";
  const oper = admin === "TRUNK" ? "trunk" : admin === "ACCESS" ? "access" : dtp ? dtp.oper : "access";
  const access = sv["access-vlan"] ?? 1, voice = sv["openpacketrouter:voice-vlan"] ?? null, native = nativeOf(sv), allowed = allowedOf(sv);
  const active = [...allowed].filter(v => vlanStatus(m, v) === "active");
  const stp = (ctx.state().stp?.ports || {})[port];
  const forwarding = !ctx.state().stp || !stp || stp.state === "forwarding" ? active : [];
  return {port, link, admin, adminWord: MODE_WORDS[admin], oper, nonegotiate: !!sv["openpacketrouter:nonegotiate"], access, accessStatus: vlanStatus(m, access), voice, native,
    allowed, active, forwarding, neighbour: dtp?.neighbour ?? null, dtp};
}
const portMode = v => v.nonegotiate ? "nonegotiate" : v.admin === "TRUNK" ? "on" : v.admin === "DYNAMIC_DESIRABLE" ? "desirable" : "auto";

export const VLAN_SHOWS = {
  "show.vlan-brief": ctx => {
    const m = ctx.model, ids = new Set([1, 1002, 1003, 1004, 1005, ...Object.keys(M.vlans(m)).map(Number)]);
    if (!M.vlanDbExplicit(m)) for (const id of usedVlans(m)) ids.add(id);
    const access = new Map(), inactive = [], svis = [];
    for (const p of bridged(ctx)) {
      const v = portView(ctx, p);
      if (v.oper === "trunk") continue;
      if (vlanStatus(m, v.access) === "active") (access.get(v.access) || access.set(v.access, []).get(v.access)).push(p);
      else inactive.push({port: p, vlan: v.access, status: vlanStatus(m, v.access)});
    }
    for (const p of ctx.ports()) if (/^vlan\d+$/.test(p)) svis.push(p);
    const addr = Object.fromEntries(svis.map(s => [+s.slice(4), (ctx.state().interfaces || []).find(i => i.name === s)?.address || null]));
    const rows = [...ids].sort((a, b) => a - b).map(id => ({vlan: id, name: vlanName(m, id), status: vlanStatus(m, id) ?? "active", accessPorts: access.get(id) || [], ...(addr[id] !== undefined ? {svi: `vlan${id}`, address: addr[id]} : {})}));
    const trunks = bridged(ctx).map(p => portView(ctx, p)).filter(v => v.oper === "trunk").map(v => ({port: v.port, allowed: v.allowed, native: v.native}));
    const text = [table(svis.length ? ["VLAN", "Name", "Status", "Access ports", "SVI"] : ["VLAN", "Name", "Status", "Access ports"],
      rows.flatMap(r => {
        const ports = r.accessPorts.map(models.shortName);
        const lines = [];
        for (let i = 0; i < ports.length || i === 0; i += 6) {
          lines.push([...(i ? ["", "", ""] : [r.vlan, r.name, r.status]), ports.slice(i, i + 6).join(", ") || "-",
            ...(svis.length ? [i ? "" : r.svi ? `${r.svi} ${r.address || "(no address)"}` : "-"] : [])]);
        }
        return lines;
      })),
      ...(inactive.length ? ["", "Inactive access ports (their VLAN is not active here; they forward nothing until it is):", ...inactive.map(i => `  ${models.shortName(i.port)}: VLAN ${i.vlan} ${i.status ? `is ${i.status}` : "is not in the VLAN database"}`)] : []),
      ...(trunks.length ? ["", table(["Trunk", "Allowed VLANs", "Native"], trunks.map(t => [models.shortName(t.port), t.allowed.length === 4094 ? "1-4094" : formatVlanList(t.allowed) || "none", t.native ?? "none"]))] : [])].join("\n");
    return {json: {vlans: rows, inactivePorts: inactive, trunks}, text};
  },
  // One VLAN: its status, its access ports, the trunks that carry it, and its SVI if the switch routes.
  "show.vlan-id": (ctx, [vid]) => {
    const m = ctx.model, status = vlanStatus(m, vid), exists = status !== null && (M.vlanDbExplicit(m) || !!M.vlans(m)[vid] || usedVlans(m).has(vid));
    const access = [], inactive = [], trunks = [];
    for (const p of bridged(ctx)) {
      const v = portView(ctx, p);
      if (v.oper === "trunk") { if (v.active.includes(vid)) trunks.push({port: p, native: v.native === vid}); }
      else if (v.access === vid) (status === "active" ? access : inactive).push(p);
    }
    const svi = (ctx.state().interfaces || []).find(i => i.name === `vlan${vid}`), name = vlanName(m, vid);
    const json = {vlan: vid, name, status, accessPorts: access, inactivePorts: inactive, trunkPorts: trunks, ...(svi ? {svi: svi.name, address: svi.address ?? null, link: svi.status} : {})};
    if (!exists && !inactive.length && !svi) return {json, text: `VLAN ${vid} is not in the VLAN database of ${ctx.device}`};
    const text = [`VLAN ${vid} (${name}), status ${status ?? "not in the database"}`, `  Access ports: ${access.map(models.shortName).join(", ") || "none"}`,
      ...(inactive.length ? [`  Inactive ports (assigned, VLAN not active): ${inactive.map(models.shortName).join(", ")}`] : []),
      `  Trunk ports:  ${trunks.map(x => models.shortName(x.port) + (x.native ? " (native)" : "")).join(", ") || "none"}`,
      ...(svi ? [`  SVI ${svi.name}: ${svi.address || "no address"}, ${svi.status}`] : [])].join("\n");
    return {json, text};
  },
  // Per-port administrative and operational mode, VLANs, negotiation (a Catalyst's `show interfaces switchport`, in our words).
  "show.switchports": (ctx, [port]) => {
    const rows = physical(ctx).filter(p => !port || p === port).map(p => portView(ctx, p));
    const json = rows.map(v => ({port: v.port, protected: !!M.interfaces(ctx.model)[v.port]?.portOptions?.protected, status: v.link ? "up" : "down", mode: v.oper, link: v.link ? "up" : "down", administrativeMode: v.adminWord, operationalMode: v.oper === "trunk" ? "trunk" : "static access", encapsulation: "dot1q",
      negotiation: !v.nonegotiate, accessVlan: v.access, accessVlanStatus: v.accessStatus, nativeVlan: v.native, voiceVlan: v.voice, trunkVlans: v.allowed.length === 4094 ? "ALL" : v.allowed}));
    const text = rows.map(v => [`Name: ${models.shortName(v.port)}`, "Switchport: Enabled", "Protected: " + (M.interfaces(ctx.model)[v.port]?.portOptions?.protected ? "Yes" : "No"), `Administrative Mode: ${v.adminWord}`, `Operational Mode: ${v.oper === "trunk" ? "trunk" : "static access"}`,
      `Administrative Trunking Encapsulation: dot1q`, `Operational Trunking Encapsulation: ${v.oper === "trunk" ? "dot1q" : "native"}`, `Negotiation of Trunking: ${v.nonegotiate ? "Off" : "On"}`,
      `Access Mode VLAN: ${v.access}${v.accessStatus === "active" ? "" : " (inactive)"}`, `Trunking Native Mode VLAN: ${v.native ?? "none"}`,
      `Voice VLAN: ${v.voice ?? "none"}`, `Trunking VLANs Enabled: ${v.allowed.length === 4094 ? "ALL" : formatVlanList(v.allowed) || "NONE"}`].join("\n")).join("\n\n");
    return {json, text: text || "No matching switch ports"};
  },
  "show.trunks": ctx => {
    const rows = bridged(ctx).map(p => portView(ctx, p)).filter(v => v.oper === "trunk" || v.admin === "TRUNK");
    const list = l => l.length === 4094 ? "1-4094" : formatVlanList(l) || "none";
    const status = v => v.link && v.oper === "trunk" ? "trunking" : "not-trunking";
    const json = rows.map(v => ({port: v.port, mode: portMode(v), encapsulation: "802.1q", status: status(v), native: v.native, nativeVlan: v.native, allowed: v.allowed, active: v.active, forwarding: v.forwarding,
      ...(v.allowed.includes(v.native) ? {} : {nativeAllowed: false})}));
    if (!rows.length) return {json, text: "No trunk ports"};
    const text = [table(["Port", "Mode", "Encapsulation", "Status", "Native vlan"], rows.map(v => [models.shortName(v.port), portMode(v), "802.1q", status(v), v.native])), "",
      table(["Port", "Vlans allowed on trunk"], rows.map(v => [models.shortName(v.port), list(v.allowed)])), "",
      table(["Port", "Vlans allowed and active in the VLAN database"], rows.map(v => [models.shortName(v.port), list(v.active)])), "",
      table(["Port", "Vlans in spanning tree forwarding state"], rows.map(v => [models.shortName(v.port), list(v.forwarding)]))].join("\n");
    return {json, text};
  },
  // DTP: global timers, then each port's administrative / operational mode, what the neighbour says and the frame counts.
  "show.dtp": (ctx, [port]) => {
    const rows = physical(ctx).filter(p => !port || p === port).map(p => portView(ctx, p)).filter(v => v.dtp);
    const json = {intervalSeconds: 30, holdSeconds: 90, ports: rows.map(v => ({port: v.port, administrativeMode: v.adminWord, operationalMode: v.oper, negotiation: !v.nonegotiate, neighbour: v.neighbour, framesSent: v.dtp.sent, framesReceived: v.dtp.received}))};
    const text = ["Global DTP information (teaching model: follows the published behaviour)", "  DTP frames every 30 seconds (every second for the first four after link-up)", "  A neighbour's status is forgotten after 90 seconds of silence",
      `  ${rows.filter(v => !v.nonegotiate && v.dtp.dtp !== "passive").length} port(s) negotiating`,
      ...rows.flatMap(v => ["", `DTP information for ${models.shortName(v.port)}:`, `  Administrative mode: ${v.adminWord}${v.nonegotiate ? " (nonegotiate)" : ""}`, `  Operational mode: ${v.oper === "trunk" ? "trunk (802.1Q)" : "access"}`,
        `  Neighbour says: ${v.neighbour ?? "nothing heard"}`, `  Frames sent / received: ${v.dtp.sent} / ${v.dtp.received}`])].join("\n");
    return {json, text: rows.length ? text : port ? `${port} has no DTP state` : "No switch ports"};
  },
};
