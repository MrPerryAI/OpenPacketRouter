// Layer 2 security and EtherChannel views: show etherchannel summary, show lacp neighbor (and, below, DHCP snooping bindings, dynamic ARP
// inspection and IP source guard).
//
// DHCP snooping bindings, dynamic ARP inspection and IP source guard (teaching model, engine/src/l2guard.js). The model keeps them as
//   services.dhcpSnoopingVlans: [ids] (absent: every VLAN), services.arpInspectionVlans: [ids],
//   interface keys openpacketrouter:dhcp-snooping-limit (packets/s), :arp-inspection-trust, :arp-inspection-limit (packets/s), :ip-verify-source.
// They all need `ip dhcp snooping` on (the bindings come from it); `no ip dhcp snooping` is refused while they are set.
//
// show etherchannel summary flags (what the engine can say): channel S = Layer 2, U = in use (at least one member bundled), D = down;
// member P = bundled (collecting and distributing), D = down (no link), w = waiting for the aggregator (about 2 s after the partner is heard),
// s = suspended: the link is up but the member is not bundled (no partner heard, a passive partner on a passive port, or standby) and carries
// nothing; H = hot standby (LACP, ninth member or later). Not modelled: I (stand-alone: a member that does not bundle keeps working as an ordinary port), R (Layer 3 channel).
import * as M from "./model.js";
import {models} from "./engine-modules.js";
import {notMember} from "./switchport.js";
import {formatVlanList} from "./types.js";

const need = (cond, msg) => { if (!cond) throw new Error(msg); };
const NO_GUARD = "IP source guard is not available on a port-channel or its member ports";
const ARP_CHECKS = ["src-mac", "dst-mac", "ip"];
const curIface = ctx => { need(ctx.s.iface, "No interface selected"); return M.iface(ctx.model, ctx.s.iface); };

const pad = (s, n) => String(s ?? "").padEnd(n);
const table = (head, rows) => {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => String(r[i] ?? "").length)) + 2);
  return [head.map((h, i) => pad(h, w[i])).join("").trimEnd(), ...rows.map(r => r.map((c, i) => pad(c, w[i])).join("").trimEnd())].join("\n");
};
const short = n => models.shortName(n);
const ACT = 1, TIMEOUT = 2;
const PAGP_AUTO = 2;
const pagpFlags = f => [[1, "S"], [PAGP_AUTO, "A"], [4, "C"]].filter(([bit]) => f & bit).map(([, l]) => l).join("") || "-";
const memberFlag = m => !m.up ? "D" : m.aggregated ? "P" : m.hotStandby ? "H" : m.mux === "waiting" ? "w" : "s";
const poNumber = name => name.replace(/^Po/, "");
const hex = n => "0x" + n.toString(16).toUpperCase();
const mac3 = mac => { const h = mac.replace(/:/g, ""); return `${h.slice(0, 4)}.${h.slice(4, 8)}.${h.slice(8, 12)}`; };

