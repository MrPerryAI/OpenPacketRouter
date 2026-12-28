import {l2secGlobalLines, l2secIfaceLines} from "./l2sec.js";
// Show handlers. Each returns {text, json}: `| json` prints json, so every show command has a JSON form by
// construction. ctx: {model, kind, ports, device, backend, state()}.

import {IPSEC_SHOWS} from "./ipsec.js";
import {tunnelText} from "./tunnel.js";
import {WAN_SHOWS, DIALER, isDialerName} from "./wan.js";
import {MONITORING_SHOWS, portCounters, counterLines} from "./monitoring.js";
import {IGMP_SHOWS} from "./igmp.js";
import {QOS_SHOWS} from "./qos.js";
import {WIRELESS_SHOWS} from "./wireless.js";
import * as M from "./model.js";
import {configLines, runningConfig, ruleText6} from "./render.js";
import {iosRuleText, isStandardList} from "./classic.js";
import {formatVlanList, ospfNetworkKey, prefixToMask as prefixMask} from "./types.js";
import {models, logbus, acl as aclMod, addr6} from "./engine-modules.js";

import {MANAGEMENT_SHOWS, publicConfig} from "./management.js";
import {AAA_SHOWS} from "./aaa.js";
import {INVENTORY_SHOWS} from "./inventory.js";
import {PORTSEC_SHOWS, withLearnedSticky} from "./portsec.js";
import {VLAN_SHOWS, portView, vlanStatus} from "./vlans.js";
import {CDP_SHOWS} from "./cdp.js";
import {VTP_SHOWS} from "./vtp.js";
import {FIREWALL_SHOWS} from "./firewall.js";
import {WEB_SHOWS} from "./webservices.js";
import {IOT_SHOWS} from "./iot.js";
import {guardMark, PVST_SHOWS, pvstInterfaceText} from "./pvst.js";
import {L2SEC_SHOWS} from "./l2sec.js";
import {POE_SHOWS} from "./poe.js";
import {DOT1X_SHOWS} from "./dot1x.js";
import {TELEPHONY_SHOWS} from "./telephony.js";

const cap = s => s[0].toUpperCase() + s.slice(1);
const macDots = m => m.replace(/:/g, "").replace(/(.{4})(?=.)/g, "$1.");
/** HSRP groups: the configuration of this device joined with the running state (shared by show standby and show standby brief). */
const hsrpRows = ctx => {
  const sv = M.services(ctx.model), live = ctx.state().hsrp || [];
  return (sv.hsrp || []).map(g => {
    const l = live.find(x => x.iface === g.iface && x.group === g.group), version = sv.hsrpVersion?.[g.iface] ?? 1;
    return {interface: g.iface, group: g.group, version, name: g.name ?? null, address: g.ip ?? null, configuredPriority: g.priority ?? 100, priority: l ? l.effectivePriority : (g.priority ?? 100),
      preempt: !!g.preempt, preemptDelay: g.preemptDelay ?? 0, hello: g.hello ?? 3, hold: g.hold ?? 10, state: l ? l.state : "init",
      virtualMac: l ? l.virtualMac : "", activeIp: l?.activeIp ?? null, standbyIp: l?.standbyIp ?? null,
      track: (g.track || []).map(t => ({iface: t.iface, decrement: t.decrement ?? 10, up: l ? (l.track.find(x => x.iface === t.iface)?.up ?? true) : true}))};
  });
};
/** A switch port's VLAN column: "trunk" when it trunks, else its access VLAN (an access port in a VLAN that is not active is "inactive" in the status column, the VLAN number stays). */
const portVlanCell = (ctx, p) => { const v = portView(ctx, p); return v.oper === "trunk" ? "trunk" : String(v.access); };
const portInactive = (ctx, p) => { const v = portView(ctx, p); return v.oper !== "trunk" && v.accessStatus !== "active"; };
const pad = (s, n) => String(s ?? "").padEnd(n);
const table = (head, rows) => {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => String(r[i] ?? "").length)) + 2);
  return [head.map((h, i) => pad(h, w[i])).join("").trimEnd(), ...rows.map(r => r.map((c, i) => pad(c, w[i])).join("").trimEnd())].join("\n");
};

const files = new WeakMap();
/** The files a PC or server wrote with `> NAME`, per network. */
export function pcFiles(backend, device) {
  if (backend.readPcFiles) return new Map(Object.entries(backend.readPcFiles(device)));
  const byDevice = files.get(backend) || files.set(backend, new Map()).get(backend);
  return byDevice.get(device) || byDevice.set(device, new Map()).get(device);
}

/** `show cdp|lldp entry NAME`: the detail listing of the neighbors with that name. */
function oneNeighbor(ctx, protocol, keep, name, show) {
  const s = ctx.state(), live = s[protocol], neighbors = (live?.neighbors || []).filter(keep);
  if (live && !neighbors.length) return {json: [], text: `% No ${protocol.toUpperCase()} neighbor called ${name}`};
  return show({...ctx, state: () => ({...s, ...(live ? {[protocol]: {...live, neighbors}} : {})})});
}

/** One row per interface: how it is administratively and on the wire, what it is called and its IPv4 addresses. */
const layer2 = ctx => models.isLayer2({kind: ctx.kind, model: M.services(ctx.model).hardware?.model});
const OWN_ROUTES = "This switch works at layer 2 only and routes nothing for other devices. These routes are for traffic it sends itself.";

/** VLAN 1 is on every switch: until it gets an address or `no shutdown`, it is shut down, whether or not `interface vlan 1` was typed. */
const untouchedVlan1 = (ctx, name) => ctx.kind === "switch" && name === "vlan1" && !ctx.ports().includes(name);
/** The interfaces the lists show: the device's own, and a switch's VLAN 1 before anyone configures it. */
const listedPorts = ctx => untouchedVlan1(ctx, "vlan1") ? [...ctx.ports(), "vlan1"] : ctx.ports();
function interfaceStates(ctx) {
  const live = ctx.state().interfaces || [];
  return listedPorts(ctx).map(p => {
    const ifc = M.iface(ctx.model, p, false), l = live.find(x => x.name === p) || {}, shut = untouchedVlan1(ctx, p) || ifc?.config.enabled === false;
    const up = !shut && l.status === "up" ? "up" : "down";
    const addresses = M.addressesOf(ifc || {}).map(a => `${a.ip}/${a.prefixLength}`);
    if (!addresses.length && l.address) addresses.push(l.address);
    const secondary = addresses.length ? M.secondariesOf(ifc).map(a => `${a.ip}/${a.prefixLength}`) : [];
    return {interface: p, status: shut ? "administratively down" : l.tunnel ? "up" : up, protocol: up, description: ifc?.config.description ?? "", addresses, ...(secondary.length ? {secondary} : {})};
  });
}

const ipv6Of = (st, name) => {
  const a = (st.addresses6 || []).find(x => x.interface === name);
  if (!a) return null;
  const gw = (st.routes6 || []).find(r => r.prefix === "::/0" && r.interface === name);
  return {linkLocal: a.linkLocal, addresses: a.addresses.map(x => x.address), gateway: gw ? gw.nextHop : null};
};
// As Windows lists two gateways: the IPv6 one first, the IPv4 one under it.
function gatewayRows(row, a) {
  const [first = "", ...rest] = [a.ipv6?.gateway, a.gateway].filter(Boolean);
  return [row("Default gateway ", first), ...rest.map(g => `${" ".repeat(21)}${g}`)];
}

/** Where an access list is applied as a filter, and what else chooses traffic with it. */
function listUse(l) {
  const use = [...(l.applied.length ? [`applied ${l.applied.map(a => `${a.direction} on ${a.interface}`).join(", ")}`] : []), ...(l.usedBy ? [`used by ${l.usedBy.join(" and ")}`] : [])];
  return ` (${use.join("; ") || "not applied"})`;
}

/** A loopback elects nobody: unless it was set to point-to-point, its state and type say what it is. */
// A running process without a router ID is waiting for one, whatever addresses shut interfaces hold.
const ospf6Help = ctx => !ctx.state().ospf6 && (M.services(ctx.model).ospf6?.routerId || (ctx.state().interfaces || []).some(i => i.address && !i.address.includes(":")))
  ? "Enable OSPFv3 on an interface." : "OSPFv3 needs a router ID. Set router-id under ipv6 router ospf or give an interface that is up an IPv4 address.";
const asLoopback = i => /^Loopback/.test(i.iface) && i.type !== "point-to-point" ? {...i, state: "Loopback", ...(i.type ? {type: "loopback"} : {}), dr: "-", bdr: "-"} : i;

