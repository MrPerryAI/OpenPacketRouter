// Per-VLAN spanning tree (PVST+ and Rapid PVST+) commands, running-config lines and show output.
//
// Teaching model: follows the published standard / documented behaviour, not compared frame-for-frame with real equipment
// (the single-instance modes stp and rstp are the Linux-validated ones; engine/src/pvst.js).
//  - `spanning-tree mode pvst | rapid-pvst` turns per-VLAN spanning tree on; one tree runs per VLAN.
//  - `spanning-tree vlan N priority P`: P is a multiple of 4096; the VLAN number is added to it in the bridge id (priority + VLAN).
//  - `spanning-tree vlan N root primary` sets priority 24576, `root secondary` 28672 (the documented values; real gear lowers primary further
//    when another bridge already has a lower priority: not modelled, set the priority yourself then). The stored result is the priority line.
//  - per-VLAN cost and port priority are interface commands: `spanning-tree vlan N cost C`, `spanning-tree vlan N port-priority P` (multiples of 16).
//  - the model keeps per-VLAN values under stp["openpacketrouter:vlans"]: {"10": {"bridge-priority": 4096, cost: {port: n}, "port-priority": {port: n}}}.
import * as M from "./model.js";
import {models} from "./engine-modules.js";

const need = (cond, msg) => { if (!cond) throw new Error(msg); };
const KEY = "openpacketrouter:vlans";
const curIface = ctx => { need(ctx.s.iface, "No interface selected"); return M.iface(ctx.model, ctx.s.iface); };
export const PER_VLAN = ["PVST", "RAPID_PVST"];
export const perVlanMode = model => M.stpEnabled(model) && PER_VLAN.includes(M.stpGlobal(model)["enabled-protocol"][0]);
const vlanSettings = M.vlanSettings;
const needMode = ctx => { need(M.stpEnabled(ctx.model), "Turn spanning tree on first (spanning-tree)"); need(perVlanMode(ctx.model), "Per-VLAN spanning tree is on only in pvst or rapid-pvst mode: spanning-tree mode pvst"); };
const entry = (ctx, vid) => (vlanSettings(ctx.model, true)[vid] ||= {});
const tidy = (ctx, vid) => { const e = vlanSettings(ctx.model)[vid]; if (e && !Object.keys(e).length) delete vlanSettings(ctx.model)[vid]; if (!Object.keys(vlanSettings(ctx.model)).length) delete ctx.model.stp[KEY]; };

