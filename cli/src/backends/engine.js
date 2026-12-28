// Engine backend: the configuration model <-> one node of an OpenPacketRouter spec (docs/spec-format.md).
//
//   engineBackend(spec)                        keeps the spec in memory (terminal program, tests)
//   engineBackend({spec: () => s, setSpec})    a host that owns the spec (Studio); see the options below
//
// Options (all optional): spec() / setSpec(newSpec) -> errors[] (host-owned spec), cut: Set of link indexes that are unplugged (or a function
// returning it) and setCut(set) (the host's cable cut: held down, shown as `down`, never written to the spec), network() -> the host's live Network
// (the CLI then reads all state from it and runs ping/traceroute/dhcp... on it), state(device) and run(action) (older hooks that replace
// network()), save(spec), onReload(device). Without network/state/run the backend keeps its own live Network (see network() below).
// The full contract is in docs/cli-design.md ("Host contract").
//
// The mapping: interface addresses <-> ifaces, static routes <-> routes (0.0.0.0/0 <-> gw), switchport settings <->
// vlans, spanning tree <-> stp, shutdown on a switch port <-> blocked, shutdown elsewhere (SVI, port-channel, router/host interface) <-> shutdown, description <-> descriptions, shaping <-> the cable's shape/shapeBack,
// helper addresses <-> services.dhcpRelay, DNS / DHCP pools / TCP echo <-> services.*.

import {dtp, addr6, spec as specMod, models, management as wire, dhcp as dhcpMod, logbus as logMod, cdp as cdpMod, pdu as pduMod, files, tftp, apps, deviceClock, ftp, duplex as duplexMod, socketsMod, gre as greMod, hostwall, netmgmt, vtp as vtpMod, qos as qosMod} from "../engine-modules.js";
const PC_FILE_LIMIT = 100000;   // characters in one of a computer's text files
const {validateSpec, loadSpec, ACTIONS, applySpec, pinMacs} = specMod;   // (applySpec: engine/src/live.js, re-exported by spec.js so a bundler needs no extra module)
const {parseCidr6, intToIp6, ip6ToInt, inSubnet6} = addr6;
import {createSession} from "../session.js";
import {TUNNEL} from "../tunnel.js";
import {wanFromSpec, wanToSpec} from "../wan.js";
import {qosFromSpec, qosToSpec} from "../qos.js";
import {loadCrypto, cryptoSpec} from "../ipsec.js";
import {runningConfig} from "../render.js";
import {publicConfig} from "../management.js";
import {dot1xFromSpec, dot1xToSpec} from "../dot1x.js";
import {snoopingSpec, snoopingModel} from "../l2sec.js";
const {captureStartup, bootSpec, factoryNode, hostnameOf, isBareModel, withFactoryDefaults, hasVlanDat, rewriteVlanDat} = wire;
// Port security in the CLI model: {enabled, max, violation, sticky, addresses: [mac], stickyAddresses: [mac]}; in the spec the same keys, with
// `enabled` only written when false (a spec written before the feature existed has no `enabled`: it is on), and a violation mode only when it is not the
// engine's own default ("protect" in a spec; the CLI default for a port that enables the feature is "shutdown", written out).
const agingOf = c => ({...(c.agingTime ? {agingTime: c.agingTime} : {}), ...(c.agingType === "inactivity" ? {agingType: c.agingType} : {}), ...(c.agingStatic ? {agingStatic: true} : {})});
const portSecModel = c => ({enabled: c.enabled !== false, max: c.max, violation: c.violation ?? "protect", ...(c.sticky ? {sticky: true} : {}), ...agingOf(c), ...(c.addresses?.length ? {addresses: [...c.addresses]} : {}), ...(c.stickyAddresses?.length ? {stickyAddresses: [...c.stickyAddresses]} : {})});
const portSecSpec = c => ({max: c.max ?? 1, violation: c.violation ?? "shutdown", ...(c.enabled === false ? {enabled: false} : {}), ...(c.sticky ? {sticky: true} : {}), ...agingOf(c), ...(c.addresses?.length ? {addresses: [...c.addresses]} : {}), ...(c.stickyAddresses?.length ? {stickyAddresses: [...c.stickyAddresses]} : {})});
const managementKey = "openpacketrouter:management", startupKey = "openpacketrouter:startup-config";
import * as M from "../model.js";
import {portToSpec, defaultEntry, membersOf} from "../switchport.js";
import {maskToPrefix, prefixToMask, isIp} from "../types.js";

const clone = o => JSON.parse(JSON.stringify(o));
const ref = (dev, port) => `${dev}:${port}`;

/** The model's per-interface OSPF settings -> the spec's {name: {type, priority, cost, hello, dead, retransmit}}. */
function ospfIfSpec(all) {
  const out = {};
  for (const [p, {config: c, timers: {config: t}}] of Object.entries(all)) {
    const r = {};
    for (const k of ["authentication", "authenticationKey", "messageDigestKeys", "messageDigestYoungest"]) if (c[k] !== undefined) r[k] = clone(c[k]);
    if (c["network-type"]) r.type = c["network-type"] === "POINT_TO_POINT_NETWORK" ? "point-to-point" : "broadcast";
    if (c.priority !== undefined) r.priority = c.priority;
    if (c.metric !== undefined) r.cost = c.metric;
    if (t["hello-interval"] !== undefined) r.hello = t["hello-interval"];
    if (t["dead-interval"] !== undefined) r.dead = t["dead-interval"];
    if (t["retransmission-interval"] !== undefined) r.retransmit = t["retransmission-interval"];
    if (Object.keys(r).length) out[p] = r;
  }
  return out;
}
/** spec `secondary` {interface: ["a.b.c.d/len"]} <-> the further addresses of each interface. */
function secondaryFromSpec(m, n) {
  if (n.kind !== "router" && n.kind !== "switch") return;
  for (const [name, list] of Object.entries(n.secondary || {})) M.iface(m, name)[M.SECONDARY] = list.map(c => { const [ip, p] = c.split("/"); return {ip, prefixLength: +p}; });
}
/** After the interfaces are written to `n`: an interface with further addresses is listed, with its first address or with none. */
function secondaryToSpec(ifs, n) {
  for (const [p, ifc] of Object.entries(ifs)) if (M.secondariesOf(ifc).length) {
    (n.secondary ||= {})[p] = M.secondariesOf(ifc).map(a => `${a.ip}/${a.prefixLength}`);
    (n.ifaces ||= {})[p] ??= null;
  }
}
/** services.dhcpRelay -> the model's helper addresses per interface ({server, clients?} or {helpers: {iface: [servers]}}). */
function relayFromSpec(m, relay, allIfaces) {
  if (relay.helpers) for (const [c, list] of Object.entries(relay.helpers)) for (const s of list) M.relayHelpers(m, c).push(s);
  else for (const c of relay.clients || allIfaces) M.relayHelpers(m, c).push(relay.server);
}
/** The model's helper addresses -> services.dhcpRelay: the plain {server, clients} form when every relayed interface has the same one server, else {helpers}. Undefined when nothing relays. */
function relayToSpec(m) {
  const relay = Object.entries(M.relayInterfaces(m)).filter(([, e]) => e.config["helper-address"].length);
  if (!relay.length) return undefined;
  const sets = new Set(relay.map(([, e]) => JSON.stringify([...e.config["helper-address"]].sort())));
  return sets.size === 1 && relay[0][1].config["helper-address"].length === 1
    ? {server: relay[0][1].config["helper-address"][0], clients: relay.map(([p]) => p)}
    : {helpers: Object.fromEntries(relay.map(([p, e]) => [p, [...e.config["helper-address"]]]))};
}

/** Ports of a device: switch ports come from the cables; IP devices have their interfaces (plus any cabled name). */
export function portsOf(spec, device) {
  const n = spec.nodes.find(x => x.name === device); if (!n) return [];
  const cabled = [];
  for (const l of spec.links) for (const r of l.slice(0, 2)) if (typeof r === "string" && r.startsWith(device + ":")) cabled.push(r.slice(device.length + 1));
  const own = models.nodeModelPorts(n).map(p => p.name);   // a hardware model's fixed ports come first, in the model's order, cabled or not
  const channels = Object.keys(n.channels || {});   // a switch's port-channels, after its ports
  return [...new Set([...own, ...(n.kind === "switch" ? [...cabled, ...Object.keys(n.ifaces || {}), ...Object.keys(n.ifaces6 || {}), ...(n.slaac || []), ...channels] : [...cabled, ...Object.keys(n.ifaces || {}), ...Object.keys(n.ifaces6 || {}), ...(n.slaac || []), ...Object.keys(n.ra || {}), ...Object.keys(n.dhcp6 || {})])])];   // then cable order: stable
}
const linkIndex = (spec, device, port) => spec.links.findIndex(l => l[0] === ref(device, port) || l[1] === ref(device, port));

// ---------------------------------------------------------------- spec node -> model

/** The services, routing protocols and backup gateways of a router, host, server or Layer 3 switch -> the model. */
function loadServices(m, n) {
    const sv = n.services || {}, out = M.services(m);
    for (const key of ["radius", "tacacs", "tftp", "ftp", "mail", "monitor", "netflow", "traffic", "multicast"]) if (sv[key]) out[key] = clone(sv[key]);
    if (sv.dns) out.dns = {enabled: true, hosts: {...sv.dns}, ...(sv.dnsRecords ? {records: clone(sv.dnsRecords)} : {})};
    if (sv.dhcpExcluded) out.dhcpExcluded = clone(sv.dhcpExcluded);
    if (sv.dhcpPing !== undefined) out.dhcpPing = sv.dhcpPing;
    if (sv.dhcpRelayTrustAll) out.dhcpRelayTrustAll = true;
    for (const p of sv.dhcpRelayTrusted || []) M.iface(m, p)["openpacketrouter:dhcp-relay-trusted"] = true;
    if (n.nameServer) out.nameServer = n.nameServer;
    if (sv.dhcp) {
      const pool = p => ({...(p.range ? {range: [...p.range]} : {}), ...(p.mask ? {netmask: p.mask} : {}),
        ...(p.router ? {"default-router": p.router} : {}), ...(p.dns ? {"dns-server": p.dns} : {}), ...(p.lease !== undefined ? {lease: p.lease} : {}), ...(p.option150 ? {option150: p.option150} : {}), ...(p.domain ? {domain: p.domain} : {})});
      const pools = {}, all = [sv.dhcp, ...(sv.dhcp.pools || [])];
      all.forEach((p, i) => {   // a pool without a name is POOL<position>; a given name that another pool's default would take makes that one POOL<position>-<n>
        let name = p.name ?? `POOL${i + 1}`; for (let k = 2; name in pools; k++) name = `${p.name ?? `POOL${i + 1}`}-${k}`;
        pools[name] = pool(p);
      });
      out["dhcp-server"] = {pools};
    }
    if (n.pendingPools) {
      const pools = Object.entries(out["dhcp-server"]?.pools || {});
      for (const {index, name, settings} of n.pendingPools) pools.splice(index, 0, [name, clone(settings)]);
      out["dhcp-server"] = {pools: Object.fromEntries(pools)};
    }
    if (sv.dhcpRelay && n.kind !== "switch") relayFromSpec(m, sv.dhcpRelay, Object.keys(n.ifaces || {}));
    if (sv.tcp) out.tcp = {...sv.tcp};
    if (sv.certificate) out.certificate = sv.certificate;
    if (sv.hostFirewall) out.hostFirewall = clone(sv.hostFirewall);
    for (const key of ["balancer", "filter", "mqtt"]) if (sv[key]) out[key] = clone(sv[key]);
    if (n.iot) out.iot = clone(n.iot);
    if (sv.webProxy) out.webProxy = sv.webProxy;
    if (sv.http) out.http = {...sv.http};
    if (sv.ntp) out.ntp = sv.ntp;
    if (sv.syslog) out.syslog = true;
    if (n.telephony) out.telephony = clone(n.telephony);
    if (n.lldp) out.lldp = {...n.lldp};
    if (n.vrrp || n.pendingVrrp) out.vrrp = [...(n.vrrp || []), ...(n.pendingVrrp || [])].map(g => ({...g}));
    if (n.hsrp) { out.hsrp = n.hsrp.map(g => ({...g, ...(g.track ? {track: g.track.map(t => ({...t}))} : {})})); for (const g of n.hsrp) if (g.version === 2) (out.hsrpVersion ||= {})[g.iface] = 2; }
    for (const g of n.pendingHsrp || []) {
      if (g.version === 2) (out.hsrpVersion ||= {})[g.iface] = 2;
      if (g.group !== undefined) (out.hsrp ||= []).push(clone(g));
    }
    if (n.nat) {
      out.nat = {...(n.nat.overload ? {overload: n.nat.overload === true ? true : {...n.nat.overload}} : {}), ...(n.nat.static?.length ? {static: n.nat.static.map(x => ({...x}))} : {}),
        ...(n.nat.pools && Object.keys(n.nat.pools).length ? {pools: clone(n.nat.pools)} : {}), ...(n.nat.dynamic?.length ? {dynamic: clone(n.nat.dynamic)} : {})};
      if (n.nat.timeouts) out.nat.timeouts = clone(n.nat.timeouts);
      if (!Object.keys(out.nat).length) delete out.nat;
      for (const side of ["inside", "outside"]) for (const ifn of n.nat[side] || []) M.iface(m, ifn)["openpacketrouter:nat"] = side;
    }
    if (n.firewall) {
      const f = n.firewall;
      out.firewall = {...(f.stateful === false ? {stateless: true} : {}), ...(f.policy?.length ? {policy: clone(f.policy)} : {}), ...(f.ids ? {ids: {...f.ids}} : {})};
      if (!Object.keys(out.firewall).length) delete out.firewall;
      for (const [ifn, z] of Object.entries(f.zones || {})) M.iface(m, ifn)["openpacketrouter:zone"] = z;
    }
    if (n.rip) { const {networks, passive, timers, splitHorizon, triggered, version} = n.rip;
      out.rip = {networks: [...networks], ...(version !== undefined ? {version} : {}), ...(passive ? {passive: [...passive]} : {}), ...(timers ? {timers: {...timers}} : {}),
        ...(splitHorizon !== undefined ? {splitHorizon} : {}), ...(triggered !== undefined ? {triggered} : {})}; }
    if (n.ripng) { const {networks, passive, timers, splitHorizon, triggered} = n.ripng;
      out.ripng = {networks: [...networks], ...(passive ? {passive: [...passive]} : {}), ...(timers ? {timers: {...timers}} : {}),
        ...(splitHorizon !== undefined ? {splitHorizon} : {}), ...(triggered !== undefined ? {triggered} : {})}; }
    if (n.eigrp) {   // per-interface settings live on the interface (they can be typed before router eigrp); the rest under services
      const {interfaces, ...rest} = JSON.parse(JSON.stringify(n.eigrp));
      out.eigrp = rest;
      for (const [ifn, o] of Object.entries(interfaces || {})) { const ifc = M.iface(m, ifn); if (o.bandwidth !== undefined) ifc["openpacketrouter:bandwidth"] = o.bandwidth; if (o.hello !== undefined || o.hold !== undefined) ifc["openpacketrouter:eigrp"] = {asn: n.eigrp.asn, ...(o.hello !== undefined ? {hello: o.hello} : {}), ...(o.hold !== undefined ? {hold: o.hold} : {})}; }
    }
    if (n.bgp) out.bgp = JSON.parse(JSON.stringify({networks: [], ...n.bgp, neighbors: n.bgp.neighbors.map(x => ({...x}))}));
    if (n.ospf6) { out.ospf6 = {...(n.ospf6.defaultOriginate ? {defaultOriginate: n.ospf6.defaultOriginate} : {}), ...(n.ospf6.routerId ? {routerId: n.ospf6.routerId} : {}), ...(n.ospf6.processId !== undefined ? {processId: n.ospf6.processId} : {}), interfaces: JSON.parse(JSON.stringify(n.ospf6.interfaces))};
      const pas = Object.entries(out.ospf6.interfaces).filter(([, c]) => c.passive).map(([ifn]) => ifn); for (const ifn of pas) delete out.ospf6.interfaces[ifn].passive; if (pas.length) out.ospf6.passive = pas; }
    if (n.pendingOspf6) out.ospf6 = {...clone(n.pendingOspf6), interfaces: {}};
    const ospf = n.ospf ?? n.pendingOspf;
    if (ospf) {
      const o = M.ospf(m, true);
      if (ospf.routerId) o.global.config["router-id"] = ospf.routerId;
      if (ospf.processId !== undefined) o.global.config["openpacketrouter:process-id"] = ospf.processId;
      if (ospf.defaultOriginate) o.global.config["openpacketrouter:default-originate"] = ospf.defaultOriginate;
      if (ospf.maximumPaths !== undefined) o.global.config.maximumPaths = ospf.maximumPaths;
      // an area may be written as 1 or 0.0.0.1 in a project: the commands work with the dotted form
      if (ospf.areas !== undefined) for (const [area, c] of Object.entries(ospf.areas)) {
        const id = /^\d+$/.test(area) ? [24, 16, 8, 0].map(b => (+area >>> b) & 255).join(".") : area;
        o.global.config.areas ||= {}; o.global.config.areas[id] = {...o.global.config.areas[id], ...clone(c)};
      }
      if (ospf.referenceBandwidth !== undefined) o.global.config["openpacketrouter:reference-bandwidth"] = ospf.referenceBandwidth;
      o["openpacketrouter:networks"].push(...ospf.networks);
      for (const r of ospf.redistribute || []) o["openpacketrouter:redistribute"].push({...r});
      for (const r of ospf.ranges || []) o["openpacketrouter:ranges"].push({...r});
      for (const p of ospf.passive || []) M.ospfIf(m, p).config.passive = true;
    }
    for (const [p, c] of Object.entries({...n.ospfInterfaces, ...ospf?.interfaces})) {
      const e = M.ospfSettings(m, p), t = e.timers.config;
      for (const k of ["authentication", "authenticationKey", "messageDigestKeys", "messageDigestYoungest"]) if (c[k] !== undefined) e.config[k] = clone(c[k]);
      if (c.type) e.config["network-type"] = c.type === "point-to-point" ? "POINT_TO_POINT_NETWORK" : "BROADCAST_NETWORK";
      if (c.cost !== undefined) e.config.metric = c.cost;
      if (c.priority !== undefined) e.config.priority = c.priority;
      if (c.hello !== undefined) t["hello-interval"] = c.hello;
      if (c.dead !== undefined) t["dead-interval"] = c.dead;
      if (c.retransmit !== undefined) t["retransmission-interval"] = c.retransmit;
    }
}