export const SHOWS = {
  ...IPSEC_SHOWS,
  "show.dhcp6": ctx => {
    const rows = ctx.state().dhcp6 || [];
    const phases = {waiting: "Waiting for a router advertisement", solicit: "Looking for a server", request: "Requesting an address",
      information: "Requesting DNS settings", informed: "DNS settings received", bound: "Address leased", renew: "Renewing",
      rebind: "Looking for a server to renew the lease"};
    return {json: rows, text: rows.length ? table(["Interface", "DHCPv6", "Address", "DNS server"],
      rows.map(r => [r.interface, phases[r.state] ?? (r.mode === "relay" ? `Relay to ${r.destination}` : r.mode === "pool" ? (r.waiting ? `Waiting for pool ${r.pool}` : `Server, pool ${r.pool}`) : r.mode === "address" ? "Address server" : "Information server"), r.address ?? r.leases?.join(", "), r.dns]))
      : "DHCPv6 is off"};
  },
  "show.dhcp6-pool": ctx => {
    const pools = M.services(ctx.model).dhcp6Pools || {}, rows = ctx.state().dhcp6 || [], bound = ctx.state().dhcp6Bindings || [];
    const json = Object.entries(pools).map(([name, pool]) => {
      const ports = rows.filter(r => r.pool === name).map(r => r.interface);
      return {name, ...pool, interfaces: ports, leases: bound.filter(b => ports.includes(b.interface)).length};
    });
    return {json, text: json.map(p => [`DHCPv6 pool ${p.name}`, ...(p.prefix ? [`  Address prefix: ${p.prefix}`, `  Addresses leased: ${p.leases}`] : ["  Gives settings only, no addresses"]),
      ...(p.dns ? [`  DNS server: ${p.dns}`] : []), ...(p.domain ? [`  Domain name: ${p.domain}`] : []), `  Used on: ${p.interfaces.join(", ") || "no interface yet"}`].join("\n")).join("\n") || "No DHCPv6 pools"};
  },
  "show.dhcp6-binding": ctx => {
    const rows = ctx.state().dhcp6Bindings || [];
    return {json: rows, text: rows.length ? table(["Address", "Client MAC", "Interface", "Seconds left"], rows.map(r => [r.address, r.client, r.interface, r.seconds])) : "No addresses are leased"};
  },
  "show.dhcp6-interface": (ctx, values) => {
    const rows = (ctx.state().dhcp6 || []).filter(r => r.mode !== "client" && (!values?.[0] || r.interface === values[0]));
    const says = r => r.mode === "relay" ? `relays to ${r.destination}` : r.mode === "pool" ? `serves pool ${r.pool}${r.waiting ? ", which does not exist yet" : ""}` : r.mode === "address" ? "hands out addresses" : "hands out settings only";
    return {json: rows, text: rows.map(r => `${r.interface} ${says(r)}`).join("\n") || "No interface uses DHCPv6"};
  },
  "show.acl6": ctx => {
    const counters = ctx.state().acl6Counters || {};
    const rows = Object.entries(M.services(ctx.model).acl6?.lists || {}).map(([name, rules]) => {
      const sequences = aclMod.effectiveSeqs(rules);
      return {name, rules: rules.map((rule, i) => ({...rule, seq: sequences[i], matches: counters[name]?.[i]?.matches ?? 0}))};
    });
    return {json: rows, text: rows.map(({name, rules}) => [name, ...rules.map(r => `  ${r.seq} ${ruleText6(r)} (${r.matches} matches)`)].join("\n")).join("\n") || "No IPv6 access lists"};
  },
  /** Logging settings and counters, then the buffer (oldest first). The settings come from the device's configuration, the messages from the running network. */
  "show.logging": ctx => {
    const bus = ctx.backend.logbus, m = ctx.model["openpacketrouter:management"] || {}, cfg = logbus.loggingOf(m);
    const name = n => logbus.levelName(n), counts = bus?.counters(ctx.device) || {all: 0, console: 0, buffered: 0, trap: 0};
    const lines = bus ? bus.history(ctx.device).map(x => x.line) : [], flags = bus ? bus.debugFlags(ctx.device) : [];
    const json = {console: cfg.console === null ? null : {level: name(cfg.console), messages: counts.console},
      buffered: cfg.buffered ? {bytes: cfg.buffered.size, level: name(cfg.buffered.level), messages: counts.buffered} : null,
      hosts: cfg.hosts.map(address => ({address, level: name(cfg.trap)})), trapLevel: name(cfg.trap), messagesSent: counts.trap, timestamps: cfg.timestamps, messagesTotal: counts.all, debugging: flags, buffer: lines};
    const text = [`Event messages: ${counts.all} so far`,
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
  ...Object.fromEntries(Object.entries(MONITORING_SHOWS).map(([name, show]) => [name, ctx => show({...ctx, table})])),
  ...AAA_SHOWS,
  ...Object.fromEntries(Object.entries(IGMP_SHOWS).map(([name, show]) => [name, ctx => show({...ctx, table})])),
  ...Object.fromEntries(Object.entries(QOS_SHOWS).map(([name, show]) => [name, (ctx, values) => show({...ctx, table}, values)])),
  ...INVENTORY_SHOWS,
  ...PORTSEC_SHOWS,
  ...VLAN_SHOWS,
  ...VTP_SHOWS,
  ...WIRELESS_SHOWS,
  ...WAN_SHOWS,
  ...CDP_SHOWS,
  ...FIREWALL_SHOWS,
  ...WEB_SHOWS, ...IOT_SHOWS,
  ...PVST_SHOWS,
  ...L2SEC_SHOWS,
  ...POE_SHOWS, ...DOT1X_SHOWS,
  ...TELEPHONY_SHOWS,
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
      "Interface costs: " + (json.referenceBandwidth === null ? "100 Mb/s reference (default)" : json.referenceBandwidth === 0 ? "fixed at 10" : json.referenceBandwidth + " Mb/s reference"),
      "Default advertisement: " + (json.defaultOriginate ?? "off"),
    ].join("\n")};
  },
  "show.protocols": ctx => {
    const ospf = M.ospf(ctx.model), rip = M.services(ctx.model).rip;
    const json = {
      ...(ospf ? {ospf: {distance: 110, networks: ospf["openpacketrouter:networks"].map(n =>
        typeof n === "string" ? ospfNetworkKey(n) : {...n, network: ospfNetworkKey(n.network)}),
        passive: Object.entries(ospf.areas.area["0"].interfaces.interface).filter(([, i]) => i.config.passive).map(([name]) => name)}} : {}),
      ...(rip ? {rip: {...rip, distance: 120, version: rip.version ?? 2, autoSummary: rip.version === 1}} : {}),
    };
    const text = Object.entries(json).map(([name, p]) => [
      name.toUpperCase() + (name === "rip" ? " version " + p.version : "") + ", distance " + p.distance,
      "  Networks: " + (p.networks.map(n => typeof n === "string" ? n : n.network + " (area " + n.area + ")").join(", ") || "none"),
      "  Passive interfaces: " + (p.passive?.join(", ") || "none"),
      ...(name === "rip" ? ["  Automatic classful summaries: " + (p.autoSummary ? "on" : "off")] : []),
    ].map(line => line.trimEnd()).join("\n")).join("\n");
    const e = M.services(ctx.model).eigrp;
    if (!e?.networks?.length || !e.asn) return {json, text: text || "No IPv4 routing processes configured"};
    const eigrp = {asn: e.asn, distance: 90, externalDistance: 170, networks: e.networks.map(n => typeof n === "string" ? n : [n.network, n.wildcard].filter(Boolean).join(" ")),
      passive: e.passive || [], ...(e.passiveDefault ? {passiveDefault: true, noPassive: e.noPassive || []} : {}), maximumPaths: e.maximumPaths ?? 4, variance: e.variance ?? 1};
    const passive = e.passiveDefault ? "all" + (eigrp.noPassive.length ? " except " + eigrp.noPassive.join(", ") : "") : eigrp.passive.join(", ") || "none";
    const lines = [`EIGRP AS ${e.asn}, distance 90 (redistributed routes 170)`, "  Networks: " + eigrp.networks.join(", "), "  Passive interfaces: " + passive,
      "  Maximum paths: " + eigrp.maximumPaths, "  Variance: " + eigrp.variance];
    return {json: {...json, eigrp}, text: [...(text ? [text] : []), ...lines].join("\n")};
  },

  "show.running-config": ctx => { const model = withLearnedSticky(ctx.model, ctx.state().portSecurity); return {text: runningConfig(model, {kind: ctx.kind, ports: ctx.ports()}), json: publicConfig(model)}; },
  // The same lines `show running-config` prints for the interface, cut out of it, so the two can never differ.
  "show.running-config-interface": (ctx, [name]) => {
    const lines = configLines(withLearnedSticky(ctx.model, ctx.state().portSecurity), {kind: ctx.kind, ports: ctx.ports()}), head = `interface ${name.replace(/^Po(?=\d+$)/, "Port-channel")}`;
    const at = lines.indexOf(head);   // a multiline banner stays a single entry
    const block = at >= 0 ? lines.slice(at, lines.indexOf("!", at)) : untouchedVlan1(ctx, name) ? [head, " shutdown"] : null;
    if (!block) return {json: null, text: `% ${ctx.device} has no interface ${name}`};
    return {json: {interface: name, lines: block.slice(1).map(l => l.trim())}, text: [...block, "end"].join("\n")};
  },
  "show.running-config-openconfig": ctx => ({text: JSON.stringify(M.toOpenConfig(publicConfig(ctx.model)), null, 2), json: M.toOpenConfig(publicConfig(ctx.model))}),

  "show.dhcp-snooping": ctx => {
    const s = ctx.state().dhcpSnooping, g = ctx.state().l2guard;
    if (!s) {
      const kept = [...l2secGlobalLines(ctx.model), ...Object.entries(M.interfaces(ctx.model)).flatMap(([p, i]) => [
        ...(i["openpacketrouter:dhcp-snooping-trust"] ? [`${p}: ip dhcp snooping trust`] : []), ...l2secIfaceLines(i).map(line => `${p}:${line}`)])];
      return {json: {enabled: false}, text: ["DHCP snooping is off (ip dhcp snooping).", ...(kept.length ? ["These settings are kept and take effect when it is turned on:", ...kept.map(l => "  " + l)] : [])].join("\n")};
    }
    const o = g?.option82 ?? {insertion: false, allowUntrusted: false, inserted: 0, dropped: 0, removed: 0}, option82 = {...o, modelled: true};
    const vlans = g?.vlans ?? null, bindings = g?.bindings.length ?? 0, rate = g?.rateLimit ?? {};
    const interfaces = ctx.ports().filter(p => !/^vlan\d+$/.test(p)).map(p => ({port: p, trusted: s.trusted.includes(p), rateLimit: rate[p] ?? null, dropped: s.dropped[p] ?? 0}));
    return {json: {enabled: true, trusted: s.trusted, dropped: s.dropped, vlans, option82, interfaces, bindings},
      text: ["DHCP snooping is on.", `Snooped VLANs: ${vlans ? formatVlanList(vlans) : "all"}`,
        `Insertion of option 82 is ${o.insertion ? "enabled" : "disabled"} (it names the VLAN and port, and the switch's MAC address)`,
        `Option 82 on untrusted port is ${o.allowUntrusted ? "allowed" : "not allowed (client messages that already carry it are dropped)"}`,
        ...(o.insertion || o.dropped || o.inserted ? [`Option 82 added ${o.inserted}, removed from replies ${o.removed}, client messages dropped for carrying it ${o.dropped}`] : []), "",
        ...(interfaces.length ? [table(["Interface", "Trusted", "Rate limit (pps)", "Server messages dropped"], interfaces.map(i => [models.shortName(i.port), i.trusted ? "yes" : "no", i.rateLimit ?? "unlimited", i.dropped])), ""] : []),
        "Trusted ports: " + (s.trusted.join(", ") || "none"), "Server messages dropped on untrusted ports: " + (Object.entries(s.dropped).map(([p, c]) => `${p} ${c}`).join(", ") || "none"),
        `Number of bindings: ${bindings}`].join("\n")};
  },
  "show.vrrp": ctx => {
    const cfg = M.services(ctx.model).vrrp || [], live = ctx.state().vrrp || [];
    const rows = cfg.map(g => {
      const l = live.find(x => x.iface === g.iface && x.vrid === g.vrid);
      return {interface: g.iface, group: g.vrid, address: g.ip ?? null, priority: g.priority ?? 100, interval: g.interval ?? 1, preempt: g.preempt !== false,
        virtualMac: !!g.virtualMac, state: l ? l.state : "not running", master: l?.masterIp ?? null};
    });
    return {json: rows, text: rows.length ? table(["Interface", "Group", "State", "Master", "Virtual address", "Priority", "Interval", "Preempt"],
      rows.map(r => [r.interface, r.group, r.state, r.master ?? "-", r.address ?? "(none yet)", r.priority, `${r.interval} s`, r.preempt ? "yes" : "no"])) : "No VRRP groups (use \"vrrp GROUP ip ADDRESS\" on an interface)"};
  },
  "show.vrrp-brief": ctx => {
    const {json, text} = SHOWS["show.vrrp"](ctx);
    return {json, text: json.length ? table(["Interface", "Grp", "Pri", "Preempt", "State", "Master", "Virtual IP"],
      json.map(r => [r.interface, r.group, r.priority, r.preempt ? "yes" : "no", r.state, r.master ?? "-", r.address ?? "-"])) : text};
  },
  "show.standby": ctx => {
    const rows = hsrpRows(ctx);
    const who = (ip, local) => local ? "local" : ip ?? "unknown";
    return {json: rows, text: rows.length ? rows.map(r => [
      `${r.interface} - Group ${r.group} (version ${r.version})${r.name ? ` "${r.name}"` : ""}`,
      `  State is ${cap(r.state)}`,
      `  Virtual IP address is ${r.address ?? "not set"}`,
      `  ${r.state === "active" ? "Active" : "Expected"} virtual MAC address is ${macDots(r.virtualMac)}`,
      `  Hello time ${r.hello} s, hold time ${r.hold} s`,
      `  Preemption ${r.preempt ? `enabled, delay min ${r.preemptDelay} s` : "disabled"}`,
      `  Active router is ${who(r.activeIp, r.state === "active")}`,
      `  Standby router is ${who(r.standbyIp, r.state === "standby")}`,
      `  Priority ${r.priority}${r.priority !== r.configuredPriority ? ` (configured ${r.configuredPriority})` : ""}`,
      ...r.track.map(t => `    Track interface ${t.iface} is ${t.up ? "up" : "down"}, priority decrement ${t.decrement}`)].join("\n")).join("\n\n") : "No HSRP groups (use \"standby GROUP ip ADDRESS\" on an interface)"};
  },
  "show.standby-brief": ctx => {
    const rows = hsrpRows(ctx);
    return {json: rows, text: rows.length ? table(["Interface", "Grp", "Pri", "P", "State", "Active", "Standby", "Virtual IP"],
      rows.map(r => [r.interface, r.group, r.priority, r.preempt ? "P" : "", cap(r.state), r.state === "active" ? "local" : r.activeIp ?? "unknown", r.state === "standby" ? "local" : r.standbyIp ?? "unknown", r.address ?? "-"])) : "No HSRP groups (use \"standby GROUP ip ADDRESS\" on an interface)"};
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
  "show.lldp-detail": ctx => {
    if (!M.services(ctx.model).lldp) return {json: [], text: "LLDP is not running. Use lldp run in configuration mode."};
    const rows = ctx.state().lldp?.neighbors || [];
    return {json: rows, text: rows.map(r => `${r.iface}: ${r.sysName}, port ${r.portDescr} (${r.portId}), chassis ${r.chassisId}, ${r.caps.join(", ")}, TTL ${r.ttl} s\n${r.sysDescr}`).join("\n") || "No neighbors heard"};
  },
  "show.lldp-neighbors": ctx => {
    if (!M.services(ctx.model).lldp) return {json: [], text: "LLDP is not running (use \"lldp run\" in configuration mode)"};
    const rows = ctx.state().lldp?.neighbors || [];
    return {json: rows, text: rows.length ? table(["Interface", "Neighbor", "Neighbor port", "Port ID", "Capabilities", "TTL"],
      rows.map(r => [r.iface, r.sysName, r.portDescr, r.portId, (r.caps || []).join(","), r.ttl])) : "No neighbors heard"};
  },

  "show.interface-brief": ctx => {
    const st = ctx.state().interfaces || [];
    const rows = listedPorts(ctx).map(p => {
      const off = untouchedVlan1(ctx, p), ifc = M.iface(ctx.model, p, false), live = st.find(x => x.name === p) || (off ? {status: "down"} : {});
      const cfg = ifc ? M.addressesOf(ifc)[0] : null;
      const method = ifc?.["openpacketrouter:negotiated"] ? "PPP" : ifc && M.dhcpClientOf(ifc) ? "dhcp" : cfg ? "manual" : "none";
      const address = live.address || (cfg ? `${cfg.ip}/${cfg.prefixLength}` : null);
      const admin = off || ifc && ifc.config.enabled === false ? "down" : "up";
      const row = {name: p, address, method, admin, link: live.status ? (live.status === "up" ? "up" : "down") : "unknown"};
      // a serial port has a line protocol of its own (cable.js, teaching model); a link that is down from its cable says why
      if (live.serial) { row.line = live.serial.line; row.protocol = live.serial.protocol; row.link = live.serial.line; }
      if (live.tunnel) { row.line = "up"; row.protocol = live.tunnel.protocol; row.link = "up"; }
      if (live.reason) row.reason = live.reason;
      return row;
    });
    const serial = rows.some(r => r.protocol !== undefined), why = rows.filter(r => r.reason);
    const cols = ["Interface", "Address", "Method", "Admin", "Link", ...(serial ? ["Protocol"] : [])];
    return {json: rows, text: [table(cols, rows.map(r => [models.shortName(r.name), r.address || "-", r.method, r.admin, r.link, ...(serial ? [r.protocol ?? r.link] : [])])), ...why.map(r => `${r.name} is down: ${r.reason}`)].join("\n")};
  },

  // One line per physical port, the way a student reads a switch: is a cable plugged in and working, which VLAN, how fast, what kind of port.
  // status: connected (carrier), notconnect (no cable, or a cable that cannot work: the reason follows the table), disabled (shutdown), err-disabled (a switch feature such as port security took it down).
  "show.interfaces-description": ctx => {
    const rows = interfaceStates(ctx);
    return {json: rows, text: table(["Interface", "Status", "Protocol", "Description"], rows.map(r => [models.shortName(r.interface), r.status, r.protocol, r.description]))};
  },
  "show.protocols-state": ctx => {
    const rows = interfaceStates(ctx), routing = ctx.kind === "router" || M.services(ctx.model).ipRouting === true && !layer2(ctx);
    return {json: rows, text: [`Internet Protocol routing is ${routing ? "enabled" : "disabled"}`, ...rows.flatMap(r => [
      `${r.interface} is ${r.status}, line protocol is ${r.protocol}`, ...r.addresses.map(a => `  Internet address is ${a}`), ...(r.secondary || []).map(a => `  Secondary address ${a}`)])].join("\n")};
  },
  "show.privilege": ctx => { const level = ctx.session.mode === "user" ? 1 : 15; return {json: {level}, text: `Current privilege level is ${level}`}; },
  "show.transceiver": ctx => {
    const rows = [];
    for (const link of ctx.backend.spec().links || []) {
      for (const end of [0, 1]) {
        const module = link[3]?.transceivers?.[end], prefix = ctx.device + ":";
        if (module && link[end].startsWith(prefix)) rows.push({port: link[end].slice(prefix.length), type: "1000BASE-" + module.toUpperCase()});
      }
    }
    const order = ctx.ports();
    rows.sort((a, b) => order.indexOf(a.port) - order.indexOf(b.port));
    return {json: rows, text: rows.length ? table(["Port", "Transceiver"], rows.map(r => [models.shortName(r.port), r.type])) : "No optical modules fitted"};
  },
  "show.interfaces-status": ctx => {
    const st = ctx.state(), live = st.interfaces || [], errdisabled = st.errdisabled || [];
    const names = ctx.ports().filter(p => !/^vlan\d+$/.test(p) && !(ctx.kind !== "switch" && /\.\d+$/.test(p)));
    const rows = names.map(p => {
      const ifc = M.iface(ctx.model, p, false), l = live.find(x => x.name === p) || {}, sv = ifc && M.switchedVlan(ifc, false);
      const status = errdisabled.some(x => x.port === p) ? "err-disabled" : ifc && ifc.config.enabled === false ? "disabled" : l.status === "up" ? (ctx.kind === "switch" && portInactive(ctx, p) ? "inactive" : "connected") : "notconnect";
      const type = ifc?.["openpacketrouter:media"] ?? l.media ?? "copper";
      const speed = status !== "connected" ? null : type === "serial" ? l.serial?.clockRate ?? ifc?.["openpacketrouter:clock-rate"] ?? null
        : l.cable?.speed ?? l.operationalSpeed ?? (Number.isFinite(l.speed) ? Math.min(l.speed, l.ratedSpeed ?? Infinity) : l.ratedSpeed ?? null);
      const ethernet = ifc?.["openpacketrouter:ethernet"];
      const duplex = ethernet?.duplex ?? "auto";
      return {port: p, short: models.shortName(p), description: ifc?.config.description ?? "", status, vlan: ctx.kind !== "switch" ? "routed" : portVlanCell(ctx, p),
        autoSpeed: type !== "serial" && !Number.isFinite(ethernet?.speed),
        duplex: type === "serial" ? "-" : duplex === "auto" && status === "connected" ? "a-" + (l.operationalDuplex ?? "full") : duplex,
        speed, type, ...(l.reason ? {reason: l.reason} : {})};
    });
    const cell = r => r.speed ? (r.autoSpeed ? "a-" : "") + String(r.speed) : r.status === "connected" ? "-" : r.type === "serial" ? "-" : "auto";
    return {json: rows, text: [table(["Port", "Name", "Status", "VLAN", "Duplex", "Speed", "Type"], rows.map(r => [r.short, r.description, r.status, r.vlan, r.duplex, cell(r), r.type])),
      ...rows.filter(r => r.reason).map(r => `${r.short} is notconnect: ${r.reason}`)].join("\n")};
  },

  "show.ip-route": (ctx, values, only) => {
    const rows = (ctx.state().routes || []).filter(r => !only || r.protocol === only);
    const code = r => r.protocol === "connected" ? "C" : r.protocol === "ospf" ? "O" : r.protocol === "rip" ? "R" : r.protocol === "bgp" ? "B" : r.protocol === "eigrp" ? (r.external ? "D EX" : "D") : "S";
    const legend = [rows.some(r => r.protocol === "ospf") && ", O = learned through OSPF", rows.some(r => r.protocol === "rip") && ", R = learned by RIP", rows.some(r => r.protocol === "bgp") && ", B = learned through BGP", rows.some(r => r.protocol === "eigrp") && ", D = learned through EIGRP (D EX: redistributed into EIGRP elsewhere)"].filter(Boolean).join("");
    const lines = [`Legend: C = connected network, S = static route${legend}`, ""];
    for (const r of rows) lines.push(r.protocol === "connected"
      ? `C  ${r.prefix} on ${r.interface} (directly connected)`
      : `${code(r)}  ${r.prefix} ${r.nextHop ? "via " + r.nextHop : "directly attached"}${r.protocol === "ospf" && r.metric !== undefined ? ` (cost ${r.metric})` : ""}${r.interface ? `, out ${r.interface}` : ", next hop not on any connected network"}${r.protocol === "rip" || r.protocol === "eigrp" ? ` [metric ${r.metric}]` : ""}${r.distance !== undefined ? " [distance " + r.distance + "]" : ""}`);
    if (!rows.length) lines.push("(no routes)");
    if (layer2(ctx)) lines.unshift(OWN_ROUTES);
    return {json: rows, text: lines.join("\n")};
  },

  "show.ip-rip": ctx => {
    const rows = ctx.state().rip;
    if (!rows) return {json: [], text: "RIP is not running on this device"};
    return {json: rows, text: rows.length ? table(["Code", "Network", "Next hop", "Metric", "Interface"], rows.map(r => [r.type, r.network, r.type === "C" ? "-" : r.nextHop, r.metric, r.iface ?? "-"])) : "The RIP table is empty"};
  },

  "show.ssh": ctx => {
    const rows = ctx.session.connections(ctx.device).filter(r => r.localPort === 22);
    return {json: rows, text: rows.length ? ["SSH sessions to this device", ...rows.map(r => `  from ${r.remoteAddress} to ${r.localAddress}`)].join("\n") : "No SSH sessions to this device"};
  },
  "show.ipv6-route": ctx => {
    const rows = ctx.state().routes6;
    if (!rows) return {json: [], text: "IPv6 is not configured on this device (give an interface an address with ipv6 address)"};
    const legend = [rows.some(r => r.protocol === "ra") && ", A = learned from a router advertisement", rows.some(r => r.protocol === "ripng") && ", R = learned by RIPng", rows.some(r => r.protocol === "ospf6") && ", O = learned by OSPFv3"].filter(Boolean).join("");
    const lines = [`Legend: C = connected network, S = static route${legend}`, ""];
    for (const r of rows) lines.push(r.protocol === "connected"
      ? `C  ${r.prefix} on ${r.interface} (directly connected)`
      : `${r.protocol === "ripng" ? "R" : r.protocol === "ospf6" ? "O" : r.protocol === "ra" ? "A" : "S"}  ${r.prefix}${r.nextHop ? ` via ${r.nextHop}${r.interface ? `, out ${r.interface}` : ", next hop not on any connected network"}` : ` out ${r.interface}`}${r.distance > 1 ? ` [distance ${r.distance}]` : ""}${r.active === false ? " (inactive)" : ""}${r.protocol === "ripng" || r.protocol === "ospf6" ? ` [metric ${r.metric}]` : ""}`);
    if (layer2(ctx)) lines.unshift(OWN_ROUTES);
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
    const rows = ctx.ports().flatMap(p => { const r = M.advertisement(ctx.model, p); return r ? [{interface: p, ...r}] : []; });
    return {json: rows, text: rows.length ? table(["Interface", "Prefix", "Interval", "Router lifetime", "Valid", "Preferred"], rows.flatMap(r => [r.prefix, ...(r.extraPrefix ? [r.extraPrefix] : [])].map(prefix => [r.interface, prefix ?? "none", r.interval, r.routerLifetime, ...(prefix ? [r.validLifetime, r.preferredLifetime] : ["-", "-"])])))
      : "No interface sends router advertisements (start with ipv6 unicast-routing)"};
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
    if (!r) return {json: {}, text: "The NTP service is not running (ntp master STRATUM)"};
    return {json: r, text: `NTP server at stratum ${r.stratum}; ${r.requests.length} client ${r.requests.length === 1 ? "query" : "queries"} answered`};
  },

  "show.ntp-status": ctx => {
    const r = ctx.state().ntpClient;
    if (!r) return {json: {synchronized: false}, text: "This device follows no NTP server (ntp server A.B.C.D)"};
    return {json: r, text: r.synchronized ? `Clock is synchronized at stratum ${r.stratum}, reference is ${r.reference}` : "Clock is not synchronized"};
  },
  "show.ntp-associations": ctx => {
    const r = ctx.state().ntpClient;
    if (!r) return {json: [], text: "This device follows no NTP server (ntp server A.B.C.D)"};
    return {json: r.servers, text: table(["", "Server", "Stratum", "Answered", "Asked"], r.servers.map(s => [s.selected ? "*" : s.reachable ? "+" : " ", s.address, s.stratum ?? "-", s.answers, s.polls])) + "\n* is the server the clock follows"};
  },

  "show.syslog": ctx => {
    const rows = ctx.state().syslog;
    if (!rows) return {json: [], text: "The syslog service is not running (service syslog)"};
    return {json: rows, text: rows.length ? rows.join("\n") : "No messages yet"};
  },

  "show.ip-bgp": ctx => {
    const b = ctx.state().bgp;
    if (!b) return {json: [], text: "BGP is not running on this device"};
    const rows = b.routes.map(r => ({prefix: r.prefix, status: r.best ? "best" : r.valid ? "valid" : "invalid", from: r.from, nextHop: r.nextHop, localPref: r.localPref, med: r.med, asPath: r.asPath, origin: r.origin}));
    const mark = r => (r.status === "invalid" ? " " : "*") + (r.status === "best" ? ">" : " ");
    return {json: rows, text: rows.length ? "Status: * valid, > best path\n" + table(["", "Network", "Next hop", "MED", "Local pref", "Path"], rows.map(r => [mark(r), r.prefix, r.nextHop, r.med, r.localPref, `${r.asPath ? r.asPath + " " : ""}${r.origin === "igp" ? "i" : r.origin === "egp" ? "e" : "?"}`]))
      : "The BGP table is empty"};
  },

  "show.ip-eigrp-neighbors": ctx => {
    const e = ctx.state().eigrp;
    if (!e) return {json: [], text: "EIGRP is not running on this device"};
    const clock = t => [Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60].map(x => String(x).padStart(2, "0")).join(":");
    const rows = e.neighbors.map(n => ({handle: n.handle, address: n.address, interface: n.iface, hold: n.hold, uptime: n.uptime, srtt: n.srtt, rto: n.rto, queue: n.queue, seq: n.seq}));
    return {json: {asn: e.asn, neighbors: rows}, text: rows.length ? `EIGRP neighbors for AS ${e.asn}\n` + table(["Nbr", "Address", "Interface", "Hold (s)", "Uptime", "SRTT (ms)", "RTO (ms)", "Queued", "Seq"], rows.map(r => [r.handle, r.address, r.interface, r.hold, clock(r.uptime), r.srtt, r.rto, r.queue, r.seq])) : `No EIGRP neighbors for AS ${e.asn}`};
  },

  "show.ip-eigrp-topology": ctx => {
    const e = ctx.state().eigrp;
    if (!e) return {json: [], text: "EIGRP is not running on this device"};
    const lines = [`EIGRP topology for AS ${e.asn}, router ID ${e.routerId}`, "P = passive (usable), A = active (asking its neighbors for a new path)", "Each path is (metric through it / that neighbor's own metric)", ""];
    for (const t of e.topology) {
      const succ = t.paths.filter(p => p.successor).length;
      lines.push(`${t.state} ${t.prefix}, ${succ} ${succ === 1 ? "successor" : "successors"}, FD is ${t.fd === null ? "inaccessible" : t.fd}`);
      for (const p of t.paths) lines.push(`    via ${p.via ?? "Connected"} (${p.metric}/${p.reported}), ${p.iface}${p.successor ? "" : p.feasible ? ", feasible successor" : ""}`);
    }
    if (!e.topology.length) lines.push("The topology table is empty");
    return {json: {asn: e.asn, routerId: e.routerId, topology: e.topology}, text: lines.join("\n")};
  },

  "show.ip-eigrp-interfaces": ctx => {
    const e = ctx.state().eigrp;
    if (!e) return {json: [], text: "EIGRP is not running on this device"};
    return {json: {asn: e.asn, interfaces: e.interfaces}, text: e.interfaces.length ? `EIGRP interfaces for AS ${e.asn}\n` + table(["Interface", "Neighbors", "Passive", "Hello (s)", "Hold (s)", "Bandwidth (kbit/s)", "Delay (us)"], e.interfaces.map(i => [i.iface, i.peers, i.passive ? "yes" : "no", i.hello, i.hold, i.bandwidth, i.delay])) : "No interfaces run EIGRP"};
  },

  "show.ip-bgp-neighbors": ctx => {
    const b = ctx.state().bgp;
    if (!b) return {json: [], text: "BGP is not running on this device"};
    const clock = t => [Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60].map(x => String(x).padStart(2, "0")).join(":");
    const rows = b.neighbors.map(n => ({neighbor: n.ip, remoteAs: n.remoteAs, type: n.external ? "external" : "internal", state: n.state, routerId: n.routerId, upSeconds: n.upSeconds, holdTime: n.holdTime, keepalive: n.keepalive,
      prefixesReceived: n.received, prefixesAdvertised: n.advertised, nextHopSelf: n.nextHopSelf, passive: n.passive, localPreference: n.localPref, med: n.med,
      settings: [n.nextHopSelf && "next-hop-self", n.passive && "passive (waits for the neighbor to connect)", n.localPref != null && `local preference ${n.localPref}`, n.med != null && `MED ${n.med}`].filter(Boolean)}));
    const text = rows.map(n => [`BGP neighbor ${n.neighbor}, remote AS ${n.remoteAs}, ${n.type} link${n.routerId ? `, remote router ID ${n.routerId}` : ""}`,
      `  State: ${n.state}${n.upSeconds !== null ? `, up for ${clock(n.upSeconds)}` : ""}`,
      n.holdTime !== null ? `  Hold time ${n.holdTime} s, keepalive every ${n.keepalive} s` : null,
      `  Prefixes received ${n.prefixesReceived}, advertised ${n.prefixesAdvertised}`,
      n.settings.length ? `  Settings: ${n.settings.join(", ")}` : null,
    ].filter(Boolean).join("\n")).join("\n\n");
    return {json: rows, text: text || "No BGP neighbors"};
  },

  "show.ip-bgp-summary": ctx => {
    const b = ctx.state().bgp;
    if (!b) return {json: null, text: "BGP is not running on this device"};
    const rows = b.neighbors.map(n => ({neighbor: n.ip, remoteAs: n.remoteAs, state: n.state, routerId: n.routerId, prefixesReceived: n.received}));
    return {json: {routerId: b.routerId, asn: b.asn, neighbors: rows}, text: `BGP router identifier ${b.routerId}, local AS number ${b.asn}\n` + table(["Neighbor", "AS", "State", "Router ID", "Prefixes received"], rows.map(n => [n.neighbor, n.remoteAs, n.state, n.routerId ?? "-", n.prefixesReceived]))};
  },

  "show.arp": ctx => {
    const rows = ctx.state().arp || [];
    // a router says how long ago it last heard the address; a computer says how sure it still is of it
    const router = rows.some(r => r.age !== undefined);
    return {json: rows, text: rows.length ? table(["Address", "MAC", "Interface", router ? "Age (min)" : "State"], rows.map(r => [r.ip, r.mac, r.interface, router ? Math.floor(r.age / 60) : r.state]))
      : "ARP table is empty (it fills when this device sends or answers traffic: try ping)"};
  },

  "show.mac-table": (ctx, values, only) => {
    const rows = (ctx.state().mac || []).filter(r => !only || (only === "static") === !!r.static), fixed = rows.some(r => r.static);
    return {json: rows, text: rows.length ? table(["VLAN", "MAC", "Port", ...(fixed ? ["Type"] : []), "Age (s)"], rows.map(r => [r.vlan, r.mac, r.port, ...(fixed ? [r.static ? "STATIC" : "DYNAMIC"] : []), r.age === undefined ? "-" : +r.age.toFixed(1)])) + `\n${rows.length} entries`
      : "MAC table is empty (it fills as frames arrive: try a ping between two hosts)"};
  },

  "show.mac-aging": ctx => {
    const configured = M.fdb(ctx.model)["mac-aging-time"], seconds = configured ?? 300;
    return {json: {seconds, default: configured === undefined}, text: `MAC address aging time: ${seconds} seconds${configured === undefined ? " (default)" : ""}`};
  },

  "show.storm-control": ctx => {
    const rows = ctx.state().stormControl || [];
    return {json: rows, text: rows.length ? table(["Port", "Type", "Rate", "Burst", "Passed", "Dropped", "Action"], rows.filter(r => r.broadcast).map(({port, broadcast:b}) => [port, "broadcast", b.pps ? b.pps + " pps" : b.percent !== undefined ? b.percent + "% (" + b.rate + " bit/s)" : b.rate, b.burst + (b.pps ? " packets" : " bytes"), b.passed, b.dropped, M.interfaces(ctx.model)[port]?.portOptions?.action || "drop"])) : "Storm control is not on for any port (storm-control broadcast rate RATE burst BYTES, on a switch port)"};
  },

  "show.monitor": (ctx, [one]) => {
    const all = Object.entries(ctx.model.monitor || {}).filter(([n]) => one === undefined || +n === +one);
    if (!all.length && one !== undefined) return {json: {}, text: `Session ${one} is not set up`};
    if (!all.length) return {json: {}, text: "No monitor sessions (monitor session 1 destination interface p3, monitor session 1 source interface p1 creates one)"};
    const rows = all.map(([n, s]) => [n, s.destination || "(none)", Object.entries(s.sources).map(([p, d]) => `${p}(${d})`).join(" ") || "(none)"]);
    return {json: publicConfig(ctx.model).monitor, text: table(["Session", "Destination", "Sources"], rows)};
  },
  "show.spanning-tree": ctx => {
    const d = ctx.state().stp;
    if (!d) return {json: null, text: "Spanning tree is off on this switch"};
    if (d.perVlan) return SHOWS["show.spanning-tree-pvst"](ctx, []);
    const g = M.stpGlobal(ctx.model);
    const timers = {helloTime: g["hello-time"] ?? 2, maxAge: g["max-age"] ?? 20, forwardDelay: g["forwarding-delay"] ?? 15, priority: g["bridge-priority"] ?? 32768};
    const rstp = d.mode === "rstp";
    const lines = [`Protocol ${rstp ? "rapid spanning tree (RSTP)" : "spanning tree (STP)"}`, `Bridge ${d.bridgeId}${d.isRoot ? "  (this switch is the root)" : ""}`, `Root   ${d.root}`];
    if (!d.isRoot) lines.push(`Path cost to root ${d.rootCost}, through port ${d.rootPort}`);
    lines.push(`Topology change: ${d.topologyChange ? "in progress" : "none"}${d.topologyChangeDetected ? " (detected by this switch)" : ""}`);
    lines.push(`Priority ${timers.priority}, hello ${timers.helloTime} s, max age ${timers.maxAge} s, forward delay ${timers.forwardDelay} s`);
    lines.push("", table(["Port", "Role", "State", "Cost", "Port ID", ...(rstp ? ["Edge", "Type"] : [])], Object.entries(d.ports).map(([p, x]) => [p, x.role, x.inconsistent ? `BKN* ${guardMark(x)}` : x.state, x.cost, `${x.id >> 8}.${x.no}`, ...(rstp ? [x.edge && !x.inconsistent ? "yes" : "no", x.pointToPoint ? "P2p" : "Shr"] : [])])));
    return {json: {...d, mode: d.mode ?? "stp", timers}, text: lines.join("\n")};
  },

  "show.spanning-tree-interface": (ctx, [name]) => {
    const d = ctx.state().stp;
    if (!d) return {json: null, text: "Spanning tree is off on this switch"};
    if (d.perVlan) { const r = pvstInterfaceText(ctx, d, name); return r.text ? {json: {name, vlans: r.json}, text: `Port ${name}\n${r.text}`} : {json: null, text: `% ${name} is not a spanning-tree port on ${ctx.device} (it has ${Object.keys(d.ports).join(", ")})`}; }
    const x = d.ports[name];
    if (!x) return {json: null, text: `% ${name} is not a spanning-tree port on ${ctx.device} (it has ${Object.keys(d.ports).join(", ")})`};
    const text = [`Port ${name}: ${x.role}, ${x.state}`, `  Port ID ${x.id >> 8}.${x.no}, path cost ${x.cost}`,
      `  Designated root ${x.designatedRoot}, cost ${x.designatedCost}`, `  Designated bridge ${x.designatedBridge}, port ${x.designatedPort >> 8}.${x.designatedPort & 255}`].join("\n");
    return {json: {name, ...x}, text};
  },

  // Access lists: each rule numbered as `no rule N` counts them, and where the list is applied.
  "show.access-lists": (ctx, values) => {
    const acl = M.services(ctx.model).acl, only = values && values[0];
    if (only && !(acl && acl.lists[only])) return {json: {accessLists: []}, text: `No access list named ${only}`};
    const applied = {};
    for (const [ifn, ifc] of Object.entries(M.interfaces(ctx.model))) for (const d of ["in", "out"]) {
      const n = ifc["openpacketrouter:acl"]?.[d]; if (n) (applied[n] ||= []).push({interface: ifn, direction: d});
    }
    // lists that choose traffic for something else than a filter
    const node = ctx.backend.spec().nodes.find(n => n.name === ctx.device) || {}, usedBy = {};
    const accessClass = node.management?.vty?.accessClass;
    for (const acl of new Set((node.management?.snmp?.communities || []).map(c => c.acl))) if (acl) (usedBy[acl] ||= []).push("SNMP");
    if (accessClass) (usedBy[accessClass] ||= []).push("VTY sign-in");
    for (const [name, map] of Object.entries(node.crypto?.maps || {})) for (const [seq, e] of Object.entries(map)) if (e.acl) (usedBy[e.acl] ||= []).push(`crypto map ${name} ${seq}`);
    for (const x of new Set([node.nat?.overload?.acl, ...(node.nat?.dynamic || []).map(d => d.acl)])) if (x) (usedBy[x] ||= []).push("NAT");
    const counts = (ctx.state() || {}).aclCounters || {}, live = (ctx.state() || {}).aclCounters !== undefined;
    const lists = Object.entries(acl ? acl.lists : {}).filter(([n]) => !only || n === only).map(([name, rules]) => {
      const seqs = aclMod.effectiveSeqs(rules) || rules.map((r, i) => (i + 1) * 10), matches = new Map((counts[name] || []).map(c => [c.seq, c.matches]));
      return {name, applied: applied[name] || [], ...(usedBy[name] ? {usedBy: usedBy[name]} : {}), implicitDeny: true, rules: rules.map((r, i) => ({number: i + 1, seq: seqs[i], ...r, ...(r.remark === undefined && live ? {matches: matches.get(seqs[i]) ?? 0} : {}), text: r.remark !== undefined ? `remark ${r.remark}` : iosRuleText(r, isStandardList(acl, name))}))};
    });
    const text = lists.length ? lists.map(l => [`${isStandardList(acl, l.name) ? "Standard" : "Extended"} access list ${l.name}${listUse(l)}`,
      ...l.rules.map(r => `  ${r.seq}  ${r.text}${r.matches ? ` (${r.matches} match${r.matches === 1 ? "" : "es"})` : ""}`), "  (implicit deny: anything else is dropped)"].join("\n")).join("\n\n") : "No access lists";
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
  // One interface's IPv4 settings, or its IPv6 ones.
  "show.ip-interface": (ctx, [name]) => {
    if (!name) {
      const rows = interfaceStates(ctx).map(r => SHOWS["show.ip-interface"](ctx, [r.interface]));
      return {json: rows.map(r => r.json), text: rows.map(r => r.text).join("\n")};
    }
    const row = interfaceStates(ctx).find(r => r.interface === name);
    if (!row) return {json: null, text: `% ${ctx.device} has no interface ${name}`};
    const acl = M.iface(ctx.model, name, false)?.["openpacketrouter:acl"] || {}, helpers = M.relayHelpers(ctx.model, name, false);
    const lines = [`${name} is ${row.status}, line protocol is ${row.protocol}`,
      `  ${row.addresses.length ? `IPv4 address ${row.addresses.join(", ")}` : "No IPv4 address"}`, ...(row.secondary || []).map(a => `  Secondary address ${a}`),
      `  Helper address: ${helpers.join(", ") || "none"}`,
      `  Access list in: ${acl.in ?? "none"}, out: ${acl.out ?? "none"}`];
    return {json: {...row, helpers, accessListIn: acl.in ?? null, accessListOut: acl.out ?? null}, text: lines.join("\n")};
  },
  "show.ipv6-interface": (ctx, [name]) => {
    if (!name) {
      const rows = interfaceStates(ctx).map(r => SHOWS["show.ipv6-interface"](ctx, [r.interface])).filter(r => r.json.addresses.length);
      return {json: rows.map(r => r.json), text: rows.map(r => r.text).join("\n") || "No interface has an IPv6 address"};
    }
    const row = interfaceStates(ctx).find(r => r.interface === name);
    if (!row) return {json: null, text: `% ${ctx.device} has no interface ${name}`};
    const live = (ctx.state().addresses6 || []).find(x => x.interface === name), configured = M.addressesOf6(M.iface(ctx.model, name, false) || {}).map(a => `${a.ip}/${a.prefixLength}`);
    if (!live && !configured.length) return {json: {...row, addresses: []}, text: `${name} is ${row.status}, line protocol is ${row.protocol}\n  IPv6 is not configured on this interface`};
    const addresses = live?.addresses?.length ? live.addresses.map(a => a.address) : configured;
    const lines = [`${name} is ${row.status}, line protocol is ${row.protocol}`, `  Link-local address: ${live?.linkLocal ?? "none while the interface is down"}`, `  Global addresses: ${addresses.join(", ") || "none"}`];
    const ra = M.advertisement(ctx.model, name);
    if (ra) lines.push(`  Router advertisements: ${[ra.prefix, ra.extraPrefix].filter(Boolean).join(" and ") || "no prefix,"} every ${ra.interval}s, router lifetime ${ra.routerLifetime}s` + (ra.prefix ? `, valid ${ra.validLifetime}s, preferred ${ra.preferredLifetime}s` : ""));
    else if (M.raOf(M.iface(ctx.model, name, false) || {})?.suppress) lines.push("  Router advertisements suppressed");
    return {json: {...row, addresses, ra, linkLocal: live?.linkLocal ?? null}, text: lines.join("\n")};
  },
  "show.cdp-entry": (ctx, [name]) => oneNeighbor(ctx, "cdp", r => name === "*" || r.deviceId.toLowerCase() === name.toLowerCase(), name, c => CDP_SHOWS["show.cdp-neighbors"](c, [], "detail")),
  "show.lldp-entry": (ctx, [name]) => oneNeighbor(ctx, "lldp", r => name === "*" || String(r.sysName).toLowerCase() === name.toLowerCase(), name, c => SHOWS["show.lldp-detail"](c, [])),
  "show.ip-route-to": (ctx, [address]) => {
    const value = ip => ip.split(".").reduce((n, o) => n * 256 + +o, 0);
    const holds = r => { const [net, len] = r.prefix.split("/"); return len === "0" || Math.floor(value(address) / 2 ** (32 - len)) === Math.floor(value(net) / 2 ** (32 - len)); };
    const rows = (ctx.state().routes || []).filter(r => r.active !== false && holds(r)).sort((a, b) => b.prefix.split("/")[1] - a.prefix.split("/")[1]);
    const best = rows.filter(r => r.prefix === rows[0]?.prefix);
    if (!best.length) return {json: [], text: `% No route to ${address}`};
    return {json: best, text: best.map(r => `${r.prefix}: ${r.protocol === "connected" ? `directly connected on ${r.interface}` : `${r.protocol} route ${r.nextHop ? `via ${r.nextHop}` : "directly attached"}${r.interface ? `, out ${r.interface}` : ""}`}${r.trafficShare ? `, traffic share ${r.trafficShare}` : ""}`).join("\n")};
  },
  "show.ipv6-route-only": (ctx, values, only) => {
    const s = ctx.state(), c = {...ctx, state: () => ({...s, routes6: s.routes6 && s.routes6.filter(r => r.protocol === only)})};
    return SHOWS["show.ipv6-route"](c, []);
  },
  "show.ipv6-route-to": (ctx, [prefix]) => {
    const s = ctx.state(), same = r => { try { const a = addr6.parseCidr6(r.prefix), b = addr6.parseCidr6(prefix); return a.net === b.net && a.prefix === b.prefix; } catch { return r.prefix === prefix; } };
    let rows = (s.routes6 || []).filter(same);
    if (addr6.isIp6(prefix)) {
      let longest = -1;
      rows = [];
      for (const route of s.routes6 || []) {
        const subnet = addr6.parseCidr6(route.prefix);
        if (subnet.prefix < longest || !addr6.inSubnet6(prefix, subnet.net, subnet.mask)) continue;
        if (subnet.prefix > longest) rows = [];
        longest = subnet.prefix;
        rows.push(route);
      }
    }
    return rows.length ? SHOWS["show.ipv6-route"]({...ctx, state: () => ({...s, routes6: rows})}, []) : {json: [], text: `% No route for ${prefix}`};
  },
  "show.mac-table-address": (ctx, [mac]) => {
    const s = ctx.state(), want = mac.toLowerCase().replace(/[^0-9a-f]/g, "");
    return SHOWS["show.mac-table"]({...ctx, state: () => ({...s, mac: (s.mac || []).filter(r => r.mac.replace(/:/g, "") === want)})}, []);
  },
  "show.file-systems": ctx => ({json: ["flash:", "nvram:"], text: "File systems on this device:\n  flash:  files (dir flash:)\n  nvram:  the saved startup-config (dir nvram:)\nThere is no USB drive."}),
  "show.boot": ctx => {
    const images = Object.keys(ctx.backend.flashFiles?.(ctx.device) || {}).filter(f => f.endsWith(".bin"));
    return {json: {images}, text: `No boot system commands: the device starts from the image in flash.\nImage in flash: ${images.join(", ") || "none"}`};
  },
  "show.controllers": (ctx, [name]) => {
    if (!name) {
      const rows = (ctx.state().interfaces || []).filter(i => i.serial).map(i => SHOWS["show.controllers"](ctx, [i.name]));
      return {json: rows.map(r => r.json), text: rows.map(r => r.text).join("\n") || `${ctx.device} has no serial interfaces`};
    }
    const live = (ctx.state().interfaces || []).find(i => i.name === name);
    if (!live) return {json: null, text: `% ${ctx.device} has no interface ${name}`};
    if (!live.serial) return {json: null, text: `% ${name} is not a serial interface`};
    const x = live.serial, rate = M.iface(ctx.model, name, false)?.["openpacketrouter:clock-rate"] ?? x.clockRate;
    return {json: x, text: x.noCable ? `Interface ${name}\n  No cable is connected${rate ? `, clock rate ${rate}` : ""}` : x.dce ? `Interface ${name}\n  DCE end of the cable, clock rate ${rate ?? "not set"}` : `Interface ${name}\n  DTE end of the cable (the other end sets the clock)`};
  },
  // files a PC made with `> NAME`
  "show.pc-files": (ctx, [pattern]) => {
    const wild = new RegExp(`^${(pattern || "*").replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i");
    const names = [...pcFiles(ctx.backend, ctx.device).keys()].filter(n => wild.test(n)).sort();
    return {json: names, text: names.length ? names.join("\n") : "No files (end a command with > NAME to keep its output in one)"};
  },
  "show.pc-file": (ctx, [name]) => {
    const file = pcFiles(ctx.backend, ctx.device).get(name.trim());
    return file === undefined ? {json: null, text: `% There is no file called ${name.trim()}`}
      : typeof file !== "string" ? {json: null, text: `% ${name.trim()} is not a text file`} : {json: {name: name.trim(), text: file}, text: file};
  },
  "show.more": (ctx, [path]) => {
    const name = path.replace(/^flash:\/?/i, ""), file = (ctx.backend.flashFiles?.(ctx.device) || {})[name];
    if (file === undefined) return {json: null, text: `% There is no file called ${name} in flash:`};
    if (typeof file !== "string") return {json: null, text: `% ${name} is not a text file`};
    return {json: {name, text: file}, text: file.replace(/\n$/, "")};
  },
  "show.sdm": () => ({json: {template: "dual-ipv4-and-ipv6 default"}, text: "Template in use: dual-ipv4-and-ipv6 default (IPv4 and IPv6 together)"}),
  // Every static route typed, whether it is in the routing table now and, if it is not, what it waits for.
  "show.static-routes": (ctx, values, family) => {
    const v6 = family === "v6", typed = v6 ? M.staticList6(ctx.model) : M.staticList(ctx.model);
    const installed = ((v6 ? ctx.state().routes6 : ctx.state().routes) || []).filter(r => r.protocol === "static" && r.active !== false);
    const rows = typed.map(r => {
      const port = r.interface ?? (/^[\d.]+$|:/.test(r.nextHop) ? undefined : r.nextHop);
      const active = installed.some(x => x.prefix === r.prefix && (port ? x.interface === port : true));
      const ifc = port && (ctx.state().interfaces || []).find(i => i.name === port);
      const waiting = active ? null : port && !(M.iface(ctx.model, port, false) && (v6 ? M.addressesOf6 : M.addressesOf)(M.iface(ctx.model, port, false)).length) ? `${port} has no address`
        : port && ifc && ifc.status !== "up" ? `${port} is down`
          : !port && !installed.some(x => x.prefix === r.prefix) ? "no route reaches the next hop yet" : "a route with a lower distance to the same network is in use";
      return {prefix: r.prefix, ...(r.nextHop !== port ? {nextHop: r.nextHop} : {}), ...(port ? {interface: port} : {}), distance: r.distance ?? 1, active, ...(waiting ? {waiting} : {})};
    });
    return {json: rows, text: rows.length ? rows.map(r => `S  ${r.prefix}${r.nextHop ? " via " + r.nextHop : ""}${r.interface ? " out " + r.interface : ""} [distance ${r.distance}]  ${r.active ? "in the routing table" : "not in the table: " + r.waiting}`).join("\n") : "No static routes"};
  },
  "show.nat-statistics": ctx => {
    const waits = () => {
      const rules = [...(M.services(ctx.model).nat?.dynamic || []), ...(M.services(ctx.model).nat?.overload?.acl ? [M.services(ctx.model).nat.overload] : [])];
      return rules.flatMap(r => [
        ...(M.services(ctx.model).acl?.lists[r.acl] ? [] : [`access list ${r.acl} is not defined`]),
        ...(r.pool && !M.services(ctx.model).nat.pools?.[r.pool] ? [`pool ${r.pool} is not defined`] : []),
        ...(r.interface && !(ctx.state().interfaces || []).some(i => i.name === r.interface && i.address) ? [`${r.interface} has no address`] : []),
      ]).map(x => `Waiting: ${x}, so that rule translates nothing yet`);
    };
    const nat = M.services(ctx.model).nat, ifs = M.interfaces(ctx.model), st = ctx.state().nat || {};
    const side = s => Object.entries(ifs).filter(([, i]) => i["openpacketrouter:nat"] === s).map(([n]) => n);
    const json = {inside: side("inside"), outside: side("outside"), overload: nat?.overload ? (nat.overload === true ? "any" : nat.overload.acl ? {acl: nat.overload.acl, interface: nat.overload.interface} : nat.overload.src ?? "any") : null,
      static: (nat?.static || []).length, translations: (st.translations || []).filter(r => !r.static).length, hits: st.hits ?? 0, misses: st.misses ?? 0};
    const pools = (st.pools || []).map(p => ({...p}));
    if (pools.length) json.pools = pools;
    const text = [`Inside interfaces:  ${json.inside.join(", ") || "none"}`, `Outside interfaces: ${json.outside.join(", ") || "none"}`,
      `Overload: ${json.overload?.acl ? "list " + json.overload.acl + " via " + json.overload.interface : json.overload ?? (pools.some(p => p.rules.some(r => r.overload)) ? "on" : "off")}   Fixed mappings: ${json.static}`,
      `Flows being translated: ${json.translations}   Table hits: ${json.hits}   Misses: ${json.misses}`,
      ...pools.map(p => `Pool ${p.name}: ${p.start} - ${p.end}, netmask ${prefixMask(p.prefix)}, ${p.total} address${p.total === 1 ? "" : "es"}, ${p.allocated} in use (${Math.round(100 * p.allocated / p.total)}%), ${p.misses} miss${p.misses === 1 ? "" : "es"}` +
        (p.rules.length ? `; used by ${p.rules.map(r => `list ${r.acl}${r.overload ? " (overload)" : ""}`).join(", ")}` : "")), ...waits()].join("\n");
    return {json, text};
  },

  // One block per interface (or one interface): everything the device knows about it.
  "show.interfaces": (ctx, values) => {
    const names = values && values[0] ? [values[0]] : ctx.ports();
    const st = ctx.state().interfaces || [], relay = M.relayInterfaces(ctx.model);
    const rows = names.map(p => {
      const own = M.iface(ctx.model, p, false), ifc = untouchedVlan1(ctx, p) ? {...own, config: {...own?.config, enabled: false}} : own, live = st.find(x => x.name === p) || (untouchedVlan1(ctx, p) ? {status: "down"} : {});
      const sv = ifc && M.switchedVlan(ifc, false), sp = ctx.kind === "switch" ? M.stpPort(ctx.model, p, false) : null;
      const addrs = M.addressesOf(ifc || {}).map(a => `${a.ip}/${a.prefixLength}`);
      if (!addrs.length && live.address) addrs.push(live.address);
      const sub = /^(.+)\.(\d+)$/.exec(p), svi = /^vlan(\d+)$/.exec(p);
      const v6 = (ctx.state().addresses6 || []).find(x => x.interface === p), a6 = M.addressesOf6(ifc || {}).map(a => `${a.ip}/${a.prefixLength}`);
      for (const a of v6?.addresses || []) if (!a6.includes(a.address)) a6.push(a.address);   // addresses built from router advertisements are not in the configuration
      const row = {name: p, description: ifc?.config.description ?? null, admin: ifc && ifc.config.enabled === false ? "down" : "up",
        link: live.status ? (live.status === "up" ? "up" : "down") : ifc && M.isLagName(p) ? "down" : "unknown", mac: live.mac ?? null,   // (a port-channel with no members runs nothing: down)
        ...(live.frames ? {frames: live.frames} : {}), addresses: addrs, ...(addrs.length && M.secondariesOf(ifc).length ? {secondary: M.secondariesOf(ifc).map(a => `${a.ip}/${a.prefixLength}`)} : {}), dhcpClient: !!(ifc && M.dhcpClientOf(ifc)), ...(a6.length || v6 ? {addresses6: a6, ...(v6 ? {linkLocal6: v6.linkLocal} : {})} : {})};
      if (sub && ctx.kind !== "switch") Object.assign(row, {parent: sub[1], vlan: ifc?.["openpacketrouter:vlan"] ?? +sub[2]});
      if (svi && ctx.kind === "switch") row.vlan = +svi[1];
      if (sv && sv["interface-mode"]) Object.assign(row, {vlanMode: sv["interface-mode"].toLowerCase(),
        ...(sv["interface-mode"] === "TRUNK" ? {trunkVlans: sv["trunk-vlans"] ?? Array.from({length: 4094}, (_, i) => i + 1), nativeVlan: sv["native-vlan"] ?? 1} : {accessVlan: sv["access-vlan"] ?? 1})});
      if (sp) row.stp = {cost: sp.cost ?? null, portPriority: sp["port-priority"] ?? null, bpduGuard: !!sp["openpacketrouter:bpdu-guard"], ...(sp["openpacketrouter:loop-guard"] ? {loopGuard:true} : {}), rootGuard: !!sp["openpacketrouter:root-guard"]};
      const shaper = ifc && ifc["openpacketrouter:shaper"];
      if (shaper) row.shaper = {rate: shaper.rate, burst: shaper.burst, limit: shaper.limit};
      if (ifc?.["openpacketrouter:delay"] !== undefined) row.delay = ifc["openpacketrouter:delay"];
      if (ifc?.["openpacketrouter:loss"]) row.loss = {...ifc["openpacketrouter:loss"]};
      const helpers = relay[p]?.config["helper-address"];
      if (helpers && helpers.length) row.helperAddresses = helpers;
      if (ifc?.["openpacketrouter:dhcp-relay-trusted"]) row.dhcpRelayTrusted = true;
      const media = ifc?.["openpacketrouter:media"] ?? (live.serial || live.media === "serial" ? "serial" : undefined);   // a fixed model's serial port has no media setting: the engine's state says it is serial
      if (media) row.media = media;
      if (media === "serial") {
        const ser = live.serial || {};
        row.serial = {line: ser.line ?? "down", protocol: ser.protocol ?? "down", encapsulation: ifc?.["openpacketrouter:encapsulation"] ?? ser.encapsulation ?? "hdlc",
          clockRate: ifc?.["openpacketrouter:clock-rate"] ?? ser.clockRate ?? null, dce: ser.dce ?? false};
        row.link = row.serial.line;
      }
      if (/^Loopback\d+$/.test(p)) { row.loopback = true; row.mac = null; }
      if (live.tunnel) row.tunnel = live.tunnel;
      if (isDialerName(p)) row.dialer = {mtu: ifc?.[DIALER]?.mtu ?? 1492};
      if (!row.loopback && !row.serial && !row.tunnel && !row.dialer && !sub && !svi && !M.isLagName(p)) Object.assign(row, {
        speed: live.speed ?? ifc?.["openpacketrouter:ethernet"]?.speed ?? "auto",
        duplex: live.duplex ?? ifc?.["openpacketrouter:ethernet"]?.duplex ?? "auto",
        ...(live.operationalSpeed !== undefined ? {operationalSpeed: live.operationalSpeed, duplexMismatch: live.duplexMismatch} : {}),
        ...(live.operationalDuplex ? {operationalDuplex: live.operationalDuplex} : {}), ...(live.errors ? {errors: live.errors} : {}),
      });
      const counters = portCounters(ctx.backend, ctx.device, p);
      if (counters) row.counters = counters;
      if (live.reason) row.reason = live.reason;
      if (live.cable) row.cable = live.cable;
      return row;
    });
    const text = rows.map(r => r.tunnel ? tunnelText(r) : [
      `${r.name} is ${r.admin === "down" ? "administratively down" : r.link}${r.serial && r.admin !== "down" ? `, line protocol is ${r.serial.protocol}` : ""}${r.description ? `, ${r.description}` : ""}`,
      ...(r.loopback ? ["  Loopback interface, no cable required"] : []),
      ...(r.serial ? [`  Serial line, point-to-point: no MAC address, no ARP`] : []),
      ...(r.speed !== undefined ? [`  Speed ${r.speed === "auto" ? "auto" : r.speed + " Mb/s"}, duplex ${r.duplex}${r.operationalSpeed ? ", link rate " + r.operationalSpeed + " Mb/s" : ""}`] : []),
      ...(r.dialer ? [`  MTU ${r.dialer.mtu} bytes`, "  Encapsulation PPP"] : []),
      ...(r.duplexMismatch ? ["  Warning: duplex mismatch with the port at the other end of the cable"] : []),
      ...(r.operationalDuplex === "half" ? ["  Running at half duplex"] : []),
      ...(r.errors ? [`  ${r.errors.collisions} collisions, ${r.errors.lateCollisions} late collisions, ${r.errors.crc} CRC errors, ${r.errors.runts} runts${r.errors.excessiveCollisions ? `, ${r.errors.excessiveCollisions} frames dropped after 16 collisions` : ""}`] : []),
      ...(r.mac ? [`  MAC address ${r.mac}`] : []),
      ...(r.frames ? [`  Frames on the cable: ${r.frames.sent} sent, ${r.frames.received} received`] : []),
      ...counterLines(r.errors && r.counters ? {...r.counters, collisions: 0, lateCollisions: 0} : r.counters, !r.errors && r.operationalDuplex === "half"),   // collisions are already above
      ...(r.parent ? [`  802.1Q subinterface of ${r.parent}, ${r.vlan ? `VLAN ${r.vlan}` : "no encapsulation dot1q: carries no traffic"}`] : r.vlan && !r.vlanMode ? [`  Layer 3 interface for VLAN ${r.vlan}`] : []),
      ...r.addresses.map(a => `  IPv4 address ${a}`),
      ...(r.secondary || []).map(a => `  Secondary address ${a}`),
      ...(r.addresses6 || []).map(a => `  IPv6 address ${a}`),
      ...(r.linkLocal6 ? [`  IPv6 link-local address ${r.linkLocal6}`] : []),
      ...(r.dhcpClient && !r.addresses.length ? ["  IPv4 address from DHCP (none yet)"] : []),
      ...(r.vlanMode === "trunk" ? [`  Trunk, allowed VLANs ${formatVlanList(r.trunkVlans)}, native VLAN ${r.nativeVlan}`] : r.vlanMode ? [`  Access port in VLAN ${r.accessVlan}`] : []),
      ...(r.stp ? [`  Spanning tree cost ${r.stp.cost ?? "default"}, port priority ${r.stp.portPriority ?? "default"}${r.stp.bpduGuard ? ", BPDU guard" : ""}${r.stp.rootGuard ? ", root guard" : ""}`] : []),
      ...(r.delay !== undefined ? [`  Cable delay ${r.delay} ms`] : []),
      ...(r.loss ? [`  Loss pattern: to-bad ${r.loss.toBad}, to-good ${r.loss.toGood}, in-bad ${r.loss.inBad}, in-good ${r.loss.inGood}`] : []),
      ...(r.shaper ? [`  Shaper: rate ${r.shaper.rate}, burst ${r.shaper.burst}, queue limit ${r.shaper.limit}`] : []),
      ...(r.helperAddresses ? [`  DHCP relay to ${r.helperAddresses.join(", ")}`] : []),
      ...(r.dhcpRelayTrusted ? ["  DHCP relay information: trusted (accepts option 82 with giaddr 0.0.0.0)"] : []),
      ...(r.media && r.media !== "serial" ? [`  Port media: ${r.media}`] : []),
      ...(r.serial ? [`  Encapsulation ${r.serial.encapsulation.toUpperCase()}, ${r.serial.clockRate === null ? "no clock rate set" : `clock rate ${r.serial.clockRate} bit/s`}${r.serial.dce ? " (this end is the DCE: it supplies the clock)" : ""}`] : []),
      ...(r.cable ? [`  Cable: ${r.cable.type}, ${r.cable.connector} connector${r.cable.length === null ? "" : `, ${r.cable.length} m`}, ${r.cable.speed ? `running at ${models.speedName(r.cable.speed)}` : "not linked"}`] : []),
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
  "show.ospf-neighbor-detail": ctx => {
    const o = ctx.state().ospf; if (!o) return {json: null, text: "OSPF is not running on this router"};
    const rows = o.neighbors.map(n => { const i = o.interfaces.find(x => x.iface === n.iface) || {}; return {...n, area: i.area, dr: i.dr, bdr: i.bdr}; });
    return {json: rows, text: rows.map(n => [`Neighbor ${n.routerId}, interface address ${n.address}`, `  In area ${n.area} via interface ${n.iface}`,
      `  State is ${n.state}${n.role === "-" ? "" : `, role ${n.role}`}`, ...(n.role === "-" ? [] : [`  DR is ${n.dr}, BDR is ${n.bdr}`])].join("\n")).join("\n") || "No OSPF neighbors yet"};
  },
  "show.ospf-interface-brief": ctx => {
    const o = ctx.state().ospf; if (!o) return {json: null, text: "OSPF is not running on this router"};
    const rows = o.interfaces.map(asLoopback).map(i => {
      const ifc = M.iface(ctx.model, i.iface, false), a = ifc && M.addressesOf(ifc)[0], near = o.neighbors.filter(n => n.iface === i.iface);
      return {interface: i.iface, area: i.area, address: a ? `${a.ip}/${a.prefixLength}` : null, cost: i.cost, state: i.state, full: near.filter(n => /^full$/i.test(n.state)).length, neighbors: near.length};
    });
    return {json: rows, text: rows.length ? table(["Interface", "Area", "IP address/Mask", "Cost", "State", "Neighbors (full/all)"], rows.map(r => [r.interface, r.area, r.address ?? "-", r.cost, r.state, `${r.full}/${r.neighbors}`])) : "OSPF is running on no interface yet"};
  },
  "show.ospf6": ctx => {
    const o = ctx.state().ospf6;
    if (!o && !M.services(ctx.model).ospf6) return {json: null, text: "OSPFv3 is not running on this router"};
    return {json: o ?? null, text: o?.routerId ? `OSPFv3 router ID ${o.routerId}` : ospf6Help(ctx)};
  },
  "show.ospf6-neighbor": ctx => {
    if (M.services(ctx.model).ospf6 && !ctx.state().ospf6?.routerId) return {json: null, text: ospf6Help(ctx)};
    const o = ctx.state().ospf6; if (!o) return {json: null, text: "OSPFv3 is not running on this router"};
    return {json: o.neighbors, text: o.neighbors.length ? table(["Neighbor ID", "State", "Role", "Interface"], o.neighbors.map(n => [n.routerId, n.state, n.role, n.iface])) : "No OSPFv3 neighbors yet"};
  },
  "show.ospf6-interface": ctx => {
    const o = ctx.state().ospf6; if (!o) return {json: null, text: "OSPFv3 is not running on this router"};
    const rows = o.interfaces.map(asLoopback);
    return {json: rows, text: rows.length ? table(["Interface", "State", "Cost", "Priority", "DR", "BDR"], rows.map(i => [i.iface, i.state, i.cost, i.priority, i.dr, i.bdr])) : "OSPFv3 is not enabled on any interface"};
  },
  "show.ospf-interface": (ctx, values) => {
    let o = ctx.state().ospf; if (!o) return {json: null, text: "OSPF is not running on this router"};
    const only = values?.[0];
    if (only) { o = {...o, interfaces: o.interfaces.filter(i => i.iface === only)}; if (!o.interfaces.length) return {json: [], text: `OSPF is not running on ${only}`}; }
    const rows = o.interfaces.map(asLoopback);
    return {json: rows, text: rows.length ? table(["Interface", "State", "Type", "Cost", "Priority", "DR", "BDR", "Area", "Authentication"], rows.map(i => [i.iface, i.state, i.type, i.cost, i.priority, i.dr, i.bdr, i.area + (i.areaType === "stub" ? " stub" : ""), i.authentication === "null" ? "none" : i.authentication])) : "OSPF is running on no interface yet"};
  },
  "show.ospf-route": ctx => {
    const o = ctx.state().ospf; if (!o) return {json: null, text: "OSPF is not running on this router"};
    return {json: o.routes, text: o.routes.length ? table(["Network", "Cost", "Via"], o.routes.map(r => [r.network, r.cost, r.via.map(v => `${v.gw} (${v.iface})`).join(", ")])) : "OSPF has computed no routes yet"};
  },
  "show.ospf-database": ctx => {
    const o = ctx.state().ospf; if (!o) return {json: null, text: "OSPF is not running on this router"};
    return {json: o.database, text: o.database.length ? table(["Type", "Link ID", "Advertised by", "Seq"], o.database.map(l => [l.type, l.id, l.adv, l.seq])) : "The link-state database is empty"};
  },

  "show.dhcp-conflict": ctx => {
    const rows = ctx.state().dhcpConflicts || [];
    return {json:rows,text:rows.length ? table(["IP address","Detection method","Time (s)"],rows.map(r => [r.ip,r.method,+r.time.toFixed(3)])) : "No DHCP conflicts"};
  },
  "show.dhcp-lease": ctx => {
    const leases = (ctx.state().interfaces || []).flatMap(i => i.lease ? [i.lease] : []);
    return {json: leases, text: leases.length ? table(["Interface", "Address", "State", "Server", "Seconds left"],
      leases.map(l => [l.iface, l.ip ?? "-", l.state, l.server ?? "-", l.remaining == null ? "-" : Math.ceil(l.remaining)])) : "No interfaces use DHCP"};
  },
  "show.dhcp-stats": ctx => {
    const st = ctx.state(), stats = st.dhcpStats || {};
    const totals = keys => Object.fromEntries(keys.map(k => [k, stats[k] || 0]));
    const json = {pools:st.dhcpPools?.length || 0, bindings:st.dhcpBindings?.length || 0,
      received:totals(["discover","request","release","decline","inform"]), sent:totals(["offer","ack","nak"])};
    const lines = group => Object.entries(group).map(([k,v]) => "  DHCP" + k.toUpperCase() + " " + v);
    return {json, text:["Pools " + json.pools, "Bindings " + json.bindings, "Messages received", ...lines(json.received), "Messages sent", ...lines(json.sent)].join("\n")};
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
      `  Addresses: ${p.size} in the range, ${p.leased} leased, ${Math.max(0, p.size - p.leased)} free`].join("\n")).join("\n\n");
    return {json: rows, text};
  },
  "show.hosts": ctx => {
    const st = ctx.state(), dns = M.services(ctx.model).dns, servers = st.nameServers || [];
    const names = dns && dns.enabled ? {...dns.hosts} : {};
    const records = dns && dns.enabled ? dns.records ?? [] : [];
    const json = {nameServers: servers, dnsService: !!(dns && dns.enabled), names, ...(records.length ? {records} : {})};
    const text = [servers.length ? "Name servers: " + servers.map(s => `${s.address} (${s.source === "dhcp" ? "from DHCP" : "configured"})`).join(", ")
      : "Name servers: none (ip name-server A.B.C.D, or take one from DHCP)",
      ...(json.dnsService ? ["This device answers DNS queries for:", ...(Object.keys(names).length ? Object.entries(names).map(([n, a]) => `  ${n}  ${a}`) : ["  (no names yet: ip host NAME ADDRESS)"]), ...records.map(r => `  ${r.name}  ${r.type}  ${r.priority !== undefined ? `${r.priority} ` : ""}${r.value}`)] : [])].join("\n");
    return {json, text};
  },
  // The Windows-style IP settings of a PC or server (`ipconfig`, `ipconfig /all`): one block per interface.
  "show.ipconfig": (ctx, values, all) => {
    const st = ctx.state(), routes = st.routes || [], servers = st.nameServers || [], now = st.time ?? 0;
    const left = s => s === null || s === undefined ? "never" : `${Math.max(0, Math.round(s))} s`;
    const adapters = (st.interfaces || []).filter(i => !/\.\d+$/.test(i.name) || i.address).map(i => {
      const [ip, prefix] = i.address ? i.address.split("/") : [null, null], gw = routes.find(r => r.prefix === "0.0.0.0/0" && r.interface === i.name);
      const l = i.lease ?? null, v6 = ipv6Of(st, i.name);
      return {...(v6 ? {ipv6: v6} : {}), ...(l?.domain ? {domain: l.domain} : {}), name: i.name, status: i.status, mac: i.mac ?? null, source: i.dhcp ? "dhcp" : "static", address: ip, mask: prefix === null ? null : prefixMask(+prefix), gateway: gw ? gw.nextHop : null,
        ...(i.dhcp ? {dhcp: l ? {state: l.state, server: l.server ?? null, leaseSeconds: l.lease ?? null, obtained: l.bound ?? null, renewIn: l.t1 === undefined || l.t1 === null ? null : l.t1 - now, rebindIn: l.t2 === undefined || l.t2 === null ? null : l.t2 - now, expiresIn: l.remaining ?? null} : {state: "idle"}} : {})};
    });
    const json = {host: ctx.device, adapters, dnsServers: servers};
    const text = [`IP configuration for ${ctx.device}`, ...adapters.flatMap(a => {
      const d = a.dhcp, row = (k, v) => `  ${k.padEnd(18, ".")} ${v}`;
      return ["", `Adapter ${a.name}${a.status === "up" ? "" : ` (${a.status})`}`,
        ...(all ? [row("Address source ", a.source === "dhcp" ? "DHCP" : "static"), ...(a.mac ? [row("MAC address ", a.mac)] : [])] : []),
        ...(a.ipv6 ? [row("Link-local IPv6 ", a.ipv6.linkLocal), ...a.ipv6.addresses.map(x => row("IPv6 address ", x.split("/")[0]))] : []),
        ...(a.domain ? [row("DNS suffix ", a.domain)] : []),
        row("IPv4 address ", a.address ?? (d ? `none yet (DHCP ${d.state})` : "none")), ...(a.mask ? [row("Subnet mask ", a.mask)] : []), ...gatewayRows(row, a),
        ...(all && d && d.state !== "idle" && d.server ? [row("DHCP state ", d.state), row("DHCP server ", d.server), row("Lease time ", d.leaseSeconds === null ? "" : `${d.leaseSeconds} s`),
          row("Lease expires in ", left(d.expiresIn)), row("Renew in (T1) ", left(d.renewIn)), row("Rebind in (T2) ", left(d.rebindIn))] : all && d ? [row("DHCP state ", d.state)] : [])];
    }), ...(all ? ["", `DNS servers: ${servers.length ? servers.map(s => `${s.address} (${s.source === "dhcp" ? "from DHCP" : "configured"})`).join(", ") : "none"}`] : [])].join("\n");
    return {json, text};
  },
  "show.ipv6config": ctx => {
    const st = ctx.state(), adapters = (st.addresses6 || []).map(a => ({name: a.interface, ...ipv6Of(st, a.interface)}));
    const row = (k, v) => `  ${k.padEnd(18, ".")} ${v}`;
    const text = adapters.length ? [`IPv6 configuration for ${ctx.device}`, ...adapters.flatMap(a => ["", `Adapter ${a.name}`, row("Link-local IPv6 ", a.linkLocal),
      ...a.addresses.map(x => row("IPv6 address ", x)), row("Default gateway ", a.gateway ?? ""),
      ...(ctx.state().dhcp6 || []).filter(d => d.interface === a.name && d.mode === "client").flatMap(d => [...(d.dns ? [row("DNS server ", d.dns)] : []), ...(d.domain ? [row("DNS suffix ", d.domain)] : [])])])].join("\n") : "IPv6 is not set up on this computer.";
    return {json: {host: ctx.device, adapters}, text};
  },
  "show.netstat": (ctx, values, param) => {
    const all = !!param, open = ctx.backend.sockets?.(ctx.device) ?? {connections: [], tcp: [], udp: []};
    const connections = [...open.connections, ...(ctx.session?.connections?.(ctx.device) ?? [])];
    const rows = [...connections.map(c => ["TCP", `${c.localAddress}:${c.localPort}`, `${c.remoteAddress}:${c.remotePort}`, c.state + (c.cwnd ? `  Congestion window ${c.cwnd} segments, slow-start threshold ${c.ssthresh == null ? "not set" : c.ssthresh + " segments"}` : "")]),
      ...(all ? [...open.tcp.map(p => ["TCP", `0.0.0.0:${p}`, "0.0.0.0:0", "LISTENING"]), ...open.udp.map(p => ["UDP", `0.0.0.0:${p}`, "*:*", ""])] : [])];
    const lines = [["Proto", "Local address", "Foreign address", "State"], ...rows];
    const wide = [1, 2].map(k => Math.max(...lines.map(r => r[k].length)) + 3);
    const json = {connections, ...(all ? {listening: {tcp: open.tcp, udp: open.udp}} : {})};
    return {json, text: ["Active connections", "", ...lines.map(([p, l, f, st]) => `  ${p.padEnd(7)}${l.padEnd(wide[0])}${f.padEnd(wide[1])}${st}`.trimEnd()), ...(param === "ids" ? ["", "Process numbers are not simulated."] : [])].join("\n")};
  },
};