export const L2SEC_SHOWS = {
  "show.etherchannel": ctx => {
    const running = ctx.state().lacp || [];
    // a port-channel no port has joined runs nothing, and is listed all the same
    const empty = Object.keys(M.interfaces(ctx.model)).filter(n => M.isLagName(n) && !running.some(c => c.name === n)).map(name => ({name, members: []}));
    const ch = [...running, ...empty].sort((a, b) => poNumber(a.name) - poNumber(b.name));
    if (!ch.length) return {json: [], text: "No port-channels on this switch (channel-group N mode active on two or more ports makes one)"};
    const rows = ch.map(c => {
      const flags = c.members.some(m => m.up && m.aggregated) ? "SU" : "SD";
      if (!c.members.length) return [poNumber(c.name), `${c.name}(${flags})`, "-", "-", "-", ""];
      return [poNumber(c.name), `${c.name}(${flags})`, c.mode === "on" ? "-" : c.protocol === "pagp" ? "PAgP" : "LACP", (c.mode ?? "active") + (c.nonSilent ? " non-silent" : ""), c.mode === "on" || c.protocol === "pagp" ? "-" : c.rate, c.members.map(m => `${short(m.port)}(${memberFlag(m)})`).join(" ")];
    });
    const json = ch.map(c => ({...c, group: +poNumber(c.name), layer: 2, inUse: c.members.some(m => m.up && m.aggregated), members: c.members.map(m => ({...m, flag: memberFlag(m)}))}));
    const standby = json.some(c => c.members.some(m => m.flag === "H")) ? ", H hot standby (takes over when a bundled port fails)" : "";
    return {json, text: ["Flags (port-channel): S Layer 2, U in use, D down", "Flags (member): P bundled, w waiting to be bundled, s suspended (link up, not bundled, carries nothing), D down" + standby,
      `Port-channels in use: ${json.filter(c => c.inUse).length} of ${ch.length}`, "", table(["Group", "Port-channel", "Protocol", "Mode", "Rate", "Ports"], rows)].join("\n")};
  },
  "show.etherchannel-ports": ctx => {
    const channels = L2SEC_SHOWS["show.etherchannel"](ctx).json;
    if (!channels.length) return L2SEC_SHOWS["show.etherchannel"](ctx);
    const state = {P: "bundled", H: "hot standby", w: "waiting", s: "suspended", D: "down"};
    const text = channels.map(c => [`Port-channel ${c.name} (${c.inUse ? "in use" : "down"})`,
      c.members.length ? `Protocol: ${c.mode === "on" ? "none" : c.protocol === "pagp" ? "PAgP" : "LACP"}` : "No ports have joined it",
      ...(c.members.length ? [table(["Port", "Mode", "State"], c.members.map(m => [short(m.port), c.mode ?? "active", state[m.flag]]))] : [])].join("\n")).join("\n\n");
    return {json: channels, text};
  },
  "show.etherchannel-balance": ctx => {
    const method = ctx.model.channelBalance ?? models.modelOf({model: M.services(ctx.model).hardware?.model})?.loadBalance ?? "src-dst-mac";
    return {json: {method}, text: `A bundle picks the port for each frame by: ${method}${ctx.model.channelBalance ? "" : " (default)"}`};
  },
  "show.pagp-neighbor": ctx => {
    const ch = (ctx.state().lacp || []).filter(c => c.protocol === "pagp");
    if (!ch.length) return {json: [], text: "No PAgP port-channels on this switch"};
    const out = [], json = [];
    for (const c of ch) {
      out.push(`Channel group ${poNumber(c.name)} (${c.name}), this end ${c.mode}, device ID ${mac3(c.mac)}`);
      const rows = c.members.map(m => {
        const p = m.partner;
        json.push({channel: c.name, port: m.port, heard: !!p, partner: p ? {name: p.deviceName, deviceId: p.deviceId, port: p.portName, priority: p.priority, flags: p.flags, groupCapability: p.groupCap} : null, ageSeconds: p ? m.heardAgo : null});
        return p ? [short(m.port), p.deviceName, mac3(p.deviceId), short(p.portName), `${Math.floor(m.heardAgo)}s`, pagpFlags(p.flags), hex(p.groupCap)] : [short(m.port), "(no neighbor heard)", "-", "-", "-", "-", "-"];
      });
      out.push(table(["Port", "Partner name", "Partner device ID", "Partner port", "Age", "Flags", "Group cap"], rows), "", "Flags: S sends every 30 s (else every second), A auto mode, C ready to bundle");
    }
    return {json, text: out.join("\n")};
  },
  "show.pagp-internal": ctx => {
    const ch = (ctx.state().lacp || []).filter(c => c.protocol === "pagp");
    if (!ch.length) return {json: [], text: "No PAgP port-channels on this switch"};
    const out = [], json = [];
    for (const c of ch) {
      out.push(`Channel group ${poNumber(c.name)} (${c.name}), mode ${c.mode}${c.nonSilent ? " non-silent" : ""}`);
      const rows = c.members.map(m => {
        const flags = m.flags ?? (c.mode === "auto" ? PAGP_AUTO : 0), state = !m.up ? "down" : m.aggregated ? "bundled" : m.mux === "detached" ? "not bundled" : "waiting";
        const every = m.flags === null ? null : flags & 1 ? 30 : 1;
        json.push({channel: c.name, port: m.port, number: m.number, flags, state, helloSeconds: every, partners: m.partner ? 1 : 0});
        return [short(m.port), pagpFlags(flags), state, every ? every + "s" : "-", m.partner ? 1 : 0, m.number];
      });
      out.push(table(["Port", "Flags", "State", "Hello interval", "Partners", "Port index"], rows), "", "Flags: S sends every 30 s (else every second), A auto mode, C ready to bundle");
    }
    return {json, text: out.join("\n")};
  },
  "show.lacp-neighbor": ctx => {
    const ch = (ctx.state().lacp || []).filter(c => c.mode !== "on" && c.protocol !== "pagp");
    if (!ch.length) return {json: [], text: "No LACP port-channels on this switch"};
    const out = [], json = [];
    for (const c of ch) {
      out.push(`Channel group ${poNumber(c.name)} (${c.name}), this end ${c.mode ?? "active"}, rate ${c.rate}, system ${mac3(c.mac)}`);
      const rows = c.members.map(m => {
        const p = m.partner, heard = m.heardAgo !== null && p.sys !== "00:00:00:00:00:00";
        json.push({channel: c.name, port: m.port, heard, partner: heard ? {system: p.sys, systemPriority: p.sysPrio, key: p.key, port: p.port, portPriority: p.portPrio, state: p.state, active: !!(p.state & ACT), fast: !!(p.state & TIMEOUT)} : null, ageSeconds: heard ? m.heardAgo : null});
        return heard ? [short(m.port), `${p.state & TIMEOUT ? "F" : "S"}${p.state & ACT ? "A" : "P"}`, p.portPrio, mac3(p.sys), `${Math.floor(m.heardAgo)}s`, hex(p.key), hex(p.port), hex(p.state), p.sysPrio]
          : [short(m.port), "-", "-", "(no partner heard)", "-", "-", "-", "-", "-"];
      });
      out.push(table(["Port", "Flags", "Port priority", "Partner system", "Age", "Key", "Port number", "State", "System priority"], rows), "", "Flags: S partner sends slowly (30 s), F fast (1 s); A partner active, P passive");
    }
    return {json, text: out.join("\n")};
  },
};