export function modelFromSpec(spec, device, {cut = new Set()} = {}) {
  const n = withFactoryDefaults(spec).nodes.find(x => x.name === device);
  if (!n) throw new Error(`No device named ${device}`);
  const m = M.emptyModel(hostnameOf(n));
  if (n.management !== undefined) m[managementKey] = clone(n.management);
  if (Object.hasOwn(n, "startupConfig")) m[startupKey] = clone(n.startupConfig);
  const ports = portsOf(spec, device);
  for (const p of ports) M.iface(m, p);
  for (const key of ["wlan", "wifi", "range", "pos", "wlc", "controller", "powerAdapter"]) if (n[key] !== undefined) M.services(m)[key] = clone(n[key]);

  for (const [p, settings] of Object.entries(n.ethernet || {})) M.iface(m, p)["openpacketrouter:ethernet"] = {...settings};
  for (const [p, text] of Object.entries(n.descriptions || {})) M.iface(m, p).config.description = text;
  for (const p of n.shutdown || []) M.iface(m, p).config.enabled = false;   // an SVI, a port-channel, a router or host interface (a switch's ports: blocked, below)
  for (const [p, t] of Object.entries(n.tunnels || {})) M.iface(m, p)[TUNNEL] = clone(t);
  loadCrypto(m, n.crypto);
  wanFromSpec(m, n);
  if (n.ipv6UnicastRouting !== undefined) m.ipv6UnicastRouting = n.ipv6UnicastRouting;
  for (const [name, r] of Object.entries(n.ra || {})) M.ipv6(M.iface(m, name))["router-advertisement"] = {config: {...r, ...(r.prefix ? {prefix: parseCidr6(r.prefix).cidr} : {})}};
  if (n.dad) M.services(m).dad = true;
  for (const [name, address] of Object.entries(n.ifaces6 || {})) {
    const ifc = M.iface(m, name), c = parseCidr6(address);
    M.ipv6(ifc).addresses.address[c.ip] = {config: {ip: c.ip, "prefix-length": c.prefix}};
    if (n.kind === "switch" && !/^vlan\d+$/.test(name)) ifc["openpacketrouter:routed"] = true;
  }
  for (const name of n.slaac || []) { const v6 = M.ipv6(M.iface(m, name)); v6.config = {...v6.config, autoconfig: true}; }
  for (const name of n.ipv6Enable || []) {
    const ifc = M.iface(m, name), v6 = M.ipv6(ifc); v6.config = {...v6.config, "openpacketrouter:enable": true};
    if (n.kind === "switch" && !/^vlan\d+$/.test(name)) ifc["openpacketrouter:routed"] = true;
  }
  for (const [name, address] of Object.entries(n.linkLocal6 || {})) { const v6 = M.ipv6(M.iface(m, name)); v6.config = {...v6.config, "openpacketrouter:link-local": address}; }
  for (const [dst, via, distance, out] of [...(n.routes6 || []), ...(n.gw6 ? [["::/0", n.gw6]] : [])]) {
    const prefix = parseCidr6(dst).cidr, hop = via === null ? null : intToIp6(ip6ToInt(via));
    M.addStatic6(m, prefix, hop, distance, out);
  }
  dot1xFromSpec(m, n);
  if (n.kind === "switch") {
    if (n.ipRouting !== undefined) M.services(m).ipRouting = n.ipRouting;
    for (const p of n.blocked || []) M.iface(m, p).config.enabled = false;
    for (const [p, c] of Object.entries(n.poe || {})) M.iface(m, p)["openpacketrouter:poe"] = {...c};
    for (const cn of n.shutdown || []) for (const p of n.channels?.[cn]?.ports || []) M.iface(m, p).config.enabled = false;   // a shut port-channel's members are shut
    if (n.agingTime !== undefined) M.fdb(m)["mac-aging-time"] = n.agingTime;
    if (n.staticMacs) M.fdb(m)["openpacketrouter:static"] = n.staticMacs.map(e => ({...e}));
    if (n.forwardLldp) M.services(m).forwardLldp = true;
    if (n.igmp) M.services(m).igmp = clone(n.igmp);
    if (n.vtp) M.services(m).vtp = clone(n.vtp);
    if (n.monitor) m.monitor = JSON.parse(JSON.stringify(n.monitor));
    if (n.dhcpSnooping) snoopingModel(m, n.dhcpSnooping);
    // a Layer 3 switch: SVIs (vlanN with an address) and static routes
    secondaryFromSpec(m, n);
    for (const [name, a] of Object.entries(n.ifaces || {})) {
      if (!/^vlan\d+$/.test(name)) M.iface(m, name)["openpacketrouter:routed"] = true;   // a routed port (`no switchport`)
      if (a === null) continue;
      if (a === "dhcp") { M.ipv4(M.iface(m, name)).config["dhcp-client"] = true; continue; }   // an SVI that asks DHCP for its address
      const [ip, pl] = a.split("/"); M.ipv4(M.iface(m, name)).addresses.address[ip] = {config: {ip, "prefix-length": +pl}};
    }
    if (n.services?.dhcpRelay) relayFromSpec(m, n.services.dhcpRelay, Object.keys(n.ifaces || {}));
    for (const [dst, via, distance, out] of n.routes || []) {
      const r = M.statics(m)[dst] ||= {prefix: dst, config: {prefix: dst}, "next-hops": {"next-hop": {}}};
      r["next-hops"]["next-hop"][via] = {index: via, config: {index: via, "next-hop": via, ...(distance !== undefined && distance !== null ? {distance} : {}), ...(out ? {interface: out} : {})}};
    }
    if (n.gw) { const r = M.statics(m)["0.0.0.0/0"] ||= {prefix: "0.0.0.0/0", config: {prefix: "0.0.0.0/0"}, "next-hops": {"next-hop": {}}}; r["next-hops"]["next-hop"][n.gw] = {index: n.gw, config: {index: n.gw, "next-hop": n.gw}}; }
    for (const id of n.vlanIds || []) M.vlans(m)[id] = {"vlan-id": +id, config: {"vlan-id": +id}};
    for (const [id, name] of Object.entries(n.vlanNames || {})) M.vlans(m)[id] = {"vlan-id": +id, config: {"vlan-id": +id, name}};
    if (n.vlanDb) {   // the explicit VLAN database: the whole truth (engine/src/vlandb.js)
      m["openpacketrouter:vlan-database"] = true;
      for (const [id, e] of Object.entries(n.vlanDb)) M.vlans(m)[id] = {"vlan-id": +id, config: {"vlan-id": +id, ...(e.name !== undefined ? {name: e.name} : {}), ...(e.state === "suspend" ? {status: "SUSPENDED"} : {}), ...(e.shutdown ? {"openpacketrouter:shutdown": true} : {})}};
    }
    const defMode = models.defaultSwitchportMode(n);
    if (defMode) m["openpacketrouter:default-port-mode"] = defMode;
    const MODES = {access: "ACCESS", trunk: "TRUNK", "dynamic-auto": "DYNAMIC_AUTO", "dynamic-desirable": "DYNAMIC_DESIRABLE"};
    for (const [p, c] of Object.entries(n.vlans || {})) {
      const sv = M.switchedVlan(M.iface(m, p)), mode = c.mode ?? (c.trunk ? "trunk" : "access");
      if (!(c.mode && c.mode === defMode)) sv["interface-mode"] = MODES[mode];   // the port's default mode is not a setting
      if (c.access !== undefined) sv["access-vlan"] = c.access; else if (!c.mode) sv["access-vlan"] = 1;
      if (Array.isArray(c.trunk)) sv["trunk-vlans"] = [...c.trunk];
      if (c.native !== undefined) sv["native-vlan"] = c.native;
      if (c.nonegotiate) sv["openpacketrouter:nonegotiate"] = true;
      if (c.voice !== undefined) sv["openpacketrouter:voice-vlan"] = c.voice;
    }
    // a member with no settings of its own follows its port-channel; a channel with none takes its members' when they agree (engine/src/network.js addChannel)
    for (const [cn, c] of Object.entries(n.channels || {})) {
      const entries = c.ports.map(p => n.vlans?.[p]), from = n.vlans?.[cn] ? cn : entries[0] && entries.every(e => e && dtp.bundleCompatible(e, entries[0], models.defaultSwitchportMode(n))) ? c.ports[0] : null;
      const sv = from && M.switchedVlan(M.iface(m, from), false);
      if (sv) for (const p of [cn, ...c.ports]) if (p !== from && !n.vlans?.[p]) (M.iface(m, p).ethernet ||= {})["switched-vlan"] = {config: clone(sv)};
    }
    for (const [p, c] of Object.entries(n.portSecurity || {})) M.iface(m, p)["openpacketrouter:port-security"] = portSecModel(c);
    if (n.errdisable) M.services(m).errdisable = JSON.parse(JSON.stringify(n.errdisable));
    for (const [p, c] of Object.entries(n.stormControl || {})) M.iface(m, p)["openpacketrouter:storm-control"] = {broadcast: {...c.broadcast}};
    for (const [p, v] of Object.entries(n.channelProtocol || {})) M.iface(m, p)["openpacketrouter:channel-protocol"] = v;
    for (const [cn, c] of Object.entries(n.channels || {})) {   // port-channels: members point at the channel, the channel is an interface (Po1)
      const po = M.iface(m, cn); po.config.type = "ieee8023adLag"; po.aggregation = {config: {"lag-type": c.mode === "on" ? "STATIC" : ["desirable", "auto"].includes(c.mode) ? "PAGP" : "LACP"}};
      for (const p of c.ports) { M.setLag(M.iface(m, p), cn); if (c.mode && c.mode !== "active") M.iface(m, p)["openpacketrouter:channel-mode"] = c.mode; if (c.nonSilent) M.iface(m, p)["openpacketrouter:channel-non-silent"] = true; }
      if (c.rate === "fast") M.lacpInterval(m, cn).interval = "FAST";
    }
    if (n.stp) {
      const g = M.stpGlobal(m); g["enabled-protocol"] = [{rstp: "RSTP", pvst: "PVST", "rapid-pvst": "RAPID_PVST"}[n.stp.mode] ?? "STP"];
      const map = {priority: "bridge-priority", hello: "hello-time", maxAge: "max-age", forwardDelay: "forwarding-delay", mac: "openpacketrouter:bridge-address"};
      for (const [k, leaf] of Object.entries(map)) if (n.stp[k] !== undefined) g[leaf] = n.stp[k];
      if (n.stp.autoEdge === false) g["openpacketrouter:auto-edge"] = false;
      if (n.stp.portfastDefault) g["openpacketrouter:portfast-default"] = true;
      if (n.stp.bpduGuardDefault) g["openpacketrouter:bpduguard-default"] = true;
      if (n.stp.loopGuardDefault) g["openpacketrouter:loopguard-default"] = true;
      for (const [vid, v] of Object.entries(n.stp.vlans || {})) {   // per-VLAN settings (pvst, rapid-pvst): priority, per-port cost and port priority
        const e = M.vlanSettings(m, true)[vid] = {};
        if (v.priority !== undefined) e["bridge-priority"] = v.priority;
        if (v.cost) e.cost = {...v.cost};
        if (v.portPriority) e["port-priority"] = {...v.portPriority};
      }
      for (const [p, v] of Object.entries(n.stp.cost || {})) M.stpPort(m, p).cost = v;
      for (const [p, v] of Object.entries(n.stp.portPriority || {})) M.stpPort(m, p)["port-priority"] = v;
      for (const [p, v] of Object.entries(n.stp.edge || {})) M.stpPort(m, p)["edge-port"] = v ? "EDGE_ENABLE" : "EDGE_DISABLE";
      for (const [p, v] of Object.entries(n.stp.bpduGuard || {})) if (v) M.stpPort(m, p)["openpacketrouter:bpdu-guard"] = true;
      for (const [p, v] of Object.entries(n.stp.rootGuard || {})) if (v) M.stpPort(m, p)["openpacketrouter:root-guard"] = true;
      for (const [p, v] of Object.entries(n.stp.loopGuard || {})) M.stpPort(m, p)["openpacketrouter:loop-guard"] = v;
    }
  } else {
    secondaryFromSpec(m, n);
    for (const [name, a] of Object.entries(n.ifaces || {})) {
      const v4 = M.ipv4(M.iface(m, name));
      if (a === null) continue;   // exists, no address
      if (a === "negotiated") M.iface(m, name)["openpacketrouter:negotiated"] = true;
      else if (a === "dhcp") v4.config["dhcp-client"] = true;
      else { const [ip, p] = a.split("/"); v4.addresses.address[ip] = {config: {ip, "prefix-length": +p}}; }
    }
    for (const [name, cfg] of Object.entries(n.dhcp6 || {})) M.iface(m, name)["openpacketrouter:dhcp6"] = {...cfg};
    if (n.dhcp6Pools) (m["openpacketrouter:services"] ||= {}).dhcp6Pools = clone(n.dhcp6Pools);
    const st = M.statics(m);
    const addRoute = (prefix, via, distance, out) => {
      const r = st[prefix] ||= {prefix, config: {prefix}, "next-hops": {"next-hop": {}}};
      r["next-hops"]["next-hop"][via] = {index: via, config: {index: via, "next-hop": via, ...(distance !== undefined && distance !== null ? {distance} : {}), ...(out ? {interface: out} : {})}};
    };
    for (const [dst, via, distance, out] of n.routes || []) addRoute(dst, via, distance, out);
    if (n.gw) addRoute("0.0.0.0/0", n.gw);
    loadServices(m, n);
  }
  for (const p of n.nativeSubinterfaces || []) M.iface(m,p).native = true;
  for (const [p, v] of Object.entries(n.subifVlan || {})) M.iface(m,p)["openpacketrouter:vlan"] = v;
  if (n.kind === "switch") {
    loadServices(m,n);
    for (const [p,dirs] of Object.entries(n.lldpPorts || {})) for (const d of dirs) M.iface(m,p)["lldp-"+d] = true;
  }
  if (n.kind === "router" || n.kind === "switch") {   // CDP (engine/src/cdp.js): a hardware-model device runs it unless cdp is false
    const c = cdpMod.cdpConfig(n, !!n.model), o = n.cdp && typeof n.cdp === "object" ? n.cdp : {};
    if (c) { M.services(m).cdp = {...(o.timer !== undefined ? {timer: o.timer} : {}), ...(o.holdtime !== undefined ? {holdtime: o.holdtime} : {})}; for (const p of o.disabled || []) M.iface(m, p)["openpacketrouter:cdp-disabled"] = true; }
    else if (n.model) M.services(m).cdp = false;
  }
  for (const key of ["acl", "acl6"]) if (n[key]) {
    M.services(m)[key] = {lists: clone(n[key].lists || {}), ...(n[key].standard?.length ? {standard: [...n[key].standard]} : {})};
    for (const [ifn, b] of Object.entries(n[key].bind || {})) M.iface(m, ifn)[`openpacketrouter:${key}`] = {...b};
  }
  qosFromSpec(m, n.qos);
  if (models.autoMdixOf(n)) M.services(m).autoMdix = true;   // (a hardware model has a default, models.js) cables (engine/src/cable.js): the port media, and a serial port's clock rate and framing
  if (models.modelOf(n)) M.services(m).hardware = {model: n.model, ...(n.modules && {modules: n.modules}), autoMdix: models.modelOf(n).autoMdix, media: Object.fromEntries(models.nodeModelPorts(n).map(p => [p.name, p.media]))};   // fixed hardware: not a setting (cli/src/render.js prints it as a comment)
  for (const [p, v] of Object.entries(n.media || {})) M.iface(m, p)["openpacketrouter:media"] = v;
  for (const [p, v] of Object.entries(n.clockRate || {})) M.iface(m, p)["openpacketrouter:clock-rate"] = v;
  for (const [p, v] of Object.entries(n.bandwidth || {})) M.iface(m, p)["openpacketrouter:bandwidth"] = v;
  for (const [p, v] of Object.entries(n.arpTimeout || {})) M.iface(m, p)["openpacketrouter:arp-timeout"] = v;
  for (const [p, v] of Object.entries(n.encapsulation || {})) M.iface(m, p)["openpacketrouter:encapsulation"] = v;
  spec.links.forEach(l => {
    const o = l[3] || {};
    if (typeof l[0] === "string" && l[0].startsWith(device + ":") && o.shape) M.iface(m, l[0].split(":")[1])["openpacketrouter:shaper"] = {...o.shape};
    if (typeof l[1] === "string" && l[1].startsWith(device + ":") && o.shapeBack) M.iface(m, l[1].split(":")[1])["openpacketrouter:shaper"] = {...o.shapeBack};
    if (typeof l[0] === "string" && l[0].startsWith(device + ":") && o.loss) M.iface(m, l[0].split(":")[1])["openpacketrouter:loss"] = {...o.loss};
    if (typeof l[1] === "string" && l[1].startsWith(device + ":") && o.lossBack) M.iface(m, l[1].split(":")[1])["openpacketrouter:loss"] = {...o.lossBack};
    if (typeof l[2] === "number" && l[2] !== 1) for (const e of [0, 1]) if (typeof l[e] === "string" && l[e].startsWith(device + ":")) M.iface(m, l[e].split(":")[1])["openpacketrouter:delay"] = l[2];
  });
  for (const [prefix, via, label] of n.routeNames || []) {
    const h = M.statics(m)[prefix]?.["next-hops"]["next-hop"][via];
    if (h) h.config.label = label;
  }
  if (n.dhcpDisabled) m.dhcpDisabled = true;
  if (n.lacpPriority) m.lacpPriority = n.lacpPriority;
  for (const [port, opts] of Object.entries(n.portOptions || {})) M.iface(m, port).portOptions = {...opts};
  if (n.channelBalance) m.channelBalance = n.channelBalance;
  const gateway = n.defaultGateway !== undefined && M.statics(m)["0.0.0.0/0"]?.["next-hops"]["next-hop"][n.defaultGateway];
  if (gateway) gateway.config.gateway = true;
  return m;
}

// ---------------------------------------------------------------- model -> spec