export const PVST_HANDLERS = {
  "pvst.mode": (ctx, args, mode) => {
    if (mode === "STP" || mode === "RSTP") need(!Object.keys(vlanSettings(ctx.model)).length, "Per-VLAN settings (spanning-tree vlan ...) are configured: remove them before leaving pvst / rapid-pvst mode");
    M.stpGlobal(ctx.model)["enabled-protocol"] = [mode];
  },
  "pvst.priority": (ctx, [vlans, p]) => {
    needMode(ctx); need(p % 4096 === 0, "The priority is a multiple of 4096 (0, 4096, 8192 ... 61440): the VLAN number fills the low 12 bits of the bridge id");
    for (const v of vlans) entry(ctx, v)["bridge-priority"] = p;
  },
  "pvst.root": (ctx, [vlans], role) => { needMode(ctx); for (const v of vlans) entry(ctx, v)["bridge-priority"] = role === "primary" ? 24576 : 28672; },
  "pvst.no-vlan": (ctx, [vlans]) => { for (const v of vlans) { const e = vlanSettings(ctx.model)[v]; if (e) delete e["bridge-priority"]; tidy(ctx, v); } },
  "pvst.cost": (ctx, [vlans, c]) => { needMode(ctx); const n = ctx.s.iface; for (const v of vlans) (entry(ctx, v).cost ||= {})[n] = c; },
  "pvst.port-priority": (ctx, [vlans, p]) => {
    needMode(ctx); need(p % 16 === 0, "The port priority is a multiple of 16 (0 to 240)");
    const n = ctx.s.iface; for (const v of vlans) (entry(ctx, v)["port-priority"] ||= {})[n] = p;
  },
  "pvst.no-cost": (ctx, [vlans], leaf) => {
    curIface(ctx); const n = ctx.s.iface;
    for (const v of vlans) { const e = vlanSettings(ctx.model)[v]; if (e?.[leaf]) { delete e[leaf][n]; if (!Object.keys(e[leaf]).length) delete e[leaf]; } tidy(ctx, v); }
  },
  "pvst.portfast-default": (ctx, args, on) => {
    need(M.stpEnabled(ctx.model), "Turn spanning tree on first (spanning-tree)");
    const g = M.stpGlobal(ctx.model);
    if (on === "on") { need(perVlanMode(ctx.model), "portfast default is for pvst / rapid-pvst mode: spanning-tree mode pvst"); g["openpacketrouter:portfast-default"] = true; } else delete g["openpacketrouter:portfast-default"];
  },
  "pvst.bpduguard-default": (ctx, args, on) => {
    need(M.stpEnabled(ctx.model), "Turn spanning tree on first (spanning-tree)");
    const g = M.stpGlobal(ctx.model);
    if (on === "on") { need(perVlanMode(ctx.model), "portfast bpduguard default is for pvst / rapid-pvst mode: spanning-tree mode pvst"); g["openpacketrouter:bpduguard-default"] = true; } else delete g["openpacketrouter:bpduguard-default"];
  },
  "pvst.loopguard-default": (ctx, args, on) => {
    need(M.stpEnabled(ctx.model), "Turn spanning tree on first (spanning-tree)");
    const g = M.stpGlobal(ctx.model);
    if (on === "on") g["openpacketrouter:loopguard-default"] = true; else delete g["openpacketrouter:loopguard-default"];
  },
  "pvst.guard-none": ctx => {
    need(M.stpEnabled(ctx.model), "Turn spanning tree on first (spanning-tree)");
    const c = M.stpPort(ctx.model, ctx.s.iface);
    delete c["openpacketrouter:root-guard"]; c["openpacketrouter:loop-guard"] = false;
  },
  "pvst.portfast-disable": ctx => { need(M.stpEnabled(ctx.model), "Turn spanning tree on first (spanning-tree)"); M.stpPort(ctx.model, curIface(ctx).config.name)["edge-port"] = "EDGE_DISABLE"; },
};

/** Running-config lines: global ones (after the mode line) and the interface ones for port `name`. */
export function pvstGlobalLines(model) {
  const out = [], g = M.stpGlobal(model);
  for (const [vid, e] of Object.entries(vlanSettings(model)).sort((a, b) => a[0] - b[0])) if (e["bridge-priority"] !== undefined) out.push(`spanning-tree vlan ${vid} priority ${e["bridge-priority"]}`);
  if (g["openpacketrouter:portfast-default"]) out.push("spanning-tree portfast default");
  if (g["openpacketrouter:bpduguard-default"]) out.push("spanning-tree portfast bpduguard default");
  if (g["openpacketrouter:loopguard-default"]) out.push("spanning-tree loopguard default");
  return out;
}
export function pvstIfaceLines(model, name) {
  const out = [];
  for (const [vid, e] of Object.entries(vlanSettings(model)).sort((a, b) => a[0] - b[0])) {
    if (e.cost?.[name] !== undefined) out.push(` spanning-tree vlan ${vid} cost ${e.cost[name]}`);
    if (e["port-priority"]?.[name] !== undefined) out.push(` spanning-tree vlan ${vid} port-priority ${e["port-priority"][name]}`);
  }
  return out;
}

// ---------------------------------------------------------------- show