// ---------------------------------------------------------------- DHCP snooping extras, ARP inspection, IP source guard

const SNOOP_KEYS = ["openpacketrouter:dhcp-snooping-limit", "openpacketrouter:arp-inspection-trust", "openpacketrouter:arp-inspection-limit", "openpacketrouter:ip-verify-source"];
const pendingGuard = ctx => M.services(ctx.model).dhcpSnooping ? undefined : {out: "Setting saved. Turn DHCP snooping on first to put it into effect."};
const snoopOn = ctx => need(M.services(ctx.model).dhcpSnooping, "Turn DHCP snooping on first (ip dhcp snooping)");
const physical = ctx => { need(ctx.kind === "switch" && !/^(vlan\d+)$/.test(ctx.s.iface), "This is set on a switch port"); return curIface(ctx); };
const unbundled = ctx => { const i = physical(ctx); notMember(i); return i; };
const arpList = ctx => { need(ctx.s.arpAcl && M.services(ctx.model).arpAccessLists?.[ctx.s.arpAcl], "Not in ARP access-list configuration"); return M.services(ctx.model).arpAccessLists[ctx.s.arpAcl]; };
/** One entry from a command's leaf "permit/hh" (ip host, mac host), "deny/aa" (any, any) ... and its arguments in order. */
const arpRule = (args, leaf) => { const [action, shape] = leaf.split("/"), a = [...args]; return {action, ip: shape[0] === "h" ? a.shift() : "any", mac: shape[1] === "h" ? a.shift() : "any"}; };
/** An entry as the running-config and show print it: `permit ip host 10.0.0.5 mac host 0000.0c11.2233`. */
export const arpRuleText = r => `${r.action} ip ${r.ip === "any" ? "any" : "host " + r.ip} mac ${r.mac === "any" ? "any" : "host " + mac3(r.mac)}`;
const setList = (arr, add, remove) => { const set = new Set(arr || []); for (const v of add) set.add(v); for (const v of remove) set.delete(v); return [...set].sort((a, b) => a - b); };