/** The CDP settings of the model -> spec.cdp (engine/src/cdp.js): a model device runs CDP unless the key says false; any other runs it only when the key is there. */
function cdpToSpec(m, n, old) {
  if (old.kind !== "router" && old.kind !== "switch") return;
  const c = M.services(m).cdp, off = !c, disabled = Object.entries(M.interfaces(m)).filter(([, i]) => i["openpacketrouter:cdp-disabled"]).map(([p]) => p);
  if (models.modelOf(old)) { if (off) n.cdp = false; else if (Object.keys(c).length || disabled.length) n.cdp = {...c, ...(disabled.length ? {disabled} : {})}; }
  else if (!off) n.cdp = Object.keys(c).length || disabled.length ? {...c, ...(disabled.length ? {disabled} : {})} : true;
}

/** The model's services, routing protocols and backup gateways -> the spec node (which has its interfaces already). */
function saveServices(m, n, ifs) {
    const s = M.services(m), svc = {};
    if (s.nameServer) n.nameServer = s.nameServer;
    if (s.dns) {
      if (s.dns.enabled) { svc.dns = {...s.dns.hosts}; if (s.dns.records?.length) svc.dnsRecords = clone(s.dns.records); }   // names without the server stay pending in the model
    }
    if (s.dhcpExcluded) svc.dhcpExcluded = clone(s.dhcpExcluded);
    if (s.dhcpPing !== undefined) svc.dhcpPing = s.dhcpPing;
    if (s.dhcpRelayTrustAll) svc.dhcpRelayTrustAll = true;
    { const trusted = Object.entries(ifs).filter(([, i]) => i["openpacketrouter:dhcp-relay-trusted"]).map(([p]) => p);
      for (const p of trusted) if (!n.ifaces || !(p in n.ifaces)) throw new Error(`${p}: ip dhcp relay information trusted needs an address on the interface`);
      if (trusted.length) svc.dhcpRelayTrusted = trusted; }
    if (s["dhcp-server"]) {
      const pools = Object.entries(s["dhcp-server"].pools);
      // Keep unfinished pools in their original positions without starting a DHCP server.
      pools.forEach(([name, settings], index) => {
        if (!settings.range) (n.pendingPools ||= []).push({index, name, settings: clone(settings)});
      });
      // The spec keeps a pool's name only when it is not the default for its position (POOL1, POOL2 ...): `ip dhcp pool LAN-A` survives a rebuild.
      const complete = pools.filter(([, p]) => p.range);
      const conv = ([name, p], at) => ({...(name !== `POOL${at + 1}` ? {name} : {}), range: [...p.range], ...(p.netmask ? {mask: p.netmask} : {}), ...(p.lease !== undefined ? {lease: p.lease} : {}),
          ...(p["default-router"] ? {router: p["default-router"]} : {}), ...(p["dns-server"] ? {dns: p["dns-server"]} : {}), ...(p.option150 ? {option150: p.option150} : {}), ...(p.domain ? {domain: p.domain} : {})});
      // A pool reaches the spec once it has a range (the mask is optional: the attached interface's, or /24 for a relayed network); until then it is pending.
      if (complete.length) {
        const [first, ...rest] = complete.map(conv);
        svc.dhcp = first;
        if (rest.length) svc.dhcp.pools = rest;
      }
    }
    const relay = relayToSpec(m);
    if (relay) svc.dhcpRelay = relay;
    if (s.tcp) svc.tcp = {...s.tcp};
    for (const key of ["hostFirewall", "balancer", "filter", "mqtt"]) if (s[key]) svc[key] = clone(s[key]);
    if (s.iot) n.iot = clone(s.iot);
    if (s.webProxy) svc.webProxy = s.webProxy;
    if (s.http) svc.http = {...s.http};
    if (s.certificate) svc.certificate = s.certificate;
    if (s.ntp) svc.ntp = s.ntp;
    for (const key of ["radius", "tacacs", "tftp", "ftp", "mail", "monitor", "netflow", "traffic", "multicast"]) if (s[key]) svc[key] = clone(s[key]);
    if (s.syslog) svc.syslog = true;
    if (s.telephony) n.telephony = clone(s.telephony);
    if (s.lldp) n.lldp = {...s.lldp};
    if (s.hsrp?.some(g => g.ip)) n.hsrp = s.hsrp.filter(g => g.ip).map(g => { const {version: v, ...rest} = g; const ver = s.hsrpVersion?.[g.iface]; return {...rest, ...(ver === 2 ? {version: 2} : {}), ...(g.track ? {track: g.track.map(t => ({...t}))} : {})}; });
    // Unfinished groups do not take part in elections.
    for (const g of s.hsrp || []) if (!g.ip && Object.keys(g).some(k => !["iface", "group", "version"].includes(k))) {
      const {version, ...settings} = clone(g);
      (n.pendingHsrp ||= []).push({...settings, ...(s.hsrpVersion?.[g.iface] === 2 ? {version: 2} : {})});
    }
    for (const [iface, version] of Object.entries(s.hsrpVersion || {})) {
      if (version === 2 && ![...(n.hsrp || []), ...(n.pendingHsrp || [])].some(g => g.iface === iface))
        (n.pendingHsrp ||= []).push({iface, version});
    }
    if (s.vrrp?.some(g => !g.ip)) n.pendingVrrp = s.vrrp.filter(g => !g.ip).map(g => ({...g}));
    if (s.vrrp?.some(g => g.ip)) n.vrrp = s.vrrp.filter(g => g.ip).map(g => ({...g}));
    if (s.rip && s.rip.networks.length) n.rip = JSON.parse(JSON.stringify(s.rip));
    if (s.ospf6 && !Object.keys(s.ospf6.interfaces).length) { const {interfaces, ...o6} = clone(s.ospf6); if (!o6.passive?.length) delete o6.passive; n.pendingOspf6 = o6; }
    else if (s.ospf6) { const {passive, ...o6} = JSON.parse(JSON.stringify(s.ospf6)); for (const ifn of passive || []) if (o6.interfaces[ifn]) o6.interfaces[ifn].passive = true; n.ospf6 = o6; }
    if (s.ripng && s.ripng.networks.length) n.ripng = JSON.parse(JSON.stringify(s.ripng));
    if (s.bgp?.neighbors.length) n.bgp = clone(s.bgp);
    if (s.eigrp && s.eigrp.asn !== undefined && s.eigrp.networks.length) {
      n.eigrp = clone(s.eigrp);
      for (const [ifn, ifc] of Object.entries(ifs)) {
        const o = {...(ifc["openpacketrouter:eigrp"]?.asn === s.eigrp.asn ? {hello: ifc["openpacketrouter:eigrp"].hello, hold: ifc["openpacketrouter:eigrp"].hold} : {})};
        for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
        if (Object.keys(o).length) (n.eigrp.interfaces ||= {})[ifn] = o;
      }
    }
    const sides = {inside: [], outside: []};
    for (const [ifn, ifc] of Object.entries(ifs)) if (ifc["openpacketrouter:nat"]) sides[ifc["openpacketrouter:nat"]].push(ifn);
    {
      const zones = Object.fromEntries(Object.entries(ifs).filter(([, ifc]) => ifc["openpacketrouter:zone"]).map(([name, ifc]) => [name, ifc["openpacketrouter:zone"]]));
      if (s.firewall || Object.keys(zones).length) n.firewall = {...(Object.keys(zones).length ? {zones} : {}), ...(s.firewall?.stateless ? {stateful: false} : {}), ...(s.firewall?.policy ? {policy: clone(s.firewall.policy)} : {}), ...(s.firewall?.ids ? {ids: {...s.firewall.ids}} : {})};
    }
    if (s.nat || sides.inside.length || sides.outside.length) n.nat = {inside: sides.inside, outside: sides.outside, ...(s.nat ? JSON.parse(JSON.stringify(s.nat)) : {})};
    if (Object.keys(svc).length) n.services = svc;
    const o = M.ospf(m);
    if (o) {
      const sp = {networks: [...o["openpacketrouter:networks"]]};
      if (o.global.config["router-id"]) sp.routerId = o.global.config["router-id"];
      if (o.global.config["openpacketrouter:process-id"] !== undefined) sp.processId = o.global.config["openpacketrouter:process-id"];
      if (o.global.config["openpacketrouter:default-originate"]) sp.defaultOriginate = o.global.config["openpacketrouter:default-originate"];
      for (const k of ["areas", "maximumPaths"]) if (o.global.config[k] !== undefined) sp[k] = clone(o.global.config[k]);
      if (o.global.config["openpacketrouter:reference-bandwidth"] !== undefined) sp.referenceBandwidth = o.global.config["openpacketrouter:reference-bandwidth"];
      const ifc = ospfIfSpec(o.areas.area["0"].interfaces.interface), pas = Object.entries(o.areas.area["0"].interfaces.interface).filter(([, e]) => e.config.passive).map(([p]) => p);
      if (pas.length) sp.passive = pas;
      if (o["openpacketrouter:ranges"]?.length) sp.ranges = o["openpacketrouter:ranges"].map(r => ({...r}));
      if (o["openpacketrouter:redistribute"]?.length) sp.redistribute = o["openpacketrouter:redistribute"].map(r => ({...r}));
      // a setting on an interface that has no address yet waits until it has one
      const [ready, waiting] = [true, false].map(on => Object.fromEntries(Object.entries(ifc).filter(([p]) => p in (n.ifaces || {}) === on)));
      if (Object.keys(ready).length) sp.interfaces = ready;
      if (Object.keys(waiting).length) n.ospfInterfaces = waiting;
      if (sp.networks.length) n.ospf = sp;
      else n.pendingOspf = sp;
    } else {   // `ip ospf ...` with no process to use it yet
      const waiting = ospfIfSpec(M.ospfInterfaces(m));
      if (Object.keys(waiting).length) n.ospfInterfaces = waiting;
    }
}

/**
 * A small device has one network connection: its port, or a radio in the port's place. After a change between the two, what was set for the
 * old one (address, description, shutdown) moves to the new one, a cable left in the old port comes out, and `cut` is renumbered to match.
 */
function fitIotPort(spec, device, cut) {
  const node = spec.nodes.find(x => x.name === device);
  if (!models.modelOf(node)?.iot) return {spec, cut};
  const wired = models.modelPorts(node.model)[0].name, [port, gone] = node.wifi !== undefined ? ["Wlan0", wired] : [wired, "Wlan0"];
  const n = {...node};
  for (const key of ["ifaces", "secondary", "ifaces6", "linkLocal6", "dhcp6", "ra", "descriptions", "ethernet", "media", "autoMdix"]) {
    if (!n[key] || typeof n[key] !== "object" || !(gone in n[key])) continue;
    const {[gone]: moved, ...rest} = n[key];
    if (!["ethernet", "media", "autoMdix"].includes(key)) rest[port] ??= moved;   // (speed, duplex and connector belong to a cable's port)
    if (Object.keys(rest).length) n[key] = rest; else delete n[key];
  }
  for (const key of ["slaac", "shutdown", "ipv6Enable"]) if (n[key]?.includes?.(gone)) n[key] = [...new Set(n[key].map(p => p === gone ? port : p))];
  const end = `${device}:${gone}`, dropped = (spec.links || []).flatMap((l, i) => l.slice(0, 2).includes(end) ? [i] : []);
  if (!dropped.length && JSON.stringify(n) === JSON.stringify(node)) return {spec, cut};
  return {spec: {...spec, nodes: spec.nodes.map(x => x === node ? n : x), links: (spec.links || []).filter((l, i) => !dropped.includes(i))},
    cut: new Set([...cut].filter(i => !dropped.includes(i)).map(i => i - dropped.filter(d => d < i).length))};
}

