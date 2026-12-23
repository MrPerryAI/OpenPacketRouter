// The FW device's commands (engine/src/firewall.js). A teaching model with its own wording.
//   zone NAME / no zone                              (interface) which zone the interface belongs to
//   policy FROM to TO permit|deny PROTO SRC DST ...  rules for the traffic from one zone to another, first match wins
//   no policy FROM to TO [rule N]                    remove a whole direction, or one rule of it
//   firewall stateless / no firewall stateless       judge every packet alone, or remember connections (the default)
//   ids, ids threshold N, ids window S, ids mode alert|block, ids block-time S, no ids
//   show firewall policy / sessions, show ids alerts, clear firewall sessions, clear ids alerts
import * as M from "./model.js";
import {aclRule} from "./undo.js";
import {listed} from "./aclseq.js";
import {ruleText} from "./render.js";

const need = (cond, msg) => { if (!cond) throw new Error(msg); };
const fw = (ctx, make = true) => { const s = M.services(ctx.model); if (make) return (s.firewall ||= {}); return s.firewall; };
const zonesOf = ctx => new Set(Object.values(M.interfaces(ctx.model)).map(i => i["openpacketrouter:zone"]).filter(Boolean));
const tidy = ctx => { const s = M.services(ctx.model); if (s.firewall && !Object.keys(s.firewall).length) delete s.firewall; };
const group = (ctx, from, to) => (fw(ctx, false)?.policy || []).find(g => g.from === from && g.to === to);

export const FIREWALL_HANDLERS = {
  "firewall.zone": (ctx, [name]) => {
    need(ctx.s.iface, "No interface selected");
    M.iface(ctx.model, ctx.s.iface)["openpacketrouter:zone"] = name;
  },
  "firewall.no-zone": ctx => {
    const i = M.iface(ctx.model, ctx.s.iface), z = i["openpacketrouter:zone"];
    need(z, "This interface is not in a zone");
    delete i["openpacketrouter:zone"];
    const left = zonesOf(ctx);
    need(left.has(z) || !(fw(ctx, false)?.policy || []).some(g => g.from === z || g.to === z), `Zone ${z} has a policy: remove it first (no policy ...), or keep another interface in the zone`);
  },
  "firewall.mode": (ctx, args, mode) => {
    const f = fw(ctx);
    if (mode === "stateless") f.stateless = true; else delete f.stateless;
    tidy(ctx);
  },
  "firewall.rule": (ctx, [from, to, src, dst, type], leaf) => {
    need(from !== to, "Traffic inside one zone is always allowed: a policy needs two different zones");
    const zones = zonesOf(ctx);
    for (const z of [from, to]) need(zones.has(z), `No interface is in zone ${z}: put one there with \`zone ${z}\` on the interface first`);
    const f = fw(ctx);
    let g = group(ctx, from, to);
    if (!g) { g = {from, to, rules: []}; (f.policy ||= []).push(g); }
    const rule = aclRule(src, dst, type, leaf);
    if (!listed(g.rules, rule)) g.rules.push(rule);
  },
  "firewall.no-policy": (ctx, [from, to]) => {
    const f = fw(ctx, false); need(group(ctx, from, to), `There is no policy from ${from} to ${to}`);
    f.policy = f.policy.filter(g => !(g.from === from && g.to === to)); if (!f.policy.length) delete f.policy;
    tidy(ctx);
  },
  "firewall.no-rule": (ctx, [from, to, n]) => {
    const g = group(ctx, from, to); need(g, `There is no policy from ${from} to ${to}`);
    need(n >= 1 && n <= g.rules.length, `That policy has ${g.rules.length} rule${g.rules.length === 1 ? "" : "s"}`);
    need(g.rules.length > 1, "That is the only rule: remove the whole policy with `no policy FROM to TO`");
    g.rules.splice(n - 1, 1);
  },
  "ids.on": ctx => { fw(ctx).ids ||= {}; },
  "ids.off": ctx => { const f = fw(ctx, false); need(f?.ids, "The intrusion detector is not on"); delete f.ids; tidy(ctx); },
  "ids.set": (ctx, [value], key) => {
    const f = fw(ctx, false); need(f?.ids, "Turn the intrusion detector on first: ids");
    f.ids[key] = +value;
  },
  "ids.mode": (ctx, args, mode) => {
    const f = fw(ctx, false); need(f?.ids, "Turn the intrusion detector on first: ids");
    f.ids.mode = mode;
  },
};