export const L2SEC_HANDLERS = {
  "snoop.vlan": (ctx, [vlans]) => { const sv = M.services(ctx.model); sv.dhcpSnoopingVlans = setList(sv.dhcpSnoopingVlans, vlans, []); },
  "snoop.no-vlan": (ctx, [vlans]) => {
    const sv = M.services(ctx.model);
    if (!vlans) { delete sv.dhcpSnoopingVlans; return; }
    need(sv.dhcpSnoopingVlans, "Snooping covers every VLAN: name the VLANs to keep with ip dhcp snooping vlan, or use no ip dhcp snooping to turn it off");
    const left = setList(sv.dhcpSnoopingVlans, [], vlans); need(left.length, "That would leave no VLAN: use no ip dhcp snooping vlan (without numbers) to go back to every VLAN");
    sv.dhcpSnoopingVlans = left;
  },
  "snoop.limit": (ctx, [n]) => { unbundled(ctx)["openpacketrouter:dhcp-snooping-limit"] = n; },
  "snoop.no-limit": ctx => { delete curIface(ctx)["openpacketrouter:dhcp-snooping-limit"]; },
  "dai.vlan": (ctx, [vlans]) => { const sv = M.services(ctx.model); sv.arpInspectionVlans = setList(sv.arpInspectionVlans, vlans, []); return pendingGuard(ctx); },
  "dai.no-vlan": (ctx, [vlans]) => {
    const sv = M.services(ctx.model); need(sv.arpInspectionVlans?.length, "ARP inspection is not on for any VLAN");
    const left = setList(sv.arpInspectionVlans, [], vlans); if (left.length) sv.arpInspectionVlans = left; else delete sv.arpInspectionVlans;
  },
  // each `validate` line replaces the last one; `no` takes away the named checks, or all of them
  "dai.validate": (ctx, checks) => { M.services(ctx.model).arpInspectionValidate = ARP_CHECKS.filter(c => checks.includes(c)); return pendingGuard(ctx); },
  "dai.no-validate": (ctx, checks) => {
    const sv = M.services(ctx.model), left = checks.length ? (sv.arpInspectionValidate || []).filter(c => !checks.includes(c)) : [];
    if (left.length) sv.arpInspectionValidate = left; else delete sv.arpInspectionValidate;
  },
  "dai.trust": ctx => { unbundled(ctx)["openpacketrouter:arp-inspection-trust"] = true; return pendingGuard(ctx); },
  "dai.no-trust": ctx => { delete curIface(ctx)["openpacketrouter:arp-inspection-trust"]; },
  "dai.limit": (ctx, [n]) => { unbundled(ctx)["openpacketrouter:arp-inspection-limit"] = n; return pendingGuard(ctx); },
  "dai.no-limit": ctx => { delete curIface(ctx)["openpacketrouter:arp-inspection-limit"]; },
  "ipsg.on": ctx => {
    const i = physical(ctx);
    notMember(i, NO_GUARD); need(!M.isLagName(ctx.s.iface), NO_GUARD);
    need(!i["openpacketrouter:dhcp-snooping-trust"], "IP source guard is for untrusted ports: this port is trusted for DHCP snooping");
    i["openpacketrouter:ip-verify-source"] = true; return pendingGuard(ctx);
  },
  "ipsg.off": ctx => { delete curIface(ctx)["openpacketrouter:ip-verify-source"]; },
    // ---- static ARP access lists (services.arpAccessLists {NAME: [{action, ip, mac}]}, services.arpFilters {vlan: {acl, static}}; the spec nests them in dhcpSnooping.arpInspection)
  "arpacl.enter": (ctx, [name]) => {
    snoopOn(ctx); const s = M.services(ctx.model); s.arpAccessLists ||= {};
    if (!Object.hasOwn(s.arpAccessLists, name)) s.arpAccessLists[name] = [];
    ctx.s.arpAcl = name;
  },
  "arpacl.remove": (ctx, [name]) => {
    const s = M.services(ctx.model); need(s.arpAccessLists && Object.hasOwn(s.arpAccessLists, name), `No ARP access list named ${name}`);
    // as on real gear, a list a VLAN still uses can be deleted: the filter stays and refers to a list that is not there, which matches nothing
    const used = Object.entries(s.arpFilters || {}).filter(([, f]) => f.acl === name).map(([v]) => +v);
    delete s.arpAccessLists[name]; if (!Object.keys(s.arpAccessLists).length) delete s.arpAccessLists;
    if (used.length) return {out: `ARP access list ${name} is deleted but VLAN ${formatVlanList(used)} still names it in ip arp inspection filter: it now matches nothing (the bindings decide, or with static every ARP packet is dropped)`};
  },
  "arpacl.rule": (ctx, args, leaf) => { arpList(ctx).push(arpRule(args, leaf)); },
  "arpacl.no-rule": (ctx, args, leaf) => {
    const list = arpList(ctx), rule = JSON.stringify(arpRule(args, leaf)), at = list.findIndex(r => JSON.stringify(r) === rule);
    need(at >= 0, "No entry like that in this list"); list.splice(at, 1);
  },
  "arpacl.filter": (ctx, [name, vlans], mode) => {
    snoopOn(ctx); const s = M.services(ctx.model);
    s.arpFilters ||= {}; for (const v of vlans) s.arpFilters[v] = {acl: name, ...(mode === "static" ? {static: true} : {})};
    if (!(s.arpAccessLists && Object.hasOwn(s.arpAccessLists, name))) return {out: `ARP access list ${name} does not exist (yet): the filter is kept and matches nothing until it is created`};
  },
  "arpacl.unfilter": (ctx, [name, vlans]) => {
    const s = M.services(ctx.model); need(vlans.every(v => s.arpFilters?.[v]?.acl === name), `ARP access list ${name} is not used by every one of those VLANs`);
    for (const v of vlans) delete s.arpFilters[v]; if (!Object.keys(s.arpFilters).length) delete s.arpFilters;
  },
  "dhcp.trust-all": (ctx, args, mode) => { const s = M.services(ctx.model); if (mode === "on") s.dhcpRelayTrustAll = true; else delete s.dhcpRelayTrustAll; },
  "dhcp.trusted": (ctx, args, mode) => {
    const ifc = curIface(ctx);
    if (mode === "on") { need(M.addressesOf(ifc).length || M.dhcpClientOf(ifc), "Give this interface an address first"); ifc["openpacketrouter:dhcp-relay-trusted"] = true; }
    else delete ifc["openpacketrouter:dhcp-relay-trusted"];
  },
  // ---- DHCP option 82 (spec dhcpSnooping.option82, option82AllowUntrusted): two independent settings. Insertion is on by default when snooping is on, so the model
  // keeps the exception services.dhcpSnoopingNoOption82; allow-untrusted is off by default (services.dhcpSnoopingAllowUntrusted). A spec with neither key
  // (older specs, the Linux-validated scenario) never touches option 82, which is insertion off plus allow-untrusted.
  "snoop.opt82-on": ctx => { delete M.services(ctx.model).dhcpSnoopingNoOption82; },
  "snoop.opt82-off": ctx => { M.services(ctx.model).dhcpSnoopingNoOption82 = true; },
  "snoop.opt82-allow": ctx => { M.services(ctx.model).dhcpSnoopingAllowUntrusted = true; },
  "snoop.opt82-disallow": ctx => { delete M.services(ctx.model).dhcpSnoopingAllowUntrusted; },
  /** `no ip dhcp snooping` refuses while anything that needs the bindings is configured (it would be silently dead). */
  "snoop.off": ctx => {
    const sv = M.services(ctx.model), left = [];
    if (sv.arpInspectionVlans?.length) left.push("ip arp inspection vlan");
    if (sv.arpAccessLists) left.push("arp access-list");
    for (const [p, i] of Object.entries(M.interfaces(ctx.model))) for (const k of SNOOP_KEYS) if (i[k] !== undefined && k !== "openpacketrouter:arp-inspection-trust") left.push(`${k.replace("openpacketrouter:", "")} on ${p}`);
    need(!left.length, `Remove these first, they need the snooping bindings: ${[...new Set(left)].join(", ")}`);
    delete sv.dhcpSnooping; delete sv.dhcpSnoopingVlans; delete sv.dhcpSnoopingNoOption82; delete sv.dhcpSnoopingAllowUntrusted;
  },
};