/** A new spec with the device's configuration replaced by the model, and the cut set to apply. Throws on what the spec can't say. */
export function specWithModel(spec, device, m, {cut = new Set()} = {}) {
  const out = clone(spec), newCut = new Set(cut);
  const i = out.nodes.findIndex(x => x.name === device);
  if (i < 0) throw new Error(`No device named ${device}`);
  const old = out.nodes[i], name = M.hostname(m);
  const n = {name: device, kind: old.kind};
  if (m.dhcpDisabled) n.dhcpDisabled = true;
  if (m.lacpPriority) n.lacpPriority = m.lacpPriority;
  for (const [port, i] of Object.entries(M.interfaces(m))) if (Object.keys(i.portOptions || {}).length) (n.portOptions ||= {})[port] = {...i.portOptions};
  if (m.channelBalance) n.channelBalance = m.channelBalance;
  for (const r of M.staticList(m)) if (r.label) (n.routeNames ||= []).push([r.prefix, r.nextHop, r.label]);
  if (name !== device) n.hostname = name;
  const gateway = old.kind === "switch" && Object.values(M.statics(m)["0.0.0.0/0"]?.["next-hops"]["next-hop"] || {}).find(h => h.config.gateway);
  if (gateway) n.defaultGateway = gateway.config["next-hop"];
  for (const [k, v] of Object.entries(old)) if (!["name", "defaultGateway", "routeNames", "pendingVrrp", "dhcpDisabled", "portOptions", "lacpPriority", "channelBalance", "pendingOspf", "pendingOspf6", "pendingHsrp", "pendingPools", "nativeSubinterfaces", "subifVlan", "dhcp6Pools", "lldpPorts", "dot1x", "supplicant", "hostname", "kind", "management", "startupConfig", "ifaces", "secondary", "ifaces6", "linkLocal6", "ipv6Enable", "ipv6UnicastRouting", "ra", "slaac", "dhcp6", "gw", "gw6", "routes", "routes6", "services", "nameServer", "lldp", "vrrp", "rip", "ripng", "bgp", "eigrp", "ospf6", "hsrp", "acl", "acl6", "nat", "firewall", "ospf", "ospfInterfaces", "blocked", "staticMacs", "stp", "vlans", "agingTime", "forwardLldp", "dad", "vlanNames", "channels", "channelProtocol", "portSecurity", "errdisable", "stormControl", "monitor", "dhcpSnooping", "igmp", "vtp", "autoMdix", "media", "clockRate", "bandwidth", "arpTimeout", "encapsulation", "ethernet", "ipRouting", "shutdown", "descriptions", "vlanIds", "vlanDb", "cdp", "telephony", "iot", "wlan", "wifi", "range", "pos", "wlc", "controller", "poe", "powerAdapter", "tunnels", "crypto", "pppoeClient", "dialers", "pppoeServer", "ppp", "qos"].includes(k)) n[k] = v;
  if (Object.keys(m[managementKey] || {}).length) n.management = clone(m[managementKey]);
  dot1xToSpec(m, n);
  qosToSpec(m, n);
  if (Object.hasOwn(m, startupKey)) n.startupConfig = clone(m[startupKey]);
  const ports = portsOf(spec, device), isPhysical = p => ports.includes(p) && !/^(?:Loopback|vlan)\d+$/.test(p) && !(old.kind === "switch" && M.isLagName(p));   // (a switch's `ports` also lists its SVIs and port-channels)
  const ifs = M.interfaces(m);
  const ethernet = Object.fromEntries(Object.entries(ifs).filter(([, i]) => i["openpacketrouter:ethernet"])
    .map(([p, i]) => [p, {...i["openpacketrouter:ethernet"]}]));
  if (Object.keys(ethernet).length) n.ethernet = ethernet;
  const descriptions = Object.fromEntries(Object.entries(ifs).filter(([, i]) => i.config.description).map(([p, i]) => [p, i.config.description]));
  if (Object.keys(descriptions).length) n.descriptions = descriptions;
  // administratively down: a router, host or server interface, an SVI or a port-channel (a switch's physical ports are `blocked`)
  const shut = Object.entries(ifs).filter(([p, i]) => i.config.enabled === false && (old.kind !== "switch" || !isPhysical(p))).map(([p]) => p);
  if (shut.length) n.shutdown = shut;
  cdpToSpec(m, n, old);
  if (cryptoSpec(m)) n.crypto = cryptoSpec(m);
  for (const key of ["wlan", "wifi", "range", "pos", "wlc", "controller", "powerAdapter"]) if (M.services(m)[key] !== undefined) n[key] = clone(M.services(m)[key]);

  if (m.ipv6UnicastRouting !== undefined) n.ipv6UnicastRouting = m.ipv6UnicastRouting;
  for (const [p, ifc] of Object.entries(ifs)) {
    const r = M.raOf(ifc);
    if (r) (n.ra ||= {})[p] = {...r};
  }
  const ifaces6 = {};
  for (const [p, ifc] of Object.entries(ifs)) {
    const a6 = M.addressesOf6(ifc);
    if (a6.length > 1) throw new Error(`${p}: the engine keeps one IPv6 address per interface`);
    if (a6.length && old.kind === "switch" && !/^(?:Loopback|vlan)\d+$/.test(p) && !ifc["openpacketrouter:routed"])
      throw new Error(`${p}: use a VLAN interface or enter no switchport before assigning an IPv6 address`);
    if (a6.length) ifaces6[p] = `${a6[0].ip}/${a6[0].prefixLength}`;
  }
  if (Object.keys(ifaces6).length) n.ifaces6 = ifaces6;
  const linkLocal6 = Object.fromEntries(Object.entries(ifs).map(([p, i]) => [p, M.linkLocal6(i)]).filter(([, a]) => a));
  if (Object.keys(linkLocal6).length) n.linkLocal6 = linkLocal6;
  const enabled6 = Object.keys(ifs).filter(p => M.ipv6Enabled(ifs[p]));
  for (const p of enabled6) if (old.kind === "switch" && !/^vlan\d+$/.test(p) && !ifs[p]["openpacketrouter:routed"]) throw new Error(`${p}: use a VLAN interface or enter no switchport before ipv6 enable`);
  if (enabled6.length) n.ipv6Enable = enabled6;
  if (M.services(m).dad) n.dad = true;
  const routes6 = [];
  for (const r of M.staticList6(m)) {
    if (r.prefix === "::/0" && !r.interface && !r.distance && !n.gw6) n.gw6 = r.nextHop;
    else routes6.push([r.prefix, r.nextHop, ...(r.interface ? [r.distance ?? null, r.interface] : r.distance ? [r.distance] : [])]);
  }
  if (routes6.length) n.routes6 = routes6;
  // `no ipv6 enable` (or the last address) would leave a setting with no IPv6 to work on: say which one
  for (const p of new Set([...Object.keys(old.ifaces6 || {}), ...Object.keys(old.linkLocal6 || {}), ...(old.ipv6Enable || [])])) {
    if (p in ifaces6 || M.hasLinkLocal6(ifs[p] || {})) continue;
    const inWay = [];
    for (const d of ["in", "out"]) if (ifs[p]?.["openpacketrouter:acl6"]?.[d]) inWay.push(`no ipv6 traffic-filter ${ifs[p]["openpacketrouter:acl6"][d]} ${d}`);
    if (M.services(m).ospf6?.interfaces?.[p]) inWay.push(`no ipv6 ospf ${M.services(m).ospf6.processId ?? 1} area 0`);
    if (inWay.length) throw new Error(`${p} still uses IPv6. Remove this from the interface first: ${inWay.join(", ")}`);
    const route = !(old.kind === "router" && ports.includes(p) && models.modelOf(old)) && M.staticList6(m).find(r => r.interface === p);
    if (route) throw new Error(`A route still leaves through ${p}. Remove it first: no ipv6 route ${route.prefix} ${p} ${route.nextHop}`);
  }
  if (old.kind === "switch") {
    for (const p of Object.keys(ifs)) if (!/^Loopback\d+$/.test(p) && !ports.includes(p) && !/^vlan\d+$/.test(p) && !M.isLagName(p)) throw new Error(`${p}: a switch's ports come from its cables, and nothing is plugged into ${p}`);
    const slaac = Object.keys(ifs).filter(p => M.autoconfig6(ifs[p]));
    if (slaac.some(p => !/^vlan\d+$/.test(p))) throw new Error("Choose a VLAN interface for IPv6 autoconfiguration.");
    if (slaac.length) n.slaac = slaac;
    const svis = {};
    for (const [p, ifc] of Object.entries(ifs)) {
      const addrs = M.addressesOf(ifc);
      if (addrs.length > 1) throw new Error(`${p}: the engine keeps one address per interface`);
      if (/^Loopback\d+$/.test(p) || ifc["openpacketrouter:routed"]) {   // a routed port: listed even without an address
        if (!/^Loopback\d+$/.test(p) && !isPhysical(p)) throw new Error(`${p}: only a physical port can be a routed port`);
        if (/^Loopback\d+$/.test(p) || !ifaces6[p] || addrs.length || M.dhcpClientOf(ifc))
          svis[p] = M.dhcpClientOf(ifc) ? "dhcp" : addrs.length ? `${addrs[0].ip}/${addrs[0].prefixLength}` : null;
      } else if (addrs.length || M.dhcpClientOf(ifc)) {
        if (!/^vlan\d+$/.test(p)) throw new Error(`${p}: only a VLAN interface (vlanN) or a routed port (\`no switchport\`) of a switch takes an address`);
        svis[p] = M.dhcpClientOf(ifc) ? "dhcp" : `${addrs[0].ip}/${addrs[0].prefixLength}`;
      }
    }
    // A note on the built-in VLAN 1 needs no live interface. Only an explicit shutdown belongs in n.shutdown.
    for (const [p, ifc] of Object.entries(ifs)) if (/^vlan\d+$/.test(p) && (ifc.config.enabled === false || (p !== "vlan1" && ifc.config.description) ||
      p === "vlan1" && (ifc["openpacketrouter:up"] || ifaces6[p] || linkLocal6[p] || enabled6.includes(p) || slaac.includes(p) || Object.hasOwn(old.ifaces || {}, p)))) svis[p] ??= null;
    if (Object.keys(svis).length) n.ifaces = svis;
    secondaryToSpec(ifs, n);
    if (relayToSpec(m) && !Object.keys(svis).length) throw new Error("ip helper-address on a switch needs a VLAN interface (interface vlan N) with an address to relay for");
    if (M.services(m).ipRouting !== undefined) n.ipRouting = M.services(m).ipRouting;
    const srt = [];
    if (gateway) n.gw = gateway.config["next-hop"];   // never into routes: it may be outside every subnet
    for (const r of M.staticList(m)) {
      if (gateway && r.prefix === "0.0.0.0/0" && r.nextHop === n.gw) continue;
      if (r.prefix === "0.0.0.0/0" && r.distance === undefined && r.interface === undefined && isIp(r.nextHop) && !n.gw) n.gw = r.nextHop;
      else srt.push([r.prefix, r.nextHop, ...(r.interface !== undefined ? [r.distance ?? null, r.interface] : r.distance !== undefined ? [r.distance] : [])]);
    }
    if (srt.length) n.routes = srt;
    if (n.gw && !n.ifaces) n.ifaces = {vlan1: null};   // a default gateway may be typed first: a real switch always has its VLAN 1 interface
    const blocked = ports.filter(p => isPhysical(p) && ifs[p] && ifs[p].config.enabled === false);
    if (blocked.length) n.blocked = blocked;
    if (M.fdb(m)["mac-aging-time"] !== undefined) n.agingTime = M.fdb(m)["mac-aging-time"];
    if (M.fdb(m)["openpacketrouter:static"]?.length) n.staticMacs = clone(M.fdb(m)["openpacketrouter:static"]);
    if (M.services(m).forwardLldp) n.forwardLldp = true;
    if (M.services(m).igmp) n.igmp = clone(M.services(m).igmp);
    if (M.services(m).vtp) n.vtp = clone(M.services(m).vtp);
    if (Object.keys(M.monitor(m, false)).length) n.monitor = JSON.parse(JSON.stringify(M.monitor(m, false)));
    const snoop = snoopingSpec(m, ports, ifs); if (snoop) n.dhcpSnooping = snoop;
    const channels = {};   // members in cable order; the channel's rate is slow unless `lacp rate fast`
    for (const p of ports) { const id = ifs[p] && M.lagOf(ifs[p]); if (id) (channels[id] ||= {ports: []}).ports.push(p); }
    for (const p of Object.keys(ifs)) if (M.isLagName(p)) channels[p] ||= {ports: []};   // `interface port-channel N` makes the interface before any port joins it
    for (const [id, c] of Object.entries(channels)) if (M.lacpInterval(m, id, false)?.interval === "FAST") c.rate = "fast";
    for (const [id, c] of Object.entries(channels)) {   // the mode is per member port on the command line; the engine has one per channel
      const modes = new Set(c.ports.map(p => ifs[p]?.["openpacketrouter:channel-mode"] ?? "active"));
      if (modes.size > 1) throw new Error(`The members of ${id} use different channel modes: every member of a channel must use the same mode`);
      if (modes.size && !modes.has("active")) c.mode = [...modes][0];
      if (["desirable", "auto"].includes(c.mode)) { delete c.rate; if (c.ports.some(p => ifs[p]?.["openpacketrouter:channel-non-silent"])) c.nonSilent = true; }
    }
    if (Object.keys(channels).length) n.channels = channels;
    const only = Object.fromEntries(ports.filter(p => ifs[p]?.["openpacketrouter:channel-protocol"]).map(p => [p, ifs[p]["openpacketrouter:channel-protocol"]]));
    if (Object.keys(only).length) n.channelProtocol = only;
    const vl = {}, defMode = models.defaultSwitchportMode(old);
    for (const p of new Set([...ports, ...Object.keys(channels)])) {
      const sv = ifs[p] && M.switchedVlan(ifs[p], false);
      if (!sv || !(Object.keys(sv).length)) continue;
      const e = portToSpec(sv, defMode); if (e) vl[p] = e;
    }
    // once a port-channel or one of its members has settings, all of them say what theirs are: the engine suspends a member that differs
    for (const [id, c] of Object.entries(channels)) if ([id, ...membersOf(m, id)].some(p => vl[p])) for (const p of [id, ...c.ports]) vl[p] ||= defaultEntry(defMode);
    if (Object.keys(vl).length) n.vlans = vl;
    // a VLAN interface makes a switch with no VLAN settings use VLANs, every port in VLAN 1, as a real one does
    else if (!old.model && !n.vlans && [...Object.keys(n.ifaces || {}), ...Object.keys(ifaces6), ...Object.keys(linkLocal6), ...enabled6, ...slaac].some(p => /^vlan\d+$/.test(p))) n.vlans = {};
    const psec = {}; for (const p of ports.filter(isPhysical)) { const c = ifs[p]?.["openpacketrouter:port-security"]; if (c) psec[p] = portSecSpec(c); }
    if (Object.keys(psec).length) n.portSecurity = psec;
    if (M.services(m).errdisable) n.errdisable = JSON.parse(JSON.stringify(M.services(m).errdisable));
    const storm = {}; for (const p of ports.filter(isPhysical)) { const c = ifs[p]?.["openpacketrouter:storm-control"]; if (c) storm[p] = {broadcast: {...c.broadcast}}; }
    if (Object.keys(storm).length) n.stormControl = storm;
    const power = Object.fromEntries(ports.filter(p => ifs[p]?.["openpacketrouter:poe"]).map(p => [p, {...ifs[p]["openpacketrouter:poe"]}]));
    if (Object.keys(power).length) n.poe = power;
    if (M.vlanDbExplicit(m)) {   // the explicit VLAN database (engine/src/vlandb.js): every VLAN with its name and state
      n.vlanDb = Object.fromEntries(Object.entries(M.vlans(m)).sort((a, b) => a[0] - b[0]).map(([id, v]) => [id, {...(v.config?.name ? {name: v.config.name} : {}), ...(v.config?.status === "SUSPENDED" ? {state: "suspend"} : {}), ...(v.config?.["openpacketrouter:shutdown"] ? {shutdown: true} : {})}]));
    } else {
      const vn = {}, bare = []; for (const [id, v] of Object.entries(M.vlans(m))) { if (v.config?.name) vn[id] = v.config.name; else bare.push(+id); }
      if (Object.keys(vn).length) n.vlanNames = vn;
      if (bare.length) n.vlanIds = bare.sort((a, b) => a - b);
    }
    const g = M.stpGlobal(m), portCfg = m.stp.interfaces.interface;
    if (M.stpEnabled(m)) {
      const s = {};
      const proto = g["enabled-protocol"][0];
      if (proto === "RSTP") s.mode = "rstp"; else if (proto === "PVST") s.mode = "pvst"; else if (proto === "RAPID_PVST") s.mode = "rapid-pvst";
      if (g["openpacketrouter:portfast-default"]) s.portfastDefault = true;
      if (g["openpacketrouter:bpduguard-default"]) s.bpduGuardDefault = true;
      if (g["openpacketrouter:loopguard-default"]) s.loopGuardDefault = true;
      for (const [vid, e] of Object.entries(M.vlanSettings(m))) {
        const v = {}; if (e["bridge-priority"] !== undefined) v.priority = e["bridge-priority"]; if (e.cost) v.cost = {...e.cost}; if (e["port-priority"]) v.portPriority = {...e["port-priority"]};
        (s.vlans ||= {})[vid] = v;
      }
      const map = {"bridge-priority": "priority", "hello-time": "hello", "max-age": "maxAge", "forwarding-delay": "forwardDelay", "openpacketrouter:bridge-address": "mac"};
      for (const [leaf, k] of Object.entries(map)) if (g[leaf] !== undefined) s[k] = g[leaf];
      if (g["openpacketrouter:auto-edge"] === false) s.autoEdge = false;
      for (const [p, e] of Object.entries(portCfg)) {
        if (e.config.cost !== undefined) (s.cost ||= {})[p] = e.config.cost;
        if (e.config["port-priority"] !== undefined) (s.portPriority ||= {})[p] = e.config["port-priority"];
        if (e.config["edge-port"] === "EDGE_ENABLE") (s.edge ||= {})[p] = true;
        if (e.config["edge-port"] === "EDGE_DISABLE") (s.edge ||= {})[p] = false;
        if (e.config["openpacketrouter:bpdu-guard"]) (s.bpduGuard ||= {})[p] = true;
        if (e.config["openpacketrouter:root-guard"]) (s.rootGuard ||= {})[p] = true;
        if (e.config["openpacketrouter:loop-guard"] !== undefined) (s.loopGuard ||= {})[p] = e.config["openpacketrouter:loop-guard"];
      }
      n.stp = s;
    } else if (Object.values(portCfg).some(e => e.config.cost !== undefined || e.config["port-priority"] !== undefined || e.config["edge-port"] !== undefined || e.config["openpacketrouter:bpdu-guard"] || e.config["openpacketrouter:loop-guard"] || e.config["openpacketrouter:root-guard"]) || Object.keys(g).length || Object.keys(M.vlanSettings(m)).length)
      throw new Error("Spanning tree is off on this switch: turn it on first (spanning-tree)");
  } else {
    const ifaces = {};
    const modeledRouter = old.kind === "router" && models.modelOf(old);
    for (const [p, ifc] of Object.entries(ifs)) {
      const addrs = M.addressesOf(ifc);
      if (addrs.length > 1) throw new Error(`${p}: the engine keeps one address per interface`);
      if (M.dhcpClientOf(ifc)) ifaces[p] = "dhcp";
      else if (addrs.length) ifaces[p] = `${addrs[0].ip}/${addrs[0].prefixLength}`;
      // Keep encapsulation on a bare subinterface. IPv6 alone identifies it on a generic router.
      else if (/^Loopback\d+$/.test(p) || ifc.native || ifc["openpacketrouter:vlan"] !== undefined) ifaces[p] = null;
      else if (/^[^.]+\.\d+$/.test(p) &&
        ((modeledRouter && old.ifaces?.[p] === null) || (!M.addressesOf6(ifc).length && !M.raOf(ifc) && !M.hasLinkLocal6(ifc)))) ifaces[p] = null;
      if (M.switchedVlan(ifc, false)?.["interface-mode"]) throw new Error(`${p}: switchport settings are for switches`);
    }
    // a cabled interface that lost its address stays in the spec with no address (null)
    for (const [p, ifc] of Object.entries(ifs)) if (ifc[TUNNEL]) {   // a tunnel is an interface with no cable: listed with its address or without one
      ifaces[p] ??= null;
      (n.tunnels ||= {})[p] = clone(ifc[TUNNEL]);
    }
    for (const p of Object.keys(old.ifaces || {})) if (!(p in ifaces) && linkIndex(spec, device, p) >= 0) ifaces[p] = null;
    // so does a cabled port whose subinterfaces are all gone
    for (const p of new Set([old.ifaces, old.ifaces6, old.linkLocal6].flatMap(x => Object.keys(x || {})).concat(old.ipv6Enable || []).map(x => x.match(/^([^.]+)\.\d+$/)?.[1])))
      if (p && !Object.entries(ifs).some(([x, ifc]) => x.startsWith(`${p}.`) && (x in ifaces || M.addressesOf6(ifc).length || M.hasLinkLocal6(ifc))) && linkIndex(spec, device, p) >= 0) ifaces[p] ??= null;
    if (!n.model && old.wlan && !n.wlan && linkIndex(spec, device, "Ethernet0") >= 0) ifaces.Ethernet0 ??= null;
    if (Object.keys(ifaces).length) n.ifaces = ifaces;
    secondaryToSpec(ifs, n);
    // A PC or server may remove the address of a cabled port (IPv6 turned off, or taken from a router); other devices may not.
    const computer = ["host", "server"].includes(n.kind), bare = p => { (n.ifaces ||= {})[p] = null; };
    for (const p of new Set([...Object.keys(old.ifaces6 || {}), ...Object.keys(old.linkLocal6 || {}), ...(old.ipv6Enable || [])])) if (!(p in ifaces6) && !M.hasLinkLocal6(ifs[p] || {}) && !(p in ifaces) && (computer || !old.dhcp6?.[p]) && linkIndex(spec, device, p) >= 0) {
      if (!computer && n.ipv6UnicastRouting === undefined && !(old.ipv6Enable || []).includes(p)) throw new Error(`${p} has a cable. Change the IPv6 address or assign an IPv4 address first.`);
      bare(p);
    }
    const slaac = Object.entries(ifs).filter(([, ifc]) => M.autoconfig6(ifc)).map(([p]) => p);
    for (const p of old.slaac || []) if (!slaac.includes(p) && !(p in (n.ifaces || {})) && !(p in (n.ifaces6 || {})) && linkIndex(spec, device, p) >= 0) {
      if (computer) { bare(p); continue; }
      throw new Error(`${p} has a cable, and the engine needs an address on every cabled interface: give it one (ipv6 address, or ip address) instead of only removing autoconfiguration`);
    }
    if (slaac.length) n.slaac = slaac;
    for (const [name, iface] of Object.entries(ifs)) {
      const dhcp6 = iface["openpacketrouter:dhcp6"];
      if (dhcp6) (n.dhcp6 ||= {})[name] = {...dhcp6};
    }
    const pools6 = m["openpacketrouter:services"]?.dhcp6Pools;
    if (pools6 && Object.keys(pools6).length) n.dhcp6Pools = clone(pools6);
    for (const p of Object.keys(old.dhcp6 || {})) {
      if (!n.dhcp6?.[p] && !n.ifaces6?.[p] && !slaac.includes(p) && linkIndex(spec, device, p) >= 0) (n.ifaces ||= {})[p] ??= null;
    }
    const routes = [];
    for (const r of M.staticList(m)) {
      if (r.prefix === "0.0.0.0/0" && r.distance === undefined && r.interface === undefined && isIp(r.nextHop) && !n.gw) n.gw = r.nextHop;
      else routes.push([r.prefix, r.nextHop, ...(r.interface !== undefined ? [r.distance ?? null, r.interface] : r.distance !== undefined ? [r.distance] : [])]);
    }
    if (routes.length) n.routes = routes;
    for (const [p,i] of Object.entries(M.interfaces(m))) if (i.native) (n.nativeSubinterfaces ||= []).push(p);
    for (const [p,i] of Object.entries(M.interfaces(m))) if (i["openpacketrouter:vlan"] !== undefined) (n.subifVlan ||= {})[p] = i["openpacketrouter:vlan"];
    saveServices(m, n, ifs);
  }
  if (old.kind === "switch") {
    saveServices(m,n,ifs);
    for (const [p,i] of Object.entries(M.interfaces(m))) {
      const dirs = ["transmit","receive"].filter(d => i["lldp-"+d]);
      if (dirs.length) (n.lldpPorts ||= {})[p] = dirs;
    }
  }
  for (const key of ["acl", "acl6"]) {
    const field = `openpacketrouter:${key}`;
    const bind = Object.fromEntries(Object.entries(ifs).filter(([, ifc]) => ifc[field])
      .map(([name, ifc]) => [name, {...ifc[field]}]));
    if (M.services(m)[key] || Object.keys(bind).length) n[key] = {lists: clone(M.services(m)[key]?.lists ?? {}), ...(M.services(m)[key]?.standard ? {standard: [...M.services(m)[key].standard]} : {}), ...(Object.keys(bind).length ? {bind} : {})};
  }
  // A port of a hardware router may be named by a setting before it has an address: it is then listed with none.
  if (old.kind === "router" && models.modelOf(old)) {
    const relay = n.services?.dhcpRelay, named = [...Object.keys(n.qos?.bind || {}), ...Object.keys(n.acl?.bind || {}), ...Object.keys(relay?.helpers || {}), ...(relay?.clients || []),
      ...[...(n.hsrp || []), ...(n.vrrp || [])].map(g => g.iface), ...(n.ospf?.passive || []), ...(n.rip?.passive || []), ...(n.eigrp?.passive || [])];
    const ports = new Set(models.nodeModelPorts(old).map(x => x.name));
    for (const p of named) if (ports.has(p)) (n.ifaces ||= {})[p] ??= null;
  }
  // the same for a VLAN interface of a Layer 3 switch
  if (old.kind === "switch" && !models.isLayer2(old))
    for (const p of [...Object.keys(n.acl?.bind || {}), ...(n.hsrp || []).map(g => g.iface)]) if (/^vlan\d+$/.test(p)) (n.ifaces ||= {})[p] ??= null;
  {   // a hardware model's own default autoMdix is not written; a different choice is, as an explicit true/false
    const eff = !!M.services(m).autoMdix, mdl = models.modelOf(old);
    if (mdl) { if (eff !== mdl.autoMdix || old.autoMdix === eff) n.autoMdix = eff; } else if (eff) n.autoMdix = true;
  }
  for (const [key, leaf] of [["media", "openpacketrouter:media"], ["clockRate", "openpacketrouter:clock-rate"], ["bandwidth", "openpacketrouter:bandwidth"], ["arpTimeout", "openpacketrouter:arp-timeout"], ["encapsulation", "openpacketrouter:encapsulation"]]) {
    const v = {}; for (const p of Object.keys(ifs)) if (ifs[p][leaf] !== undefined) v[p] = ifs[p][leaf];
    if (Object.keys(v).length) n[key] = v;
  }
  for (const {iface} of [...(n.pendingHsrp || []), ...(n.pendingVrrp || [])]) {
    if (!n.ifaces6?.[iface] && !n.linkLocal6?.[iface] && !n.ipv6Enable?.includes(iface) && !n.slaac?.includes(iface))
      (n.ifaces ||= {})[iface] ??= null;
  }
  // A subinterface with no address of either kind that a setting names is listed with none, so that the setting has somewhere to go.
  if (n.kind !== "switch") {
    const relay = n.services?.dhcpRelay, groups = [...(n.pendingHsrp || []), ...(n.hsrp || []), ...(n.vrrp || [])].map(g => g.iface);
    const natPorts = new Set([...(n.nat?.inside || []), ...(n.nat?.outside || [])]);
    const named = [...Object.keys(n.ospfInterfaces || {}), ...Object.keys(n.ospf?.interfaces || {}), ...(n.pendingVrrp || []).map(g => g.iface), ...Object.keys(n.descriptions || {}), ...(n.shutdown || []), ...natPorts, ...Object.keys(n.acl?.bind || {}),
      ...Object.keys(relay?.helpers || {}), ...(relay?.clients || []), ...groups, ...Object.keys(n.ra || {}),
      ...Object.keys(n.firewall?.zones || {})];
    for (const p of named) if ((/^[^.]+\.\d+$/.test(p) || natPorts.has(p)) && !n.ifaces6?.[p] && !n.linkLocal6?.[p] && !n.ipv6Enable?.includes(p)) (n.ifaces ||= {})[p] ??= null;
    // A cabled port needs something in the project to stand for it: where nothing does, its subinterface is listed with no address.
    const listed = [...[n.ifaces, n.ifaces6, n.linkLocal6, n.ra, n.dhcp6].flatMap(x => Object.keys(x || {})), ...(n.ipv6Enable || []), ...(n.slaac || [])];
    for (const p of Object.keys(ifs)) {
      const parent = p.match(/^([^.]+)\.\d+$/)?.[1];
      if (parent && !listed.some(x => x === parent || x.startsWith(`${parent}.`)) && linkIndex(spec, device, parent) >= 0) (n.ifaces ||= {})[p] = null;
    }
  }
  wanToSpec(ifs, n);
  if (isBareModel(n)) n.hostname = name;   // an explicitly configured device must not boot as a bare model
  out.nodes[i] = n;
  // shaping on this device's ends of its cables
  out.links = out.links.map(l => {
    const ends = [0, 1].filter(e => typeof l[e] === "string" && l[e].startsWith(device + ":"));
    if (!ends.length) return l;
    const o = {...(l[3] || {})}; let touched = false, delay = l.length >= 3 ? l[2] : 1;   // delay 1 (the default) is not a setting: `delay N` appears only for other values
    for (const e of ends) {
      const ifc = ifs[l[e].split(":")[1]];
      for (const [key, leaf] of [[e === 0 ? "shape" : "shapeBack", "openpacketrouter:shaper"], [e === 0 ? "loss" : "lossBack", "openpacketrouter:loss"]]) {
        const v = ifc?.[leaf];
        if (v) { o[key] = {...v}; touched = true; } else if (o[key]) { delete o[key]; touched = true; }
      }
      const d = ifc?.["openpacketrouter:delay"];
      if (typeof delay === "number" ? (d ?? 1) !== delay : d !== undefined) { delay = d ?? 1; touched = true; }
    }
    if (!touched) return l;
    const base = [l[0], l[1], delay];
    return Object.keys(o).length ? [...base, o] : (delay !== 1 || l.length >= 3 ? base : [l[0], l[1]]);
  });
  return {spec: out, cut: newCut};
}