const pad = (s, n) => String(s ?? "").padEnd(n);
const table = (head, rows) => {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => String(r[i] ?? "").length)) + 2);
  return [head.map((h, i) => pad(h, w[i])).join("").trimEnd(), ...rows.map(r => r.map((c, i) => pad(c, w[i])).join("").trimEnd())].join("\n");
};
const ROLE = {root: "Root", designated: "Desg", blocked: "Altn", alternate: "Altn", backup: "Back", disabled: "Dis"};
const STATE = {forwarding: "FWD", blocking: "BLK", discarding: "BLK", learning: "LRN", listening: "LIS", disabled: "DIS"};
/** "100a.02aa00000001" -> {priority: 4106, base: 4096, vlan: 10, address: "02aa.0000.0001"} */
const parseId = (id, vid) => { const [p, a] = id.split("."); const priority = parseInt(p, 16); return {priority, base: priority - vid, vlan: vid, address: `${a.slice(0, 4)}.${a.slice(4, 8)}.${a.slice(8, 12)}`}; };
const portPrio = (x, rapid) => rapid ? (x.id >> 12) << 4 : x.id >> 8;
const vname = v => "VLAN" + String(v).padStart(4, "0");
const protocol = d => d.mode === "rapid-pvst" ? "Rapid PVST+ (802.1w state machines, one tree per VLAN)" : "PVST+ (802.1D state machines, one tree per VLAN)";

export const guardMark = x => x.inconsistent ? `*${x.inconsistent.toUpperCase()}_Inc` : "";
const linkType = (ctx, port, x) => {
  const set = M.interfaces(ctx.model)[port]?.portOptions?.linkType;
  return (set ? set === "shared" : x.pointToPoint === false) ? "Shr" : "P2p";
};
function vlanBlock(ctx, d, vid, t, detail) {
  const g = ctx.model.stp.global.config, bridge = parseId(t.bridgeId, vid), root = parseId(t.root, vid), rapid = d.mode === "rapid-pvst";
  const lines = [vname(vid), `  Protocol: ${protocol(d)}`,
    `  Root ID    priority ${root.priority}, address ${root.address}${t.isRoot ? "  (this switch is the root)" : `, cost ${t.rootCost}, root port ${models.shortName(t.rootPort)}`}`,
    `             hello ${g["hello-time"] ?? 2} s, max age ${g["max-age"] ?? 20} s, forward delay ${g["forwarding-delay"] ?? 15} s`,
    `  Bridge ID  priority ${bridge.priority} (priority ${bridge.base} + VLAN ${vid}), address ${bridge.address}`, ""];
  const rows = Object.entries(t.ports).map(([p, x]) => [models.shortName(p), ROLE[x.role] ?? x.role, x.inconsistent ? "BKN*" : STATE[x.state] ?? x.state, x.cost, `${portPrio(x, rapid)}.${x.no}`, [linkType(ctx, p, x) + (rapid && x.edge && !x.inconsistent ? " Edge" : ""), guardMark(x)].filter(Boolean).join(" ")]);
  lines.push(table(["Interface", "Role", "Sts", "Cost", "Prio.Nbr", "Type"], rows));
  if (detail) for (const [p, x] of Object.entries(t.ports)) {
    const dr = parseId(x.designatedRoot, vid), db = parseId(x.designatedBridge, vid);
    lines.push("", `  Port ${models.shortName(p)} of ${vname(vid)} is ${x.role} ${x.state}`, `    Port path cost ${x.cost}, port priority ${portPrio(x, rapid)}, port number ${x.no}`,
      `    Designated root has priority ${dr.priority}, address ${dr.address}`, `    Designated bridge has priority ${db.priority}, address ${db.address}, port id ${x.designatedPort}`);
  }
  return lines.join("\n");
}
const off = {json: null, text: "Spanning tree is off on this switch"};
const wantVlan = (d, vid) => { const t = d.vlans?.[vid]; return t; };