/** Running-config lines. Global ones go after `ip dhcp snooping`; the interface ones follow `ip dhcp snooping trust`. */
export function l2secGlobalLines(model) {
  const sv = M.services(model), out = [];
  if (sv.dhcpSnoopingVlans?.length) out.push(`ip dhcp snooping vlan ${formatVlanList(sv.dhcpSnoopingVlans)}`);
  if (sv.dhcpSnoopingNoOption82 && !(sv.dhcpSnoopingAllowUntrusted && !sv.dhcpSnooping)) out.push("no ip dhcp snooping information option");
  if (sv.dhcpSnoopingAllowUntrusted) out.push("ip dhcp snooping information option allow-untrusted");
  if (sv.arpInspectionVlans?.length) out.push(`ip arp inspection vlan ${formatVlanList(sv.arpInspectionVlans)}`);
  if (sv.arpInspectionValidate) out.push(`ip arp inspection validate ${sv.arpInspectionValidate.join(" ")}`);
  // the lists are defined before the filters that name them, so replaying the text in order works
  for (const [name, rules] of Object.entries(sv.arpAccessLists || {})) out.push(`arp access-list ${name}`, ...rules.map(r => ` ${arpRuleText(r)}`));
  const byAcl = new Map();   // one line per (list, static) with every VLAN it covers
  for (const [v, f] of Object.entries(sv.arpFilters || {})) { const k = f.acl + "|" + !!f.static; byAcl.set(k, [...(byAcl.get(k) || []), +v]); }
  for (const [k, vl] of byAcl) { const [name, st] = k.split("|"); out.push(`ip arp inspection filter ${name} vlan ${formatVlanList(vl)}${st === "true" ? " static" : ""}`); }
  return out;
}
export function l2secIfaceLines(ifc) {
  const out = [];
  if (ifc["openpacketrouter:dhcp-snooping-limit"] !== undefined) out.push(` ip dhcp snooping limit rate ${ifc["openpacketrouter:dhcp-snooping-limit"]}`);
  if (ifc["openpacketrouter:arp-inspection-trust"]) out.push(" ip arp inspection trust");
  if (ifc["openpacketrouter:arp-inspection-limit"] !== undefined) out.push(` ip arp inspection limit rate ${ifc["openpacketrouter:arp-inspection-limit"]}`);
  if (ifc["openpacketrouter:ip-verify-source"]) out.push(" ip verify source");
  return out;
}
/** Model -> spec pieces (dhcpSnooping extras), used by the engine backend; null when snooping is off. */
export function snoopingSpec(model, ports, ifs) {
  const sv = M.services(model), trusted = ports.filter(p => ifs[p]?.["openpacketrouter:dhcp-snooping-trust"]);
  // settings typed before `ip dhcp snooping` are kept, marked as not in force
  if (!sv.dhcpSnooping && !(trusted.length || sv.dhcpSnoopingVlans?.length || sv.dhcpSnoopingNoOption82 || sv.dhcpSnoopingAllowUntrusted
    || sv.arpInspectionVlans?.length || sv.arpInspectionValidate || ports.some(p => SNOOP_KEYS.some(k => ifs[p]?.[k] !== undefined)))) return null;
  const out = {...(sv.dhcpSnooping ? {} : {off: true}), trusted};
  if (sv.dhcpSnoopingVlans?.length) out.vlans = [...sv.dhcpSnoopingVlans];
  const rate = k => Object.fromEntries(ports.filter(p => ifs[p]?.[k] !== undefined).map(p => [p, ifs[p][k]]));
  if (Object.keys(rate("openpacketrouter:dhcp-snooping-limit")).length) out.rateLimit = rate("openpacketrouter:dhcp-snooping-limit");
  const daiTrusted = ports.filter(p => ifs[p]?.["openpacketrouter:arp-inspection-trust"]), daiLimit = rate("openpacketrouter:arp-inspection-limit");
  if (sv.arpInspectionVlans?.length || daiTrusted.length || Object.keys(daiLimit).length || sv.arpInspectionValidate || sv.arpAccessLists || sv.arpFilters)
    out.arpInspection = {vlans: [...(sv.arpInspectionVlans || [])], ...(daiTrusted.length ? {trusted: daiTrusted} : {}), ...(Object.keys(daiLimit).length ? {limit: daiLimit} : {}),
      ...(sv.arpInspectionValidate ? {validate: [...sv.arpInspectionValidate]} : {}),
      ...(sv.arpAccessLists ? {acls: Object.fromEntries(Object.entries(sv.arpAccessLists).map(([n, r]) => [n, r.map(x => ({...x}))]))} : {}),
      ...(sv.arpFilters ? {filters: Object.fromEntries(Object.entries(sv.arpFilters).map(([v, f]) => [v, {...f}]))} : {})};
  const ipsg = ports.filter(p => ifs[p]?.["openpacketrouter:ip-verify-source"]); if (ipsg.length) out.ipSourceGuard = ipsg;
  // insertion off plus allow-untrusted does nothing to option 82, exactly what a spec with neither key does, so that state is written as no keys (older specs round-trip unchanged)
  if (!(sv.dhcpSnoopingNoOption82 && sv.dhcpSnoopingAllowUntrusted)) { out.option82 = !sv.dhcpSnoopingNoOption82; if (sv.dhcpSnoopingAllowUntrusted) out.option82AllowUntrusted = true; }
  return out;
}
/** Spec -> model, the reverse. */
export function snoopingModel(model, ds) {
  const sv = M.services(model); if (!ds.off) sv.dhcpSnooping = true;
  if (ds.option82 === undefined && ds.option82AllowUntrusted === undefined) { sv.dhcpSnoopingNoOption82 = true; sv.dhcpSnoopingAllowUntrusted = true; }   // an unmodelled (older) spec
  else { if (ds.option82 !== true) sv.dhcpSnoopingNoOption82 = true; if (ds.option82AllowUntrusted) sv.dhcpSnoopingAllowUntrusted = true; }
  for (const p of ds.trusted || []) M.iface(model, p)["openpacketrouter:dhcp-snooping-trust"] = true;
  if (ds.vlans) sv.dhcpSnoopingVlans = [...ds.vlans];
  for (const [p, n] of Object.entries(ds.rateLimit || {})) M.iface(model, p)["openpacketrouter:dhcp-snooping-limit"] = n;
  if (ds.arpInspection) {
    if (ds.arpInspection.vlans?.length) sv.arpInspectionVlans = [...ds.arpInspection.vlans];
    for (const p of ds.arpInspection.trusted || []) M.iface(model, p)["openpacketrouter:arp-inspection-trust"] = true;
    for (const [p, n] of Object.entries(ds.arpInspection.limit || {})) M.iface(model, p)["openpacketrouter:arp-inspection-limit"] = n;
    if (ds.arpInspection.validate?.length) sv.arpInspectionValidate = [...ds.arpInspection.validate];
    if (ds.arpInspection.acls) sv.arpAccessLists = Object.fromEntries(Object.entries(ds.arpInspection.acls).map(([n, r]) => [n, r.map(x => ({...x}))]));
    if (ds.arpInspection.filters) sv.arpFilters = Object.fromEntries(Object.entries(ds.arpInspection.filters).map(([v, f]) => [v, {...f}]));
  }
  for (const p of ds.ipSourceGuard || []) M.iface(model, p)["openpacketrouter:ip-verify-source"] = true;
}

