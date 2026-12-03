// Show handlers. Each returns {text, json}: `| json` prints json, so every show command has a JSON form by
// construction. ctx: {model, kind, ports, device, backend, state()}.

import * as M from "./model.js";
import {runningConfig, ruleText} from "./render.js";
import {numberedRuleText} from "./classic.js";
import {formatVlanList, prefixToMask as prefixMask} from "./types.js";
import {models, logbus} from "./engine-modules.js";

import {MANAGEMENT_SHOWS, publicConfig} from "./management.js";
import {INVENTORY_SHOWS} from "./inventory.js";
import {PORTSEC_SHOWS, withLearnedSticky} from "./portsec.js";

const pad = (s, n) => String(s ?? "").padEnd(n);
const table = (head, rows) => {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => String(r[i] ?? "").length)) + 2);
  return [head.map((h, i) => pad(h, w[i])).join("").trimEnd(), ...rows.map(r => r.map((c, i) => pad(c, w[i])).join("").trimEnd())].join("\n");
};

/** The VLANs a trunk carries, as the engine reads it: the allowed list, plus the native VLAN unless the list is strict (vcfg in engine/src/network.js).
 *  A trunk with no native VLAN has none: its untagged frames are dropped (the engine does not default to VLAN 1). */
const trunkMembers = sv => new Set([...(sv["trunk-vlans"] || []), ...(sv["native-vlan"] !== undefined && !sv["strict-allowed"] ? [sv["native-vlan"]] : [])]);

function switchports(ctx) {
  const state = new Map((ctx.state().interfaces || []).map(i => [i.name, i.status]));
  return ctx.ports().filter(p => !/^vlan\d+$/.test(p)).map(port => {
    const iface = M.iface(ctx.model, port, false);
    const vlan = iface && M.switchedVlan(iface, false);
    const status = state.get(port) ?? "unknown";
    return vlan?.["interface-mode"] === "TRUNK"
      ? {port, status, mode: "trunk", native: vlan["native-vlan"] ?? null, allowed: vlan["trunk-vlans"],
        ...(vlan["strict-allowed"] ? {nativeAllowed: vlan["trunk-vlans"].includes(vlan["native-vlan"])} : {})}
      : {port, status, mode: "access", access: vlan?.["access-vlan"] ?? 1};
  });
}