// ---------------------------------------------------------------- running the engine for show and ping

export function convergeTime(spec) {
  let t = (spec.nodes || []).some(n => n.wifi?.ssid) ? 3.5 : 0;
  if ((spec.nodes || []).some(n => n.dialers)) t = Math.max(t, 3);   // PPPoE dials half a second after the start
  if ((spec.nodes || []).some(n => n.model === "LAP" && n.controller)) t = Math.max(t, 7);
  for (const n of spec.nodes || []) if (n.kind === "switch" && n.stp) t = Math.max(t, 2 * (n.stp.forwardDelay ?? 15) + (n.stp.maxAge ?? 20) + 1);
  for (const n of spec.nodes || []) if (n.kind === "switch" && n.channels) t = Math.max(t, 6);   // a port-channel bundles its cables a few seconds after the switches start
  // OSPF: adjacencies need a few dead intervals (broadcast networks wait one for the DR election), then SPF runs
  for (const n of spec.nodes || []) if (n.ospf) {
    const dead = Math.max(1, ...Object.keys(n.ifaces || {}).map(p => { const c = n.ospf.interfaces?.[p] || {}; return c.dead ?? 4 * (c.hello ?? 10); }));
    t = Math.max(t, Math.ceil(1.5 * dead) + 10);
  }
  for (const n of spec.nodes || []) for (const g of n.hsrp || []) t = Math.max(t, (g.hold ?? 10) + 3 * (g.hello ?? 3) + 2);   // listen for the hold time, then one hello per step to standby and to active
  for (const n of spec.nodes || []) for (const g of n.vrrp || []) t = Math.max(t, 3 * (g.interval ?? 1) + (g.interval ?? 1) + 1);   // the master-down timer runs 3 intervals + skew, then the winner speaks
  { const h = (spec.nodes || []).filter(n => n.slaac).length; if (h) t = Math.max(t, h + 2); }   // the hosts ask for a router advertisement 1 s apart and build their address on the answer
  if ((spec.nodes || []).some(n => n.lldp)) t = Math.max(t, 3);   // the first LLDPDU leaves 1 s after start
  if ((spec.nodes || []).some(n => n.model === "IP-PHONE")) t = Math.max(t, 7);
  if ((spec.nodes || []).some(n => n.iot?.broker || n.iot?.plc)) t = Math.max(t, 12);   // the small devices get an address, then reach their broker or PLC
  if ((spec.nodes || []).some(n => n.telephony)) t = Math.max(t, 10);   // the phones get an address, then register   // a phone hears its voice VLAN 1 s after start, or asks for an address untagged after 5 s (engine/src/phone.js)
  if ((spec.nodes || []).some(n => cdpMod.cdpConfig(n, !!n.model))) t = Math.max(t, 3);   // the first CDP frame leaves 1 s after start
  if ((spec.nodes || []).some(n => n.kind === "switch" && (models.defaultSwitchportMode(n) || Object.values(n.vlans || {}).some(c => c.mode && !c.nonegotiate)))) t = Math.max(t, 6);   // DTP: four frames a second apart settle a negotiation
  if ((spec.nodes || []).some(n => n.vtp)) t = Math.max(t, 8);   // a trunk says hello 1 s after it forms (engine/src/vtp.js)
  // RIP learns routes over a few update periods
  for (const n of spec.nodes || []) for (const tunnel of Object.values(n.tunnels || {})) t = Math.max(t, 2, tunnel.keepalive ? tunnel.keepalive.seconds * (tunnel.keepalive.retries + 1) + 2 : 0);   // a dead far end shows after the unanswered keepalives
  for (const n of spec.nodes || []) if (n.rip) t = Math.max(t, 3 * (n.rip.timers?.update ?? 30));
  for (const n of spec.nodes || []) if (n.ripng) t = Math.max(t, 3 * (n.ripng.timers?.update ?? 30));
  // BGP: sessions open 1 s after start (a little later for each router) and exchange tables at once
  for (const n of spec.nodes || []) if (n.bgp) t = Math.max(t, 6 + (spec.nodes || []).length * 0.1);
  for (const n of spec.nodes || []) if (n.eigrp) t = Math.max(t, 12);
  const sw = (spec.nodes || []).filter(n => n.kind === "switch");
  if (sw.some(n => n.stp) && (spec.nodes || []).some(n => (n.ifaces && n.kind === "switch") && (n.ospf || n.rip || n.eigrp || n.hsrp || n.vrrp)))
    t += 2 * Math.max(...sw.filter(n => n.stp).map(n => n.stp.forwardDelay ?? 15));
  return t;
}
/** How long a running network needs after a device took a new configuration: as long as a fresh one, and an LLDP neighbour that is already running only speaks again after its interval. */
const reconvergeTime = spec => Math.max(convergeTime(spec), ...(spec.nodes || []).filter(n => n.lldp).map(n => (n.lldp.txInterval ?? 30) + 2),
  ...(spec.nodes || []).filter(n => cdpMod.cdpConfig(n, !!n.model)).map(n => (cdpMod.cdpConfig(n, !!n.model).timer) + 2));   // a CDP neighbour that is already running speaks again only after its timer

/** A network built from the spec, started, and run until the protocols have settled (the one the CLI keeps running, see network() below). */
function freshNet(spec, cut, bus = null) {
  const net = loadSpec(spec);
  net.stormBound = true;   // someone is waiting at the console (network.js)
  net.syncAdmin(cut);
  if (bus) bus.attach(net);   // the log buffer records the boot: link, spanning tree and routing messages from the very start
  const t = convergeTime(spec); net._start(); if (t) net.run(t);
  dhcpMod.dhcpWarmup(net, {max: t ? 70 : 10});   // interfaces in DHCP mode start their client by themselves: let them get their leases
  return net;
}

/** Operational state of one device from a running network: interfaces, routes, ARP, MAC table, spanning tree, leases. */
/** The ARP table as show commands read it: a router's entries carry their age in seconds, a computer's carry their state. */
function arpRows(n) {
  return n.arpEntries().map(([ip, e]) => ({ip, mac: e.mac, interface: e.iface, ...(n.kind === "router" ? {age: n.net.time - e.at} : {state: n.neighborState(ip)})}));
}

function routesOf(n) {
  // EIGRP's paths carry their own metric, and a traffic share that is listed when they differ
  return n.routingTable().flatMap(r => r.paths?.map(h => ({...r,iface:h.iface,nextHop:h.gw, ...(h.share !== undefined ? {metric: h.metric, ...(r.paths.some(x => x.share !== 1) ? {share: h.share} : {})} : {})})) ?? [r]).map(r => ({prefix: r.cidr, protocol: r.protocol, interface: r.iface,
    ...(r.nextHop ? {nextHop: r.nextHop} : {}),
    ...(r.protocol === "bgp" ? {asPath: r.asPath.join(" ")} : {}),
    ...(r.ext ? {external: true} : {}),
    ...(r.metric !== undefined ? {metric: r.metric} : {}),
    ...(r.share !== undefined ? {trafficShare: r.share} : {}),
    ...(r.protocol === "static" && r.distance !== 1 ? {distance: r.distance} : {})}));
}
/** What a tunnel interface is doing (engine/src/gre.js). */
const tunnelState = (n, i) => ({protocol: i.tunnel.up ? "up" : "down", ...(i.tunnel.up ? {} : {reason: i.tunnel.reason}), ...i.tunnel.cfg,
  address: n.tunnels.sourceAddress(i.tunnel.cfg), mtu: greMod.tunnelMtu(i.tunnel.cfg)});
function ethernetState(i) {
  if (i.serial || i.parent || i.svi || i.channel || i.tunnel || i.link?.media === "serial") return {};
  return {speed: i.ethernet?.speed ?? "auto", duplex: i.ethernet?.duplex ?? "auto",
    ...(i.link?.up !== false && i.link?.ethernetSpeed ? {
      operationalSpeed: i.link.ethernetSpeed,
      duplexMismatch: i.link.duplexMismatch,
    } : {}),
    ...(i.link?.up !== false && i.link && duplexMod.duplexOf(i.link, i) === "half" ? {operationalDuplex: "half"} : {}),
    ...(i.errors || (i.link && duplexMod.isHalf(i.link)) ? {errors: Object.fromEntries(["collisions", "lateCollisions", "excessiveCollisions", "crc", "runts"].map(k => [k, Math.max(0, (i.errors?.[k] ?? 0) - (i.errorsMark?.[k] ?? 0))]))} : {})};
}
function routes6Of(n) {
  const v = n.v6, routes = [];
  for (const a of v.addrs) routes.push({prefix: `${intToIp6(a.net)}/${a.prefix}`, protocol: "connected", interface: a.iface});
  for (const r of v.routes) {
    // Look up this prefix without letting a more specific network hide it.
    const used = v.route(intToIp6(r.net), r.prefix), active = used?.route === r;
    const out = r.iface ? {iface: r.iface} : v.addrs.find(a => inSubnet6(r.via, a.net, a.mask)) || (active ? used : null);
    routes.push({prefix: r.cidr, protocol: r.learned ? "ra" : "static", nextHop: r.via, interface: out?.iface ?? null,
      ...(!r.learned ? {distance: r.distance ?? 1, active} : {})});
  }
  if (n.ripng) for (const r of n.ripng.fib()) routes.push({prefix: r.cidr, protocol: "ripng", nextHop: r.gw, interface: r.iface ?? null, metric: r.metric});
  if (n.ospf6) for (const r of n.ospf6.fib()) routes.push({prefix: r.cidr, protocol: "ospf6", nextHop: r.gw, interface: r.iface ?? null, metric: r.metric});
  return routes;
}

/** IPv6 addresses per interface, with the state duplicate address detection gave them, and each interface's link-local address. */
function addresses6Of(n) {
  const v = n.v6, state = a => v.dadState.get(`${a.iface}|${a.ip}`) === "failed" ? "duplicate" : v.dadState.get(`${a.iface}|${a.ip}`) === "tentative" ? "tentative" : "preferred";
  return v.ifaceNames().filter(name => n.ifaces[name]).map(name => ({interface: name, linkLocal: v.linkLocal(name),
    addresses: v.addrs.filter(a => a.iface === name).map(a => ({address: `${a.ip}/${a.prefix}`, state: state(a), ...(a.slaac ? {slaac: true} : {}), ...(a.dhcp6 ? {dhcp6: true} : {})}))}));
}

function ipv6State(n) {
  return {...(n.v6 ? {addresses6: addresses6Of(n), routes6: routes6Of(n), slaac: n.v6.learned(), ...(n.v6.dhcp ? {dhcp6: n.v6.dhcp.status(), dhcp6Bindings: n.v6.dhcp.bindings()} : {}), ...(n.v6.acl ? {acl6Counters: n.v6.acl.counters()} : {}), neighbors6: [...n.v6.cache.values()].map(e => ({address: e.ip, mac: e.mac, interface: e.iface}))} : {})};
}

/** OSPF, RIP, EIGRP and backup gateways of a router, or of a Layer 3 switch's routing side. */
function routingState(n) {
  return {
    ospf: n.ospf ? {routerId: n.ospf.routerId(), neighbors: n.ospf.neighbors(), interfaces: n.ospf.interfaces(), routes: n.ospf.describe(), database: n.ospf.database()} : null,
    ...(n.vrrp ? {vrrp: n.vrrp.describe()} : {}),
    ...(n.ospf6 ? {ospf6: {routerId: n.ospf6.rid ?? null, neighbors: n.ospf6.neighbors(), interfaces: n.ospf6.interfaces(), routes: n.ospf6.describe()}} : {}),
    ...(n.hsrp ? {hsrp: n.hsrp.describe()} : {}),
    ...(n.rip ? {rip: n.rip.describe()} : {}),
    ...(n.eigrp ? {eigrp: {asn: n.eigrp.asn, routerId: n.eigrp.routerId(), neighbors: n.eigrp.neighbors(), topology: n.eigrp.topology(), interfaces: n.eigrp.interfaces()}} : {}),
  };
}

