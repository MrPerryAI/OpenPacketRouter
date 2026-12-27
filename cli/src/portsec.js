// Port security and err-disable: the commands and the show output.
//
// Port security rules (teaching model for the Cisco-style command surface; the data path is Linux-validated, validate/portsec):
//  - `switchport port-security` turns the feature on; `maximum` and `violation` can be set before or after, but nothing is limited until it is on.
//  - Defaults once on: maximum 1, violation shutdown. A static (`mac-address MAC`) or sticky address counts toward the maximum.
//  - violation protect: drop; restrict: drop, count, log; shutdown: also err-disable the port (the generic err-disable mechanism,
//    engine/src/network.js Switch.errdisable; docs/errdisable.md). Recovery: shutdown then no shutdown, or `errdisable recovery cause
//    psecure-violation` (then the port comes back by itself after `errdisable recovery interval`, 300 s unless set).
//  - sticky: addresses the port learns are kept and shown in running-config (saved by write); without sticky they are dynamic and forgotten
//    when the port goes down again.
//  - aging time MINUTES: dynamic addresses leave that long after they were learned (absolute) or last heard (inactivity); typed ones only with
//    `aging static`; sticky ones never.
import * as M from "./model.js";
import {notMember} from "./switchport.js";

const need = (cond, msg) => { if (!cond) throw new Error(msg); };
const KEY = "openpacketrouter:port-security";
const CAUSES = ["psecure-violation", "bpduguard", "dhcp-rate-limit", "arp-inspection", "security-violation", "storm-control"];
const curIface = ctx => { need(ctx.s.iface, "No interface selected"); const i = M.iface(ctx.model, ctx.s.iface); need(!i["openpacketrouter:routed"], `${ctx.s.iface} is a routed port: port security applies after \`switchport\``); return i; };
/** The selected port's port-security settings; created switched off, so limits can be typed before the feature is turned on. */
const settings = ctx => {
  const i = curIface(ctx);
  need(ctx.kind === "switch" && !/^(vlan\d+|Po\d+)$/.test(ctx.s.iface), "Port security is for the physical ports of a switch");
  notMember(i, "port security does not work in a port-channel");
  return (i[KEY] ||= {enabled: false, max: 1, violation: "shutdown"});
};
const held = c => (c.addresses?.length || 0) + (c.stickyAddresses?.length || 0);
const drop = (c, mac) => {
  for (const key of ["addresses", "stickyAddresses"]) if (c[key]?.includes(mac)) { c[key] = c[key].filter(x => x !== mac); if (!c[key].length) delete c[key]; return true; }
  return false;
};

/** Take out up to `count` typed addresses that have aged out (live: the port's state). */
function dropAged(c, live, count) {
  if (!c.agingTime || !c.agingStatic || !live) return;
  for (const mac of (c.addresses || []).filter(m => !live.secured.includes(m)).slice(0, count)) drop(c, mac);
}