export const SHOWS = {
  /** Logging settings and counters, then the buffer (oldest first). The settings come from the device's configuration, the messages from the running network. */
  "show.logging": ctx => {
    const bus = ctx.backend.logbus, m = ctx.model["openpacketrouter:management"] || {}, cfg = logbus.loggingOf(m);
    const name = n => logbus.levelName(n), counts = bus?.counters(ctx.device) || {all: 0, console: 0, buffered: 0, trap: 0};
    const lines = bus ? bus.history(ctx.device).map(x => x.line) : [], flags = bus ? bus.debugFlags(ctx.device) : [];
    const json = {console: cfg.console === null ? null : {level: name(cfg.console), messages: counts.console},
      buffered: cfg.buffered ? {bytes: cfg.buffered.size, level: name(cfg.buffered.level), messages: counts.buffered} : null,
      hosts: cfg.hosts.map(address => ({address, level: name(cfg.trap)})), trapLevel: name(cfg.trap), messagesSent: counts.trap, timestamps: cfg.timestamps, messagesTotal: counts.all, debugging: flags, buffer: lines};
    const text = [`Event messages: ${counts.all} so far (teaching model: the facts of real event messages, in our own words)`,
      `Console logging: ${cfg.console === null ? "off" : `level ${name(cfg.console)}, ${counts.console} message${counts.console === 1 ? "" : "s"} shown`}`,
      `Buffer logging: ${cfg.buffered ? `level ${name(cfg.buffered.level)}, ${cfg.buffered.size} bytes, ${counts.buffered} message${counts.buffered === 1 ? "" : "s"} kept` : "off"}`,
      `Syslog servers: ${cfg.hosts.length ? `${cfg.hosts.join(", ")} (level ${name(cfg.trap)}, ${counts.trap} sent)` : "none"}`,
      `Timestamps: ${cfg.timestamps}`, ...(flags.length ? [`Debugging is on for: ${flags.join(", ")}`] : []),
      "", cfg.buffered ? (lines.length ? "Log buffer, oldest first:" : "Log buffer: no messages yet") : "", ...lines].filter((x, i, a) => !(x === "" && i === a.length - 1)).join("\n");
    return {json, text};
  },
  "show.debugging": ctx => {
    const flags = ctx.backend.logbus ? ctx.backend.logbus.debugFlags(ctx.device) : [];
    return {json: flags, text: flags.length ? ["The following debug output is on:", ...flags.map(f => `  ${logbus.DEBUGS[f].show}`)].join("\n") : "No debug output is on."};
  },
  ...MANAGEMENT_SHOWS,
  ...INVENTORY_SHOWS,
  ...PORTSEC_SHOWS,
  "show.trunks": ctx => {
    const json = switchports(ctx).filter(p => p.mode === "trunk");
    return {json, text: json.length ? table(["Port", "Link", "Native VLAN", "Allowed VLANs"],
      json.map(p => [p.port, p.status, p.native === null ? "-" : p.native + (p.nativeAllowed === false ? " (pruned)" : ""), formatVlanList(p.allowed) || "none"])) : "No trunk ports configured"};
  },
  "show.switchports": (ctx, [port]) => {
    const json = switchports(ctx).filter(p => !port || port === p.port);
    return {json, text: json.length ? table(["Port", "Link", "Mode", "Access VLAN", "Native VLAN", "Allowed VLANs"],
      json.map(p => [p.port, p.status, p.mode, p.access ?? "-", p.native == null ? "-" : p.native + (p.nativeAllowed === false ? " (pruned)" : ""),
        p.allowed ? formatVlanList(p.allowed) || "none" : "-"])) : "No matching switch ports"};
  },
  "show.ospf": ctx => {
    const state = ctx.state().ospf;
    const config = M.ospf(ctx.model)?.global.config;
    if (!state) return {json: null, text: "OSPF has no active process"};
    const areas = [...new Set(state.interfaces.map(i => i.area))].sort();
    const json = {routerId: state.routerId, areas, interfaces: state.interfaces.length, neighbors: state.neighbors.length,
      referenceBandwidth: config?.["openpacketrouter:reference-bandwidth"] ?? null,
      defaultOriginate: config?.["openpacketrouter:default-originate"] ?? null};
    return {json, text: [
      "OSPF router ID " + json.routerId,
      "Areas: " + (areas.join(", ") || "none"),
      json.interfaces + " interfaces, " + json.neighbors + " neighbors",
      "Interface costs: " + (json.referenceBandwidth === null ? "fixed defaults" : json.referenceBandwidth + " Mb/s reference"),
      "Default advertisement: " + (json.defaultOriginate ?? "off"),
    ].join("\n")};
  },
  "show.protocols": ctx => {
    const ospf = M.ospf(ctx.model), rip = M.services(ctx.model).rip;
    const json = {
      ...(ospf ? {ospf: {distance: 110, networks: ospf["openpacketrouter:networks"],
        passive: Object.entries(ospf.areas.area["0"].interfaces.interface).filter(([, i]) => i.config.passive).map(([name]) => name)}} : {}),
      ...(rip ? {rip: {...rip, distance: 120, version: rip.version ?? 2, autoSummary: rip.version === 1}} : {}),
    };
    const text = Object.entries(json).map(([name, p]) => [
      name.toUpperCase() + (name === "rip" ? " version " + p.version : "") + ", distance " + p.distance,
      "  Networks: " + (p.networks.map(n => typeof n === "string" ? n : n.network + " (area " + n.area + ")").join(", ") || "none"),
      "  Passive interfaces: " + (p.passive?.join(", ") || "none"),
      ...(name === "rip" ? ["  Automatic classful summaries: " + (p.autoSummary ? "on" : "off")] : []),
    ].map(line => line.trimEnd()).join("\n")).join("\n");
    return {json, text: text || "No IPv4 routing processes configured"};
  },

  "show.running-config": ctx => { const model = withLearnedSticky(ctx.model, ctx.state().portSecurity); return {text: runningConfig(model, {kind: ctx.kind, ports: ctx.ports()}), json: publicConfig(model)}; },
  "show.running-config-openconfig": ctx => ({text: JSON.stringify(M.toOpenConfig(publicConfig(ctx.model)), null, 2), json: M.toOpenConfig(publicConfig(ctx.model))}),

  "show.dhcp-snooping": ctx => {
    const s = ctx.state().dhcpSnooping;
    if (!s) return {json: {enabled: false}, text: "DHCP snooping is off (ip dhcp snooping)."};
    return {json: {enabled: true, trusted: s.trusted, dropped: s.dropped}, text: ["DHCP snooping is on.", "Trusted ports: " + (s.trusted.join(", ") || "none"), "Server messages dropped on untrusted ports: " + (Object.entries(s.dropped).map(([p, c]) => `${p} ${c}`).join(", ") || "none")].join("\n")};
  },
  "show.vrrp": ctx => {
    const cfg = M.services(ctx.model).vrrp || [], live = ctx.state().vrrp || [];
    const rows = cfg.map(g => {
      const l = live.find(x => x.iface === g.iface && x.vrid === g.vrid);
      return {interface: g.iface, group: g.vrid, address: g.ip ?? null, priority: g.priority ?? 100, interval: g.interval ?? 1, preempt: g.preempt !== false,
        virtualMac: !!g.virtualMac, state: l ? l.state : "not running", master: l?.masterIp ?? null};
    });
    return {json: rows, text: rows.length ? table(["Interface", "Group", "State", "Master", "Virtual address", "Priority", "Interval", "Preempt"],
      rows.map(r => [r.interface, r.group, r.state, r.master ?? "-", r.address ?? "(none yet)", r.priority, `${r.interval} s`, r.preempt ? "yes" : "no"])) : "No VRRP groups (use \"vrrp GROUP address ADDRESS\" on an interface)"};
  },
  "show.lldp": ctx => {
    const cfg = M.services(ctx.model).lldp, live = ctx.state().lldp;
    if (!cfg) return {json: {enabled: false}, text: "LLDP is not running (use \"lldp run\" in configuration mode)"};
    const json = {enabled: true, txInterval: cfg.txInterval ?? 30, holdMultiplier: cfg.holdMultiplier ?? 4,
      ttl: (cfg.txInterval ?? 30) * (cfg.holdMultiplier ?? 4), ...(cfg.description !== undefined ? {description: cfg.description} : {}),
      ...(live ? {neighbors: live.neighbors.length} : {})};
    return {json, text: [`LLDP is running: advertisement every ${json.txInterval} s, hold multiplier ${json.holdMultiplier} (neighbors keep us ${json.ttl} s)`,
      ...(live ? [`${live.neighbors.length} neighbor${live.neighbors.length === 1 ? "" : "s"} heard`] : [])].join("\n")};
  },
  "show.lldp-neighbors": ctx => {
    if (!M.services(ctx.model).lldp) return {json: [], text: "LLDP is not running (use \"lldp run\" in configuration mode)"};
    const rows = ctx.state().lldp?.neighbors || [];
    return {json: rows, text: rows.length ? table(["Interface", "Neighbor", "Neighbor port", "Port description", "Capabilities", "TTL"],
      rows.map(r => [r.iface, r.sysName, r.portId, r.portDescr, (r.caps || []).join(","), r.ttl])) : "No neighbors heard"};
  },

  "show.interface-brief": ctx => {
    const st = ctx.state().interfaces || [];
    const rows = ctx.ports().map(p => {
      const ifc = M.iface(ctx.model, p, false), live = st.find(x => x.name === p) || {};
      const cfg = ifc ? M.addressesOf(ifc)[0] : null;
      const method = ifc && M.dhcpClientOf(ifc) ? "dhcp" : cfg ? "manual" : "none";
      const address = live.address || (cfg ? `${cfg.ip}/${cfg.prefixLength}` : null);
      const admin = ifc && ifc.config.enabled === false ? "down" : "up";
      const row = {name: p, address, method, admin, link: live.status ? (live.status === "up" ? "up" : "down") : "unknown"};
      // a serial port has a line protocol of its own (cable.js, teaching model); a link that is down from its cable says why
      if (live.serial) { row.line = live.serial.line; row.protocol = live.serial.protocol; row.link = live.serial.line; }
      if (live.reason) row.reason = live.reason;
      return row;
    });
    const serial = rows.some(r => r.protocol !== undefined), why = rows.filter(r => r.reason);
    const cols = ["Interface", "Address", "Method", "Admin", "Link", ...(serial ? ["Protocol"] : [])];
    return {json: rows, text: [table(cols, rows.map(r => [models.shortName(r.name), r.address || "-", r.method, r.admin, r.link, ...(serial ? [r.protocol ?? r.link] : [])])), ...why.map(r => `${r.name} is down: ${r.reason}`)].join("\n")};
  },

  // One line per physical port, the way a student reads a switch: is a cable plugged in and working, which VLAN, how fast, what kind of port.
  // status: connected (carrier), notconnect (no cable, or a cable that cannot work: the reason follows the table), disabled (shutdown), err-disabled (a switch feature such as port security took it down).
  "show.interfaces-status": ctx => {
    const st = ctx.state(), live = st.interfaces || [], errdisabled = st.errdisabled || [];
    const names = ctx.ports().filter(p => !/^vlan\d+$/.test(p) && !/^Po\d+$/.test(p) && !(ctx.kind !== "switch" && /\.\d+$/.test(p)));
    const rows = names.map(p => {
      const ifc = M.iface(ctx.model, p, false), l = live.find(x => x.name === p) || {}, sv = ifc && M.switchedVlan(ifc, false);
      const status = errdisabled.some(x => x.port === p) ? "err-disabled" : ifc && ifc.config.enabled === false ? "disabled" : l.status === "up" ? "connected" : "notconnect";
      const type = ifc?.["openpacketrouter:media"] ?? l.media ?? "copper";
      const speed = type === "serial" ? (status === "connected" ? (l.serial?.clockRate ?? ifc?.["openpacketrouter:clock-rate"] ?? null) : null) : status === "connected" ? (Number.isFinite(l.speed) ? Math.min(l.speed, l.ratedSpeed ?? Infinity) : l.ratedSpeed ?? null) : null;
      return {port: p, short: models.shortName(p), description: ifc?.config.description ?? "", status, vlan: ctx.kind !== "switch" ? "routed" : sv?.["interface-mode"] === "TRUNK" ? "trunk" : String(sv?.["access-vlan"] ?? 1),
        speed, type, ...(l.reason ? {reason: l.reason} : {})};
    });
    const cell = r => r.speed ? String(r.speed) : r.status === "connected" ? "-" : r.type === "serial" ? "-" : "auto";
    return {json: rows, text: [table(["Port", "Name", "Status", "VLAN", "Speed", "Type"], rows.map(r => [r.short, r.description, r.status, r.vlan, cell(r), r.type])),
      ...rows.filter(r => r.reason).map(r => `${r.short} is notconnect: ${r.reason}`)].join("\n")};
  },

  "show.ip-route": ctx => {
    const rows = ctx.state().routes || [];
    const code = r => r.protocol === "connected" ? "C" : r.protocol === "ospf" ? "O" : r.protocol === "rip" ? "R" : "S";
    const legend = [rows.some(r => r.protocol === "ospf") && ", O = learned through OSPF", rows.some(r => r.protocol === "rip") && ", R = learned by RIP"].filter(Boolean).join("");
    const lines = [`Legend: C = connected network, S = static route${legend}`, ""];
    for (const r of rows) lines.push(r.protocol === "connected"
      ? `C  ${r.prefix} on ${r.interface} (directly connected)`
      : `${code(r)}  ${r.prefix} ${r.nextHop ? "via " + r.nextHop : "directly attached"}${r.protocol === "ospf" && r.metric !== undefined ? ` (cost ${r.metric})` : ""}${r.interface ? `, out ${r.interface}` : ", next hop not on any connected network"}${r.protocol === "rip" ? ` [metric ${r.metric}]` : ""}${r.distance !== undefined ? " [distance " + r.distance + "]" : ""}`);
    if (!rows.length) lines.push("(no routes)");
    return {json: rows, text: lines.join("\n")};
  },

  "show.ip-rip": ctx => {
    const rows = ctx.state().rip;
    if (!rows) return {json: [], text: "RIP is not running on this device"};
    return {json: rows, text: rows.length ? table(["Code", "Network", "Next hop", "Metric", "Interface"], rows.map(r => [r.type, r.network, r.type === "C" ? "-" : r.nextHop, r.metric, r.iface ?? "-"])) : "The RIP table is empty"};
  },

  "show.ipv6-route": ctx => {
    const rows = ctx.state().routes6;
    if (!rows) return {json: [], text: "IPv6 is not configured on this device (give an interface an address with ipv6 address)"};
    const legend = [rows.some(r => r.protocol === "ra") && ", A = learned from a router advertisement", rows.some(r => r.protocol === "ripng") && ", R = learned by RIPng"].filter(Boolean).join("");
    const lines = [`Legend: C = connected network, S = static route${legend}`, ""];
    for (const r of rows) lines.push(r.protocol === "connected"
      ? `C  ${r.prefix} on ${r.interface} (directly connected)`
      : `${r.protocol === "ripng" ? "R" : r.protocol === "ra" ? "A" : "S"}  ${r.prefix} via ${r.nextHop}${r.interface ? `, out ${r.interface}` : ", next hop not on any connected network"}${r.protocol === "ripng" ? ` [metric ${r.metric}]` : ""}`);
    return {json: rows, text: lines.join("\n")};
  },

  "show.ipv6-autoconfig": ctx => {
    const live = ctx.state().slaac || {addresses: [], routes: []};
    const listening = ctx.ports().filter(p => { const ifc = M.iface(ctx.model, p, false); return ifc && M.autoconfig6(ifc); });
    const rows = listening.map(p => ({interface: p, addresses: live.addresses.filter(a => a.iface === p).map(a => `${a.address}/${a.prefixLength}`),
      gateways: live.routes.filter(r => r.iface === p).map(r => r.via)}));
    return {json: rows, text: rows.length ? table(["Interface", "Built addresses", "Gateways"], rows.map(r => [r.interface, r.addresses.join(", ") || "none yet", r.gateways.join(", ") || "none yet"]))
      : "No interface listens for router advertisements (turn it on with ipv6 address autoconfig)"};
  },
  "show.ipv6-nd": ctx => {
    const rows = ctx.ports().map(p => [p, M.iface(ctx.model, p, false)]).filter(([, ifc]) => ifc && M.raOf(ifc))
      .map(([p, ifc]) => ({interface: p, ...M.raOf(ifc)}));
    return {json: rows, text: rows.length ? table(["Interface", "Prefix", "Interval", "Router lifetime", "Valid", "Preferred"], rows.map(r => [r.interface, r.prefix, r.interval ?? "default", r.routerLifetime ?? "default", r.validLifetime ?? "default", r.preferredLifetime ?? "default"]))
      : "No interface sends router advertisements (start with ipv6 nd prefix PREFIX)"};
  },
  "show.ipv6-neighbors": ctx => {
    const rows = ctx.state().neighbors6;
    if (!rows) return {json: [], text: "IPv6 is not configured on this device (give an interface an address with ipv6 address)"};
    return {json: rows, text: rows.length ? table(["Address", "MAC", "Interface"], rows.map(r => [r.address, r.mac, r.interface]))
      : "The IPv6 neighbor table is empty (it fills when this device sends or answers traffic: try ping)"};
  },

  "show.ipv6-ripng": ctx => {
    const rows = ctx.state().ripng;
    if (!rows) return {json: [], text: "RIPng is not running on this device"};
    return {json: rows, text: rows.length ? table(["Code", "Network", "Next hop", "Metric", "Interface"], rows.map(r => [r.type, r.network, r.type === "C" ? "-" : r.nextHop, r.metric, r.iface ?? "-"])) : "The RIPng table is empty"};
  },

  "show.ntp": ctx => {
    const r = ctx.state().ntp;
    if (!r) return {json: {}, text: "The NTP service is not running (service ntp STRATUM)"};
    return {json: r, text: `NTP server at stratum ${r.stratum}; ${r.requests.length} client ${r.requests.length === 1 ? "query" : "queries"} answered`};
  },

  "show.syslog": ctx => {
    const rows = ctx.state().syslog;
    if (!rows) return {json: [], text: "The syslog service is not running (service syslog)"};
    return {json: rows, text: rows.length ? rows.join("\n") : "No messages yet"};
  },

  "show.arp": ctx => {
    const rows = ctx.state().arp || [];
    return {json: rows, text: rows.length ? table(["Address", "MAC", "Interface"], rows.map(r => [r.ip, r.mac, r.interface]))
      : "ARP table is empty (it fills when this device sends or answers traffic: try ping)"};
  },

  "show.mac-table": ctx => {
    const rows = ctx.state().mac || [];
    return {json: rows, text: rows.length ? table(["VLAN", "MAC", "Port", "Age (s)"], rows.map(r => [r.vlan, r.mac, r.port, r.age === undefined ? "-" : +r.age.toFixed(1)])) + `\n${rows.length} entries`
      : "MAC table is empty (it fills as frames arrive: try a ping between two hosts)"};
  },

  "show.mac-aging": ctx => {
    const configured = M.fdb(ctx.model)["mac-aging-time"], seconds = configured ?? 300;
    return {json: {seconds, default: configured === undefined}, text: `MAC address aging time: ${seconds} seconds${configured === undefined ? " (default)" : ""}`};
  },

  "show.storm-control": ctx => {
    const rows = ctx.state().stormControl || [];
    return {json: rows, text: rows.length ? table(["Port", "Type", "Rate", "Burst (bytes)", "Passed", "Dropped"], rows.filter(r => r.broadcast).map(r => [r.port, "broadcast", r.broadcast.rate, r.broadcast.burst, r.broadcast.passed, r.broadcast.dropped])) : "Storm control is not on for any port (storm-control broadcast rate RATE burst BYTES, on a switch port)"};
  },

  "show.monitor": ctx => {
    const all = Object.entries(ctx.model.monitor || {});
    if (!all.length) return {json: {}, text: "No monitor sessions (monitor session 1 destination interface p3, monitor session 1 source interface p1 creates one)"};
    const rows = all.map(([n, s]) => [n, s.destination || "(none)", Object.entries(s.sources).map(([p, d]) => `${p}(${d})`).join(" ") || "(none)"]);
    return {json: publicConfig(ctx.model).monitor, text: table(["Session", "Destination", "Sources"], rows)};
  },
  "show.etherchannel": ctx => {
    const ch = ctx.state().lacp || [];
    if (!ch.length) return {json: [], text: "No port-channels on this switch (channel-group N mode active on two or more ports makes one)"};
    // flags: P = bundled (collecting and distributing), w = waiting to be bundled, D = down
    const flag = m => !m.up ? "D" : m.aggregated ? "P" : "w";
    const rows = ch.map(c => [c.name, "LACP", c.rate, c.members.map(m => `${m.port}(${flag(m)})`).join(" ")]);
    return {json: ch, text: "Flags: P bundled, w waiting, D down\n" + table(["Channel", "Protocol", "Rate", "Ports"], rows)};
  },

  "show.spanning-tree": ctx => {
    const d = ctx.state().stp;
    if (!d) return {json: null, text: "Spanning tree is off on this switch"};
    const g = M.stpGlobal(ctx.model);
    const timers = {helloTime: g["hello-time"] ?? 2, maxAge: g["max-age"] ?? 20, forwardDelay: g["forwarding-delay"] ?? 15, priority: g["bridge-priority"] ?? 32768};
    const rstp = d.mode === "rstp";
    const lines = [`Protocol ${rstp ? "rapid spanning tree (RSTP)" : "spanning tree (STP)"}`, `Bridge ${d.bridgeId}${d.isRoot ? "  (this switch is the root)" : ""}`, `Root   ${d.root}`];
    if (!d.isRoot) lines.push(`Path cost to root ${d.rootCost}, through port ${d.rootPort}`);
    lines.push(`Topology change: ${d.topologyChange ? "in progress" : "none"}${d.topologyChangeDetected ? " (detected by this switch)" : ""}`);
    lines.push(`Priority ${timers.priority}, hello ${timers.helloTime} s, max age ${timers.maxAge} s, forward delay ${timers.forwardDelay} s`);
    lines.push("", table(["Port", "Role", "State", "Cost", "Port ID", ...(rstp ? ["Edge"] : [])], Object.entries(d.ports).map(([p, x]) => [p, x.role, x.state, x.cost, `${x.id >> 8}.${x.no}`, ...(rstp ? [x.edge ? "yes" : "no"] : [])])));
    return {json: {...d, mode: d.mode ?? "stp", timers}, text: lines.join("\n")};
  },

  "show.spanning-tree-interface": (ctx, [name]) => {
    const d = ctx.state().stp;
    if (!d) return {json: null, text: "Spanning tree is off on this switch"};
    const x = d.ports[name];
    if (!x) return {json: null, text: `% ${name} is not a spanning-tree port on ${ctx.device} (it has ${Object.keys(d.ports).join(", ")})`};
    const text = [`Port ${name}: ${x.role}, ${x.state}`, `  Port ID ${x.id >> 8}.${x.no}, path cost ${x.cost}`,
      `  Designated root ${x.designatedRoot}, cost ${x.designatedCost}`, `  Designated bridge ${x.designatedBridge}, port ${x.designatedPort >> 8}.${x.designatedPort & 255}`].join("\n");
    return {json: {name, ...x}, text};
  },

  // One VLAN: its access ports, the trunks that carry it, and its SVI if the switch routes.
  "show.vlan-id": (ctx, [vid]) => {
    const access = [], trunks = [];
    for (const p of ctx.ports()) {
      if (/^vlan\d+$/.test(p)) continue;
      const ifc = M.iface(ctx.model, p, false), sv = ifc && M.switchedVlan(ifc, false);
      if (sv && sv["interface-mode"] === "TRUNK") { if (trunkMembers(sv).has(vid)) trunks.push({port: p, native: sv["native-vlan"] === vid}); }
      else if ((sv && sv["access-vlan"] || 1) === vid) access.push(p);
    }
    const svi = (ctx.state().interfaces || []).find(i => i.name === `vlan${vid}`);
    const defined = M.vlans(ctx.model)[vid], name = defined?.config?.name || (vid === 1 ? "default" : `VLAN${String(vid).padStart(4, "0")}`);
    const json = {vlan: vid, name, accessPorts: access, trunkPorts: trunks, ...(svi ? {svi: svi.name, address: svi.address ?? null, link: svi.status} : {})};
    if (!access.length && !trunks.length && !svi && defined) return {json, text: `VLAN ${vid} (${name}) is defined and has no ports on ${ctx.device}`};
    if (!access.length && !trunks.length && !svi) return {json, text: `VLAN ${vid} has no ports on ${ctx.device}`};
    const text = [`VLAN ${vid} (${name})`, `  Access ports: ${access.join(", ") || "none"}`,
      `  Trunk ports:  ${trunks.map(x => x.port + (x.native ? " (native)" : "")).join(", ") || "none"}`,
      ...(svi ? [`  SVI ${svi.name}: ${svi.address || "no address"}, ${svi.status}`] : [])].join("\n");
    return {json, text};
  },

  // Access lists: each rule numbered as `no rule N` counts them, and where the list is applied.
  "show.access-lists": (ctx, values) => {
    const acl = M.services(ctx.model).acl, only = values && values[0];
    if (only && !(acl && acl.lists[only])) return {json: {accessLists: []}, text: `No access list named ${only}`};
    const applied = {};
    for (const [ifn, ifc] of Object.entries(M.interfaces(ctx.model))) for (const d of ["in", "out"]) {
      const n = ifc["openpacketrouter:acl"]?.[d]; if (n) (applied[n] ||= []).push({interface: ifn, direction: d});
    }
    const lists = Object.entries(acl ? acl.lists : {}).filter(([n]) => !only || n === only).map(([name, rules]) => ({
      name, applied: applied[name] || [], rules: rules.map((r, i) => ({number: i + 1, ...r, text: /^\d+$/.test(name) ? numberedRuleText(name, r) : ruleText(r)})), implicitDeny: true}));
    const text = lists.length ? lists.map(l => [`Access list ${l.name}${l.applied.length ? ` (applied ${l.applied.map(a => `${a.direction} on ${a.interface}`).join(", ")})` : " (not applied)"}`,
      ...l.rules.map(r => `  ${r.number}  ${r.text}`), "  (implicit deny: anything else is dropped)"].join("\n")).join("\n\n") : "No access lists";
    return {json: {accessLists: lists}, text};
  },

  // NAT: the fixed mappings and every tracked flow (engine state), and a summary.
  "show.nat-translations": ctx => {
    const rows = (ctx.state().nat || {}).translations || [];
    const json = {translations: rows};
    if (!rows.length) return {json, text: "No translations"};
    const text = table(["Proto", "Inside global", "Inside local", "Outside local", "Outside global", "Expires in"],
      rows.map(r => [r.proto, r.insideGlobal, r.insideLocal, r.outsideLocal, r.outsideGlobal, r.static ? "never" : `${r.secondsLeft}s`]));
    return {json, text};
  },
  "show.nat-statistics": ctx => {
    const nat = M.services(ctx.model).nat, ifs = M.interfaces(ctx.model), st = ctx.state().nat || {};
    const side = s => Object.entries(ifs).filter(([, i]) => i["openpacketrouter:nat"] === s).map(([n]) => n);
    const json = {inside: side("inside"), outside: side("outside"), overload: nat?.overload ? (nat.overload === true ? "any" : nat.overload.acl ? {acl: nat.overload.acl, interface: nat.overload.interface} : nat.overload.src ?? "any") : null,
      static: (nat?.static || []).length, translations: (st.translations || []).filter(r => !r.static).length, hits: st.hits ?? 0, misses: st.misses ?? 0};
    const text = [`Inside interfaces:  ${json.inside.join(", ") || "none"}`, `Outside interfaces: ${json.outside.join(", ") || "none"}`,
      `Overload: ${json.overload?.acl ? "list " + json.overload.acl + " via " + json.overload.interface : json.overload ?? "off"}   Fixed mappings: ${json.static}`,
      `Flows being translated: ${json.translations}   Table hits: ${json.hits}   Misses: ${json.misses}`].join("\n");
    return {json, text};
  },

  "show.vlan-brief": ctx => {
    const by = new Map(), trunks = [];
    const svis = [];
    for (const p of ctx.ports()) {
      if (/^vlan\d+$/.test(p)) { svis.push(p); continue; }       // an SVI is a Layer 3 interface, not a switch port
      const ifc = M.iface(ctx.model, p, false), sv = ifc && M.switchedVlan(ifc, false);
      if (sv && sv["interface-mode"] === "TRUNK") { trunks.push({port: p, allowed: sv["trunk-vlans"], native: sv["native-vlan"] ?? null}); for (const v of trunkMembers(sv)) if (!by.has(v)) by.set(v, []); continue; }
      const v = sv && sv["access-vlan"] || 1; if (!by.has(v)) by.set(v, []); by.get(v).push(p);
    }
    for (const s of svis) { const v = +s.slice(4); if (!by.has(v)) by.set(v, []); }
    const names = M.vlans(ctx.model);
    for (const id of Object.keys(names)) if (!by.has(+id)) by.set(+id, []);   // a VLAN that exists (vlan N, named or not) is listed without ports
    const addr = {}; for (const s of svis) addr[+s.slice(4)] = (ctx.state().interfaces || []).find(i => i.name === s)?.address || null;
    const vl = [...by.keys()].sort((a, b) => a - b).map(v => ({vlan: v, name: names[v]?.config?.name || (v === 1 ? "default" : `VLAN${String(v).padStart(4, "0")}`), accessPorts: by.get(v), ...(addr[v] !== undefined ? {svi: `vlan${v}`, address: addr[v]} : {})}));
    const text = [table(svis.length ? ["VLAN", "Name", "Access ports", "SVI"] : ["VLAN", "Name", "Access ports"],
      vl.map(r => [r.vlan, r.name, r.accessPorts.join(", ") || "-", ...(svis.length ? [r.svi ? `${r.svi} ${r.address || "(no address)"}` : "-"] : [])])),
      ...(trunks.length ? ["", table(["Trunk", "Allowed VLANs", "Native"], trunks.map(t => [t.port, formatVlanList(t.allowed), t.native ?? "none"]))] : [])].join("\n");
    return {json: {vlans: vl, trunks}, text};
  },

  // One block per interface (or one interface): everything the device knows about it.
  "show.interfaces": (ctx, values) => {
    const names = values && values[0] ? [values[0]] : ctx.ports();
    const st = ctx.state().interfaces || [], relay = M.relayInterfaces(ctx.model);
    const rows = names.map(p => {
      const ifc = M.iface(ctx.model, p, false), live = st.find(x => x.name === p) || {};
      const sv = ifc && M.switchedVlan(ifc, false), sp = ctx.kind === "switch" ? M.stpPort(ctx.model, p, false) : null;
      const addrs = M.addressesOf(ifc || {}).map(a => `${a.ip}/${a.prefixLength}`);
      if (!addrs.length && live.address) addrs.push(live.address);
      const sub = /^(.+)\.(\d+)$/.exec(p), svi = /^vlan(\d+)$/.exec(p);
      const v6 = (ctx.state().addresses6 || []).find(x => x.interface === p), a6 = M.addressesOf6(ifc || {}).map(a => `${a.ip}/${a.prefixLength}`);
      for (const a of v6?.addresses || []) if (!a6.includes(a.address)) a6.push(a.address);   // addresses built from router advertisements are not in the configuration
      const row = {name: p, description: ifc?.config.description ?? null, admin: ifc && ifc.config.enabled === false ? "down" : "up",
        link: live.status ? (live.status === "up" ? "up" : "down") : "unknown", mac: live.mac ?? null,
        ...(live.frames ? {frames: live.frames} : {}), addresses: addrs, dhcpClient: !!(ifc && M.dhcpClientOf(ifc)), ...(a6.length || v6 ? {addresses6: a6, ...(v6 ? {linkLocal6: v6.linkLocal} : {})} : {})};
      if (sub && ctx.kind !== "switch") Object.assign(row, {parent: sub[1], vlan: +sub[2]});
      if (svi && ctx.kind === "switch") row.vlan = +svi[1];
      if (sv && sv["interface-mode"]) Object.assign(row, {vlanMode: sv["interface-mode"].toLowerCase(),
        ...(sv["interface-mode"] === "TRUNK" ? {trunkVlans: sv["trunk-vlans"], nativeVlan: sv["native-vlan"] ?? null} : {accessVlan: sv["access-vlan"] ?? 1})});
      if (sp) row.stp = {cost: sp.cost ?? null, portPriority: sp["port-priority"] ?? null, bpduGuard: !!sp["openpacketrouter:bpdu-guard"], rootGuard: !!sp["openpacketrouter:root-guard"]};
      const shaper = ifc && ifc["openpacketrouter:shaper"];
      if (shaper) row.shaper = {rate: shaper.rate, burst: shaper.burst, limit: shaper.limit};
      if (ifc?.["openpacketrouter:delay"] !== undefined) row.delay = ifc["openpacketrouter:delay"];
      if (ifc?.["openpacketrouter:loss"]) row.loss = {...ifc["openpacketrouter:loss"]};
      const helpers = relay[p]?.config["helper-address"];
      if (helpers && helpers.length) row.helperAddresses = helpers;
      const media = ifc?.["openpacketrouter:media"] ?? (live.serial || live.media === "serial" ? "serial" : undefined);   // a fixed model's serial port has no media setting: the engine's state says it is serial
      if (media) row.media = media;
      if (media === "serial") {
        const ser = live.serial || {};
        row.serial = {line: ser.line ?? "down", protocol: ser.protocol ?? "down", encapsulation: ifc?.["openpacketrouter:encapsulation"] ?? ser.encapsulation ?? "hdlc",
          clockRate: ifc?.["openpacketrouter:clock-rate"] ?? ser.clockRate ?? null, dce: ser.dce ?? false};
        row.link = row.serial.line;
      }
      if (!row.serial && !sub && !svi && !M.isLagName(p)) Object.assign(row, {
        speed: live.speed ?? ifc?.["openpacketrouter:ethernet"]?.speed ?? "auto",
        duplex: live.duplex ?? ifc?.["openpacketrouter:ethernet"]?.duplex ?? "auto",
        ...(live.operationalSpeed !== undefined ? {operationalSpeed: live.operationalSpeed, duplexMismatch: live.duplexMismatch} : {}),
      });
      if (live.reason) row.reason = live.reason;
      return row;
    });
    const text = rows.map(r => [
      `${r.name} is ${r.admin === "down" ? "administratively down" : r.link}${r.serial && r.admin !== "down" ? `, line protocol is ${r.serial.protocol}` : ""}${r.description ? `, ${r.description}` : ""}`,
      ...(r.serial ? [`  Serial line, point-to-point: no MAC address, no ARP`] : []),
      ...(r.speed !== undefined ? [`  Speed ${r.speed === "auto" ? "auto" : r.speed + " Mb/s"}, duplex ${r.duplex}${r.operationalSpeed ? ", link rate " + r.operationalSpeed + " Mb/s" : ""}`] : []),
      ...(r.duplexMismatch ? ["  Warning: duplex mismatch with the port at the other end of the cable"] : []),
      ...(r.mac ? [`  MAC address ${r.mac}`] : []),
      ...(r.frames ? [`  Frames on the cable: ${r.frames.sent} sent, ${r.frames.received} received`] : []),
      ...(r.parent ? [`  802.1Q subinterface of ${r.parent}, VLAN ${r.vlan}`] : r.vlan && !r.vlanMode ? [`  Layer 3 interface for VLAN ${r.vlan}`] : []),
      ...r.addresses.map(a => `  IPv4 address ${a}`),
      ...(r.addresses6 || []).map(a => `  IPv6 address ${a}`),
      ...(r.linkLocal6 ? [`  IPv6 link-local address ${r.linkLocal6}`] : []),
      ...(r.dhcpClient && !r.addresses.length ? ["  IPv4 address from DHCP (none yet)"] : []),
      ...(r.vlanMode === "trunk" ? [`  Trunk, allowed VLANs ${formatVlanList(r.trunkVlans)}, ${r.nativeVlan === null ? "no native VLAN (untagged frames are dropped)" : `native VLAN ${r.nativeVlan}`}`] : r.vlanMode ? [`  Access port in VLAN ${r.accessVlan}`] : []),
      ...(r.stp ? [`  Spanning tree cost ${r.stp.cost ?? "default"}, port priority ${r.stp.portPriority ?? "default"}${r.stp.bpduGuard ? ", BPDU guard" : ""}${r.stp.rootGuard ? ", root guard" : ""}`] : []),
      ...(r.delay !== undefined ? [`  Cable delay ${r.delay} ms`] : []),
      ...(r.loss ? [`  Loss pattern: to-bad ${r.loss.toBad}, to-good ${r.loss.toGood}, in-bad ${r.loss.inBad}, in-good ${r.loss.inGood}`] : []),
      ...(r.shaper ? [`  Shaper: rate ${r.shaper.rate}, burst ${r.shaper.burst}, queue limit ${r.shaper.limit}`] : []),
      ...(r.helperAddresses ? [`  DHCP relay to ${r.helperAddresses.join(", ")}`] : []),
      ...(r.media && r.media !== "serial" ? [`  Port media: ${r.media}`] : []),
      ...(r.serial ? [`  Encapsulation ${r.serial.encapsulation.toUpperCase()}, ${r.serial.clockRate === null ? "no clock rate set" : `clock rate ${r.serial.clockRate} bit/s`}${r.serial.dce ? " (this end is the DCE: it supplies the clock)" : ""}`] : []),
      ...(r.reason ? [`  Down because: ${r.reason}`] : []),
    ].join("\n")).join("\n\n");
    return {json: values && values[0] ? rows[0] : rows, text};
  },

  // One line per interface that has IPv6: its addresses and whether duplicate address detection let it be used.
  "show.ipv6-interface-brief": ctx => {
    const live = ctx.state().addresses6;
    if (!live) return {json: [], text: "IPv6 is not configured on this device (give an interface an address with ipv6 address)"};
    const st = ctx.state().interfaces || [];
    const rows = live.map(x => {
      const l = st.find(i => i.name === x.interface) || {}, ifc = M.iface(ctx.model, x.interface, false);
      return {interface: x.interface, admin: ifc && ifc.config.enabled === false ? "down" : "up", link: l.status === "up" ? "up" : "down", linkLocal: x.linkLocal, addresses: x.addresses};
    });
    const text = rows.map(r => [`${models.shortName(r.interface)} [${r.admin === "down" ? "administratively down" : r.link}]`, `  link-local ${r.linkLocal}`,
      ...(r.addresses.length ? r.addresses.map(a => `  ${a.address}${a.state === "preferred" ? "" : ` (${a.state})`}${a.slaac ? " (from a router advertisement)" : ""}`) : ["  no global address"])].join("\n")).join("\n");
    return {json: rows, text: text || "No interface has IPv6 yet"};
  },

  "show.ospf-neighbor": ctx => {
    const o = ctx.state().ospf; if (!o) return {json: null, text: "OSPF is not running on this router"};
    return {json: o.neighbors, text: o.neighbors.length ? table(["Neighbor ID", "State", "Role", "Address", "Interface"], o.neighbors.map(n => [n.routerId, n.state, n.role, n.address, n.iface])) : "No OSPF neighbors yet"};
  },
  "show.ospf-interface": ctx => {
    const o = ctx.state().ospf; if (!o) return {json: null, text: "OSPF is not running on this router"};
    return {json: o.interfaces, text: o.interfaces.length ? table(["Interface", "State", "Type", "Cost", "Priority", "DR", "BDR"], o.interfaces.map(i => [i.iface, i.state, i.type, i.cost, i.priority, i.dr, i.bdr])) : "OSPF is running on no interface yet"};
  },
  "show.ospf-route": ctx => {
    const o = ctx.state().ospf; if (!o) return {json: null, text: "OSPF is not running on this router"};
    return {json: o.routes, text: o.routes.length ? table(["Network", "Cost", "Via"], o.routes.map(r => [r.network, r.cost, r.via.map(v => `${v.gw} (${v.iface})`).join(", ")])) : "OSPF has computed no routes yet"};
  },
  "show.ospf-database": ctx => {
    const o = ctx.state().ospf; if (!o) return {json: null, text: "OSPF is not running on this router"};
    return {json: o.database, text: o.database.length ? table(["Type", "Link ID", "Advertised by", "Seq"], o.database.map(l => [l.type, l.id, l.adv, l.seq])) : "The link-state database is empty"};
  },

  "show.dhcp-binding": ctx => {
    const st = ctx.state(), rows = st.dhcpBindings || (st.leases || []).map(r => ({...r, pool: null, lease: null, remaining: null}));
    const left = r => r.remaining === null ? "infinite" : `${Math.round(r.remaining)} s`;
    return {json: rows, text: rows.length ? table(["Address", "Client MAC", "Pool", "Lease", "Time left"], rows.map(r => [r.ip, r.mac, r.pool ?? "-", r.lease ?? "-", r.lease === null ? "-" : left(r)])) : "No addresses handed out yet"};
  },
  "show.dhcp-pool": ctx => {
    const rows = ctx.state().dhcpPools || [];
    if (!rows.length) return {json: [], text: "This device serves no DHCP pools (ip dhcp pool NAME)"};
    const text = rows.map(p => [`Pool ${p.name}`,
      `  Network ${p.network}${p.interface ? ` (directly attached: ${p.interface})` : " (reached through a relay)"}, range ${p.range[0]} - ${p.range[1]}`,
      `  Default router ${p.router ?? "none"}, DNS server ${p.dns ?? "none"}, lease ${p.lease} s`,
      `  Addresses: ${p.size} in the range, ${p.leased} leased, ${p.size - p.leased} free`].join("\n")).join("\n\n");
    return {json: rows, text};
  },
  "show.hosts": ctx => {
    const st = ctx.state(), dns = M.services(ctx.model).dns, servers = st.nameServers || [];
    const names = dns && dns.enabled ? {...dns.hosts} : {};
    const json = {nameServers: servers, dnsService: !!(dns && dns.enabled), names};
    const text = [servers.length ? "Name servers: " + servers.map(s => `${s.address} (${s.source === "dhcp" ? "from DHCP" : "configured"})`).join(", ")
      : "Name servers: none (ip name-server A.B.C.D, or take one from DHCP)",
      ...(json.dnsService ? ["This device answers DNS queries for:", ...(Object.keys(names).length ? Object.entries(names).map(([n, a]) => `  ${n}  ${a}`) : ["  (no names yet: ip host NAME ADDRESS)"])] : [])].join("\n");
    return {json, text};
  },
  // The Windows-style IP settings of a PC or server (`ipconfig`, `ipconfig /all`): one block per interface.
  "show.ipconfig": (ctx, values, all) => {
    const st = ctx.state(), routes = st.routes || [], servers = st.nameServers || [], now = st.time ?? 0;
    const left = s => s === null || s === undefined ? "never" : `${Math.max(0, Math.round(s))} s`;
    const adapters = (st.interfaces || []).filter(i => !/\.\d+$/.test(i.name) || i.address).map(i => {
      const [ip, prefix] = i.address ? i.address.split("/") : [null, null], gw = routes.find(r => r.prefix === "0.0.0.0/0" && r.interface === i.name);
      const l = i.lease ?? null;
      return {name: i.name, status: i.status, mac: i.mac ?? null, source: i.dhcp ? "dhcp" : "static", address: ip, mask: prefix === null ? null : prefixMask(+prefix), gateway: gw ? gw.nextHop : null,
        ...(i.dhcp ? {dhcp: l ? {state: l.state, server: l.server ?? null, leaseSeconds: l.lease ?? null, obtained: l.bound ?? null, renewIn: l.t1 === undefined || l.t1 === null ? null : l.t1 - now, rebindIn: l.t2 === undefined || l.t2 === null ? null : l.t2 - now, expiresIn: l.remaining ?? null} : {state: "idle"}} : {})};
    });
    const json = {host: ctx.device, adapters, dnsServers: servers};
    const text = [`IP configuration for ${ctx.device}`, ...adapters.flatMap(a => {
      const d = a.dhcp, row = (k, v) => `  ${k.padEnd(18, ".")} ${v}`;
      return ["", `Adapter ${a.name}${a.status === "up" ? "" : ` (${a.status})`}`,
        ...(all ? [row("Address source ", a.source === "dhcp" ? "DHCP" : "static"), ...(a.mac ? [row("MAC address ", a.mac)] : [])] : []),
        row("IPv4 address ", a.address ?? (d ? `none yet (DHCP ${d.state})` : "none")), ...(a.mask ? [row("Subnet mask ", a.mask)] : []), row("Default gateway ", a.gateway ?? ""),
        ...(all && d && d.state !== "idle" && d.server ? [row("DHCP state ", d.state), row("DHCP server ", d.server), row("Lease time ", d.leaseSeconds === null ? "" : `${d.leaseSeconds} s`),
          row("Lease expires in ", left(d.expiresIn)), row("Renew in (T1) ", left(d.renewIn)), row("Rebind in (T2) ", left(d.rebindIn))] : all && d ? [row("DHCP state ", d.state)] : [])];
    }), ...(all ? ["", `DNS servers: ${servers.length ? servers.map(s => `${s.address} (${s.source === "dhcp" ? "from DHCP" : "configured"})`).join(", ") : "none"}`] : [])].join("\n");
    return {json, text};
  },
};