export function stateOf(net, device, spec, baseline = new Map()) {
  const n = net.node(device); if (!n || models.isPlainBox(n.kind)) return {};   // a hub has no console, so no state to show
  // frames each cable end sent and received (the network's own counters, less what `clear counters` last zeroed)
  const frames = i => {
    if (!i.link || !i.peer) return {};
    const out = `${n.name}:${i.name}>${i.peer.node.name}:${i.peer.name}`, back = `${i.peer.node.name}:${i.peer.name}>${n.name}:${i.name}`;
    return {frames: {sent: (net.counters.get(out) || 0) - (baseline.get(out) || 0), received: (net.counters.get(back) || 0) - (baseline.get(back) || 0)}};
  };
  const cabledUp = p => { const i = n.ifaces[p]; return !!(i && i.link && i.link.up !== false); };
  // the port's media and rated speed (a hardware model says both, models.js): `show interfaces status` reads them
  // (a link runs at the slower of its two ports: a Gigabit port on a Fast Ethernet one gives 100)
  const portInfo = p => { const peer = n.ifaces[p]?.peer, speed = peer ? models.linkSpeed(spec, `${device}:${p}`, `${peer.node.name}:${peer.name}`) : models.ratingOf(spec, `${device}:${p}`);
    const l = n.ifaces[p]?.link;
    // a cable that says what it is (engine/src/cable.js): its facts and the speed the link runs at, in Mb/s
    return {media: n.ifaces[p]?.media ?? "copper", ...(speed ? {ratedSpeed: speed} : {}),
      ...(l?.facts ? {cable: {...l.facts, ...(l.up !== false && l.media !== "serial" ? {speed: Math.min(l.ethernetSpeed, speed ?? Infinity)} : {})}} : {})}; };   // ratedSpeed: the hardware's Mb/s (`speed` is the configured speed, ethernetState)
  if (n.kind === "switch") {
    const svis = n.l3 ? Object.values(n.l3.ifaces) : [], routedState = p => { const i = n.l3.ifaces[p]; return i ? {address: i.ip ? `${i.ip}/${i.prefix}` : null, mac: i.mac, routed: true, ...(i.adminDown ? {} : {})} : {}; };
    // An SVI is up while some cabled, forwarding port carries its VLAN (as a Linux vlan device on a bridge follows its ports).
    const sviUp = i => n.l3.linkUp(i);
    const base = {
      interfaces: [...Object.keys(n.ifaces).map(p => ({name: p, ...(n.routed.has(p) ? routedState(p) : {}), status: !cabledUp(p) ? "down" : n.blocked.has(p) ? "admin-down" : "up", ...(n.ifaces[p].link?.reason ? {reason: n.ifaces[p].link.reason} : {}), ...portInfo(p), ...ethernetState(n.ifaces[p]), ...frames(n.ifaces[p])})),
        ...svis.filter(i => !i.routedOf || !n.ifaces[i.name]).map(i => ({name: i.name, ...(i.routedOf ? {routed: true} : {}), address: i.ip ? `${i.ip}/${i.prefix}` : null, dhcp: !!i.dhcp, ...(i.dhcp ? {lease: dhcpMod.dhcpClientInfo(n.l3).find(c => c.iface === i.name) ?? null} : {}), mac: i.mac, status: i.adminDown || n.blocked.has(i.name) ? "admin-down" : sviUp(i) ? "up" : "down"}))],
      portSecurity: n.portSecurity(),
      ...(net.power.describe(n.name) ? {poe: net.power.describe(n.name)} : {}),
      errdisabled: [...n.errdisabledPorts(), ...(n.stp?.guardShutPorts?.() ?? [])],
      stormControl: n.stormControl(),
      mac: n.macTable().map(e => ({...e, vlan: e.vlan || 1})),
      stp: n.stp && n.stp.started ? n.stp.describe() : null,
      lacp: [...n.channels.values()].map(c => c.describe()),
      dhcpSnooping: n.dhcpSnoopingState(),
      igmp: n.igmp ? n.igmp.describe() : null,
      dtp: n.dtp ? n.dtp.describe() : [],
      ...(n.vtp ? {vtp: n.vtp.describe()} : {}),
      ...(n.lldp ? {lldp: {txInterval: n.lldp.txInterval, holdMultiplier: n.lldp.holdMultiplier, description: n.lldp.description, neighbors: n.lldp.neighbors()}} : {}),
      ...(n.cdp ? {cdp: n.cdp.describe()} : {}),
      l2guard: n.l2guardState(),
    };
    if (!n.l3) return base;
    return {...base, ...(n.l3.ntpClient ? {ntpClient: apps.ntpClientState(n.l3)} : {}), ...ipv6State(n.l3), ...(n.l3.acl ? {aclCounters: n.l3.acl.counters()} : {}), ...routingState(n.l3),
      ...(n.l3.services.dhcp ? {dhcpStats: {...n.l3.dhcpStats}, dhcpConflicts: [...(n.l3.dhcpConflicts?.values() || [])], dhcpBindings: dhcpMod.dhcpBindings(n.l3), dhcpPools: dhcpMod.dhcpPoolInfo(n.l3)} : {}),
      routes: routesOf(n.l3), arp: arpRows(n.l3)};
  }
  const routes = routesOf(n), clients = dhcpMod.dhcpClientInfo(n);
  const wlc = net.wireless.controllers().find(controller => controller.node === n.name);
  const lightweightAp = net.wireless.lightweightAps().find(ap => ap.node === n.name);
  const wlan = net.wireless.aps().find(ap => ap.node === n.name);
  const stations = net.wireless.stations();
  const wifi = stations.find(station => station.node === n.name);
  return {
    time: net.time,
    ...(wlc ? {wlc} : {}),
    ...(lightweightAp ? {controller: lightweightAp} : {}),
    ...(wlan && !lightweightAp ? {wlan, wlanClients: stations.filter(station => station.ap === n.name && station.state === "associated")} : {}),
    ...(wifi ? {wifi} : {}),
    ...(n.isPhone ? {phone: n.phoneStatus()} : {}),
    ...(n.thing ? {iot: n.thing.status()} : {}),
    ...(n.broker ? {mqtt: n.broker.status()} : {}),
    ...(n.telephony ? {telephony: n.telephony.describe()} : {}),
    nameServers: n.nameServers().map(address => ({address, source: address === n.nameServer ? "configured" : "dhcp"})),
    dhcpStats: {...n.dhcpStats},
    dhcpConflicts: [...(n.dhcpConflicts?.values() || [])], dhcpBindings: dhcpMod.dhcpBindings(n), dhcpPools: dhcpMod.dhcpPoolInfo(n),
    interfaces: Object.values(n.ifaces).map(i => ({name: i.name, address: i.ip ? `${i.ip}/${i.prefix}` : null, dhcp: !!i.dhcp, ...(i.dhcp ? {lease: clients.find(c => c.iface === i.name) ?? null} : {}), mac: i.mac, ...portInfo(i.name), ...frames(i),
      status: i.adminDown || (i.parent && n.ifaces[i.parent]?.adminDown) ? "admin-down" : i.ppp ? (i.ppp.up ? "up" : "down") : i.tunnel ? (i.tunnel.up ? "up" : "down") : i.loopback || i.parent || i.media === "wireless" ? (n.linkUp(i) ? "up" : "down") : !i.link ? "down" : i.link.reason ? "down" : i.link.up === false ? "down" : "up",   // a subinterface follows its parent's cable
      ...(i.link && i.link.reason ? {reason: i.link.reason} : {}), ...ethernetState(i), ...(i.tunnel ? {tunnel: tunnelState(n, i)} : {}),
      ...(i.serial ? {media: "serial", serial: {line: i.link && (i.link.up !== false || i.link.reason) ? "up" : "down", protocol: i.link && i.link.up !== false && !i.serial.dead ? "up" : "down", encapsulation: i.serial.encap, clockRate: i.serial.clockRate, dce: !!i.serial.dce, ...(i.serial.dte ? {dte: true} : {}), ...(!i.link || net.cut.has(i.link.id) ? {noCable: true} : {})}} : {})})),
    routes,
    arp: arpRows(n),
    ...(n.acl ? {aclCounters: n.acl.counters()} : {}),
    ...(n.qos ? {qos: qosMod.qosReport(net, device)} : {}),
    ...(n.firewall ? {firewall: {...n.firewall.describe(), sessions: n.firewall.sessions(), ids: n.firewall.alertState()}} : {}),
    ...(n.ipsec?.enabled ? {crypto: {isakmp: n.ipsec.isakmpSas(), ikev2: n.ipsec.ikev2Sas(), ipsec: n.ipsec.ipsecSas()}} : {}),
    ...(n.nat ? {nat: {translations: n.nat.translations(), hits: n.nat.hits, misses: n.nat.misses, pools: n.nat.poolStats()}} : {}),
    ...routingState(n),
    ...(n.pppoe ? {pppoe: n.pppoe.describe()} : {}),
    ...(n.cdp ? {cdp: n.cdp.describe()} : {}),
    ...(n.lldp ? {lldp: {txInterval: n.lldp.txInterval, holdMultiplier: n.lldp.holdMultiplier, description: n.lldp.description, neighbors: n.lldp.neighbors()}} : {}),
    ...(n.ripng ? {ripng: n.ripng.describe()} : {}),
    ...ipv6State(n),
    ...(n.services.hostFirewall ? {firewallHits: hostwall.hostFirewallHits(n)} : {}),
    ...(n.balancer ? {balancer: n.balancer.members().map(m => ({...m}))} : {}),
    ...(n.services.filter ? {webLog: [...(n.webLog || [])]} : {}),
    ...(n.services.ntp ? {ntp: {stratum: n.services.ntp, requests: [...(n.ntpLog || [])]}} : {}),
    ...(n.ntpClient ? {ntpClient: apps.ntpClientState(n)} : {}),
    ...(n.services.syslog ? {syslog: [...(n.syslogLog || [])]} : {}),
    ...(n.bgp ? {bgp: {asn: n.bgp.asn, routerId: n.bgp.routerId(), neighbors: n.bgp.neighbors(), routes: n.bgp.describe()}} : {}),
    leases: n.dhcpLeases ? [...n.dhcpLeases].map(([mac, ip]) => ({mac, ip})) : [],
  };
}

// ---------------------------------------------------------------- the backend

/** Link indexes (order of spec.links) that have a `shutdown` interface at one end. A host that draws unplugged cables can draw these the same way:
 *  `shutdown` is a setting in the spec, not an unplugged cable, so it is not in the host's `cut` set. */
export function shutdownLinks(spec) {
  const down = new Set(spec.nodes.flatMap(n => (n.shutdown || []).map(p => `${n.name}:${p}`)));
  return new Set(spec.links.flatMap((l, i) => (down.has(l[0]) || down.has(l[1]) ? [i] : [])));
}

/** A validation message as the person at the console should read it: the device they are on is not named, and project-file names are put in their words. */
const plain = (message, device) => message
  .replace(/^node "([^"]*)": /, (_, name) => name === device ? "" : `${name}: `)
  .replace(/a switch needs a Layer 3 interface before it can have \w+/, "give a VLAN interface (interface vlan 1) or a routed port an address first")
  .replace(/ \((?:ifaces6)\)/g, "").replace(/remove its (?:ifaces6|linkLocal6) entry/, "remove its IPv6 address");