export const PORTSEC_HANDLERS = {
  "portsec.on": ctx => { settings(ctx).enabled = true; },
  "portsec.off": ctx => { const i = curIface(ctx); need(i[KEY], "Port security is not set up on this port"); delete i[KEY]; },
  "portsec.max": (ctx, [n]) => { const c = settings(ctx); need(n >= held(c), `${held(c)} secure address(es) are already configured here: remove some first`); c.max = n; },
  "portsec.no-max": ctx => { const c = settings(ctx); need(held(c) <= 1, `${held(c)} secure addresses are configured: remove some first`); c.max = 1; },
  "portsec.violation": (ctx, args, mode) => { settings(ctx).violation = mode; },
  "portsec.no-violation": ctx => { settings(ctx).violation = "shutdown"; },
  "portsec.mac": (ctx, [mac]) => {
    const c = settings(ctx); if (c.addresses?.includes(mac)) return;    // the running configuration entered again
    need(!c.stickyAddresses?.includes(mac), `${mac} is already a secure address on this port`);
    if (held(c) >= c.max) dropAged(c, ctx.state().portSecurity?.find(p => p.port === ctx.s.iface), held(c) - c.max + 1);   // an aged-out address has given up its place
    need(held(c) < c.max, `The port already holds its maximum of ${c.max} secure address(es): raise "switchport port-security maximum" first`);
    (c.addresses ||= []).push(mac);
  },
  "portsec.no-mac": (ctx, [mac]) => { const c = settings(ctx); need(drop(c, mac), `${mac} is not a secure address on this port`); },
  "portsec.sticky": ctx => { settings(ctx).sticky = true; },
  "portsec.no-sticky": ctx => { const c = settings(ctx); need(c.sticky, "Sticky learning is not on for this port"); delete c.sticky; delete c.stickyAddresses; },
  "portsec.sticky-mac": (ctx, [mac]) => {
    const c = settings(ctx); need(c.sticky, "Turn sticky learning on first: switchport port-security mac-address sticky");
    // a sticky address the port already has (written down or just learned) is the running configuration entered again
    if (c.stickyAddresses?.includes(mac) || ctx.state().portSecurity?.find(p => p.port === ctx.s.iface)?.sticky?.includes(mac)) return;
    need(!c.addresses?.includes(mac), `${mac} is already a secure address on this port`);
    need(held(c) < c.max, `The port already holds its maximum of ${c.max} secure address(es): raise "switchport port-security maximum" first`);
    (c.stickyAddresses ||= []).push(mac);
  },
  "portsec.aging-time": (ctx, [n]) => { const c = settings(ctx); if (n) c.agingTime = n; else delete c.agingTime; },
  "portsec.no-aging-time": ctx => { delete settings(ctx).agingTime; },
  "portsec.aging-type": (ctx, args, type) => { const c = settings(ctx); if (type === "inactivity") c.agingType = type; else delete c.agingType; },
  "portsec.aging-static": ctx => { settings(ctx).agingStatic = true; },
  "portsec.no-aging-static": ctx => { delete settings(ctx).agingStatic; },
  "errdisable.recovery": (ctx, args, cause) => {
    need(ctx.kind === "switch", "errdisable recovery is a switch setting");
    const e = (ctx.model["openpacketrouter:services"].errdisable ||= {}), list = cause === "all" ? CAUSES : [cause];
    e.recovery = [...new Set([...(e.recovery || []), ...list])];
  },
  "errdisable.no-recovery": (ctx, args, cause) => {
    const e = ctx.model["openpacketrouter:services"].errdisable; need(e?.recovery?.length, "No err-disable cause is set to recover by itself");
    e.recovery = cause === "all" ? [] : e.recovery.filter(x => x !== cause);
    if (!e.recovery.length) delete e.recovery;
    if (!Object.keys(e).length) delete ctx.model["openpacketrouter:services"].errdisable;
  },
  "errdisable.interval": (ctx, [n]) => { need(ctx.kind === "switch", "errdisable recovery is a switch setting"); (ctx.model["openpacketrouter:services"].errdisable ||= {}).interval = n; },
  "errdisable.no-interval": ctx => {
    const e = ctx.model["openpacketrouter:services"].errdisable; need(e?.interval !== undefined, "The recovery interval is already the default (300 seconds)");
    delete e.interval; if (!Object.keys(e).length) delete ctx.model["openpacketrouter:services"].errdisable;
  },
};

/** Lines of one interface's port-security configuration, for running-config. */
export function portSecurityLines(c) {
  const out = [];
  if (c.enabled) out.push(" switchport port-security");
  if (c.max !== 1) out.push(` switchport port-security maximum ${c.max}`);
  if (c.violation !== "shutdown") out.push(` switchport port-security violation ${c.violation}`);
  if (c.agingTime) out.push(` switchport port-security aging time ${c.agingTime}`);
  if (c.agingType === "inactivity") out.push(" switchport port-security aging type inactivity");
  if (c.agingStatic) out.push(" switchport port-security aging static");
  if (c.sticky) out.push(" switchport port-security mac-address sticky");
  for (const m of c.addresses || []) out.push(` switchport port-security mac-address ${m}`);
  for (const m of c.stickyAddresses || []) out.push(` switchport port-security mac-address sticky ${m}`);
  return out;
}
/** The model with the sticky addresses a port has learned so far written into it (running-config shows them). */
export function withLearnedSticky(model, live) {
  const out = JSON.parse(JSON.stringify(model));
  for (const p of live || []) {
    const c = out.interfaces?.interface?.[p.port]?.[KEY];
    if (c?.sticky && p.sticky?.length) c.stickyAddresses = [...new Set([...(c.stickyAddresses || []), ...p.sticky])];
    if (c && held(c) > c.max) dropAged(c, p, held(c) - c.max);   // one typed line for each place needed, as saving does
  }
  return out;
}

// ---- show

const status = (row, linkUp) => row.errdisabled ? "secure-shutdown" : linkUp ? "secure-up" : "secure-down";
/** Every port with port security on or configured: model settings joined with the live state. */
function ports(ctx) {
  const live = new Map((ctx.state().portSecurity || []).map(p => [p.port, p])), link = new Map((ctx.state().interfaces || []).map(i => [i.name, i.status === "up"]));
  const out = [];
  for (const name of ctx.ports()) {
    const c = M.iface(ctx.model, name, false)?.[KEY]; if (!c) continue;
    const l = live.get(name), sv = M.switchedVlan(M.iface(ctx.model, name), false);
    const secured = l?.secured || [...(c.addresses || []), ...(c.stickyAddresses || [])];
    out.push({port: name, enabled: !!c.enabled, max: c.max, violation: c.violation, sticky: !!c.sticky, configured: c.addresses || [], stickyAddresses: l?.sticky || c.stickyAddresses || [],
      secured, violations: l?.violations ?? 0, last: l?.lastViolation ?? null, errdisabled: !!l?.errdisabled, agingTime: c.agingTime || 0, agingType: c.agingType || "absolute", agingStatic: !!c.agingStatic, remaining: l?.remaining || {}, state: c.enabled ? status({errdisabled: !!l?.errdisabled}, link.get(name)) : "off",
      vlan: sv?.["interface-mode"] === "TRUNK" ? null : sv?.["access-vlan"] ?? 1});
  }
  return out;
}
const table = (head, rows) => {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => String(r[i] ?? "").length)) + 2);
  const line = r => r.map((c, i) => String(c ?? "").padEnd(w[i])).join("").trimEnd();
  return [line(head), ...rows.map(line)].join("\n");
};
const left = seconds => seconds === undefined ? "-" : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
const typeOf = (p, mac) => p.configured.includes(mac) ? "configured" : p.stickyAddresses.includes(mac) ? "sticky" : "dynamic";