/** Configuration lines of `show running-config`: the policy, the mode and the detector (the interfaces print their own zone). */
export function firewallLines(model) {
  const f = M.services(model).firewall; if (!f) return [];
  const out = [];
  if (f.stateless) out.push("firewall stateless");
  for (const g of f.policy || []) for (const r of g.rules) out.push(`policy ${g.from} to ${g.to} ${ruleText(r)}`);
  if (f.ids) {
    out.push("ids");
    if (f.ids.threshold !== undefined) out.push(`ids threshold ${f.ids.threshold}`);
    if (f.ids.window !== undefined) out.push(`ids window ${f.ids.window}`);
    if (f.ids.mode !== undefined) out.push(`ids mode ${f.ids.mode}`);
    if (f.ids.blockTime !== undefined) out.push(`ids block-time ${f.ids.blockTime}`);
  }
  return out.length ? [...out, "!"] : [];
}

const pad = (s, n) => String(s ?? "").padEnd(n);
const table = (head, rows) => {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => String(r[i] ?? "").length)) + 2);
  return [head.map((h, i) => pad(h, w[i])).join("").trimEnd(), ...rows.map(r => r.map((c, i) => pad(c, w[i])).join("").trimEnd())].join("\n");
};

export const FIREWALL_SHOWS = {
  "show.firewall-policy": ctx => {
    const live = ctx.state().firewall, cfg = fw(ctx, false) || {};
    const zones = {};
    for (const [name, i] of Object.entries(M.interfaces(ctx.model))) if (i["openpacketrouter:zone"]) (zones[i["openpacketrouter:zone"]] ||= []).push(name);
    const policy = (live?.policy ?? (cfg.policy || []).map(g => ({...g, rules: g.rules.map((r, k) => ({...r, seq: (k + 1) * 10, matches: 0}))})));
    const json = {mode: cfg.stateless ? "stateless" : "stateful", zones, policy, drops: live?.stats ?? null};
    const text = [`Mode: ${json.mode}${cfg.stateless ? " (every packet is judged alone, so replies need rules of their own)" : " (replies to permitted connections pass by themselves)"}`,
      ...(Object.keys(zones).length ? Object.entries(zones).map(([z, ifs]) => `Zone ${z}: ${ifs.join(", ")}`) : ["No interface is in a zone: every packet this device forwards is dropped."]),
      ...policy.map(g => `\nFrom ${g.from} to ${g.to}\n` + g.rules.map(r => `  ${r.seq}  ${ruleText(r)}${r.matches ? ` (${r.matches} match${r.matches === 1 ? "" : "es"})` : ""}`).join("\n") + "\n  anything else: dropped"),
      ...(json.drops ? [`\nPermitted ${json.drops.permitted}, dropped ${json.drops.dropped} (no rule permits it ${json.drops.defaultDeny}, interface in no zone ${json.drops.noZone}, not part of a known connection ${json.drops.invalid}, blocked source ${json.drops.blocked})`] : [])].join("\n");
    return {json, text};
  },
  "show.firewall-sessions": ctx => {
    const live = ctx.state().firewall, rows = live?.sessions ?? [];
    const json = {mode: live?.stateful === false ? "stateless" : "stateful", sessions: rows};
    if (live?.stateful === false) return {json, text: "Stateless: no connections are tracked"};
    if (!rows.length) return {json, text: "No connections"};
    return {json, text: table(["Proto", "Source", "Destination", "Zones", "State", "Expires in"],
      rows.map(r => [r.proto, r.sourcePort === null ? r.source : `${r.source}:${r.sourcePort}`, r.destinationPort === null ? r.destination : `${r.destination}:${r.destinationPort}`, `${r.from} to ${r.to}`, r.state, `${r.secondsLeft}s`]))};
  },
  "show.ids-alerts": ctx => {
    const live = ctx.state().firewall?.ids, cfg = fw(ctx, false)?.ids;
    if (!cfg) return {json: {enabled: false, alerts: [], blocked: []}, text: "The intrusion detector is off (turn it on with `ids`)"};
    const s = live?.settings ?? {threshold: 10, window: 10, mode: "alert", blockTime: 60, ...cfg}, alerts = live?.alerts ?? [], blocked = live?.blocked ?? [];
    const json = {enabled: true, settings: s, alerts, blocked};
    const head = `Detector on: ${s.threshold} different ${s.threshold === 1 ? "port or host" : "ports or hosts"} within ${s.window} s raises an alert; mode ${s.mode}${s.mode === "block" ? `, source blocked for ${s.blockTime} s` : ""}`;
    const rows = alerts.length ? table(["Time", "Kind", "Source", "Target", "Count", "Action"], alerts.map(a => [`${(+a.time).toFixed(1)}s`, a.kind, a.source, a.target ?? "several hosts", a.count, a.action])) : "No alerts";
    return {json, text: [head, rows, ...(blocked.length ? ["Blocked now: " + blocked.map(b => `${b.source} (${b.secondsLeft}s left)`).join(", ")] : [])].join("\n")};
  },
};