export function engineBackend(init, opts = {}) {
  const hosted = typeof init === "object" && typeof init.spec === "function";
  const o = hosted ? init : opts;
  let mine = hosted ? null : withFactoryDefaults(clone(init));
  // MAC addresses belong to the hardware (engine/src/macs.js), not to the configuration that spec() holds and `show running-config` prints.
  // The standalone CLI remembers them beside it: the running network and every saved file get them. (A host keeps them in its own spec.)
  let hardware = mine && validateSpec(mine).ok ? pinMacs(mine) : null;
  // A phone's address is in spec() as well: the call manager and its settings name the phone by it.
  if (hardware) mine = {...mine, nodes: mine.nodes.map((n, i) => n.mac === undefined && hardware.nodes[i].mac !== undefined ? {...n, mac: hardware.nodes[i].mac} : n)};
  const addressed = s => {
    if (!hardware || !s) return s;
    const by = new Map(hardware.nodes.map(n => [n.name, n]));
    return {...s, nodes: s.nodes.map(n => {
      const {mac, macs} = by.get(n.name) ?? {};
      return mac !== undefined && n.mac === undefined ? {...n, mac} : macs !== undefined ? {...n, macs} : n;   // (hardware holds all that n.macs does, and what came later)
    })};
  };
  let myCut = new Set();
  // The last model applied per device, with the spec it produced: settings the spec can't hold yet (a DHCP pool
  // still without its range, an interface with no address) stay visible until the spec is changed from elsewhere.
  const canon = v => Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : v;
  const cache = new Map(), initial = new Map(), clocks = new Map();
  const now = o.now || Date.now;
  const startedAt = now();
  const keyOf = () => JSON.stringify(spec()) + "|" + [...cut()].sort().join(",");
  const spec = () => hosted ? withFactoryDefaults(o.spec()) : mine;
  const cut = () => o.cut ? new Set(typeof o.cut === "function" ? o.cut() : o.cut) : myCut;   // a Set, or a function returning one

  // ---- the live simulation (the standalone CLI's own; a host that owns one passes `network` instead)
  // One Network runs for the life of the backend: traffic, ARP / MAC / NAT tables, counters and the clock accumulate across commands.
  // A configuration change is not applied when it is typed but when the network is next looked at: independent edits apply in place.
  // Batch mode allows topology and protocol changes to settle (engine/src/live.js). a device or cable added or removed is applied live as well
  // (engine/src/liveshape.js); only what that cannot do (a device changed kind ...) rebuilds the network, and a note says so (see notes()).
  let net = null, appliedKey = null, pendingSettle = 0, realtime = false;   // realtime: simulated time follows a clock (opr-cli interactive), so a changed device is not fast-forwarded to its settled state
  // Event and debug messages (engine/src/logbus.js): a host that owns a live network passes its bus as `logbus`; otherwise the backend's own bus
  // follows the network it keeps. Sessions subscribe to `backend.logbus`, so it is one stable object.
  const bus = o.logbus || new logMod.LogBus();
  const notes = [], baseline = new Map();   // baseline: frame counts at the last `clear counters`, per cable direction
  /** VTP: what switches learned on the running network becomes part of the project, and of the models the console holds. */
  function absorb() {
    const running = o.network ? o.network() : net;
    const learned = running?.vtpLearned?.size ? [...running.vtpLearned] : null;
    if (!learned) return;
    const next = vtpMod.takeLearned(running, spec());
    if (!next) return;
    const oldKey = keyOf();
    const errors = install(next, learned);
    if (errors.length) throw new Error(errors[0]);
    if (net && !o.network) appliedKey = JSON.stringify(addressed(spec()));
    const newKey = keyOf();
    for (const [device, entry] of cache) {
      if (entry.key !== oldKey) continue;
      entry.key = newKey;
      if (!learned.includes(device)) continue;
      const fresh = modelFromSpec(spec(), device, {cut: cut()});
      // only the VLANs: routes and protocols the console still holds stay as they are
      entry.model["network-instances"]["network-instance"].default.vlans = fresh["network-instances"]["network-instance"].default.vlans;
      if (M.vlanDbExplicit(fresh)) entry.model["openpacketrouter:vlan-database"] = true;
      M.services(entry.model).vtp = M.services(fresh).vtp;
    }
  }
  /** Before anything is read: let a network with VTP run its commands' effects. */
  let syncing = false;
  function syncVtp() {
    if (syncing || !spec()?.nodes.some(n => n.vtp)) return;
    syncing = true;
    try { network(); absorb(); } finally { syncing = false; }
  }
  function network() {
    if (o.network) return o.network();
    absorb();
    const sp = addressed(spec()), key = JSON.stringify(sp);
    if (net && key === appliedKey) { net.syncAdmin(cut(), true); settleLive(); absorb(); return net; }
    if (!validateSpec(sp).ok) return null;
    const rebuild = why => {
      if (why) notes.push(`The simulated network was rebuilt (${why}): what it had learned, its tables and counters were reset.`);
      net = freshNet(sp, cut(), o.logbus ? null : bus); pendingSettle = 0;
    };
    if (!net) rebuild();
    else {
      const r = applySpec(net, clone(sp), {cut: cut()});
      if (!r.ok) rebuild(r.reason);
      else if ((r.swapped.length || r.settle || r.shaped) && !realtime) pendingSettle = Math.max(pendingSettle, reconvergeTime(sp));
    }
    appliedKey = key;
    settleLive();
    absorb();
    return net;
  }
  /** Let a device that restarted with a new configuration run until its protocols have settled (the clock moves on). */
  function settleLive() {
    if (net && pendingSettle) { const t = pendingSettle; pendingSettle = 0; net.run(net.time + t); }
    return net;
  }
  const dropNetwork = () => { net = null; appliedKey = null; pendingSettle = 0; };

  const node = device => spec().nodes.find(n => n.name === device);
  const remember = device => {
    if (!initial.has(device)) initial.set(device, captureStartup(spec(), device));
  };
  const startup = device => {
    const n = node(device);
    // A home router's settings are saved as they are made: what it starts with is what it has now, unless that was erased.
    if (boxOf(device).length > 1 && n.startupConfig !== null) return captureStartup(spec(), device);
    return Object.hasOwn(n, "startupConfig") ? n.startupConfig : initial.get(device) ?? captureStartup(spec(), device);
  };
  // Settings the spec cannot hold yet (a DHCP pool still without its range ...) live only in the model the CLI last applied.
  // A save keeps them with the snapshot (`pending`, by model section) so that write, show startup-config and reload do not lose them.
  const pendingOf = device => {
    const c = cache.get(device);
    if (!c || c.key !== keyOf()) return {};
    const rebuilt = modelFromSpec(spec(), device, {cut: cut()}), out = {};
    for (const [k, v] of Object.entries(c.model)) if (k !== startupKey && JSON.stringify(v) !== JSON.stringify(rebuilt[k])) out[k] = clone(v);
    return out;
  };
  /** The model a snapshot boots: its spec as a model, with the pending sections laid back over it. */
  const bootModel = (boot, device, saved, {vlanDat = true} = {}) => {
    const model = modelFromSpec(boot, device, {cut: cut()});
    const vlans = m => m["network-instances"]?.["network-instance"]?.default, kept = clone(vlans(model)?.vlans);
    for (const [k, v] of Object.entries(saved.pending || {})) model[k] = clone(v);
    // A switch's VLANs are in vlan.dat, not in the saved configuration: what was pending at the last save does not bring them back.
    if (vlanDat && boot.nodes.find(x => x.name === device)?.kind === "switch" && vlans(model)) { if (kept) vlans(model).vlans = kept; else delete vlans(model).vlans; }
    return model;
  };
  // `copy startup-config running-config` merges like applying the saved commands one by one: things the running
  // configuration has and the saved one lacks stay; lists gain entries; a value both set takes the saved one.
  const mergeModels = (running, saved) => {
    if (Array.isArray(running) && Array.isArray(saved)) return [...running, ...saved.filter(x => !running.some(y => JSON.stringify(y) === JSON.stringify(x)))];
    if (running && saved && typeof running === "object" && typeof saved === "object" && !Array.isArray(running) && !Array.isArray(saved)) {
      const out = {...running};
      for (const [k, v] of Object.entries(saved)) out[k] = k in running ? mergeModels(running[k], v) : clone(v);
      return out;
    }
    return clone(saved);
  };
  // ---- starting up
  const boots = new Map();   // device -> {count, interruptible: `break` is still accepted, setup: the setup question is waiting}
  function bootState(device) {
    let state = boots.get(device);
    if (!state) boots.set(device, state = {count: 0, interruptible: false, setup: false, register: undefined});
    return state;
  }
  /** A home router is one box holding a router NAME, a switch NAME-LAN and an access point NAME-AP (studio/src/homeRouter.js). */
  const boxOf = name => {
    const nodes = spec().nodes, find = n => nodes.find(x => x.name === n), base = name.replace(/-(LAN|AP)$/, "");
    const inside = (n, kind) => find(n)?.kind === kind && String(find(n).about ?? "").startsWith("Home router:");   // names alone could be a student's own devices
    for (const b of [name, base]) if (find(b)?.kind === "router" && inside(`${b}-LAN`, "switch") && inside(`${b}-AP`, "host")) return [b, `${b}-LAN`, `${b}-AP`].includes(name) ? [b, `${b}-LAN`, `${b}-AP`] : [name];
    return [name];
  };
  // A home router keeps its settings as they are changed, so it has no unwritten configuration to lose.
  const managed = n => (n.kind === "router" || n.kind === "switch") && boxOf(n.name).length === 1;
  const skipsStartup = n => n.configRegister === "0x2142";
  const registerOf = n => n.configRegister ?? "0x2102";
  /** Change what a device keeps beside its settings (the power switch, the register, a file in flash): `change(node)` returns the new node. */
  function changeNode(device, change) {
    const current = exportedSpec(), {spec: next, cut: kept} = fitIotPort({...current, nodes: current.nodes.map(x => x.name === device ? change(x) : x)}, device, cut());
    const errors = validateSpec(next).errors;
    if (errors.length) throw new Error(plain(errors[0].message, device));
    const issues = install(next);
    if (issues.length) throw new Error(issues.join("\n"));
    if (o.setCut) o.setCut(kept); else myCut = kept;
    cache.delete(device);
  }
  /** Boot the device from here: the same for the boot monitor's `reset` and `boot`. */
  function startUp(device) {
    const {next} = bootPlan(device), booting = next.nodes.find(x => x.name === device);
    changeNode(device, () => { const {bootMonitor, ...rest} = booting; return rest; });
    backend.resetClock(device);
    booted(device, true);
    network();
  }
  /** The spec a device would have after starting now. The saved configuration is never lost by it. */
  function bootPlan(device) {
    const saved = startup(device), n = node(device), used = skipsStartup(n) ? null : saved;
    let current = exportedSpec();
    if (used !== null && !n.vlanDatDeleted && !backend.unsaved(device)) return {next: current, used};   // it runs what it would boot: nothing changes
    if (saved !== null) current = {...current, nodes: current.nodes.map(x => x.name === device ? {...x, startupConfig: clone(saved)} : x)};
    return {next: bootSpec(current, device, used ?? {node: factoryNode(node(device), current.links)}), used};
  }
  /** The device has just stopped or started: consoles begin again, and settings that only the console holds are laid back over it. */
  function booted(device, running) {
    const state = bootState(device);
    state.count++;
    state.interruptible = running && ["router", "switch"].includes(node(device).kind) && boxOf(device).length === 1;   // only these have a boot monitor
    state.setup = false;
    if (!running) return;
    state.register = registerOf(node(device));
    const used = skipsStartup(node(device)) ? null : startup(device);
    state.setup = used === null;
    // A home router started with nothing saved: what is set from now on is saved again.
    if (boxOf(device).length > 1 && node(device).startupConfig === null) changeNode(device, ({startupConfig, ...rest}) => rest);
    if (used && Object.keys(used.pending || {}).length) cache.set(device, {key: keyOf(), model: bootModel(spec(), device, used)});
  }
  /** `learned`: the devices whose VLANs VTP brought (not a change anyone typed); a host may want to know (`setLearned`). */
  function install(next, learned) {
    if (next.nodes.some(n => n.vlanDatDeleted)) {
      const before = new Map(spec().nodes.map(n => [n.name, n]));
      next = {...next, nodes: next.nodes.map(n => before.get(n.name)?.vlanDatDeleted ? rewriteVlanDat(before.get(n.name), n) : n)};
    }
    if (hosted && learned && o.setLearned) return o.setLearned(next, learned) || [];
    if (hosted && o.setSpec) return o.setSpec(next) || [];
    mine = next;
    if (validateSpec(mine).ok) hardware = pinMacs(mine, hardware ?? undefined);   // a new interface gets its address now
    return [];
  }
  function exportedSpec(current = spec()) {
    if (!current || !initial.size) return current;
    return {...current, nodes: current.nodes.map(n => {
      const saved = initial.get(n.name);
      if (!saved || Object.hasOwn(n, "startupConfig") || JSON.stringify(saved) === JSON.stringify(captureStartup(current, n.name))) return n;
      return {...n, startupConfig: clone(saved)};
    })};
  }
  /** Sticky secure addresses are learned while the network runs; saving the configuration writes them into it, as `write memory` does on a switch. */
  function absorbSticky(device) {
    if (node(device)?.kind !== "switch" || !node(device).portSecurity) return;
    const live = network()?.node(device)?.portSecurity?.() || [];
    const next = clone(spec()), ports = next.nodes.find(n => n.name === device).portSecurity;
    let changed = false;
    for (const p of live) {
      const c = ports[p.port]; if (!c || !c.sticky) continue;
      const all = [...new Set([...(c.stickyAddresses || []), ...p.sticky])];
      if (all.length !== (c.stickyAddresses || []).length) {
        c.stickyAddresses = all; changed = true;
        // a sticky address took the place of a typed one that aged out: that one leaves the configuration (one for each place needed)
        let over = new Set([...(c.addresses || []), ...all]).size - c.max;
        if (over > 0) c.addresses = (c.addresses || []).filter(mac => p.secured.includes(mac) || over-- <= 0);
      }
    }
    if (changed) { const errs = install(next); if (errs.length) throw new Error(errs.join("\n")); cache.delete(device); }
  }
  function storeStartup(device, value) {
    const next = clone(spec());
    next.nodes.find(n => n.name === device).startupConfig = value;
    if (o.save && o.save(addressed(exportedSpec(next))) === false) throw new Error("Saving failed.");
    const errs = install(next);
    if (errs.length) throw new Error(errs.join("\n"));
    cache.delete(device);
    if (net) { const at = next.nodes.findIndex(n => n.name === device); net.spec = {...net.spec, nodes: net.spec.nodes.map((n, i) => i === at ? {...n, startupConfig: value} : n)}; }   // what Network.reload reads; no behaviour changes
  }

  function putFlash(device, name, file) {
    if (!files.validFileName(name)) throw new Error("Invalid file name");
    const current = files.flashFiles(node(device));
    if (file === undefined && !Object.hasOwn(current, name)) throw new Error("File not found in flash");
    const flash = {...current};
    if (file === undefined) delete flash[name];
    else Object.defineProperty(flash, name, {value: file, enumerable: true});
    if (Object.values(flash).reduce((size, entry) => size + files.fileSize(entry), 0) > files.FLASH_CAPACITY)
      throw new Error("Flash is full");
    const next = {...spec(), nodes: spec().nodes.map(n => n.name === device ? {...n, flash} : n)};
    installFiles(next);
  }

  const downloads = device => network()?.nodes.get(device)?.ftpDownloads;
  function keepPcFiles(device, pcFiles) {
    installFiles({...spec(), nodes: spec().nodes.map(n => {
      if (n.name !== device) return n;
      const {pcFiles: old, ...rest} = n;
      return Object.keys(pcFiles).length ? {...rest, pcFiles} : rest;
    })});
  }

  function installFiles(next, stores = new Map()) {
    const oldKey = keyOf();
    const errors = install(next);
    if (errors.length) throw new Error(errors[0]);
    const newKey = keyOf();
    for (const [device, entry] of cache) {
      if (entry.key !== oldKey) continue;
      entry.key = newKey;
      if (stores.has(device)) M.services(entry.model).tftp = clone(stores.get(device));
    }
  }

  function replayConfig(device, text, running, currentModel) {
    const current = spec();
    const {kind, model, about, media, ifaces} = node(device);
    const blank = model ? factoryNode(node(device), current.links) : {name: device, kind, about, media,
      ...(kind === "router" && ifaces ? {ifaces: Object.fromEntries(Object.keys(ifaces).map(name => [name, null]))} : {})};
    const base = running ? current : bootSpec(current, device, {node: blank});
    const staged = engineBackend(base, {cut: cut()});
    if (running) {
      const errors = staged.setConfig(device, currentModel);
      if (errors.length) throw new Error(errors[0]);
    }
    const session = createSession(staged, device, {mode: "config", configurationFile: true});
    try {
      let ended = false, count = 0;
      for (const [i, raw] of text.split(/\r?\n/).entries()) {
        const line = raw.trim();
        if (session.authenticating) { session.exec(raw); continue; }   // the lines of a banner are kept as they are
        if (!line || line.startsWith("!")) continue;
        if (!ended && /^end$/i.test(line)) { ended = true; continue; }
        if (ended) throw new Error(`Unexpected text after end (line ${i + 1})`);
        const {output} = session.exec(line);
        if (/^%/m.test(output))
          throw new Error(`Configuration line ${i + 1}: ${output.split("\n").at(-1).replace(/^% /, "")}`);
        if (!session.mode.startsWith("config")) throw new Error(`Expected a configuration command on line ${i + 1}`);
        count++;
      }
      if (session.authenticating) throw new Error("The last banner has no closing delimiter");
      if (!count && !ended) throw new Error("The file contains no configuration commands");
    } finally { session.close(); }
    return staged;
  }

  const backend = {
    name: "engine",
    now,
    startedAt,
    uptime(device) {
      const live = o.network?.();
      return live ? Math.floor(live.time - live.node(device).bootTime) : null;
    },
    logbus: bus,
    /** A host that moves simulated time itself (a clock) turns this on: configuration changes are then applied as they are, and the protocols take their real time. */
    setRealtime(on) { realtime = !!on; },
    exportSpec: current => { syncVtp(); return addressed(exportedSpec(current)); },
    resetManagement() { initial.clear(); clocks.clear(); cache.clear(); baseline.clear(); boots.clear(); dropNetwork(); },
    /** A device was removed from the project: what was remembered about its saved settings goes with it. */
    forget(device) { initial.delete(device); cache.delete(device); boots.delete(device); },
    /** The device's ports changed (a module): the snapshot from before the first command is for the old ones. The caller has put
     *  it, moved to the new ports, into the spec (engine/src/management.js fitModule). Consoles carry on. */
    forgetSaved(device) { initial.delete(device); cache.delete(device); },
    saveStartup(device) {
      syncVtp();
      absorbSticky(device);
      const pending = pendingOf(device), model = cache.get(device)?.model, snapshot = captureStartup(spec(), device);
      if (Object.keys(pending).length) snapshot.pending = pending;
      storeStartup(device, snapshot);
      if (model && Object.keys(pending).length) {   // the running configuration keeps what the spec cannot hold
        const fresh = modelFromSpec(spec(), device, {cut: cut()}), kept = clone(model);
        if (Object.hasOwn(fresh, startupKey)) kept[startupKey] = fresh[startupKey]; else delete kept[startupKey];
        cache.set(device, {key: keyOf(), model: kept});
      }
    },
    eraseStartup(device) { storeStartup(device, null); },
    // A PC's files: the text files saved with the project, and what it has fetched since (which wins: it is newer).
    readPcFiles(device) { return {...node(device).pcFiles, ...Object.fromEntries(downloads(device) ?? [])}; },
    writePcFile(device, name, text) {
      if (!files.validFileName(name)) throw new Error("Choose a file name of up to 255 letters, numbers, dots, dashes or underscores.");
      if (text.length > PC_FILE_LIMIT) throw new Error(`A file on this computer holds up to ${PC_FILE_LIMIT.toLocaleString("en-US")} characters.`);
      downloads(device)?.delete(name);
      keepPcFiles(device, {...node(device).pcFiles, [name]: text});
    },
    /** Delete, or with `to` rename, one of a PC's files. False when it has no file of that name. */
    movePcFile(device, name, to) {
      const present = this.readPcFiles(device), file = present[name];
      if (!Object.hasOwn(present, name)) return false;
      if (to !== undefined && !files.validFileName(to)) throw new Error("Choose a file name of up to 255 letters, numbers, dots, dashes or underscores.");
      if (to === name) return true;
      if (to !== undefined && Object.hasOwn(present, to)) throw new Error(`There is already a file called ${to}. Delete it or choose another name.`);
      const fetched = downloads(device), saved = {...node(device).pcFiles};
      const wasFetched = fetched?.has(name), wasSaved = Object.hasOwn(saved, name);
      fetched?.delete(name);
      delete saved[name];
      if (to !== undefined) {
        fetched?.delete(to);
        delete saved[to];
        if (wasFetched) fetched.set(to, file); else saved[to] = file;
      }
      if (wasSaved || to !== undefined && Object.hasOwn(node(device).pcFiles ?? {}, to)) keepPcFiles(device, saved);
      return true;
    },
    flashFiles(device) { return files.flashFiles(node(device)); },
    deleteFlash(device, name) { putFlash(device, name); },
    /** login delay at the console: let the clock run until the device takes another try; true when it had to wait. */
    loginWait(device) {
      const running = network(), n = running?.node(device), stack = n?.l3 || n;
      const wait = stack ? wire.loginWait(stack) : 0;
      if (wait) running.run(running.time + wait);
      return wait > 0;
    },
    loginDelayed(device) { const n = network()?.node(device), stack = n?.l3 || n; if (stack) wire.loginDelayed(stack); },
    loginState(device) {
      const running = network(), n = running?.node(device), stack = n?.l3 || n;
      if (!stack?.management?.loginBlock) return {};
      return {failures: (stack.loginFails || []).filter(t => running.time - t < stack.management.loginBlock.within).length, blockedFor: Math.max(0, (stack.loginBlockedUntil || 0) - running.time)};
    },
    /** copy between flash and the running or startup configuration */
    flashCopy(device, from, to) {
      try {
        const name = (to.flash ?? from.flash);
        if (to.flash && /^(vlan\.dat|config\.(text|old)|.*\.bin)$/i.test(name))
          throw new Error("That file name is reserved for the device. Choose another name.");
        if (from.flash !== undefined) {
          const stored = files.flashFiles(node(device));
          if (!Object.hasOwn(stored, name)) throw new Error("File not found in flash");
          const file = stored[name];
          if (typeof file !== "string" || file.includes("\0")) throw new Error("The file is not a text configuration");
          const running = to.config === "running-config";
          const staged = replayConfig(device, file, running, this.getConfig(device));
          if (running) { const errors = this.setConfig(device, staged.getConfig(device)); if (errors.length) throw new Error(errors[0]); }
          else { staged.saveStartup(device); storeStartup(device, staged.spec().nodes.find(n => n.name === device).startupConfig); }
          return {ok: true, bytes: files.fileSize(file)};
        }
        let text;
        if (from.config === "running-config") text = runningConfig(this.getConfig(device), {kind: this.kind(device), ports: this.ports(device)}) + "\n";
        else {
          const saved = this.showStartup(device);
          if (saved.json === null) throw new Error("No startup configuration is saved");
          text = saved.text + "\n";
        }
        putFlash(device, name, text);
        return {ok: true, bytes: files.fileSize(text)};
      } catch (e) { return {ok: false, error: e.message}; }
    },
    copyFile(device, {download, local, localName, host, name}) {
      const running = local === "running-config", flash = local === "flash:";
      const filename = localName || name;
      let file;
      try {
        if (flash && !files.validFileName(filename)) throw new Error("Invalid file name in flash");
        if (!download) {
          if (flash) {
            const stored = files.flashFiles(node(device));
            if (!Object.hasOwn(stored, filename)) throw new Error("File not found in flash");
            file = stored[filename];
          } else if (running) {
            file = runningConfig(this.getConfig(device), {kind: this.kind(device), ports: this.ports(device)}) + "\n";
          } else {
            const saved = this.showStartup(device);
            const snapshot = startup(device);
            const blank = !Object.hasOwn(node(device), "startupConfig") && snapshot &&
              JSON.stringify(canon(snapshot.node)) === JSON.stringify(canon(factoryNode(snapshot.node, spec().links)));
            if (saved.json === null || blank) throw new Error("No startup configuration is saved");
            file = saved.text + "\n";
          }
        }
        const active = network();
        if (!active) throw new Error("The network has configuration errors");
        let result;
        try {
          const before = active.spec;
          result = tftp.tftpCopy(active, device, host, name, {file});
          const after = active.spec;
          if (before !== after) {
            const written = new Map(after.nodes.filter((n, i) => n.services?.tftp !== before.nodes[i]?.services?.tftp).map(n => [n.name, n.services.tftp]));
            if (written.size) {
              const current = spec();
              installFiles({...current, nodes: current.nodes.map(n => written.has(n.name)
                ? {...n, services: {...n.services, tftp: written.get(n.name)}} : n)}, written);
              result.changed = true;
            }
          }
        } finally { o.onFileTransfer?.(); }
        if (!result.ok || !download) return result;
        if (flash) putFlash(device, filename, result.file);
        else {
          if (typeof result.file !== "string" || result.file.includes("\0")) throw new Error("The file is not a text configuration");
          const staged = replayConfig(device, result.file, running, this.getConfig(device));
          if (running) {
            const errors = this.setConfig(device, staged.getConfig(device));
            if (errors.length) throw new Error(errors[0]);
          } else {
            staged.saveStartup(device);
            storeStartup(device, staged.spec().nodes.find(n => n.name === device).startupConfig);
          }
        }
        return {...result, changed: true};
      } catch (e) { return {ok: false, error: e.message}; }
    },
    /** Do the running settings differ from the saved ones (what `reload` offers to save)? With nothing saved, from a factory boot. */
    unsaved(device) {
      syncVtp();
      if (boxOf(device).length > 1) return false;
      const saved = startup(device);
      const base = clone(saved) ?? captureStartup(bootSpec(spec(), device, {node: factoryNode(node(device), spec().links)}), device);
      const now = captureStartup(spec(), device), pending = pendingOf(device);
      if (Object.keys(pending).length) now.pending = pending;
      // Older projects included the hardware clock in their saved configuration.
      if (base.node.management?.clock) {
        delete base.node.management.clock;
        if (!Object.keys(base.node.management).length) delete base.node.management;
      }
      // A switch keeps its VLANs in flash, so they are never something a restart would lose.
      if (node(device).kind === "switch") for (const snapshot of [now, base]) {
        for (const key of ["vlanDb", "vlanIds", "vlanNames", "vtp"]) delete snapshot.node[key];
        delete snapshot.pending?.["openpacketrouter:services"]?.vtp;
        const held = snapshot.pending?.["network-instances"]?.["network-instance"]?.default;
        if (held) { snapshot.pending = clone(snapshot.pending); delete snapshot.pending["network-instances"]["network-instance"].default.vlans; }
      }
      if (JSON.stringify(canon(now)) === JSON.stringify(canon(base))) return false;
      // A router told to start without its saved settings, and not changed since, holds nothing that could be lost.
      if (!skipsStartup(node(device))) return true;
      const factory = captureStartup(bootSpec(spec(), device, {node: factoryNode(node(device), spec().links)}), device);
      return JSON.stringify(canon(now)) !== JSON.stringify(canon(factory));
    },
    showStartup(device) {
      const saved = startup(device);
      if (!saved) return {text: "No startup configuration is saved.", json: null};
      const boot = bootSpec(spec(), device, saved, {vlanDat: false});
      const model = bootModel(boot, device, saved, {vlanDat: false});
      delete model[startupKey];
      return {text: runningConfig(model, {kind: saved.node.kind, ports: portsOf(boot, device)}), json: publicConfig(model)};
    },
    /** `copy startup-config running-config`: the saved settings become the running ones (the device does not restart). False when nothing is saved. */
    loadStartup(device) {
      const saved = startup(device);
      if (!saved) return false;
      const boot = bootSpec(spec(), device, saved, {vlanDat: false}), errors = validateSpec(boot).errors;
      if (errors.length) throw new Error(`Cannot load the saved configuration: ${plain(errors[0].message, device)}`);
      const running = this.getConfig(device), written = bootModel(boot, device, saved, {vlanDat: false});
      for (const k of ["revision", "updater"]) delete written["openpacketrouter:services"]?.vtp?.[k];
      const merged = mergeModels(running, written);
      if (Object.hasOwn(running, startupKey)) merged[startupKey] = running[startupKey]; else delete merged[startupKey];
      const errs = this.setConfig(device, merged);
      if (errs.length) throw new Error(errs.join("\n"));
      return true;
    },
    /** The power switch. Routers and switches lose what was never written: they are given their saved configuration as the power goes. */
    power(device, on) {
      if (!node(device)) throw new Error(`No device named ${device}`);
      return boxOf(device).map(part => this.powerPart(part, on)).some(Boolean);
    },
    powerPart(device, on) {
      const n = node(device);
      if (!n) throw new Error(`No device named ${device}`);
      if (!!n.powerOff === !on) return false;
      let next = !on && managed(n) ? bootPlan(device).next : exportedSpec();
      next = {...next, nodes: next.nodes.map(x => {
        if (x.name !== device) return x;
        const {powerOff, bootMonitor, ...rest} = x;
        return on ? rest : {...rest, powerOff: true};
      })};
      const errors = validateSpec(next).errors;
      if (errors.length) throw new Error(`Cannot boot the saved configuration: ${plain(errors[0].message, device)}`);
      const issues = install(next);
      if (issues.length) throw new Error(issues.join("\n"));
      cache.delete(device);
      this.resetClock(device);
      booted(device, on && managed(n));
      network();
      return true;
    },
    /** "off" or "monitor" when the device is not running, else null. */
    stopped(device) { const n = node(device); return n?.powerOff ? "off" : n?.bootMonitor ? "monitor" : null; },
    /** How often the device has started or stopped: a console that was open notices and begins again. */
    bootCount: device => bootState(device).count,
    bootState,
    register: device => registerOf(node(device)),
    /** The configuration register of a router (`config-register`, `confreg`): read at the next start. */
    setRegister(device, value) {
      if (node(device).kind !== "router") throw new Error("Only a router has a configuration register");
      if (value !== "0x2102" && value !== "0x2142") throw new Error("This simulator takes 0x2102 or 0x2142");
      bootState(device).register ??= registerOf(node(device));
      changeNode(device, ({configRegister, ...rest}) => value === "0x2142" ? {...rest, configRegister: value} : rest);
    },
    /** `break` right after a start: the device stops in its boot monitor. False when it is too late for that. */
    /** True for the router or a part of a home router. */
    boxed: device => boxOf(device).length > 1,
    interrupt(device) {
      if (!bootState(device).interruptible || backend.unsaved(device)) return false;
      changeNode(device, x => ({...x, bootMonitor: true}));
      booted(device, false);
      network();
      return true;
    },
    resume: startUp,
    answerSetup(device) { bootState(device).setup = false; },
    /** The configuration files a switch shows in flash. */
    deleteVlanDat(device) {
      if (!hasVlanDat(node(device))) throw new Error("File not found in flash");
      changeNode(device, n => ({...n, vlanDatDeleted: true}));
    },
    configFiles(device) {
      return [...(hasVlanDat(node(device)) ? ["vlan.dat"] : []), ...(startup(device) ? ["config.text"] : []), ...(node(device).configOld ? ["config.old"] : []), ...Object.keys(files.flashFiles(node(device)))];
    },
    /** A switch's saved configuration is the file config.text: renamed to config.old it is not read at the next start, and is kept. */
    renameStartup(device, from, to) {
      const name = ref => /^flash:(config\.text|config\.old)$/.exec(ref)?.[1];
      const source = name(from), target = name(to);
      if (!source || !target || source === target) throw new Error("Rename flash:config.text to flash:config.old, or back");
      const held = {"config.text": startup(device), "config.old": node(device).configOld};
      if (!held[source]) throw new Error(`There is no file flash:${source}`);
      if (held[target]) throw new Error(`flash:${target} already exists`);
      const value = clone(held[source]);
      changeNode(device, ({configOld, startupConfig, ...rest}) => target === "config.old" ? {...rest, startupConfig: null, configOld: value} : {...rest, startupConfig: value});
      if (net) net.spec = {...net.spec, nodes: net.spec.nodes.map(n => n.name === device ? {...n, startupConfig: node(device).startupConfig} : n)};
    },
    reload(device) {
      syncVtp();
      const saved = startup(device), used = skipsStartup(node(device)) ? null : saved;
      if (used === null && saved !== null) storeStartup(device, saved);   // the saved settings stay where they are
      const boot = used ?? {node: factoryNode(node(device), spec().links)}, asSaved = bootSpec(spec(), device, boot);
      const {spec: next, cut: kept} = fitIotPort(asSaved, device, cut()), unplugs = next.links.length !== asSaved.links.length;
      const errors = validateSpec(next).errors;
      if (errors.length) throw new Error(`Cannot boot the saved configuration: ${plain(errors[0].message, device)}`);
      if (o.onReload || unplugs) {   // (a cable that comes out is an edit of the network, not only a restart)
        const errs = install(next);
        if (errs.length) throw new Error(errs.join("\n"));
        o.onReload?.(device);
      } else {
        const running = network();
        if (running) {
          running.reload(device, used, validateSpec);
          install(next);
          appliedKey = JSON.stringify(spec());
          pendingSettle = Math.max(pendingSettle, reconvergeTime(next));
        } else install(next);
      }
      if (o.setCut) o.setCut(kept); else myCut = kept;
      this.resetClock(device);
      cache.delete(device);
      booted(device, true);
      return hostnameOf(node(device));
    },
    initClock(device, setting) {
      const stamp = setting ?? "2000-01-01T00:00:00Z";
      if (clocks.get(device)?.stamp !== stamp) clocks.set(device, {stamp, at: now()});
    },
    clock(device, setting) {
      const running = net || o.network ? network() : null;
      const n = running?.node(device), stack = n?.l3 || n;
      if (stack && (!o.now || stack.ntpClient?.synced))
        return new Date(Math.round(deviceClock.deviceTime(stack))).toISOString().replace(/\.\d+Z$/, "Z");
      this.initClock(device, setting);
      const {stamp, at} = clocks.get(device);
      return new Date(Date.parse(stamp) + now() - at).toISOString().replace(/\.\d+Z$/, "Z");
    },
    resetClock(device) {
      clocks.delete(device);
      const running = net || o.network ? network() : null;
      const n = running?.node(device), stack = n?.l3 || n;
      const setting = node(device)?.management?.clock;
      if (stack) deviceClock.setDeviceClock(stack, setting);
      this.initClock(device, setting);
    },
    kind: device => spec().nodes.find(n => n.name === device)?.kind ?? null,
    devices: () => spec().nodes.filter(n => !models.isPlainBox(n.kind)).map(n => n.name),   // the devices with a console: hubs, modems and the provider have none
    ports: device => portsOf(spec(), device),
    /** A PC's or server's open connections and listening ports on the running network (`netstat`). */
    sockets(device) {
      const n = network()?.node(device);
      return n ? socketsMod.sockets(n.l3 || n) : {connections: [], tcp: [], udp: []};
    },
    canCreatePorts: () => false,   // a device's interfaces are the spec's: its ifaces and its cables
    cabled: device => (spec().links || []).some(l => l.slice(0, 2).some(end => end.startsWith(`${device}:`))),
    getConfig(device) {
      syncVtp();
      const c = cache.get(device);
      return c && c.key === keyOf() ? clone(c.model) : modelFromSpec(spec(), device, {cut: cut()});
    },
    /** Apply a model. Refuses (returns the reasons) when the spec would gain a problem it did not have. */
    /** The speed (bit/s) a port of the running network sends at, or null. */
    lineRate(device, port) { return this.network()?.nodes.get(device)?.ifaces[port]?.shaper?.rate ?? null; },
    setConfig(device, model, {hostnameOnly = false} = {}) {
      let next;
      try {
        const current = spec(), old = node(device), name = M.hostname(model);
        if (hostnameOnly) {
          const revised = {...old, hostname: name};
          if (name === device) {
            delete revised.hostname;
            if (isBareModel(revised)) revised.hostname = name;
          }
          next = {spec: {...current, nodes: current.nodes.map(n => n.name === device ? revised : n)}, cut: cut()};
        } else next = specWithModel(current, device, model, {cut: cut()});
        var rewired = (current.nodes.find(x => x.name === device)?.wifi === undefined) !== (next.spec.nodes.find(x => x.name === device)?.wifi === undefined);
        if (rewired) next = fitIotPort(next.spec, device, next.cut);
      } catch (e) { return [e.message]; }
      // Refuse only problems the spec did not have before (a half-built device may already have some).
      const sig = e => `${e.path} ${e.message.replace(/\s*\(.*\)$/, "")}`;   // "(it has eth0)" changes as interfaces are added
      const before = new Set(validateSpec(spec()).errors.map(sig));
      const fresh = validateSpec(next.spec).errors.filter(e => !before.has(sig(e))).map(e => plain(e.message, device));
      if (fresh.length) return fresh;
      remember(device);
      const errs = install(next.spec);
      if (errs.length) return errs;
      Object.assign(bootState(device), {interruptible: false, setup: false});
      if (o.setCut) o.setCut(next.cut); else myCut = next.cut;
      // A device that changed between cable and radio has other ports now: the model is read afresh.
      if (rewired && models.modelOf(node(device))?.iot) cache.delete(device); else cache.set(device, {key: keyOf(), model: clone(model)});
      // A switch running port security or holding err-disabled ports sees each change at once: `shutdown` then `no shutdown` typed back to back is a
      // recovery (the port forgets what it learned dynamically), and the network must see both.
      { const sw = net?.nodes.get(device); if (sw?.errdisabled?.size || sw?.portSec?.size) network(); }
      return [];
    },
    /** Is this a phone or access point that gets no power (engine/src/poe.js)? Its console is dead; its settings can still be edited. */
    unpowered(device) { return !!network()?.nodes.get(device)?.unpowered; },
    absorb,
    state(device) {
      syncVtp();
      if (o.state) return o.state(device);
      const running = network();
      return running ? stateOf(running, device, spec(), baseline) : {};
    },
    defaultDns(device) { return network()?.node(device).nameServers?.()[0]; },
    openFtp(device, dst) {
      const net = network();
      if (!net) return {ok: false, error: "Network unavailable"};
      const client = ftp.openFtp(net, device, dst);
      const publish = result => { net.settle(1); o.onFileTransfer?.(); return result; };
      publish();
      if (!client.ok) return client;
      return {...client, close() {
        client.close();
        if (network() === net) publish();
      }, send(action) {
        if (network() !== net) return {ok: false, lost: true, error: "Connection closed"};
        return publish(client.send(action));
      }};
    },
    ftpFileNames(device) {
      const n = network()?.node(device);
      return n?.services?.ftp ? [...ftp.ftpFiles(n).keys()].sort() : [];
    },
    // Application inputs stay out of the project's saved action script.
    application(device, action) {
      const running = network();
      if (!running) return {ok: false, error: "The network has configuration errors"};
      const result = ACTIONS[action.do].run(running, {...action, src: device});
      running.settle(1);
      o.onFileTransfer?.();
      return result;
    },
    /** Run an action (ping, traceroute, dhcp, tcp, dns, ntp, syslog ... see ACTIONS in engine/src/spec.js) from `device` on the live network
     *  and let the traffic it started settle. Nothing is flushed: ARP caches, MAC tables, NAT translations and counters are the running ones. */
    run(device, action) {
      const a = {...action, src: device};
      if (o.run) return o.run(a);
      const running = network();
      if (!running) throw new Error("The network has configuration errors: " + validateSpec(spec()).errors.slice(0, 2).map(e => e.message).join("; "));
      const def = ACTIONS[a.do];
      if (!def) throw new Error(`unknown action ${a.do}`);
      const result = def.run(running, a);
      running.settle(a.settle ?? 1);
      return result;
    },
    /** Simulation mode (a host that keeps its network paused): ping and traceroute do not block. `streaming()` says whether the host wants that now; `stream(device, action, onEnd)`
     *  puts the action (one echo request) on the network as a paused PDU and calls `onEnd(result)` when its answer or timeout arrives. It returns `{cancel()}` (or just true from an older host): cancel drops the in-flight probe, so a console abort leaves nothing behind. Without the host options both are absent
     *  and the commands run to completion, as in the terminal program. */
    streaming() { return o.streaming ? !!o.streaming() : realtime && !!net; },
    stream(device, action, onEnd) {
      if (o.stream) return o.stream({...action, src: device}, onEnd);
      // the standalone interactive CLI (Realtime, no host): the echo request goes on its own live network and the clock carries it; the answer reaches `onEnd` as time passes
      const h = pduMod.startPdu(network(), {...action, src: device}, onEnd);
      if (h.error) throw new Error(h.error);
      return {cancel: () => h.cancel()};
    },
    // ---- the runtime API for commands that act on the running network (ping, ipconfig, clear ...)
    /** The live simulation (a Network, engine/src/network.js), reconciled with the current configuration; null when the spec is invalid. */
    network,
    /** Let simulated time pass: timers fire, MAC entries age, protocols converge. */
    advance(seconds) {
      const running = network();
      if (!running) throw new Error("The network has configuration errors");
      running.run(running.time + seconds);
      return running.time;
    },
    /** Empty a learned table of one device: "arp", "mac", "nat" (translations), or "counters" (the whole network's frame counts). Returns how many entries went. */
    clear(device, what, arg) {
      const running = network();
      if (!running) throw new Error("The network has configuration errors");
      const n = running.node(device), stack = n.l3 || n;
      if (what === "nat-statistics") { if (!n.nat) throw new Error("NAT is not configured on this device"); n.nat.hits = n.nat.misses = 0; return 1; }
      if (what === "neighbors6") { const k = stack.v6?.cache?.size || 0; stack.v6?.cache?.clear(); return k; }
      if (what === "eigrp") {
        if (!stack.eigrp) throw new Error("EIGRP is not running on this device");
        stack.eigrp.restart();
        return 1;
      }
      if (what === "ospf") { if (!stack.ospf) throw new Error("OSPF is not running on this device"); stack.ospf.restart(); return 1; }
      if (what === "arp") { const k = stack.arpEntries?.().length || 0; stack.arp?.clear(); stack.pending?.clear(); stack.v6?.cache?.clear(); return k; }
      if (what === "mac") { if (n.kind !== "switch") throw new Error("Only a switch has a MAC address table"); const k = n.table.size; n.table.clear(); n.seen.clear(); return k; }
      if (what === "cdp" || what === "cdp-counters") { if (!n.cdp) throw new Error("CDP is not running on this device"); if (what === "cdp") { const k = n.cdp.neighbors().length; n.cdp.clearTable(); return k; } n.cdp.clearCounters(); return 1; }
      if (what === "bgp") { if (!n.bgp) throw new Error("BGP is not running on this device"); const k = n.bgp.reset(arg === "*" ? null : arg); if (k === null) throw new Error(`No BGP neighbor ${arg}`); return k; }
      if (what === "acl") { const a = stack.acl; if (arg !== undefined && !a?.lists[arg]) throw new Error(`No access list named ${arg}`); return a ? a.clearCounters(arg) : 0; }
      if (what === "firewall") { if (!n.firewall) throw new Error("This device is not a firewall"); return n.firewall.clearSessions(); }
      if (what === "ids") { if (!n.firewall) throw new Error("This device is not a firewall"); return n.firewall.clearAlerts(); }
      if (what.startsWith("crypto-")) {
        if (!n.ipsec) throw new Error("Only a router has IPsec");
        const k = what === "crypto-sa" ? n.ipsec.clearSas(arg) : what === "crypto-counters" ? (n.ipsec.clearCounters(), 1) : n.ipsec.clearIke(what === "crypto-ikev2" ? 2 : 1);
        running.run(running.time + 1);   // the peer hears that they are gone
        return k;
      }
      if (what === "nat") { if (!n.nat) throw new Error("NAT is not configured on this device"); const k = n.nat.table().length; n.nat.clear(); return k; }
      if (what === "counters") {   // the counters are the network's (the peer's "received" is this device's "sent"): remember where they stood instead of changing them
        netmgmt.markCounters(running, device);
        let k = 0; for (const [key, v] of running.counters) if (key.startsWith(device + ":") || key.includes(">" + device + ":")) { baseline.set(key, v); k++; }
        if (n.nat) n.nat.hits = n.nat.misses = 0;
        return k;
      }
      throw new Error(`cannot clear ${what}`);
    },
    /** What the backend did on its own since the last call (the network was rebuilt, and why): lines to show the user. */
    notes() { return notes.splice(0); },
    save: o.save ? () => o.save(addressed(exportedSpec())) : undefined,
    spec: () => { syncVtp(); return spec(); },
  };
  return backend;
}

export {prefixToMask, maskToPrefix};