export const PORTSEC_SHOWS = {
  "show.port-security": ctx => {
    const rows = ports(ctx).filter(p => p.enabled);
    if (!rows.length) return {json: [], text: "Port security is not on for any port (switchport port-security, on a switch port)."};
    return {json: rows, text: [table(["Port", "Max", "Secured", "Violations", "Action", "State"], rows.map(r => [models(r.port), r.max, r.secured.length, r.violations, r.violation, r.state])),
      `${rows.length} port${rows.length === 1 ? "" : "s"} with port security on. Addresses age only on ports with switchport port-security aging time.`].join("\n")};
  },
  "show.port-security-interface": (ctx, [name]) => {
    const p = ports(ctx).find(x => x.port === name);
    if (!p) return {json: {port: name, enabled: false}, text: `Port security is not set up on ${name}.`};
    return {json: p, text: [`Port ${name}`, `  Port security: ${p.enabled ? "enabled" : "configured but off (switchport port-security turns it on)"}`, `  Port status: ${p.state}`,
      `  Violation mode: ${p.violation}`, `  Aging time: ${p.agingTime ? `${p.agingTime} minute${p.agingTime === 1 ? "" : "s"}` : "none (addresses do not age)"}`, `  Aging type: ${p.agingType}`, `  Static address aging: ${p.agingStatic ? "on" : "off"}`, `  Maximum addresses: ${p.max}`,
      `  Secured addresses now: ${p.secured.length} (${['configured', 'sticky', 'dynamic'].map(type => `${type === 'dynamic' ? 'learned' : type} ${p.secured.filter(mac => typeOf(p, mac) === type).length}`).join(', ')})`,
      `  Sticky learning: ${p.sticky ? "on" : "off"}`, `  Last violation source: ${p.last ? `${p.last.mac} (VLAN ${p.last.vlan})` : "none"}`, `  Violation count: ${p.violations}`,
      ...Object.entries(p.remaining).map(([mac, s]) => `  ${mac}: ${left(s)} left`)].join("\n")};
  },
  "show.port-security-address": ctx => {
    const rows = ports(ctx).filter(p => p.enabled).flatMap(p => p.secured.map(mac => ({vlan: p.vlan ?? "trunk", mac, type: typeOf(p, mac), port: p.port, ...(p.remaining[mac] !== undefined ? {secondsLeft: p.remaining[mac]} : {})})));
    const aging = rows.some(r => r.secondsLeft !== undefined);
    return {json: rows, text: rows.length ? table(["VLAN", "MAC address", "Type", "Port", ...(aging ? ["Age left"] : [])], rows.map(r => [r.vlan, r.mac, r.type, models(r.port), ...(aging ? [left(r.secondsLeft)] : [])])) : "No secure addresses yet."};
  },
  "show.interfaces-err-disabled": ctx => {
    const rows = (ctx.state().errdisabled || []).map(e => ({port: e.port, cause: e.cause, recoversIn: e.recoversIn, description: M.iface(ctx.model, e.port, false)?.config.description ?? ""}));
    return {json: rows, text: rows.length ? table(["Port", "Name", "Status", "Reason", "Recovers in"], rows.map(r => [models(r.port), r.description, "err-disabled", r.cause, r.recoversIn === null ? "manual" : `${Math.ceil(r.recoversIn)} s`])) : "No port is err-disabled."};
  },
  "show.errdisable-recovery": ctx => {
    const e = ctx.model["openpacketrouter:services"].errdisable || {}, interval = e.interval ?? 300, on = new Set(e.recovery || []);
    const json = {interval, causes: CAUSES.map(cause => ({cause, recovers: on.has(cause)}))};
    return {json, text: [table(["Cause", "Auto-recovery"], json.causes.map(c => [c.cause, c.recovers ? "enabled" : "disabled"])), `Recovery interval: ${interval} s${e.interval === undefined ? " (default)" : ""}`,
      ...(ctx.state().errdisabled || []).map(x => `${models(x.port)}: err-disabled (${x.cause})${x.recoversIn === null ? ", recovers only by shutdown / no shutdown" : `, recovers in ${Math.ceil(x.recoversIn)} s`}`)].join("\n")};
  },
};
import {models as engineModels} from "./engine-modules.js";
const models = name => engineModels.shortName(name);