Object.assign(L2SEC_SHOWS, {
  "show.dhcp-snooping-binding": ctx => {
    const g = ctx.state().l2guard;
    if (!g) return {json: {enabled: false, bindings: []}, text: "DHCP snooping is off (ip dhcp snooping), so there is no binding table."};
    const rows = g.bindings.map(b => [b.mac, b.ip, b.remaining === null ? "infinite" : Math.ceil(b.remaining), b.type, b.vlan, short(b.port)]);
    return {json: {enabled: true, bindings: g.bindings}, text: [table(["MAC address", "IP address", "Lease left (s)", "Type", "VLAN", "Interface"], rows), `Total number of bindings: ${rows.length}`].join("\n")};
  },
  "show.arp-inspection": ctx => {
    const g = ctx.state().l2guard, d = g?.arpInspection;
    if (!d || !d.vlans.length) return {json: {enabled: false}, text: "Dynamic ARP inspection is off (ip arp inspection vlan N; it needs ip dhcp snooping)."};
    const rows = d.vlans.map(v => [v, d.counters[v].forwarded, d.counters[v].dropped]), by = d.vlans.map(v => [v, d.counters[v].dhcpPermits, d.counters[v].dhcpDrops, d.counters[v].aclPermits, d.counters[v].aclDrops]);
    const filters = Object.entries(d.filters).map(([v, f]) => `  VLAN ${v}: ARP access list ${f.acl}${d.acls[f.acl] ? "" : " (not defined: matches nothing)"}${f.static ? " (static: the list is the only check, bindings are not consulted)" : " (permits first, then the bindings decide)"}`);
    return {json: {enabled: true, ...d}, text: [`Dynamic ARP inspection is on for VLAN ${formatVlanList(d.vlans)}. An ARP packet from an untrusted port is forwarded only if its sender MAC and IP match a snooping binding on that port${filters.length ? ", or a permit entry of the ARP access list its VLAN uses" : ""}.`,
      `Rate limit on untrusted ports: ${d.defaultLimit} packets per second unless set; over it the port is err-disabled (arp-inspection).`,
      ...(filters.length ? ["", "ARP access lists in use:", ...filters] : []), "", table(["VLAN", "Forwarded", "Dropped"], rows),
      ...(d.validate ? ["", `Also checked (ip arp inspection validate): ${d.validate.join(", ")}`,
        table(["VLAN", "Source MAC drops", "Destination MAC drops", "IP address drops"], d.vlans.map(v => [v, d.counters[v].srcMacDrops, d.counters[v].dstMacDrops, d.counters[v].ipDrops]))] : []),
      ...(filters.length ? ["", "Decided by:", table(["VLAN", "Binding permits", "Binding drops", "ACL permits", "ACL drops"], by)] : [])].join("\n")};
  },
  "show.arp-access-list": (ctx, args) => {
    const lists = M.services(ctx.model).arpAccessLists || {}, filters = M.services(ctx.model).arpFilters || {}, only = args?.[0];
    if (only && !Object.hasOwn(lists, only) && !Object.values(filters).some(f => f.acl === only)) return {json: {arpAccessLists: []}, text: `No ARP access list named ${only}`};
    const out = Object.entries(lists).filter(([n]) => !only || n === only).map(([name, rules]) => ({name, entries: rules.map(r => ({...r})),
      vlans: Object.entries(filters).filter(([, f]) => f.acl === name).map(([v, f]) => ({vlan: +v, static: !!f.static}))}));
    const missing = [...new Set(Object.values(filters).map(f => f.acl).filter(n => !Object.hasOwn(lists, n) && (!only || n === only)))];
    for (const name of missing) out.push({name, entries: null, defined: false, vlans: Object.entries(filters).filter(([, f]) => f.acl === name).map(([v, f]) => ({vlan: +v, static: !!f.static}))});
    if (!out.length) return {json: {arpAccessLists: []}, text: "No ARP access lists (arp access-list NAME)."};
    return {json: {arpAccessLists: out}, text: out.map(l => [`ARP access list ${l.name}${l.vlans.length ? `, used by VLAN ${l.vlans.map(v => v.vlan + (v.static ? " (static)" : "")).join(", ")}` : ", not used by any VLAN"}`,
      ...(l.entries === null ? ["    (not defined: it matches nothing)"] : l.entries.length ? l.entries.map((r, i) => `    ${(i + 1) * 10} ${arpRuleText(r)}`) : ["    (no entries: a static VLAN using it permits nothing)"])].join("\n")).join("\n")};
  },
  "show.arp-inspection-interfaces": ctx => {
    const g = ctx.state().l2guard, d = g?.arpInspection;
    if (!d) return {json: [], text: "Dynamic ARP inspection is off (ip arp inspection vlan N)."};
    const rows = ctx.ports().filter(p => !/^vlan\d+$/.test(p)).map(p => { const t = d.trusted.includes(p); return {port: p, trust: t ? "trusted" : "untrusted", rate: t ? null : d.limit[p] ?? d.defaultLimit}; });
    return {json: rows, text: table(["Interface", "Trust", "Rate limit (pps)"], rows.map(r => [short(r.port), r.trust, r.rate ?? "none"]))};
  },
  "show.verify-source": ctx => {
    const g = ctx.state().l2guard;
    if (!g || !g.ipSourceGuard.length) return {json: [], text: "IP source guard is not on for any port (ip verify source, on an untrusted port of a switch running DHCP snooping)."};
    const rows = [];
    for (const x of g.ipSourceGuard) {
      const mine = g.bindings.filter(b => b.port === x.port);
      if (!mine.length) rows.push({port: x.port, filter: "ip", mode: "active", ip: "deny-all", vlan: null, dropped: x.dropped});
      for (const b of mine) rows.push({port: x.port, filter: "ip", mode: "active", ip: b.ip, vlan: b.vlan, dropped: x.dropped});
    }
    return {json: rows, text: table(["Interface", "Filter", "Mode", "Permitted source", "VLAN", "Dropped so far"], rows.map(r => [short(r.port), r.filter, r.mode, r.ip, r.vlan ?? "", r.dropped]))};
  },
});