export const PVST_SHOWS = {
  "show.spanning-tree-inconsistentports": ctx => {
    const d = ctx.state().stp;
    if (!d) return off;
    const rows = [];
    for (const [v, t] of Object.entries(d.vlans ?? {all: d})) {
      for (const [port, x] of Object.entries(t.ports)) if (x.inconsistent)
        rows.push({tree: d.perVlan ? vname(+v) : "All", port, reason: guardMark(x)});
    }
    return {json: rows, text: rows.length ? table(["Tree", "Interface", "Reason"], rows.map(r => [r.tree, models.shortName(r.port), r.reason])) : "No inconsistent ports"};
  },
  /** the per-VLAN view of `show spanning-tree`, with optional `detail` */
  "show.spanning-tree-pvst": (ctx, values, detail) => {
    const d = ctx.state().stp; if (!d) return off;
    if (!d.perVlan) return {json: null, text: "This switch runs a single spanning tree (mode stp or rstp): use plain show spanning-tree. Per-VLAN trees need spanning-tree mode pvst or rapid-pvst"};
    const only = values?.[0];
    const ids = only !== undefined ? [only] : Object.keys(d.vlans).map(Number);
    const missing = ids.filter(v => !d.vlans[v]);
    if (missing.length && only !== undefined) return {json: null, text: `No spanning tree instance for VLAN ${only}: no port on this switch carries it`};
    return {json: Object.fromEntries(ids.map(v => [v, d.vlans[v]])), text: ids.map(v => vlanBlock(ctx, d, v, d.vlans[v], detail)).join("\n\n")};
  },
  "show.spanning-tree-root": ctx => {
    const d = ctx.state().stp; if (!d) return off;
    const g = ctx.model.stp.global.config;
    if (!d.perVlan) return {json: {root: d.root, cost: d.rootCost, rootPort: d.rootPort}, text: table(["Root ID", "Cost", "Root port"], [[d.root, d.rootCost, d.rootPort ?? "(this switch)"]])};
    const rows = Object.entries(d.vlans).map(([v, t]) => { const r = parseId(t.root, +v); return [vname(v), `${r.priority} ${r.address}`, t.rootCost, g["hello-time"] ?? 2, g["max-age"] ?? 20, g["forwarding-delay"] ?? 15, t.rootPort ? models.shortName(t.rootPort) : "(this switch)"]; });
    return {json: Object.fromEntries(Object.entries(d.vlans).map(([v, t]) => [v, {root: t.root, cost: t.rootCost, rootPort: t.rootPort}])), text: table(["VLAN", "Root ID", "Cost", "Hello", "Max age", "Fwd delay", "Root port"], rows)};
  },
  "show.spanning-tree-summary": ctx => {
    const d = ctx.state().stp; if (!d) return off;
    const trees = d.perVlan ? Object.entries(d.vlans).map(([v, t]) => [vname(v), t]) : [["(single tree)", d]];
    const count = (t, ...states) => Object.values(t.ports).filter(x => states.includes(x.state)).length;
    const rows = trees.map(([n, t]) => [n, count(t, "blocking", "discarding"), count(t, "listening"), count(t, "learning"), count(t, "forwarding"), Object.keys(t.ports).length]);
    const sum = i => rows.reduce((a, r) => a + r[i], 0);
    const g = ctx.model.stp.global.config;
    const mode = d.perVlan ? (d.mode === "rapid-pvst" ? "rapid-pvst" : "pvst") : d.mode === "rstp" ? "rstp" : "stp";
    const flags = [["PortFast default", !!g["openpacketrouter:portfast-default"]], ["PortFast BPDU guard default", !!g["openpacketrouter:bpduguard-default"]]];
    return {json: {mode, trees: rows.map(r => ({tree: r[0], blocking: r[1], listening: r[2], learning: r[3], forwarding: r[4], ports: r[5]}))},
      text: [`Spanning tree mode: ${mode}`, `Loop guard default: ${g["openpacketrouter:loopguard-default"] ? "enabled" : "disabled"}`, ...(d.perVlan ? flags.map(([k, v]) => `${k}: ${v ? "enabled" : "disabled"}`) : []), "", table(["Tree", "Blocking", "Listening", "Learning", "Forwarding", "Ports"], [...rows, ["total", sum(1), sum(2), sum(3), sum(4), sum(5)]])].join("\n")};
  },
};

/** The per-VLAN part of `show spanning-tree interface IF`: one line group per VLAN the port is in. */
export function pvstInterfaceText(ctx, d, name) {
  const rapid = d.mode === "rapid-pvst", out = [], json = {};
  for (const [v, t] of Object.entries(d.vlans)) {
    const x = t.ports[name]; if (!x) continue;
    json[v] = x;
    out.push(`${vname(v)}: ${ROLE[x.role] ?? x.role}, ${STATE[x.state] ?? x.state}, path cost ${x.cost}, port priority ${portPrio(x, rapid)}, port number ${x.no}${rapid && x.edge && !x.inconsistent ? ", PortFast edge" : ""}`);
  }
  return {json, text: out.join("\n")};
}
