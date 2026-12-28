// Configuration handlers. Each gets a context {model, s (session selection: iface, pool …), kind} and the parsed
// argument values, edits ctx.model (a copy) and may return {out}. Throwing an Error refuses the command with its
// message. A handler name may carry a parameter after a colon ("stp.set:hello-time"), so one function serves a
// family of commands.

import {TUNNEL, TUNNEL_HANDLERS, isTunnelName} from "./tunnel.js";
import {DIALER, WAN_HANDLERS, isDialerName} from "./wan.js";
import {IPSEC_HANDLERS} from "./ipsec.js";
import {files, dnsrecords, models} from "./engine-modules.js";
import {WIRELESS_HANDLERS} from "./wireless.js";
import * as M from "./model.js";
import {addr6, acl as aclModule} from "./engine-modules.js";
const {parseCidr6, intToIp6, ip6ToInt, isLinkLocal6} = addr6;
import {maskToPrefix, ospfNetworkKey, networkOf, isPrefix, prefixToMask, aclEndpoint, ipToInt, intToIp} from "./types.js";

import {extendedRule, standardRule, refuseOldStandard, isStandardList, wildcardPrefix} from "./classic.js";
import {joinBundle, notMember, canJoin, membersOf, dropEmptyChannel, noFixedEntry} from "./switchport.js";

const need = (cond, msg) => { if (!cond) throw new Error(msg); };
/** The negotiation protocol a channel-group mode belongs to. */
const protocolOf = mode => mode === "on" ? "on" : ["desirable", "auto"].includes(mode) ? "pagp" : "lacp";
const checkServerRole = iface => need(iface["openpacketrouter:dhcp6"]?.mode !== "relay", "Remove the DHCPv6 relay before serving a pool on this interface.");
const pool6 = ctx => M.services(ctx.model).dhcp6Pools?.[ctx.s.pool6] ?? need(false, "Choose a pool first: ipv6 dhcp pool NAME");
const cidrOf = (args) => {   // [prefix] or [ip, mask]
  if (args.length === 1 || isPrefix(args[0])) { const [ip, p] = args[0].split("/"); return {ip, p: +p, rest: args.slice(1)}; }
  return {ip: args[0], p: maskToPrefix(args[1]), rest: args.slice(2)};
};
const overlaps = (ip, p, a) => { const common = Math.min(p, a.prefixLength); return networkOf(ip, common) === networkOf(a.ip, common); };
/** No address of another interface may share a network with ip/p. */
function refuseOverlap(ctx, ip, p) {
  for (const [name, other] of Object.entries(M.interfaces(ctx.model))) if (name !== curIface(ctx).config.name)
    for (const a of [...M.addressesOf(other), ...M.secondariesOf(other)]) need(!overlaps(ip, p, a), `${ip}/${p} overlaps the network on ${name}`);
}
/** The first address stays while there are secondary ones. */
function needNoSecondary(ctx, what) {
  const list = M.secondariesOf(curIface(ctx));
  need(!list.length, `Remove the secondary addresses before ${what}: ${list.map(a => `no ip address ${a.ip} ${prefixToMask(a.prefixLength)} secondary`).join(", ")}`);
}
const ospfG = ctx => { need(M.ospf(ctx.model), "OSPF is not running: use router ospf first"); return M.ospf(ctx.model); };
const TIMERS = new Set(["hello-interval", "dead-interval", "retransmission-interval"]);
const ospfIfCtx = ctx => { need(M.ospf(ctx.model), "OSPF is not running: use router ospf first"); return M.ospfIf(ctx.model, curIface(ctx).config.name); };
/** The `ip ospf ...` forms are kept before `router ospf` too, as on real routers. */
const isSubinterface = i => /^[^.]+\.\d+$/.test(i.config.name);
function requireSubinterfaceAddress(ctx) {
  const i = curIface(ctx);
  need(!isSubinterface(i) || M.addressesOf(i).length || M.dhcpClientOf(i), "Give this subinterface an IPv4 address first.");
}
/** EIGRP's interface timers cannot be typed on a subinterface without an address, so they keep the last one (they could not be pasted back). */
function keepNeededAddress(ctx) {
  const i = curIface(ctx), name = i.config.name;
  if (!isSubinterface(i) || !M.addressesOf(i).length) return;
  const services = M.services(ctx.model), eigrp = i["openpacketrouter:eigrp"], undo = [];
  if (services.eigrp?.mode !== "named") for (const [key, word] of [["hello", "hello-interval"], ["hold", "hold-time"]]) if (eigrp?.[key] !== undefined) undo.push(`no ip ${word} eigrp ${eigrp.asn}`);
  need(!undo.length, `${name} has settings that need this address. Remove them first: ${undo.join(", ")}`);
}
/** A switch that routes: its `ip route` lines are its own, and `ip default-gateway` does not replace them. */
/** On a routing switch the `ip route` default lines decide: the hop of an `ip default-gateway` goes as soon as there is one. */
const dropUnusedGateway = ctx => {
  const hops = M.statics(ctx.model)["0.0.0.0/0"]?.["next-hops"]["next-hop"] || {}, all = Object.entries(hops), typed = all.filter(([, h]) => !h.config.gateway);
  if (!routingSwitch(ctx) || !typed.length || typed.length === all.length) return undefined;
  for (const [via, h] of all) if (h.config.gateway) delete hops[via];
  return {out: "Routing is on here, so the ip route lines decide: ip default-gateway was removed."};
};
const routingSwitch = ctx => ctx.kind === "switch" && M.services(ctx.model).ipRouting !== false && !models.isLayer2({kind: ctx.kind, model: M.services(ctx.model).hardware?.model});
const ipOspfIf = ctx => M.ospfSettings(ctx.model, curIface(ctx).config.name);
const ospfSet = entry => (ctx, [v], leaf) => { const e = entry(ctx); (TIMERS.has(leaf) ? e.timers.config : e.config)[leaf] = v; };
const ospfType = entry => (ctx, args, type) => { entry(ctx).config["network-type"] = type; };
const ospfUnset = entry => (ctx, args, leaf) => {
  const e = entry(ctx), config = TIMERS.has(leaf) ? e.timers.config : e.config;
  if (leaf === "metric" && args.length && config.metric !== undefined) need(config.metric === +args[0], `The configured cost is ${config.metric}`);
  delete config[leaf];
  if (!M.ospf(ctx.model) && Object.keys(e.config).length === 1 && !Object.keys(e.timers.config).length) M.forgetOspfInterface(ctx.model, curIface(ctx).config.name);
};
/** Is the selected port serial: by its own `media serial`, or because the hardware model made it a serial port (services.hardware.media). */
const isSerial = ctx => (curIface(ctx)["openpacketrouter:media"] ?? M.services(ctx.model).hardware?.media?.[ctx.s.iface]) === "serial";
/** Cable settings (shape, delay, loss) go on a physical port. A subinterface rides its parent's cable; an SVI or port-channel has none. */
const cabled = (ctx, what) => {
  const name = need(ctx.s.iface, "No interface selected") ?? ctx.s.iface, sub = /^(.+)\.\d+$/.exec(name);
  need(!/^vlan\d+$/.test(name) && !M.isLagName(name), `${name} is a logical interface with no cable of its own: ${what} is a property of a cable. Set it on a physical port.`);
  need(!sub || ctx.kind === "switch", `${name} is a subinterface: it shares the cable of ${sub?.[1]}, and ${what} would change every VLAN on it. Set it on ${sub?.[1]} instead.`);
};
const curIface = ctx => { need(ctx.s.iface, "No interface selected"); return M.iface(ctx.model, ctx.s.iface); };
/** The router advertisement settings of the selected interface, made if new. The interface's own prefix is advertised; `ipv6 nd prefix` names one
 *  more with `ipv6 unicast-routing`, and one in its place without it (advertisement6). */
const raSettings = ctx => (M.ipv6(curIface(ctx))["router-advertisement"] ||= {config: {}}).config;
const ripng = ctx => { need(ctx.s.router === "ripng" && M.services(ctx.model).ripng, "Not in RIPng configuration"); return M.services(ctx.model).ripng; };
const ospf6 = ctx => { need(M.services(ctx.model).ospf6, "OSPFv3 is not running: use ipv6 router ospf first"); return M.services(ctx.model).ospf6; };
/** The process number of OSPFv3 is local to the router: the first one set is kept, a different one is refused (one process is modelled). */
const ospf6Pid = (o, pid, remove = false) => { const cur = o.processId ?? 1; if (!remove && +pid !== 1 && o.processId === undefined && !Object.keys(o).some(k => k !== "interfaces") && !Object.keys(o.interfaces).length) o.processId = +pid; else need(cur === +pid, `OSPFv3 process ${cur} is running: only one process is modelled`); };
const ospf6If = ctx => { const o = ospf6(ctx), i = curIface(ctx).config.name; need(o.interfaces[i], `OSPFv3 is not enabled on ${i}: use ipv6 ospf PID area 0 first`); return o.interfaces[i]; };
const rip = ctx => { need(ctx.s.router === "rip" && M.services(ctx.model).rip, "Not in RIP configuration"); return M.services(ctx.model).rip; };
const needCable = ctx => need(!/^Loopback/.test(curIface(ctx).config.name), "A loopback has no cable or neighbors: this setting does not apply to it");
const hsrpGroup = (ctx, id, make = false) => {
  needCable(ctx);
  const ifn = curIface(ctx).config.name, sv = M.services(ctx.model), list = (sv.hsrp ||= []);
  let g = list.find(x => x.iface === ifn && x.group === +id);
  if (!g && make) {
    const version = sv.hsrpVersion?.[ifn] ?? 1;
    need(+id <= (version === 2 ? 4095 : 255), `Group ${id} needs version 2 ("standby version 2"): version 1 groups go up to 255`);
    g = {iface: ifn, group: +id}; list.push(g);
  }
  need(g, `HSRP group ${id} is not set up on ${ifn}`);
  return g;
};
const vrrpGroup = (ctx, id, make = false) => {
  needCable(ctx);
  const ifn = curIface(ctx).config.name, list = (M.services(ctx.model).vrrp ||= []);
  let g = list.find(x => x.iface === ifn && x.vrid === +id);
  if (!g && make) { g = {iface: ifn, vrid: +id}; list.push(g); }
  need(g, `VRRP group ${id} is not set up on ${ifn}`);
  return g;
};
/** `no standby ...` and `no vrrp ...` for a group this interface does not have say nothing. */
const hasGroup = (ctx, list, key, id) => (M.services(ctx.model)[list] || []).some(x => x.iface === curIface(ctx).config.name && x[key] === +id);
function clearVrrp(ctx, id, key, make = false) {
  if (!make && !hasGroup(ctx, "vrrp", "vrid", id)) return;
  const g = vrrpGroup(ctx, id, make);
  delete g[key];
  if (Object.keys(g).every(k => k === "iface" || k === "vrid")) HANDLERS["vrrp.remove"](ctx, [id]);
}
const bgp = ctx => { need(ctx.s.router === "bgp" && M.services(ctx.model).bgp, "Not in BGP configuration"); return M.services(ctx.model).bgp; };
const eigrp = ctx => { need(ctx.s.router === "eigrp" && M.services(ctx.model).eigrp, "Not in EIGRP configuration"); return M.services(ctx.model).eigrp; };
const eigrpIfc = ctx => curIface(ctx);
const bgpPeer = (ctx, ip) => { const p = bgp(ctx).neighbors.find(x => x.ip === ip); need(p, `No BGP neighbor ${ip}: use neighbor ${ip} remote-as ASN first`); return p; };
const lldp = ctx => { need(M.services(ctx.model).lldp, "LLDP is not running: use \"lldp run\" first"); return M.services(ctx.model).lldp; };
const acl = ctx => { need(ctx.s.acl && M.services(ctx.model).acl?.lists[ctx.s.acl], "Not in access-list configuration"); return M.services(ctx.model).acl.lists[ctx.s.acl]; };
const natSame = (a, b) => ["proto", "inside", "insidePort", "outside", "outsidePort"].every(k => a[k] === b[k]);
function natStatic(ctx, e) {
  const n = (M.services(ctx.model).nat ||= {}), list = (n.static ||= []);
  if (list.some(x => natSame(x, e))) return;                           // the same line again changes nothing
  need(!list.some(x => x.proto === e.proto && x.outside === e.outside && x.outsidePort === e.outsidePort), `${e.outside}${e.outsidePort ? ":" + e.outsidePort : ""} is already mapped to another host`);
  need(e.proto || !list.some(x => !x.proto && x.inside === e.inside), `${e.inside} already has a fixed outside address`);
  list.push(e);
}
function natUnstatic(ctx, e) {
  const n = M.services(ctx.model).nat, i = n && n.static ? n.static.findIndex(x => natSame(x, e)) : -1;
  need(i >= 0, "No such fixed mapping");
  n.static.splice(i, 1); if (!n.static.length) delete n.static; if (!Object.keys(n).length) delete M.services(ctx.model).nat;
}
const pool = ctx => { need(ctx.s.pool, "No DHCP pool selected"); return M.services(ctx.model)["dhcp-server"].pools[ctx.s.pool]; };
const STP_LEAVES = {"bridge-priority": 1, "hello-time": 1, "max-age": 1, "forwarding-delay": 1, "openpacketrouter:bridge-address": 1};

const areaSetting = update => (ctx, [area]) => {
  const config = ospfG(ctx).global.config, areas = config.areas ||= {}, id = areaKey(area);
  const settings = areas[id] ||= {};
  update(settings);
  if (!Object.keys(settings).length) delete areas[id];
  if (!Object.keys(areas).length) delete config.areas;
};
const areaKey = a => /^\d+$/.test(String(a)) ? [24, 16, 8, 0].map(b => (+a >>> b) & 255).join(".") : String(a);
/** Which MD5 key is the newest. The highest number needs no note; any other one is remembered (running-config lists it last). */
const youngestKey = (c, id) => { if (id === Math.max(...Object.keys(c.messageDigestKeys).map(Number))) delete c.messageDigestYoungest; else c.messageDigestYoungest = id; };
/** A note for a router whose areas are all stub areas: routes from outside OSPF cannot be sent into them. */
const stubOnly = ctx => {
  const c = ospfG(ctx), areas = c["openpacketrouter:networks"].map(x => areaKey(typeof x === "object" ? x.area ?? 0 : 0));
  if (areas.length && areas.every(a => c.global.config.areas?.[a]?.type === "stub")) return {out: "Every area of this router is a stub area, so these routes are not sent into OSPF"};
};
const lldpPort = ctx => need(!M.isLagName(curIface(ctx).config.name), "LLDP is set on the member ports of a port-channel, not on the port-channel itself");
const netName = x => ospfNetworkKey(typeof x === "object" ? x.network : x);
function ospfNet(ctx, p, area) {
  const l = ospfG(ctx)["openpacketrouter:networks"], e = area && area !== "0.0.0.0" ? {network: p, area} : p;
  const at = l.findIndex(x => netName(x) === ospfNetworkKey(p));
  if (at < 0) l.push(e); else l[at] = e;       // naming it again moves it to the new area
}
function ospfNoNet(ctx, p, area) {
  const g = ospfG(ctx), l = g["openpacketrouter:networks"]; need(l.some(x => netName(x) === ospfNetworkKey(p)), `OSPF is not running on ${p}`);
  if (area !== undefined) need(l.some(x => netName(x) === ospfNetworkKey(p) && areaKey(x.area ?? 0) === areaKey(area)), "No matching OSPF network in that area");
  g["openpacketrouter:networks"] = l.filter(x => netName(x) !== ospfNetworkKey(p));
}
import {MANAGEMENT_HANDLERS} from "./management.js";
import {MONITORING_HANDLERS} from "./monitoring.js";
import {IGMP_HANDLERS} from "./igmp.js";
import {QOS_HANDLERS, listInClassMap, speedChanged} from "./qos.js";
import {AAA_HANDLERS} from "./aaa.js";
import {UNDO_HANDLERS} from "./undo.js";
import {PORTSEC_HANDLERS} from "./portsec.js";
import {VLAN_HANDLERS} from "./vlans.js";
import {CDP_HANDLERS} from "./cdp.js";
import {FIREWALL_HANDLERS} from "./firewall.js";
import {WEB_HANDLERS} from "./webservices.js";
import {IOT_HANDLERS} from "./iot.js";
import {PVST_HANDLERS} from "./pvst.js";
import {L2SEC_HANDLERS} from "./l2sec.js";
import {POE_HANDLERS} from "./poe.js";
import {DOT1X_HANDLERS} from "./dot1x.js";
import {ACLSEQ_HANDLERS, append, listed, removeAt, typedFor} from "./aclseq.js";
import {TELEPHONY_HANDLERS} from "./telephony.js";
const numberedList = (ctx, number) => {
  const service = M.services(ctx.model);
  return ((service.acl ||= {lists: {}}).lists[number] ||= []);
};

/** Run a program on a TCP port, unless the load balancer or web filter is there (engine/src/webservices.js). */
function addTcp(ctx, port, program) {
  const s = M.services(ctx.model);
  need(!(+port === 80 && s.balancer), "The load balancer uses TCP port 80. Turn it off first: no balancer");
  need(!(program === "https" && s.balancer), "The load balancer carries HTTP only, so this server cannot also serve HTTPS. Turn the balancer off first: no balancer");
  need(!(+port === 8080 && s.filter), "The web filter uses TCP port 8080. Turn it off first: no webfilter (this clears its lists)");
  (s.tcp ||= {})[port] = program;
}

/** Every typed IPv6 address of the interface, the hand-set link-local one too. */
/** A computer may lose the address that reaches its IPv6 gateway: the gateway goes with it, and the answer says so. A link-local gateway stays. */
function dropStrandedGateway(ctx) {
  if (!["host", "server"].includes(ctx.kind)) return;
  const routes = M.statics(ctx.model), hops = routes["::/0"]?.["next-hops"]["next-hop"];
  const remaining = Object.values(M.interfaces(ctx.model)).flatMap(M.addressesOf6), gone = [];
  const reaches = (a, gateway) => (ip6ToInt(a.ip) & addr6.maskOf6(a.prefixLength)) === (ip6ToInt(gateway) & addr6.maskOf6(a.prefixLength));
  for (const [key, {config}] of Object.entries(hops || {})) {
    const gateway = config["next-hop"];
    if (config.interface || config.distance || isLinkLocal6(gateway) || remaining.some(a => reaches(a, gateway))) continue;
    delete hops[key];
    gone.push(gateway);
  }
  if (!gone.length) return;
  if (!Object.keys(hops).length) delete routes["::/0"];
  return {out: `The IPv6 default gateway ${gone.join(", ")} was removed too: no address here is on its network.`};
}

function removeAddresses6(ctx) {
  const v6 = M.ipv6(curIface(ctx), false);
  if (!v6) return;
  v6.addresses.address = {};
  delete v6.config?.["openpacketrouter:link-local"];
}

/** Storm control and LACP port priority act on the cable's own port. */
const onPhysicalPort = ctx => {
  need(!M.isLagName(ctx.s.iface), "Set this on the member ports of the port-channel, not on the port-channel itself");
  need(!/^vlan\d+$/i.test(ctx.s.iface), "Choose a physical switch port");
};
export const HANDLERS = {
  "qos.explain": () => ({out: "Quality of service is not simulated."}),
  "application.start": ({model}, _, service) => { M.services(model)[service] ||= {users: {}}; },
  "application.stop": ({model}, _, service) => { delete M.services(model)[service]; },
  "application.account": ({model}, [user, password], service) => {
    const config = M.services(model)[service] ||= {users: {}};
    config.users = {...config.users, [user]: password};
  },
  "application.remove-account": ({model}, [user], service) => {
    const config = M.services(model)[service];
    need(config && Object.hasOwn(config.users, user), "Account not found");
    delete config.users[user];
    if (config.rights) { delete config.rights[user]; if (!Object.keys(config.rights).length) delete config.rights; }
  },
  "application.rights": ({model}, [user, list]) => {
    const config = M.services(model).ftp;
    need(config && Object.hasOwn(config.users, user), `There is no account called ${user}`);
    const rights = {...config.rights};
    if (list === undefined || list === "all") delete rights[user];
    else rights[user] = list === "none" ? [] : list.split(",");
    if (Object.keys(rights).length) config.rights = rights; else delete config.rights;
  },
  "application.file": ({model}, [name, encoded]) => {
    let file;
    try { file = JSON.parse(decodeURIComponent(encoded)); } catch { /* Checked below. */ }
    need(files.validFile(file), "Enter text or a file size");
    const config = M.services(model).ftp ||= {users: {}};
    config.files = {...config.files, [name]: file};
  },
  "application.remove-file": ({model}, [name]) => {
    const config = M.services(model).ftp;
    need(config?.files && Object.hasOwn(config.files, name), "File not found");
    delete config.files[name];
  },
  "tftp.on": ({model}) => {
    const s = M.services(model);
    s.tftp ||= {files: {}};
    delete s.tftp.enabled;
  },
  "tftp.off": ({model}) => {
    const s = M.services(model);
    s.tftp ||= {files: {}};
    s.tftp.enabled = false;
  },
  "tftp.file": ({model}, [name, data]) => {
    let file;
    try { file = JSON.parse(decodeURIComponent(data)); } catch { /* rejected below */ }
    need(files.validFileName(name), "Invalid file name");
    need(files.validFile(file), "Enter text or a file size");
    const s = M.services(model);
    s.tftp ||= {enabled: false, files: {}};
    s.tftp.files = {...s.tftp.files, [name]: file};
  },
  "tftp.no-file": ({model}, [name]) => {
    const tftp = M.services(model).tftp;
    need(tftp && Object.hasOwn(tftp.files || {}, name), "File not found");
    delete tftp.files[name];
  },
  ...MANAGEMENT_HANDLERS, ...MONITORING_HANDLERS, ...IGMP_HANDLERS, ...QOS_HANDLERS,
  ...AAA_HANDLERS,
  ...TUNNEL_HANDLERS,
  ...WAN_HANDLERS,
  ...IPSEC_HANDLERS,
  ...UNDO_HANDLERS,
  ...PORTSEC_HANDLERS,
  ...VLAN_HANDLERS,
  ...WIRELESS_HANDLERS,
  ...CDP_HANDLERS,
  ...FIREWALL_HANDLERS,
  ...WEB_HANDLERS, ...IOT_HANDLERS,
  ...PVST_HANDLERS,
  ...L2SEC_HANDLERS,
  ...POE_HANDLERS, ...DOT1X_HANDLERS,
  ...ACLSEQ_HANDLERS,
  ...TELEPHONY_HANDLERS,
  "classic.ospf-network": (ctx, [address, wildcard, area], mode) => {
    const prefix = wildcardPrefix(address, wildcard);
    if (mode === "remove") {
      const match = ospfG(ctx)["openpacketrouter:networks"].find(x => netName(x) === prefix);
      need(match && areaKey(match.area ?? 0) === area, "No matching OSPF network in that area");
      ospfNoNet(ctx, prefix);
    } else ospfNet(ctx, address + prefix.slice(prefix.indexOf("/")), area);
  },
  "classic.ospf-default": (ctx, args, mode) => {
    const config = ospfG(ctx).global.config;
    if (mode) config["openpacketrouter:default-originate"] = mode;
    else delete config["openpacketrouter:default-originate"];
    if (mode) return stubOnly(ctx);
  },
  "classic.ospf-bandwidth": (ctx, [mbps]) => {
    const config = ospfG(ctx).global.config;
    if (mbps !== undefined) config["openpacketrouter:reference-bandwidth"] = +mbps;
    else delete config["openpacketrouter:reference-bandwidth"];
  },
  "classic.rip-network": (ctx, [address], mode) => {
    const octet = ipToInt(address) >>> 24;
    need(octet > 0 && octet !== 127 && octet < 224, "Expected a class A, B or C major network for RIP");
    const length = octet < 128 ? 8 : octet < 192 ? 16 : 24;
    HANDLERS[mode === "remove" ? "rip.no-network" : "rip.network"](ctx, [networkOf(address, length) + "/" + length]);
  },
  "classic.rip-no-summary": ctx => {
    need(rip(ctx).version !== 1, "RIPv1 uses classful summaries. Select version 2 to send subnet masks.");
  },
  "classic.acl-standard": (ctx, [number, match], action) => { if (!ctx.fromFile) refuseOldStandard(match); append(numberedList(ctx, number), standardRule(action, match), typedFor(ctx, number)); },
  "classic.acl-extended": (ctx, [number, match], form) => {
    const [action, proto] = form.split("/");
    append(numberedList(ctx, number), extendedRule(action, proto, match), typedFor(ctx, number));
  },
  "classic.acl-proto": (ctx, [number, proto, match], action) => { append(numberedList(ctx, number), extendedRule(action, proto, match), typedFor(ctx, number)); },
  "classic.acl-remark": (ctx, [number, remark]) => { append(numberedList(ctx, number), {remark}, typedFor(ctx, number)); },
  "dhcp.logging": () => {},                                             // the server always records conflicts (show ip dhcp conflict)
  "dhcp.ping": (ctx, [count]) => { const s = M.services(ctx.model); if (count === undefined || +count === 2) delete s.dhcpPing; else s.dhcpPing = +count; },
  "classic.dhcp-exclusion": (ctx, [low, high = low], mode) => {
    need(ipToInt(low) <= ipToInt(high), "The last excluded address must be at or above the first");
    const service = M.services(ctx.model), ranges = service.dhcpExcluded ||= [];
    const found = ranges.findIndex(([a, b]) => a === low && b === high);
    if (mode === "remove") {
      need(found !== -1, "No DHCP exclusion matches that range");
      ranges.splice(found, 1);
      if (!ranges.length) delete service.dhcpExcluded;
    } else if (found === -1) ranges.push([low, high]);
  },
  "classic.dhcp-network": (ctx, [address, mask]) => {
    const length = maskToPrefix(mask), start = ipToInt(networkOf(address, length));
    need(length <= 30, "The DHCP network needs usable addresses between the network and broadcast addresses");
    const p = pool(ctx);
    p.range = [intToIp(start + 1), intToIp(start + 2 ** (32 - length) - 2)];
    const first = Object.keys(M.services(ctx.model)["dhcp-server"].pools)[0] === ctx.s.pool;
    if (!first) p.netmask = mask;
    else {
      const sameSubnet = Object.values(M.interfaces(ctx.model)).flatMap(M.allAddressesOf)
        .some(a => a.prefixLength === length && ipToInt(networkOf(a.ip, length)) === start);
      // no interface there yet (or a relayed network): the pool keeps its own mask, and serves once a request from that network arrives
      if (!sameSubnet) p.netmask = mask; else delete p.netmask;
    }
  },
  "classic.nat-overload": (ctx, [acl, iface]) => {
    const service = M.services(ctx.model);
    M.iface(ctx.model, iface);
    (service.nat ||= {}).overload = {acl, interface: iface};
  },
  "classic.nat-no-overload": (ctx, [acl, iface]) => {
    const rule = M.services(ctx.model).nat?.overload;
    need(rule?.acl === acl && rule.interface === iface, "No matching interface overload rule");
    HANDLERS["nat.no-overload"](ctx);
  },
  "classic.routing": (ctx, args, mode) => {
    const svc = M.services(ctx.model);
    if (mode !== "off") { delete svc.ipRouting; return dropUnusedGateway(ctx); }
    svc.ipRouting = false;
    // the routing protocols go with it, as on real switches
    if (M.ospf(ctx.model) || svc.rip || svc.eigrp) {
      M.ospfDelete(ctx.model); delete svc.rip; delete svc.eigrp;
      return {out: "Routing is off: the routing protocol settings were removed."};
    }
  },
  "classic.ethernet": (ctx, args, setting) => {
    const [key, value] = setting.split("/"), iface = curIface(ctx);
    need(iface["openpacketrouter:media"] !== "serial" && !/^(?:Loopback\d+|vlan\d+|Po\d+)|\./.test(iface.config.name), "Speed and duplex settings require a physical Ethernet port");
    const config = iface["openpacketrouter:ethernet"] ||= {};
    if (!value || value === "auto") delete config[key];
    else config[key] = key === "speed" ? +value : value;
    if (!Object.keys(config).length) delete iface["openpacketrouter:ethernet"];
  },
  "classic.refuse": (ctx, args, feature) => {
    if (feature === "rip-summary" && rip(ctx).version === 1) return;
    const message = {
      "rip-summary": "RIPv2 automatic classful summarization is unavailable. This engine advertises the subnet masks.",
      "routed-port": "This switch routes through VLAN interfaces. Physical ports stay in the bridge.",
      "acl-proto": "That protocol cannot be matched here: a rule can name ip, icmp, tcp, udp, gre or esp.",
      usb: "There is no USB drive here. Copy to flash: or to a TFTP server.",
      boot: "boot system is not simulated: a device always starts from the image in its flash.",
      "v6-auto": "Routers here do not build addresses from router advertisements: type the address (ipv6 address).",
      "mac-address": "Changing an interface's MAC address is not simulated.",
      "proxy-arp": "Proxy ARP is not simulated: a device answers ARP only for its own addresses.",
      http: "There is no web management page on this device.",
      setup: "The guided setup is not available: set the device up with configuration commands.",
      "auto-assign": "Automatic number assignment is not simulated: give each phone its button with ephone and button.",
      sdm: "Only the IPv4 and IPv6 template exists here: sdm prefer dual-ipv4-and-ipv6 default.",
      nonegotiate: "Dynamic trunking is not modelled: trunks are always static (switchport mode trunk), so there is nothing to negotiate or disable.",
    }[feature];
    throw new Error(message);
  },
  "system.hostname": (ctx, [name]) => { ctx.model.system.config.hostname = name; },

  // ---- interfaces
  "interface.svi": (ctx, [id]) => { const name = "vlan" + id; M.iface(ctx.model, name); ctx.s.iface = name; ctx.s.range = null; },
  "interface.select": (ctx, [name]) => {
    need(!/^lo[a-z]*\d+\./i.test(name), "A loopback cannot have subinterfaces");
    if (/^Loopback\d+$/.test(name)) need(!models.isLayer2({kind: ctx.kind, model: M.services(ctx.model).hardware?.model}), "Loopbacks need a router or a Layer 3 switch");
    const ifc = M.iface(ctx.model, name);
    if (ctx.kind === "switch" && M.isLagName(name)) { ifc.config.type = "ieee8023adLag"; ifc.aggregation ??= {config: {"lag-type": "LACP"}}; }
    if (ctx.kind === "router" && isTunnelName(name)) ifc[TUNNEL] ||= {};
    if (ctx.kind === "router" && isDialerName(name)) ifc[DIALER] ||= {};
    ctx.s.iface = name; ctx.s.range = null;
  },
  // `interface range fa0/1 - 12`: the session then runs each interface command on every port of the range (cli/src/session.js)
  "interface.range": (ctx, [names]) => { need(names.length, "That range has no interfaces"); for (const n of names) M.iface(ctx.model, n); ctx.s.iface = names[0]; ctx.s.range = names.length > 1 ? names : null; },
  "subif.native": (ctx,args) => HANDLERS["subif.dot1q"](ctx,args,true),
  "subif.dot1q": (ctx, [vid], native = false) => {
    const name = curIface(ctx).config.name, m = /^(.+)\.(\d+)$/.exec(name);
    need(!/^Loopback/.test(name), "A loopback carries no VLAN: encapsulation dot1q belongs on a subinterface of a physical port");
    need(m, `encapsulation dot1q belongs on a subinterface: select one first (interface ${name}.10 makes VLAN 10's subinterface of ${name})`);
    const vlanOf = (p, i) => i["openpacketrouter:vlan"] ?? +p.slice(m[1].length + 1);
    const other = Object.entries(M.interfaces(ctx.model)).find(([p, i]) => p !== name && p.startsWith(m[1] + ".") && /^\d+$/.test(p.slice(m[1].length + 1)) && vlanOf(p, i) === +vid);
    need(!other, `${other?.[0]} already carries VLAN ${vid} on this port`);
    if (+m[2] === +vid) delete curIface(ctx)["openpacketrouter:vlan"];
    else curIface(ctx)["openpacketrouter:vlan"] = +vid;
    if (native === true) {
      need(!Object.entries(M.interfaces(ctx.model)).some(([p,i]) => i.native && p !== name && p.startsWith(m[1]+".")), "This port already has a native VLAN");
      curIface(ctx).native = true;
    } else delete curIface(ctx).native;
  },
  "interface.shutdown": ctx => { const ifc = curIface(ctx); ifc.config.enabled = false; },
  // VLAN 0 is a subinterface with no encapsulation: it carries nothing until it is given a VLAN again, so two VLANs can be swapped
  "course.no-dot1q": (ctx, [vid]) => {
    const ifc = curIface(ctx), name = ifc.config.name, m = /^.+\.(\d+)$/.exec(name);
    need(m, "encapsulation dot1q belongs on a subinterface: there is none to take off here");
    const now = ifc["openpacketrouter:vlan"] ?? +m[1];
    need(vid === undefined || +vid === now, now ? `${name} carries VLAN ${now}, not ${vid}` : `${name} has no encapsulation dot1q`);
    ifc["openpacketrouter:vlan"] = 0; delete ifc.native;
  },
  "course.min-length": ({model}, [n]) => { (model["openpacketrouter:management"] ||= {}).passwordMinLength = n; },
  "course.no-min-length": ({model}) => { delete model["openpacketrouter:management"]?.passwordMinLength; },
  "course.block-for": ({model}, [seconds, attempts, within]) => { (model["openpacketrouter:management"] ||= {}).loginBlock = {seconds, attempts, within}; },
  "course.no-block-for": ({model}) => { delete model["openpacketrouter:management"]?.loginBlock; },
  "course.trunk": () => {},   // 802.1Q is the only trunk format
  "course.as-it-is": () => {},   // already how the device behaves
  "course.lease": (ctx, [days, hours, minutes = 0]) => {
    const seconds = days * 86400 + hours * 3600 + minutes * 60;
    need(seconds > 0, "A lease has to last longer than nothing");
    return HANDLERS["dhcp.set"](ctx, [seconds], "lease");
  },
  "course.update-calendar": ({model}) => { (model["openpacketrouter:management"] ||= {}).ntpUpdateCalendar = true; },
  "course.no-update-calendar": ({model}) => { delete model["openpacketrouter:management"]?.ntpUpdateCalendar; },
  "course.range": (ctx, [area, address, mask], action) => {
    const prefix = mask.split(".").reduce((n, o) => n + (+o).toString(2).replace(/0/g, "").length, 0);
    return HANDLERS[action === "remove" ? "ospf.no-range" : "ospf.range"](ctx, [area, `${address}/${prefix}`]);
  },
  "course.sdm": () => {},   // the switch already routes and switches both IPv4 and IPv6
  // `no` with the value typed: it has to be the value that is configured
  "course.no-address": (ctx, [address, mask]) => {
    const prefix = mask.split(".").reduce((n, o) => n + (+o).toString(2).replace(/0/g, "").length, 0);
    need(!M.secondariesOf(curIface(ctx)).some(a => a.ip === address && a.prefixLength === prefix), `${address} is a secondary address: no ip address ${address} ${mask} secondary`);
    need(M.addressesOf(curIface(ctx)).some(a => a.ip === address && a.prefixLength === prefix), `${curIface(ctx).config.name} does not have the address ${address} ${mask}`);
    needNoSecondary(ctx, "removing the first address");
    return HANDLERS["ipv4.address.remove"](ctx, []);
  },
  "course.no-address6": (ctx, [prefix]) => {
    const [ip, length] = prefix.split("/");
    need(M.addressesOf6(curIface(ctx)).some(a => ip6ToInt(a.ip) === ip6ToInt(ip) && a.prefixLength === +length), `${curIface(ctx).config.name} does not have the address ${prefix}`);
    removeAddresses6(ctx);
    return dropStrandedGateway(ctx);
  },
  "interface.no-shutdown": ctx => {
    const ifc = curIface(ctx), id = ctx.kind === "switch" && M.lagOf(ifc);
    need(!id || M.iface(ctx.model, id, false)?.config.enabled !== false, `${ifc.config.name} is part of ${id}, which is shut down: use no shutdown on interface port-channel ${id?.slice?.(2)}`);
    ifc.config.enabled = true;
    // VLAN 1 starts shut down: `no shutdown` before an address has to be remembered
    if (ctx.kind === "switch" && ifc.config.name === "vlan1" && !M.addressesOf(ifc).length && !M.dhcpClientOf(ifc)) ifc["openpacketrouter:up"] = true;
  },
  "interface.description": (ctx, [text]) => {
    const ifc = curIface(ctx);
    ifc.config.description = text;
  },
  "interface.no-description": ctx => { delete curIface(ctx).config.description; },

  "ipv4.secondary.add": (ctx, [address, mask]) => {
    const ifc = curIface(ctx), name = ifc.config.name, p = maskToPrefix(mask), shown = `${address}/${p}`;
    need(!/^Loopback\d+$/.test(name) && !isTunnelName(name) && !isDialerName(name), "Further addresses are not simulated on loopback, tunnel or dialer interfaces");
    need(ctx.kind !== "switch" || /^vlan\d+$/.test(name) || ifc["openpacketrouter:routed"], `${name} is a switch port: an address goes on a VLAN interface or a routed port (no switchport)`);
    need(!M.dhcpClientOf(ifc), "This interface gets its address by DHCP: it takes no secondary address");
    need(p !== null, "That is not a valid network mask");
    need(p >= 31 || (networkOf(address, p) !== address && ipToInt(address) !== ipToInt(networkOf(address, p)) + 2 ** (32 - p) - 1), `${shown} is the network itself or its broadcast address, not a host address on it`);
    refuseOverlap(ctx, address, p);
    for (const a of M.addressesOf(ifc)) need(a.ip !== address, `${a.ip}/${a.prefixLength} is already this interface's address`);
    const rest = M.secondariesOf(ifc).filter(a => a.ip !== address);
    for (const a of [...M.addressesOf(ifc), ...rest]) need(!overlaps(address, p, a), `${shown} overlaps ${a.ip}/${a.prefixLength} on this interface: a further address needs a network of its own`);
    const list = M.secondariesOf(ifc), at = list.findIndex(a => a.ip === address), entry = {ip: address, prefixLength: p};
    ifc[M.SECONDARY] = at < 0 ? [...list, entry] : list.map((a, i) => i === at ? entry : a);
    if (!M.addressesOf(ifc).length) return {out: `The address waits: it is used once ${name} has its first address (ip address ADDRESS MASK).`};
  },
  "ipv4.secondary.remove": (ctx, [address, mask]) => {
    const ifc = curIface(ctx), p = maskToPrefix(mask), list = M.secondariesOf(ifc), rest = list.filter(a => !(a.ip === address && a.prefixLength === p));
    need(rest.length < list.length, `${ifc.config.name} does not have the secondary address ${address} ${mask}`);
    if (rest.length) ifc[M.SECONDARY] = rest; else delete ifc[M.SECONDARY];
  },

  "ipv4.address.set": (ctx, args) => {
    need(!isDialerName(curIface(ctx).config.name), "A dialer takes its address from the provider: use ip address negotiated");
    const {ip, p} = cidrOf(args);
    need(p !== null, "That is not a valid network mask");
    need(networkOf(ip, p) !== ip || p >= 31, `${ip}/${p} is the network itself, not a host address on it`);
    // a router keeps one interface per network
    if (ctx.kind === "router" || ctx.kind === "switch") refuseOverlap(ctx, ip, p);
    for (const a of M.secondariesOf(curIface(ctx))) need(!overlaps(ip, p, a), `${ip}/${p} overlaps the further address ${a.ip}/${a.prefixLength} of this interface`);
    const v4 = M.ipv4(curIface(ctx));
    v4.addresses.address = {[ip]: {config: {ip, "prefix-length": p}}};
    v4.config["dhcp-client"] = false;
  },
  "ipv6.address.set": (ctx, [prefix]) => {
    const c = parseCidr6(prefix);
    need(ip6ToInt(c.ip) !== ip6ToInt(c.cidr.split("/")[0]) || c.prefix >= 127, `${prefix} is the network itself, not a host address on it`);
    M.ipv6(curIface(ctx)).addresses.address = {[c.ip]: {config: {ip: c.ip, "prefix-length": c.prefix}}};
  },
  "ipv6.address.remove": ctx => {   // `no ipv6 address` alone: every IPv6 address, autoconfiguration too
    removeAddresses6(ctx);
    delete M.ipv6(curIface(ctx), false)?.config?.autoconfig;
    const iface = curIface(ctx);
    if (["host", "server"].includes(ctx.kind) && iface["openpacketrouter:dhcp6"]?.mode === "client") delete iface["openpacketrouter:dhcp6"];
    return dropStrandedGateway(ctx);
  },
  "ipv6.enable": ctx => {
    const v6 = M.ipv6(curIface(ctx));
    v6.config = {...v6.config, "openpacketrouter:enable": true};
  },
  "ipv6.no-enable": ctx => { delete M.ipv6(curIface(ctx), false)?.config?.["openpacketrouter:enable"]; },
  "ipv6.link-local": (ctx, [address]) => {
    need(isLinkLocal6(address), `${address} is not a link-local address: those start with fe80:`);
    const v6 = M.ipv6(curIface(ctx));
    v6.config = {...v6.config, "openpacketrouter:link-local": intToIp6(ip6ToInt(address))};
  },
  "ipv6.no-link-local": (ctx, [address]) => {
    const v6 = M.ipv6(curIface(ctx), false), set = v6?.config?.["openpacketrouter:link-local"];
    need(set && ip6ToInt(set) === ip6ToInt(address), `${address} is not this interface's link-local address`);
    delete v6.config["openpacketrouter:link-local"];
  },
  "ipv6.unicast-routing": ({model}) => { model.ipv6UnicastRouting = true; },
  "ipv6.no-unicast-routing": ({model}) => {
    // Port settings are kept, as on a router. Stored even when nothing advertises yet: a pasted
    // configuration has this line before its interfaces.
    model.ipv6UnicastRouting = false;
    return {out: "Router advertisements are off on every interface; their settings are kept." +
      (M.services(model).ipRouting === false ? "" : " This simulator still forwards IPv6 packets.")};
  },
  "ipv6.dad": ctx => { M.services(ctx.model).dad = true; },
  "ipv6.no-dad": ctx => { delete M.services(ctx.model).dad; },
  "ipv6.autoconfig": ctx => { const v6 = M.ipv6(curIface(ctx)); v6.config = {...v6.config, autoconfig: true}; },
  "ipv6.no-autoconfig": ctx => {
    const v6 = M.ipv6(curIface(ctx), false);
    need(v6?.config?.autoconfig, "This interface is not autoconfigured");
    delete v6.config.autoconfig;
  },
  "ipv6.nd.remove-prefix": (ctx, [prefix]) => {
    const v6 = M.ipv6(curIface(ctx)), ra = v6["router-advertisement"]?.config;
    const named = prefix && parseCidr6(prefix).cidr, own = M.addressesOf6(curIface(ctx)).map(a => parseCidr6(`${a.ip}/${a.prefixLength}`).cidr);
    need(named || ra?.prefix, "No prefix was set here with ipv6 nd prefix");
    need(!named || ra?.prefix === named || !own.includes(named), "That is the interface's own prefix. It comes from the interface's IPv6 address, not from ipv6 nd prefix");
    need(!named || ra?.prefix === named, "That prefix was not set here with ipv6 nd prefix");
    delete ra.prefix;
    delete ra.noAutoconfig;
    if (!Object.keys(ra).length) delete v6["router-advertisement"];
  },
  "ipv6.nd.remove-autoconfig": (ctx, [prefix]) => {
    const ra = M.raOf(curIface(ctx));
    const named = parseCidr6(prefix).cidr, own = M.addressesOf6(curIface(ctx)).map(a => parseCidr6(`${a.ip}/${a.prefixLength}`).cidr);
    need(ra?.prefix === named || own.includes(named), "That prefix was not set here with ipv6 nd prefix");
    need(ra?.prefix === named && ra.noAutoconfig, "Address creation is already allowed for this prefix.");
    delete ra.noAutoconfig;
  },
  "ipv6.nd.prefix": (ctx, [prefix, valid, preferred], option) => {
    const c = parseCidr6(prefix);
    need(c.prefix === 64, "Hosts build 64-bit interface identifiers, so the advertised network must be a /64");
    const v6 = M.ipv6(curIface(ctx));
    v6["router-advertisement"] = {config: {...(v6["router-advertisement"]?.config || {}), prefix: c.cidr}};
    const ra = v6["router-advertisement"].config;
    if (valid !== undefined) {
      need(+preferred <= +valid, "The preferred lifetime must fit within the valid lifetime.");
      ra.validLifetime = +valid;
      ra.preferredLifetime = +preferred;
    }
    if (option === "disable") ra.noAutoconfig = true;
    else delete ra.noAutoconfig;
  },
  ...Object.fromEntries([["interval", "interval"], ["router-lifetime", "routerLifetime"], ["valid-lifetime", "validLifetime"], ["preferred-lifetime", "preferredLifetime"]].map(([cmd, key]) =>
    [`ipv6.nd.${cmd}`, (ctx, [n]) => {
      raSettings(ctx)[key] = +n;
    }])),
  "ipv6.nd.flag": (ctx, args, flag) => {
    const [key, value] = flag.split("/");
    if (key === "suppress" && value === "false" && !isSerial(ctx)) delete raSettings(ctx).suppress;
    else raSettings(ctx)[key] = value === "true";
    // nothing left but the flags' defaults: the interface is as if never set
    const v6 = M.ipv6(curIface(ctx));
    if (Object.entries(v6["router-advertisement"].config).every(([k, x]) => (k === "managed" || k === "other") && !x)) delete v6["router-advertisement"];
  },
  "dhcp6.router-client": () => { throw new Error("Only PCs and servers can request DHCPv6 settings here. Give the router a fixed IPv6 address."); },
  "dhcp6.client": ctx => { curIface(ctx)["openpacketrouter:dhcp6"] = {mode: "client"}; },
  "dhcp6.server": (ctx, args, mode) => {
    const iface = curIface(ctx);
    checkServerRole(iface);
    need(M.addressesOf6(iface).length, "Assign an IPv6 address to this interface first");
    const [start, end, dns] = mode === "address" ? args : [undefined, undefined, args[0]];
    iface["openpacketrouter:dhcp6"] = {mode, ...(start ? {start, end} : {}), dns};
  },
  "dhcp6.pool": (ctx, [name]) => { ((M.services(ctx.model).dhcp6Pools ||= {})[name] ||= {}); ctx.s.pool6 = name; },
  "dhcp6.no-pool": (ctx, [name]) => { need(M.services(ctx.model).dhcp6Pools?.[name], `There is no DHCPv6 pool called ${name}`); delete M.services(ctx.model).dhcp6Pools[name]; },
  "dhcp6.set": (ctx, [value], key) => { pool6(ctx)[key] = key === "prefix" ? `${intToIp6(parseCidr6(value).net)}/${parseCidr6(value).prefix}` : value; },
  "dhcp6.unset": (ctx, args, key) => { delete pool6(ctx)[key]; },
  // the pool an interface serves, and the server it relays to: either may be typed before the pool or the address exists
  "dhcp6.use": (ctx, [name]) => { checkServerRole(curIface(ctx)); curIface(ctx)["openpacketrouter:dhcp6"] = {mode: "pool", pool: name}; },
  "dhcp6.no-use": (ctx, [name]) => {
    const now = curIface(ctx)["openpacketrouter:dhcp6"];
    need(now?.mode === "pool" && now.pool === name, `This interface does not serve pool ${name}`);
    delete curIface(ctx)["openpacketrouter:dhcp6"];
  },
  "dhcp6.relay": (ctx, [destination, out]) => {
    need(out || !addr6.isLinkLocal6(destination), "A link-local destination needs the port it is reached through: add the interface after the address");
    const current = curIface(ctx)["openpacketrouter:dhcp6"];
    need(!current || current.mode === "relay", "Remove the DHCPv6 server before setting up a relay.");
    need(!current || (ip6ToInt(current.destination) === ip6ToInt(destination) && current.out === out), "This interface supports one DHCPv6 relay destination. Remove the current one first.");
    curIface(ctx)["openpacketrouter:dhcp6"] = {mode: "relay", destination, ...(out ? {out} : {})};
  },
  "dhcp6.no-relay": (ctx, [destination]) => {
    const relay = curIface(ctx)["openpacketrouter:dhcp6"];
    need(relay?.mode === "relay", "This interface relays to no DHCPv6 server");
    need(!destination || destination === relay.destination, `This interface relays to ${relay.destination}`);
    delete curIface(ctx)["openpacketrouter:dhcp6"];
  },
  "dhcp6.remove": (ctx, args, role) => {
    const iface = curIface(ctx);
    need(iface["openpacketrouter:dhcp6"]?.mode !== "relay", "There is no DHCPv6 server on this port. Use no ipv6 dhcp relay destination to stop relaying.");
    need(iface["openpacketrouter:dhcp6"], `No DHCPv6 ${role} on this interface`);
    delete iface["openpacketrouter:dhcp6"];
  },
  "ipv6.nd.remove": ctx => {
    const v6 = M.ipv6(curIface(ctx), false);
    need(v6?.["router-advertisement"], "This interface sends no router advertisements");
    delete v6["router-advertisement"];
  },
  "static6.exit": (ctx, [dst, out, distance], action) => {
    const hardware = M.services(ctx.model).hardware;
    need(models.MODELS[hardware?.model]?.serialIPv6 && hardware.media[out] === "serial",
      "Give the next-hop IPv6 address after this port");
    const prefix = parseCidr6(dst).cidr;
    if (action === "add") return M.addStatic6(ctx.model, prefix, null, distance, out);
    const all = M.statics(ctx.model), hops = all[prefix]?.["next-hops"]["next-hop"];
    const hop = hops?.[`null%${out}`];
    need(hop && (!distance || (hop.config.distance ?? 1) === +distance), `There is no matching static route to ${prefix}`);
    delete hops[`null%${out}`];
    if (!Object.keys(hops).length) delete all[prefix];
  },
  "static6.add": (ctx, args) => {
    const [prefix, hop, distance, out] = static6Args(args);
    M.addStatic6(ctx.model, prefix, hop, distance, out);
  },
  "static6.remove": (ctx, args) => {
    const [prefix, hop, distance, out] = static6Args(args);
    const all = M.statics(ctx.model), hops = all[prefix]?.["next-hops"]["next-hop"];
    const index = out ? `${hop}%${out}` : hop;
    need(hops && (!hop || (hops[index] && (!distance || (hops[index].config.distance ?? 1) === distance))), `There is no matching static route to ${prefix}`);
    if (hop) delete hops[index];
    if (!hop || !Object.keys(hops).length) delete all[prefix];
  },
  "ipv4.address.dhcp": ctx => { needCable(ctx); need(!isDialerName(curIface(ctx).config.name), "A dialer takes its address from the provider: use ip address negotiated"); needNoSecondary(ctx, "ip address dhcp"); const v4 = M.ipv4(curIface(ctx)); v4.addresses.address = {}; v4.config["dhcp-client"] = true; },
  "ipv4.address.remove": ctx => {
    const ifc = curIface(ctx), v4 = M.ipv4(ifc, false);
    if (ifc["openpacketrouter:negotiated"]) { delete ifc["openpacketrouter:negotiated"]; return; }
    if (v4) keepNeededAddress(ctx);
    delete ifc[M.SECONDARY];   // without a value every address goes, the further ones too
    if (!v4) return;   // nothing else to remove
    v4.addresses.address = {}; v4.config["dhcp-client"] = false;
  },

  // ---- static routes (FRRouting style: ip route PREFIX NEXTHOP; the mask form is accepted too)
  "static.add": (ctx, values, named) => {
    const args = named ? values.slice(0, -1) : values;
    const {ip, p, rest: [via, distance]} = cidrOf(args);
    need(p !== null, "That is not a valid network mask");
    const prefix = `${networkOf(ip, p)}/${p}`;
    const r = M.statics(ctx.model)[prefix] ||= {prefix, config: {prefix}, "next-hops": {"next-hop": {}}};
    r["next-hops"]["next-hop"][via] = {index: via, config: {index: via, "next-hop": via, ...(named ? {label: values.at(-1)} : {}), ...(distance !== undefined ? {distance} : {})}};
    return dropUnusedGateway(ctx);
  },
  "static.add-full": (ctx, values, named) => {
    const args = named ? values.slice(0, -1) : values;   // ip route NET MASK IFNAME NEXTHOP [DISTANCE]: a next hop and the interface it is reached through
    const {ip, p, rest: [ifn, via, distance]} = cidrOf(args);
    need(p !== null, "That is not a valid network mask");
    const prefix = `${networkOf(ip, p)}/${p}`;
    const r = M.statics(ctx.model)[prefix] ||= {prefix, config: {prefix}, "next-hops": {"next-hop": {}}};
    r["next-hops"]["next-hop"][via] = {index: via, config: {index: via, "next-hop": via, ...(named ? {label: values.at(-1)} : {}), interface: ifn, ...(distance !== undefined ? {distance} : {})}};
    return dropUnusedGateway(ctx);
  },
  "static.remove-full": (ctx, values, named) => {
    const args = named ? values.slice(0, -1) : values;
    const {ip, p, rest: [ifn, via]} = cidrOf(args);
    const prefix = `${networkOf(ip, p)}/${p}`, all = M.statics(ctx.model), r = all[prefix], h = r?.["next-hops"]["next-hop"][via];
    need(h && h.config.interface === ifn, `There is no static route to ${prefix} via ${via} out ${ifn}`);
    delete r["next-hops"]["next-hop"][via];
    if (!Object.keys(r["next-hops"]["next-hop"]).length) delete all[prefix];
  },
  "static.remove": (ctx, values, named) => {
    const args = named ? values.slice(0, -1) : values;
    const {ip, p, rest: [via, distance]} = cidrOf(args);
    const prefix = `${networkOf(ip, p)}/${p}`, all = M.statics(ctx.model), r = all[prefix];
    need(r && (!via || (r["next-hops"]["next-hop"][via] && (!distance || (r["next-hops"]["next-hop"][via].config.distance ?? 1) === distance))), `There is no static route to ${prefix}${via ? ` via ${via}` : ""}`);
    if (via) delete r["next-hops"]["next-hop"][via]; else delete all[prefix];
    if (all[prefix] && !Object.keys(all[prefix]["next-hops"]["next-hop"]).length) delete all[prefix];
  },
  // `ip default-gateway`. On a routing switch it is kept apart from `ip route` lines (config.gateway), which it never touches.
  "static.default": (ctx, [via]) => {
    const all = M.statics(ctx.model), hops = () => all["0.0.0.0/0"]?.["next-hops"]["next-hop"];
    if (routingSwitch(ctx) && Object.values(hops() || {}).some(h => !h.config.gateway))
      return {out: "Routing is on here, so ip default-gateway is not used: the ip route lines decide."};
    if (ctx.kind !== "router") delete all["0.0.0.0/0"];   // one gateway: a new one takes the old one's place
    HANDLERS["static.add"](ctx, ["0.0.0.0/0", via]);
    if (ctx.kind === "switch") hops()[via].config.gateway = true;
  },
  "static.no-default": ctx => {
    const all = M.statics(ctx.model), hops = all["0.0.0.0/0"]?.["next-hops"]["next-hop"];
    if (routingSwitch(ctx)) for (const [via, h] of Object.entries(hops || {})) { if (h.config.gateway) delete hops[via]; }
    if (!routingSwitch(ctx) || (hops && !Object.keys(hops).length)) delete all["0.0.0.0/0"];
  },

  // ---- spanning tree (openconfig-spanning-tree)
  "stp.enable": ctx => { if (!M.stpEnabled(ctx.model)) M.stpGlobal(ctx.model)["enabled-protocol"] = ["STP"]; },
  "stp.mode": (ctx, args, mode) => PVST_HANDLERS["pvst.mode"](ctx, args, mode),
  "stp.mode.unset": ctx => { if (M.stpEnabled(ctx.model)) PVST_HANDLERS["pvst.mode"](ctx, [], M.services(ctx.model).hardware ? "PVST" : "STP"); },
  "stp.portfast": ctx => { need(M.stpEnabled(ctx.model), "Turn spanning tree on first (spanning-tree)"); M.stpPort(ctx.model, curIface(ctx).config.name)["edge-port"] = "EDGE_ENABLE"; },
  "stp.portfast.unset": ctx => { const c = M.stpPort(ctx.model, curIface(ctx).config.name, false); if (c) delete c["edge-port"]; },
  "stp.guard": (ctx, args, leaf) => { need(M.stpEnabled(ctx.model), "Turn spanning tree on first (spanning-tree)"); const c = M.stpPort(ctx.model, curIface(ctx).config.name);
    if (leaf === "loop-guard") delete c["openpacketrouter:root-guard"];
    if (leaf === "root-guard") delete c["openpacketrouter:loop-guard"];
    c["openpacketrouter:" + leaf] = true; },
  "stp.guard.unset": (ctx, args, leaf) => { const c = M.stpPort(ctx.model, curIface(ctx).config.name, false); if (c) { for (const x of leaf === "guard" ? ["root-guard", "loop-guard"] : [leaf]) delete c["openpacketrouter:" + x]; } },
  "stp.auto-edge": (ctx, args, on) => {
    need(M.stpEnabled(ctx.model) && M.stpGlobal(ctx.model)["enabled-protocol"][0] === "RSTP", "Automatic edge detection belongs to rapid spanning tree: use spanning-tree mode rstp first");
    if (on === "on") delete M.stpGlobal(ctx.model)["openpacketrouter:auto-edge"]; else M.stpGlobal(ctx.model)["openpacketrouter:auto-edge"] = false;
  },
  "stp.disable": ctx => { ctx.model.stp = M.emptyModel("").stp; },
  "stp.set": (ctx, [v], leaf) => { need(STP_LEAVES[leaf], `unknown setting ${leaf}`); M.stpGlobal(ctx.model)[leaf] = v; },
  "stp.unset": (ctx, args, leaf) => { delete M.stpGlobal(ctx.model)[leaf]; },
  "stp.port.set": (ctx, [v], leaf) => { M.stpPort(ctx.model, curIface(ctx).config.name)[leaf] = v; },
  "stp.port.unset": (ctx, args, leaf) => { const c = M.stpPort(ctx.model, curIface(ctx).config.name, false); if (c) delete c[leaf]; },

  // ---- link aggregation (LACP): channel-group N mode active on a member port makes interface PoN
  "lag.join": (ctx, [n], how = "active") => {
    const ifc = curIface(ctx); need(!M.isLagName(ifc.config.name), "A port-channel cannot join a channel");
    const id = `Po${n}`, mode = how.replace("-non-silent", ""), quiet = how !== mode;
    canJoin(ifc, id);
    noFixedEntry(ctx.model, ifc.config.name);
    const only = ifc["openpacketrouter:channel-protocol"];
    need(!only || protocolOf(mode) === only, `This port has channel-protocol ${only}: use ${only === "pagp" ? "mode desirable or auto" : "mode active or passive"}, or enter no channel-protocol first`);
    const others = Object.values(M.interfaces(ctx.model)).filter(i => M.lagOf(i) === id && i !== ifc);
    const theirs = others[0] && (others[0]["openpacketrouter:channel-mode"] ?? "active");
    need(!others.length || protocolOf(theirs) === protocolOf(mode), `The other members of ${id} use mode ${theirs}: every port of a channel uses one protocol`);
    need(others.every(i => (i["openpacketrouter:channel-mode"] ?? "active") === mode && !!i["openpacketrouter:channel-non-silent"] === quiet), `The other members of ${id} use mode ${theirs}${others[0]?.["openpacketrouter:channel-non-silent"] ? " non-silent" : ""}: every member of a channel must use the same mode`);
    if (ctx.kind === "switch" && protocolOf(mode) !== "lacp" && M.lagOf(ifc) !== id)
      need(others.length < 8, `${id} already has eight ports, the limit for mode ${mode}.`);
    if (mode !== "active") ifc["openpacketrouter:channel-mode"] = mode; else delete ifc["openpacketrouter:channel-mode"];
    if (quiet) ifc["openpacketrouter:channel-non-silent"] = true; else delete ifc["openpacketrouter:channel-non-silent"];
    const po = M.iface(ctx.model, id); po.config.type = "ieee8023adLag"; po.aggregation = {config: {"lag-type": {on: "STATIC", pagp: "PAGP"}[protocolOf(mode)] ?? "LACP"}};
    M.setLag(ifc, id);
    const out = joinBundle(ctx.model, ifc.config.name, id);
    return out ? {out} : undefined;
  },
  "lag.protocol": (ctx, args, protocol) => {
    const ifc = curIface(ctx); need(!M.isLagName(ifc.config.name), "channel-protocol is set on a member port, not on the port-channel");
    if (protocol === "none") { delete ifc["openpacketrouter:channel-protocol"]; return; }
    const id = M.lagOf(ifc), mode = ifc["openpacketrouter:channel-mode"] ?? "active";
    need(!id || protocolOf(mode) === protocol, `This port is in ${id} with mode ${mode}: enter no channel-group first`);
    ifc["openpacketrouter:channel-protocol"] = protocol;
  },
  "lag.leave": ctx => {
    const ifc = curIface(ctx), id = M.lagOf(ifc); M.clearLag(ifc); delete ifc["openpacketrouter:channel-mode"]; delete ifc["openpacketrouter:channel-non-silent"];
    if (id) dropEmptyChannel(ctx.model, id);
  },
  "lag.rate": (ctx, args, rate) => {
    const ifc = curIface(ctx); need(M.isLagName(ifc.config.name), "lacp rate is set on a port-channel (interface Po1)");
    need(!membersOf(ctx.model, ifc.config.name).some(p => protocolOf(M.iface(ctx.model, p)["openpacketrouter:channel-mode"] ?? "active") === "pagp"), `${ifc.config.name} uses PAgP, which has no lacp rate`);
    if (rate === "fast") M.lacpInterval(ctx.model, ifc.config.name).interval = "FAST"; else { const c = M.lacpInterval(ctx.model, ifc.config.name, false); if (c) delete c.interval; }
  },
  // ---- LLDP passes through a switch (bridge group_fwd_mask bit 14)
  // ---- DHCP snooping (engine/src/network.js dhcpSnooping; the trust flag is an extension on the interface)
  "snoop.on": ctx => { M.services(ctx.model).dhcpSnooping = true; },
  "snoop.trust": ctx => { notMember(curIface(ctx)); need(!curIface(ctx)["openpacketrouter:ip-verify-source"], "This port has ip verify source: IP source guard is for untrusted ports"); curIface(ctx)["openpacketrouter:dhcp-snooping-trust"] = true; },
  "snoop.untrust": ctx => { delete curIface(ctx)["openpacketrouter:dhcp-snooping-trust"]; },
  "bridge.lldp-forward": ctx => { M.services(ctx.model).forwardLldp = true; },
  "bridge.no-lldp-forward": ctx => { delete M.services(ctx.model).forwardLldp; },

  // ---- storm control (engine/src/link.js Police; stored as an extension on the interface)
  "course.system": ({model}, [priority], off) => { if (off) delete model.lacpPriority; else model.lacpPriority = priority; },
  "course.dhcp": ({model}, args, off) => { if (off) model.dhcpDisabled = true; else delete model.dhcpDisabled; },
  "course.login": ({model}, [seconds], key) => { (model["openpacketrouter:management"] ||= {})[key] = seconds ?? true; },
  "port.option": (ctx, [priority], option) => {
    const [key, ...value] = option.split("-");
    const i = curIface(ctx);
    need(!/^vlan\d+$/i.test(ctx.s.iface) && !i["openpacketrouter:routed"], "Select a switching port first");
    if (key === "protected" || key === "linkType") notMember(i);
    else onPhysicalPort(ctx);
    (i.portOptions ||= {})[key] = priority ?? (value.join("-") || true);
    if (option === "action-trap") return {out:"Excess broadcasts will be logged locally. SNMP traps are not simulated."};
  },
  "port.clear": (ctx, args, key) => { delete curIface(ctx).portOptions?.[key]; },
  "storm.level": (ctx, [value, low], pps) => {
    onPhysicalPort(ctx);
    const valid = v => /^\d+(?:\.\d{1,2})?$/.test(v) && +v <= 100;
    if (pps) need(low === undefined || +low <= +value, "Use a lower limit no higher than the first packet rate");
    else need(valid(value) && (low === undefined || valid(low) && +low <= +value), "Use a percentage from 0 to 100 and a lower limit no higher than the first");
    curIface(ctx)["openpacketrouter:storm-control"] = {broadcast: pps ? {pps:value} : {percent:+value}};
    if (low !== undefined) return {out:"Only the upper limit applies. A separate lower threshold is not simulated."};
  },
  "storm.broadcast": (ctx, [rate, burst]) => {
    onPhysicalPort(ctx);
    curIface(ctx)["openpacketrouter:storm-control"] = {broadcast: {rate, burst}};
  },
  "storm.off": ctx => { const i = curIface(ctx); need(i["openpacketrouter:storm-control"], "Storm control is not on for this port"); delete i["openpacketrouter:storm-control"]; },
  // ---- port mirroring (monitor sessions)
  "monitor.dest": (ctx, [n, port]) => {
    need(!M.isLagName(port) && !M.lagOf(M.iface(ctx.model, port)) && !/^vlan\d+$/.test(port), "Choose a physical destination port outside a port-channel");
    const all = M.monitor(ctx.model), s = (all[n] ||= {sources: {}});
    need(!Object.entries(all).some(([k, x]) => k !== String(n) && x.destination === port), `${port} is already the destination of another session`);
    need(!Object.values(all).some(x => port in x.sources), `${port} is a source of a session; a destination cannot also be a source`);
    s.destination = port;
  },
  "monitor.src": (ctx, [n, port], dir) => {
    need(!/^vlan\d+$/.test(port), "Choose a switch port or port-channel as the source");
    const all = M.monitor(ctx.model), s = (all[n] ||= {sources: {}});
    need(!Object.values(all).some(x => x.destination === port), `${port} is a monitor destination; a destination cannot also be a source`);
    s.sources[port] = dir;
  },
  "monitor.src.unset": (ctx, [n, port]) => {
    const s = M.monitor(ctx.model, false)[n]; need(s && port in s.sources, `${port} is not a source of session ${n}`);
    delete s.sources[port];
  },
  "monitor.unset": (ctx, [n]) => { need(M.monitor(ctx.model, false)[n], `No monitor session ${n}`); delete ctx.model.monitor[n]; if (!Object.keys(ctx.model.monitor).length) delete ctx.model.monitor; },
  // ---- MAC address table aging (openconfig fdb mac-aging-time)
  "fdb.static": (ctx, [mac, vlan, port]) => {
    const fdb = M.fdb(ctx.model), others = (fdb["openpacketrouter:static"] || []).filter(e => e.mac !== mac || e.vlan !== vlan);
    const on = M.iface(ctx.model, port, false);
    need(!/^(vlan|loopback)/i.test(port) && !(on && (M.lagOf(on) || on["openpacketrouter:routed"])), `A fixed entry goes on a switch port or a port-channel, not on ${port}`);
    need(!(parseInt(mac, 16) & 1), `${mac} is a group address: a fixed entry takes the address of one device`);
    fdb["openpacketrouter:static"] = [...others, {mac, vlan, port}];
  },
  "fdb.no-static": (ctx, [mac, vlan, port]) => {
    const fdb = M.fdb(ctx.model), all = fdb["openpacketrouter:static"] || [], rest = all.filter(e => e.mac !== mac || e.vlan !== vlan || e.port !== port);
    need(rest.length < all.length, `There is no fixed entry for ${mac} in VLAN ${vlan} on ${port}`);
    if (rest.length) fdb["openpacketrouter:static"] = rest; else delete fdb["openpacketrouter:static"];
  },
  "fdb.aging": (ctx, [v]) => { M.fdb(ctx.model)["mac-aging-time"] = v; },
  "fdb.aging.unset": ctx => { delete M.fdb(ctx.model)["mac-aging-time"]; },

  // ---- link shaping (token bucket on the interface's egress)
  // ---- cables (a teaching model, engine/src/cable.js): media of a port, clock rate and encapsulation of a serial port, mdix for the device
  "media.set": (ctx, args, media) => { curIface(ctx)["openpacketrouter:media"] = media; },
  "media.remove": ctx => { const i = curIface(ctx); delete i["openpacketrouter:media"]; delete i["openpacketrouter:clock-rate"]; delete i["openpacketrouter:encapsulation"]; },
  "serial.clock-rate": (ctx, [bps]) => { need(isSerial(ctx), "That is not a serial port: use \"media serial\" on it first");
    need(!ctx.state().interfaces?.find(i => i.name === ctx.s.iface)?.serial?.dte, "This is the DTE end of the cable. Set the clock rate on the DCE end.");
    curIface(ctx)["openpacketrouter:clock-rate"] = bps; return speedChanged(ctx, {clock: true}); },
  "line.arp-timeout": (ctx, [seconds]) => { curIface(ctx)["openpacketrouter:arp-timeout"] = +seconds; },
  "line.no-arp-timeout": ctx => { delete curIface(ctx)["openpacketrouter:arp-timeout"]; },
  "line.bandwidth": (ctx, [kbps]) => { curIface(ctx)["openpacketrouter:bandwidth"] = +kbps; return speedChanged(ctx); },
  "line.no-bandwidth": ctx => { delete curIface(ctx)["openpacketrouter:bandwidth"]; return speedChanged(ctx); },
  "serial.no-clock-rate": ctx => { delete curIface(ctx)["openpacketrouter:clock-rate"]; return speedChanged(ctx, {clock: true}); },
  "serial.encapsulation": (ctx, args, enc) => { if (isDialerName(ctx.s.iface || "")) { need(enc === "ppp", "A dialer runs PPP: use encapsulation ppp"); (curIface(ctx)[DIALER] ||= {}).ppp = true; return; } need(isSerial(ctx), "That is not a serial port: use \"media serial\" on it first"); curIface(ctx)["openpacketrouter:encapsulation"] = enc; },
  "serial.no-encapsulation": ctx => { if (curIface(ctx)[DIALER]) { delete curIface(ctx)[DIALER].ppp; return; } delete curIface(ctx)["openpacketrouter:encapsulation"]; },
  "mdix.auto": ctx => { M.services(ctx.model).autoMdix = true; },
  "mdix.no-auto": ctx => { delete M.services(ctx.model).autoMdix; },
  // shaping, delay and loss belong to the cable: an interface with no cable of its own (a subinterface, an SVI, a port-channel) has none to change
  "shaper.set": (ctx, [rate, burst, limit]) => { cabled(ctx, "shape"); curIface(ctx)["openpacketrouter:shaper"] = {rate, burst, limit}; },
  "shaper.remove": ctx => { delete curIface(ctx)["openpacketrouter:shaper"]; },
  "linkdelay.set": (ctx, [ms]) => { cabled(ctx, "delay"); curIface(ctx)["openpacketrouter:delay"] = ms; },
  "linkdelay.remove": ctx => { delete curIface(ctx)["openpacketrouter:delay"]; },
  "linkloss.set": (ctx, [toBad, toGood, inBad, inGood]) => { cabled(ctx, "loss"); curIface(ctx)["openpacketrouter:loss"] = {toBad, toGood, inBad, inGood}; },
  "linkloss.remove": ctx => { delete curIface(ctx)["openpacketrouter:loss"]; },

  // ---- OSPFv2 (openconfig-ospfv2: global router-id, one area 0, per-interface metric/timers)
  "ospf.enter": ctx => { M.ospf(ctx.model, true); ctx.s.router = "ospf"; },
  // `router ospf 1`: the number is a label that is kept (spec ospf.processId); a router runs one process, so a second number is refused
  "ospf.enter-id": (ctx, [pid]) => {
    const existing = M.ospf(ctx.model), had = existing?.global.config["openpacketrouter:process-id"];
    need(had === undefined || had === +pid, `This router already runs OSPF process ${had}: it runs one process, so use router ospf ${had} (or no router ospf first)`);
    M.ospf(ctx.model, true).global.config["openpacketrouter:process-id"] = +pid; ctx.s.router = "ospf";
  },
  "ospf.remove-id": (ctx, [pid]) => {
    const had = M.ospf(ctx.model)?.global.config["openpacketrouter:process-id"];
    need(M.ospf(ctx.model) && (had === undefined || had === +pid), `OSPF process ${pid} is not running on this router`);
    M.ospfDelete(ctx.model);
  },
  "ospf.remove": ctx => { M.ospfDelete(ctx.model); },
  // `ip ospf 1 area 0` on an interface: the engine picks interfaces by `network` entries, which may name an interface, so this is `network interface IF area A`
  "ospf.if-area": (ctx, [pid, area]) => {
    if (!M.ospf(ctx.model)) M.ospf(ctx.model, true).global.config["openpacketrouter:process-id"] = +pid;   // as on IOS, this starts the process
    const g = ospfG(ctx), had = g.global.config["openpacketrouter:process-id"];
    need(had === undefined || had === +pid, `OSPF process ${pid} is not running on this router (it runs process ${had})`);
    ospfNet(ctx, curIface(ctx).config.name, area);
  },
  "ospf.no-if-area": (ctx, [pid]) => { ospfG(ctx); ospfNoNet(ctx, curIface(ctx).config.name); },
  "ospf.passive-default": ctx => { ospfG(ctx); for (const [name, ifc] of Object.entries(M.interfaces(ctx.model))) if (M.addressesOf(ifc).length || M.dhcpClientOf(ifc)) M.ospfIf(ctx.model, name).config.passive = true; },
  "ospf.router-id": (ctx, [id]) => { ospfG(ctx).global.config["router-id"] = id; },
  "ospf.no-router-id": ctx => { delete ospfG(ctx).global.config["router-id"]; },
  "ospf.redist": (ctx, args, param) => {   // param: source, then :m (metric), :t (metric type) or :mt (both)
    const [source, kind = ""] = param.split(":"), l = ospfG(ctx)["openpacketrouter:redistribute"], e = {source};
    if (kind === "m") e.metric = args[0]; else if (kind === "t") e.metricType = args[0]; else if (kind === "mt") { e.metric = args[0]; e.metricType = args[1]; }
    const at = l.findIndex(x => x.source === source); if (at < 0) l.push(e); else l[at] = e;
    return stubOnly(ctx);
  },
  "ospf.no-redist": (ctx, args, source) => { const l = ospfG(ctx)["openpacketrouter:redistribute"], at = l.findIndex(x => x.source === source); need(at >= 0, `${source} routes are not redistributed`); l.splice(at, 1); },
  "ospf.max": (ctx, [count]) => { ospfG(ctx).global.config.maximumPaths = +count; },
  "ospf.nomax": ctx => { delete ospfG(ctx).global.config.maximumPaths; },
  "ospf.stub": areaSetting(c => { c.type = "stub"; delete c.noSummary; }),
  "ospf.total": areaSetting(c => { c.type = "stub"; c.noSummary = true; }),
  "ospf.plain": areaSetting(c => { c.authentication = "simple"; }),
  "ospf.digest": areaSetting(c => { c.authentication = "md5"; }),
  "ospf.nostub": areaSetting(c => { delete c.type; delete c.noSummary; }),
  "ospf.noauth": areaSetting(c => { delete c.authentication; }),
  "ospf.simple": ctx => { ipOspfIf(ctx).config.authentication = "simple"; },
  "ospf.md5": ctx => { ipOspfIf(ctx).config.authentication = "md5"; },
  "ospf.null": ctx => { ipOspfIf(ctx).config.authentication = "null"; },
  "ospf.key": (ctx, [key]) => { ipOspfIf(ctx).config.authenticationKey = key; },
  "ospf.mdkey": (ctx, [id, key]) => {
    const c = ipOspfIf(ctx).config, keys = c.messageDigestKeys ||= {}, fresh = !keys[id];
    keys[id] = key;
    if (fresh) youngestKey(c, +id);
  },
  "ospf.clear-auth": ctx => { delete ipOspfIf(ctx).config.authentication; },
  "ospf.clear-key": ctx => { delete ipOspfIf(ctx).config.authenticationKey; },
  "ospf.clear-md": (ctx, [id]) => {
    const c = ipOspfIf(ctx).config;
    delete c.messageDigestKeys?.[id];
    if (c.messageDigestYoungest === +id) delete c.messageDigestYoungest;
    else if (c.messageDigestYoungest !== undefined) youngestKey(c, c.messageDigestYoungest);
    if (!Object.keys(c.messageDigestKeys || {}).length) delete c.messageDigestKeys;
  },
  "ospf.range": (ctx, [area, prefix], flag) => {   // area ranges (12.4.3): `area A range PREFIX [not-advertise]`; naming one again replaces it
    const l = ospfG(ctx)["openpacketrouter:ranges"], at = l.findIndex(x => areaKey(x.area) === areaKey(area) && x.network === prefix), e = {area, network: prefix, ...(flag === "na" ? {notAdvertise: true} : {})};
    if (at < 0) l.push(e); else l[at] = e;
  },
  "ospf.no-range": (ctx, [area, prefix]) => { const l = ospfG(ctx)["openpacketrouter:ranges"], at = l.findIndex(x => areaKey(x.area) === areaKey(area) && x.network === prefix); need(at >= 0, `No range ${prefix} in area ${area}`); l.splice(at, 1); },
  "ospf.passive": (ctx, [i]) => { need(M.iface(ctx.model, i, false), `No interface named ${i}`); M.ospfIf(ctx.model, i).config.passive = true; },
  "ospf.no-passive": (ctx, [i]) => { const e = M.ospfIf(ctx.model, i, false); if (e) delete e.config.passive; },
  // a network entry is the bare name for area 0, {network, area} for any other area
  "ospf.network": (ctx, [p, area]) => ospfNet(ctx, p, area),
  "ospf.network-if": (ctx, [p, area]) => ospfNet(ctx, p, area),
  "ospf.no-network": (ctx, [p, area]) => ospfNoNet(ctx, p, area),
  "ospf.no-network-if": (ctx, [p, area]) => ospfNoNet(ctx, p, area),
  "ospf.set": ospfSet(ospfIfCtx), "ip-ospf.set": ospfSet(ipOspfIf),
  "ospf.network-type": ospfType(ospfIfCtx), "ip-ospf.network-type": ospfType(ipOspfIf),
  "ospf.unset": ospfUnset(ospfIfCtx), "ip-ospf.unset": ospfUnset(ipOspfIf),

  // ---- DHCP relay (openconfig-relay-agent helper addresses)
  "relay.add": (ctx, [ip]) => {
    const i = curIface(ctx), name = i.config.name;
    need(ctx.kind !== "switch" || /^vlan\d+$/.test(name) || i["openpacketrouter:routed"], `${name} is a switch port: ip helper-address goes on an interface with an address (a VLAN interface or a routed port)`);
    const h = M.relayHelpers(ctx.model, curIface(ctx).config.name); if (!h.includes(ip)) h.push(ip);
  },
  "relay.remove": (ctx, [ip]) => {
    const name = curIface(ctx).config.name, all = M.relayInterfaces(ctx.model);
    if (!all[name]) return;
    if (ip) all[name].config["helper-address"] = all[name].config["helper-address"].filter(x => x !== ip);
    if (!ip || !all[name].config["helper-address"].length) delete all[name];
  },

  // ---- DNS server: ip dns server + ip host NAME ADDRESS (the names the server answers)
  "dns.name-server": (ctx, [ip]) => { M.services(ctx.model).nameServer = ip; },
  "dns.no-name-server": ctx => { const s = M.services(ctx.model); need(s.nameServer, "No name server is configured"); delete s.nameServer; },
  "dns.server": ctx => { const s = M.services(ctx.model); s.dns ||= {enabled: true, hosts: {}}; s.dns.enabled = true; },
  "dns.no-server": ctx => { const s = M.services(ctx.model); need(s.dns, "There is no DNS server here"); delete s.dns; },
  "dns.host": (ctx, [name, ip]) => {
    const s = M.services(ctx.model); s.dns ||= {enabled: false, hosts: {}};
    need(!s.dns.records?.some(r => r.type === "CNAME" && r.name.toLowerCase() === name.toLowerCase()), `${name} has a CNAME record, so it can have no address`);
    s.dns.hosts[name] = ip;
  },
  "dns.no-host": (ctx, [name, address]) => { const d = M.services(ctx.model).dns; need(d && name in d.hosts, `No host entry for ${name}`); need(!address || d.hosts[name] === address, "That address does not match the host entry"); delete d.hosts[name]; },
  // other record types: ip dns record NAME TYPE VALUE (an MX record has its preference first)
  "dns.record": (ctx, values, type) => {
    const [typed, a, b] = values, name = undotted(typed), value = type === "MX" ? b : a;
    const record = {name, type, value: type === "TXT" ? value : undotted(value), ...(type === "MX" ? {priority: +a} : {})};
    const s = M.services(ctx.model); s.dns ||= {enabled: false, hosts: {}}; s.dns.records ||= [];
    const same = r => undotted(r.name).toLowerCase() === name.toLowerCase() && r.type === type;
    // a name has one CNAME and one PTR; the others may have several values
    const next = [...s.dns.records.filter(r => !(same(r) && (["CNAME", "PTR"].includes(type) || r.value === record.value))), record];
    const problem = dnsrecords.recordProblems(next, {dns: s.dns.hosts})[0];
    need(!problem, problem && problem[1]);
    s.dns.records = next;
  },
  "dns.no-record": (ctx, [name, typed], type) => {
    const value = typed === undefined || type === "TXT" ? typed : undotted(typed);
    const d = M.services(ctx.model).dns, keep = d?.records?.filter(r => !(undotted(r.name).toLowerCase() === undotted(name).toLowerCase() && r.type === type && (value === undefined || r.value === value)));
    need(keep && keep.length < d.records.length, `No ${type} record for ${name}`);
    if (keep.length) d.records = keep; else delete d.records;
  },


  // ---- DHCP server pools
  "dhcp.pool": (ctx, [name]) => {
    const s = M.services(ctx.model); s["dhcp-server"] ||= {pools: {}};
    s["dhcp-server"].pools[name] ||= {}; ctx.s.pool = name;
  },
  "dhcp.no-pool": (ctx, [name]) => {
    const d = M.services(ctx.model)["dhcp-server"]; need(d && d.pools[name], `No DHCP pool named ${name}`);
    delete d.pools[name]; if (!Object.keys(d.pools).length) delete M.services(ctx.model)["dhcp-server"];
  },
  "dhcp.range": (ctx, [a, b]) => { pool(ctx).range = [a, b]; },
  "dhcp.set": (ctx, [v], leaf) => { pool(ctx)[leaf] = leaf === "netmask" ? prefixToMask(maskToPrefix(v)) : v; },
  "dhcp.unset": (ctx, args, leaf) => { delete pool(ctx)[leaf]; },

  // ---- VRRP (kept under services.vrrp, a list shaped like the spec's vrrp groups; "interface" is the spec's iface)
  "vrrp.address": (ctx, [id, ip]) => { vrrpGroup(ctx, id, true).ip = ip; },
  "vrrp.no-address": (ctx, [id, ip]) => {
    if (!hasGroup(ctx, "vrrp", "vrid", id)) return;
    const g = vrrpGroup(ctx, id);
    need(ip === undefined || g.ip === ip, g.ip ? `The virtual address of group ${id} is ${g.ip}` : `Group ${id} has no virtual address`);
    clearVrrp(ctx, id, "ip");
  },
  "vrrp.no-priority": (ctx, [id]) => clearVrrp(ctx, id, "priority"),
  "vrrp.no-interval": (ctx, [id]) => clearVrrp(ctx, id, "interval"),
  "vrrp.priority": (ctx, [id, n]) => { vrrpGroup(ctx, id, true).priority = +n; },
  "vrrp.interval": (ctx, [id, n]) => { need(+n > 0, "The interval must be more than 0 seconds"); vrrpGroup(ctx, id, true).interval = +n; },
  "vrrp.preempt": (ctx, [id]) => clearVrrp(ctx, id, "preempt", true),
  "vrrp.no-preempt": (ctx, [id]) => { vrrpGroup(ctx, id, true).preempt = false; },
  "vrrp.virtual-mac": (ctx, [id]) => { vrrpGroup(ctx, id, true).virtualMac = true; },
  "vrrp.no-virtual-mac": (ctx, [id]) => clearVrrp(ctx, id, "virtualMac", true),
  "vrrp.remove": (ctx, [id]) => { const g = vrrpGroup(ctx, id); const l = M.services(ctx.model).vrrp; l.splice(l.indexOf(g), 1); if (!l.length) delete M.services(ctx.model).vrrp; },
  // ---- HSRP (kept under services.hsrp, a list shaped like the spec's hsrp groups; services.hsrpVersion is the version per interface)
  "hsrp.version": (ctx, [v]) => {
    const ifn = curIface(ctx).config.name, sv = M.services(ctx.model);
    need(+v === 2 || !(sv.hsrp || []).some(g => g.iface === ifn && g.group > 255), `Groups above 255 exist on ${ifn}: remove them before going back to version 1`);
    (sv.hsrpVersion ||= {})[ifn] = +v;
  },
  "hsrp.no-version": ctx => { const sv = M.services(ctx.model), ifn = curIface(ctx).config.name; need(!(sv.hsrp || []).some(g => g.iface === ifn && g.group > 255), `Groups above 255 exist on ${ifn}: remove them before going back to version 1`); if (sv.hsrpVersion) { delete sv.hsrpVersion[ifn]; if (!Object.keys(sv.hsrpVersion).length) delete sv.hsrpVersion; } },
  "hsrp.no-priority": (ctx, [id]) => { if (!hasGroup(ctx, "hsrp", "group", id)) return; delete hsrpGroup(ctx, id).priority; },
  "hsrp.no-name": (ctx, [id]) => { if (!hasGroup(ctx, "hsrp", "group", id)) return; delete hsrpGroup(ctx, id).name; },
  "hsrp.address": (ctx, [id, ip]) => { hsrpGroup(ctx, id, true).ip = ip; },
  "hsrp.no-address": (ctx, [id]) => { if (!hasGroup(ctx, "hsrp", "group", id)) return; const g = hsrpGroup(ctx, id); const l = M.services(ctx.model).hsrp; l.splice(l.indexOf(g), 1); if (!l.length) delete M.services(ctx.model).hsrp; },
  "hsrp.priority": (ctx, [id, n]) => { hsrpGroup(ctx, id, true).priority = +n; },
  "hsrp.preempt": (ctx, [id]) => { hsrpGroup(ctx, id, true).preempt = true; },
  "hsrp.preempt-delay": (ctx, [id, n]) => { const g = hsrpGroup(ctx, id, true); g.preempt = true; if (+n) g.preemptDelay = +n; else delete g.preemptDelay; },
  "hsrp.no-preempt": (ctx, [id]) => { if (!hasGroup(ctx, "hsrp", "group", id)) return; const g = hsrpGroup(ctx, id); delete g.preempt; delete g.preemptDelay; },
  "hsrp.timers": (ctx, [id, hello, hold]) => { need(+hold > +hello, "The hold time must be longer than the hello time"); const g = hsrpGroup(ctx, id, true); g.hello = +hello; g.hold = +hold; },
  "hsrp.no-timers": (ctx, [id]) => { if (!hasGroup(ctx, "hsrp", "group", id)) return; const g = hsrpGroup(ctx, id); delete g.hello; delete g.hold; },
  "hsrp.track": (ctx, [id, ifn, dec]) => {
    const g = hsrpGroup(ctx, id, true), name = curIface(ctx).config.name;
    need(ifn !== name, "An interface cannot track itself");
    const t = (g.track ||= []).find(x => x.iface === ifn);
    if (t) { if (dec !== undefined) t.decrement = +dec; else delete t.decrement; } else g.track.push({iface: ifn, ...(dec !== undefined ? {decrement: +dec} : {})});
  },
  "hsrp.no-track": (ctx, [id, ifn]) => { if (!hasGroup(ctx, "hsrp", "group", id)) return; const g = hsrpGroup(ctx, id); g.track = (g.track || []).filter(x => x.iface !== ifn); if (!g.track.length) delete g.track; },
  "hsrp.name": (ctx, [id, name]) => { hsrpGroup(ctx, id, true).name = name; },
  // ---- LLDP (kept under services.lldp, shaped like the spec's lldp block)
  "lldp.transmit": ctx => { delete curIface(ctx)["lldp-transmit"]; },
  "lldp.notransmit": ctx => { lldpPort(ctx); curIface(ctx)["lldp-transmit"] = true; },
  "lldp.receive": ctx => { delete curIface(ctx)["lldp-receive"]; },
  "lldp.noreceive": ctx => { lldpPort(ctx); curIface(ctx)["lldp-receive"] = true; },
  "lldp.run": ctx => { const s = M.services(ctx.model); s.lldp ||= {}; },
  "lldp.remove": ctx => { const s = M.services(ctx.model); need(s.lldp, "LLDP is not running"); delete s.lldp; },
  "lldp.timer": (ctx, [n]) => { lldp(ctx).txInterval = +n; },
  "lldp.no-timer": ctx => { delete lldp(ctx).txInterval; },
  "lldp.hold": (ctx, [n]) => { lldp(ctx).holdMultiplier = +n; },
  "lldp.no-hold": ctx => { delete lldp(ctx).holdMultiplier; },
  "lldp.description": (ctx, [t]) => { lldp(ctx).description = t; },
  "lldp.no-description": ctx => { delete lldp(ctx).description; },

  // ---- OSPFv3 (kept under services.ospf6, shaped like the spec's ospf6 block)
  "channel.balance": (ctx, args, mode) => { if (mode) ctx.model.channelBalance = mode; else delete ctx.model.channelBalance; },
  "ospf6.default": (ctx, args, mode) => { if (mode) ospf6(ctx).defaultOriginate = mode; else delete ospf6(ctx).defaultOriginate; },
  "ospf6.enter": (ctx, [pid]) => { const s = M.services(ctx.model); s.ospf6 ||= {interfaces: {}}; ospf6Pid(s.ospf6, pid); ctx.s.router = "ospf6"; },
  "ospf6.remove": (ctx, [pid]) => { const s = M.services(ctx.model); need(s.ospf6, "OSPFv3 is not running"); ospf6Pid(s.ospf6, pid, true); delete s.ospf6; },
  "ospf6.router-id": (ctx, [id]) => { need(ctx.s.router === "ospf6", "Not in OSPFv3 configuration"); ospf6(ctx).routerId = id; },
  "ospf6.no-router-id": ctx => { need(ctx.s.router === "ospf6", "Not in OSPFv3 configuration"); delete ospf6(ctx).routerId; },
  "ospf6.enable": (ctx, [pid, area]) => {   // the interface command starts the process if there is none, as on real routers
    need(/^(0|0\.0\.0\.0)$/.test(area), "Only area 0 is modelled");
    const s = M.services(ctx.model); s.ospf6 ||= {interfaces: {}}; ospf6Pid(s.ospf6, pid);
    s.ospf6.interfaces[curIface(ctx).config.name] ||= {};
  },
  "ospf6.disable": (ctx, [pid, area]) => { const o = ospf6(ctx), i = curIface(ctx).config.name; ospf6Pid(o, pid, true); need(o.interfaces[i], `OSPFv3 is not enabled on ${i}`); delete o.interfaces[i]; },
  "ospf6.passive": (ctx, [ifn], v) => {
    need(ctx.s.router === "ospf6", "Not in OSPFv3 configuration");
    const o = ospf6(ctx);
    if (v === "true") { o.passive ||= []; if (!o.passive.includes(ifn)) o.passive.push(ifn); }
    else { need(o.passive?.includes(ifn), `${ifn} is not passive`); o.passive = o.passive.filter(x => x !== ifn); if (!o.passive.length) delete o.passive; }
  },
  "ospf6.set": (ctx, [v], leaf) => { ospf6If(ctx)[leaf] = +v; },
  "ospf6.unset": (ctx, args, leaf) => { delete ospf6If(ctx)[leaf]; },
  // ---- RIPng (kept under services.ripng, shaped like the spec's ripng block)
  "ripng.enter": ctx => { const s = M.services(ctx.model); s.ripng ||= {networks: []}; ctx.s.router = "ripng"; },
  "ripng.remove": ctx => { const s = M.services(ctx.model); need(s.ripng, "RIPng is not running"); delete s.ripng; },
  "ripng.network": (ctx, [n]) => { const r = ripng(ctx); if (!r.networks.includes(n)) r.networks.push(n); },
  "ripng.no-network": (ctx, [n]) => { const r = ripng(ctx); need(r.networks.includes(n), `RIPng does not run on ${n}`); r.networks = r.networks.filter(x => x !== n); },
  "ripng.passive-default": ctx => { const r = ripng(ctx); r.passive = [...new Set([...(r.passive || []), ...Object.entries(M.interfaces(ctx.model)).filter(([, ifc]) => M.addressesOf6(ifc).length).map(([n]) => n)])]; },
  "ripng.passive": (ctx, [i]) => { const r = ripng(ctx); r.passive ||= []; if (!r.passive.includes(i)) r.passive.push(i); },
  "ripng.no-passive": (ctx, [i]) => { const r = ripng(ctx); need(r.passive?.includes(i), `${i} is not passive`); r.passive = r.passive.filter(x => x !== i); if (!r.passive.length) delete r.passive; },
  "ripng.timers": (ctx, [update, timeout, garbage]) => { const r = ripng(ctx); r.timers = {...r.timers, update: +update, timeout: +timeout, garbage: +garbage}; },
  "ripng.no-timers": ctx => { const r = ripng(ctx); for (const k of ["update", "timeout", "garbage"]) delete r.timers?.[k]; if (r.timers && !Object.keys(r.timers).length) delete r.timers; },
  "ripng.timer": (ctx, [v], key) => { const r = ripng(ctx); (r.timers ||= {})[key] = +v; },
  "ripng.no-timer": (ctx, args, key) => { const r = ripng(ctx); need(r.timers && r.timers[key] !== undefined, `The ${key} timer is not set`); delete r.timers[key]; if (!Object.keys(r.timers).length) delete r.timers; },
  "ripng.split": (ctx, args, v) => { const r = ripng(ctx); if (v === "simple") delete r.splitHorizon; else r.splitHorizon = v; },
  "ripng.triggered": (ctx, args, v) => { const r = ripng(ctx); if (v === "true") delete r.triggered; else r.triggered = false; },
  // ---- EIGRP (kept under services.eigrp, shaped like the spec's eigrp block)
  "eigrp.redist": (ctx, args, param) => {   // param: source, then :id when the first argument is a process or AS number
    const [source, idForm] = param.split(":"), e = eigrp(ctx), m = (idForm ? args.slice(1) : args).map(Number);
    const entry = {source, ...(m.length ? {metric: m} : {})}, at = (e.redistribute ||= []).findIndex(x => x.source === source);
    if (at < 0) e.redistribute.push(entry); else e.redistribute[at] = entry;
  },
  "eigrp.no-redist": (ctx, args, source) => { const e = eigrp(ctx), at = (e.redistribute || []).findIndex(x => x.source === source); need(at >= 0, `${source} routes are not redistributed`); e.redistribute.splice(at, 1); if (!e.redistribute.length) delete e.redistribute; },
  "eigrp.default-metric": (ctx, args) => { eigrp(ctx).defaultMetric = args.map(Number); },
  "eigrp.no-default-metric": ctx => { delete eigrp(ctx).defaultMetric; },
  "eigrp.enter-named": (ctx, [name]) => { const s = M.services(ctx.model); need(!s.eigrp || (s.eigrp.mode === "named" && s.eigrp.name === name), s.eigrp ? `EIGRP is already configured as ${s.eigrp.mode === "named" ? `named mode "${s.eigrp.name}"` : `AS ${s.eigrp.asn}`}` : ""); s.eigrp ||= {mode: "named", name, networks: []}; ctx.s.router = "eigrp"; },
  "eigrp.address-family": (ctx, [asn]) => { const e = eigrp(ctx); need(e.mode === "named", "Address families belong to named mode: use router eigrp NAME"); need(e.asn === undefined || e.asn === +asn, `This EIGRP configuration is already in AS ${e.asn}`); e.asn = +asn; },
  "eigrp.af-interface": (ctx, [name]) => { eigrp(ctx); ctx.s.eigrpIf = name ?? "default"; },
  "eigrp.topology": ctx => { eigrp(ctx); },
  "eigrp.afi-passive": (ctx, args, on) => {
    const e = eigrp(ctx), i = ctx.s.eigrpIf;
    if (i === "default") { if (on === "on") { e.passiveDefault = true; } else { delete e.passiveDefault; delete e.noPassive; } return; }
    if (on === "on") { e.noPassive = (e.noPassive || []).filter(x => x !== i); if (!e.noPassive.length) delete e.noPassive; if (!e.passiveDefault && !(e.passive ||= []).includes(i)) e.passive.push(i); }
    else if (e.passiveDefault) { if (!(e.noPassive ||= []).includes(i)) e.noPassive.push(i); }
    else { e.passive = (e.passive || []).filter(x => x !== i); if (!e.passive.length) delete e.passive; }
  },
  "eigrp.afi-timer": (ctx, [n], kind) => { const e = eigrp(ctx), i = ctx.s.eigrpIf; need(i !== "default", "Set hello and hold times on a named interface"); const c = M.iface(ctx.model, i), o = c["openpacketrouter:eigrp"]?.asn === e.asn ? c["openpacketrouter:eigrp"] : (c["openpacketrouter:eigrp"] = {asn: e.asn}); o[kind] = +n; },
  "eigrp.afi-no-timer": (ctx, args, kind) => { const e = eigrp(ctx), c = M.iface(ctx.model, ctx.s.eigrpIf, false), o = c?.["openpacketrouter:eigrp"]; if (o?.asn === e.asn) { delete o[kind]; if (o.hello === undefined && o.hold === undefined) delete c["openpacketrouter:eigrp"]; } },
  "eigrp.enter": (ctx, [asn]) => { const s = M.services(ctx.model); need(!s.eigrp || (s.eigrp.mode !== "named" && s.eigrp.asn === +asn), s.eigrp?.mode === "named" ? `EIGRP is already configured in named mode "${s.eigrp.name}"` : `EIGRP is already running as AS ${s.eigrp && s.eigrp.asn}`); s.eigrp ||= {asn: +asn, networks: []}; ctx.s.router = "eigrp"; },
  "eigrp.remove": ctx => { const s = M.services(ctx.model); need(s.eigrp, "EIGRP is not running"); delete s.eigrp; },
  "eigrp.network": (ctx, [address, wildcard], mode) => {
    const e = eigrp(ctx);
    if (wildcard !== undefined) need(maskToPrefix(intToIp(~ipToInt(wildcard))) !== null, `Wildcard ${wildcard} must be the inverse of a contiguous IPv4 mask`);
    const want = wildcard === undefined ? {network: address} : {network: networkOf(address, maskToPrefix(intToIp(~ipToInt(wildcard)))), wildcard};
    const same = x => x.network === want.network && x.wildcard === want.wildcard;
    if (mode === "remove") { need(e.networks.some(same), "No matching EIGRP network"); e.networks = e.networks.filter(x => !same(x)); }
    else if (!e.networks.some(same)) e.networks.push(want);
  },
  "eigrp.passive": (ctx, [i]) => { const e = eigrp(ctx); e.noPassive = (e.noPassive || []).filter(x => x !== i); if (!e.noPassive.length) delete e.noPassive; if (!e.passiveDefault && !(e.passive ||= []).includes(i)) e.passive.push(i); },
  "eigrp.no-passive": (ctx, [i]) => { const e = eigrp(ctx); if (e.passiveDefault) { if (!(e.noPassive ||= []).includes(i)) e.noPassive.push(i); } else { e.passive = (e.passive || []).filter(x => x !== i); if (!e.passive.length) delete e.passive; } },
  "eigrp.passive-default": ctx => { const e = eigrp(ctx); e.passiveDefault = true; delete e.passive; delete e.noPassive; },
  "eigrp.no-passive-default": ctx => { const e = eigrp(ctx); delete e.passiveDefault; delete e.noPassive; },
  "eigrp.router-id": (ctx, [a]) => { eigrp(ctx).routerId = a; },
  "eigrp.no-router-id": ctx => { delete eigrp(ctx).routerId; },
  "eigrp.auto-summary": (ctx, args, mode) => { const e = eigrp(ctx); if (mode === "on") e.autoSummary = true; else delete e.autoSummary; },
  "eigrp.weights": (ctx, [tos, k1, k2, k3, k4, k5]) => { const k = [k1, k2, k3, k4, k5].map(Number); const e = eigrp(ctx); if (k.join() === "1,0,1,0,0") delete e.k; else e.k = k; },
  "eigrp.no-weights": ctx => { delete eigrp(ctx).k; },
  "eigrp.variance": (ctx, [n]) => { if (+n === 1) delete eigrp(ctx).variance; else eigrp(ctx).variance = +n; },
  "eigrp.no-variance": ctx => { delete eigrp(ctx).variance; },
  "eigrp.maximum-paths": (ctx, [n]) => { if (+n === 4) delete eigrp(ctx).maximumPaths; else eigrp(ctx).maximumPaths = +n; },
  "eigrp.no-maximum-paths": ctx => { delete eigrp(ctx).maximumPaths; },
  "eigrp.hello": (ctx, [asn, n]) => { requireSubinterfaceAddress(ctx); const c = eigrpIfc(ctx), o = c["openpacketrouter:eigrp"]?.asn === +asn ? c["openpacketrouter:eigrp"] : (c["openpacketrouter:eigrp"] = {asn: +asn}); o.hello = +n; },
  "eigrp.no-hello": (ctx, [asn]) => { const c = eigrpIfc(ctx), o = c["openpacketrouter:eigrp"]; if (o?.asn === +asn) { delete o.hello; if (o.hold === undefined) delete c["openpacketrouter:eigrp"]; } },
  "eigrp.hold": (ctx, [asn, n]) => { requireSubinterfaceAddress(ctx); const c = eigrpIfc(ctx), o = c["openpacketrouter:eigrp"]?.asn === +asn ? c["openpacketrouter:eigrp"] : (c["openpacketrouter:eigrp"] = {asn: +asn}); o.hold = +n; },
  "eigrp.no-hold": (ctx, [asn]) => { const c = eigrpIfc(ctx), o = c["openpacketrouter:eigrp"]; if (o?.asn === +asn) { delete o.hold; if (o.hello === undefined) delete c["openpacketrouter:eigrp"]; } },
  // ---- BGP-4 (kept under services.bgp, shaped like the spec's bgp block)
  "bgp.enter": (ctx, [asn]) => { const s = M.services(ctx.model); need(!s.bgp || s.bgp.asn === +asn, `BGP is already running as AS ${s.bgp && s.bgp.asn}`); s.bgp ||= {asn: +asn, networks: [], neighbors: []}; ctx.s.router = "bgp"; },
  "bgp.remove": ctx => { const s = M.services(ctx.model); need(s.bgp, "BGP is not running"); delete s.bgp; },
  "bgp.router-id": (ctx, [a]) => { bgp(ctx).routerId = a; },
  "bgp.no-router-id": ctx => { delete bgp(ctx).routerId; },
  "bgp.neighbor": (ctx, [ip, asn]) => { const b = bgp(ctx), p = b.neighbors.find(x => x.ip === ip); if (p) p.remoteAs = +asn; else b.neighbors.push({ip, remoteAs: +asn}); },
  "bgp.no-neighbor": (ctx, [ip]) => { const b = bgp(ctx); bgpPeer(ctx, ip); b.neighbors = b.neighbors.filter(x => x.ip !== ip); },
  "bgp.hops": (ctx, [ip, hops]) => { bgpPeer(ctx, ip).ebgpMultihop = Number(hops ?? 255); },
  "bgp.no-hops": (ctx, [ip]) => { delete bgpPeer(ctx, ip).ebgpMultihop; },
  "bgp.source": (ctx, [ip, name]) => { need(M.interfaces(ctx.model)[name], "Create the source interface first"); bgpPeer(ctx, ip).updateSource = name; },
  "bgp.no-source": (ctx, [ip]) => { delete bgpPeer(ctx, ip).updateSource; },
  "bgp.next-hop-self": (ctx, [ip]) => { bgpPeer(ctx, ip).nextHopSelf = true; },
  "bgp.no-next-hop-self": (ctx, [ip]) => { delete bgpPeer(ctx, ip).nextHopSelf; },
  "bgp.passive": (ctx, [ip]) => { bgpPeer(ctx, ip).passive = true; },
  "bgp.no-passive": (ctx, [ip]) => { delete bgpPeer(ctx, ip).passive; },
  "bgp.local-preference": (ctx, [ip, n]) => { bgpPeer(ctx, ip).localPref = +n; },
  "bgp.no-local-preference": (ctx, [ip]) => { delete bgpPeer(ctx, ip).localPref; },
  "bgp.med": (ctx, [ip, n]) => { bgpPeer(ctx, ip).med = +n; },
  "bgp.no-med": (ctx, [ip]) => { delete bgpPeer(ctx, ip).med; },
  "bgp.network": (ctx, [n, mask]) => { if (mask) n += "/" + maskToPrefix(mask); const b = bgp(ctx); if (!b.networks.includes(n)) b.networks.push(n); },
  "bgp.no-network": (ctx, [n, mask]) => { if (mask) n += "/" + maskToPrefix(mask); const b = bgp(ctx); need(b.networks.includes(n), `BGP does not advertise ${n}`); b.networks = b.networks.filter(x => x !== n); },
  "bgp.timers": (ctx, [k, h]) => { need(+h >= 3, "The hold time is at least 3 seconds"); need(+k <= +h, "The keepalive time must not exceed the hold time"); const b = bgp(ctx); b.timers = {...(b.timers || {}), keepalive: +k, hold: +h}; },
  "bgp.no-timers": ctx => { const b = bgp(ctx); if (b.timers) { delete b.timers.keepalive; delete b.timers.hold; if (!Object.keys(b.timers).length) delete b.timers; } },
  "bgp.connect-timer": (ctx, [s]) => { const b = bgp(ctx); b.timers = {...(b.timers || {}), connect: +s}; },
  "bgp.no-connect-timer": ctx => { const b = bgp(ctx); if (b.timers) { delete b.timers.connect; if (!Object.keys(b.timers).length) delete b.timers; } },

  // ---- RIPv2 (kept under services.rip, shaped like the spec's rip block)
  "rip.enter": ctx => { const s = M.services(ctx.model); s.rip ||= {networks: []}; ctx.s.router = "rip"; },
  "rip.remove": ctx => { const s = M.services(ctx.model); delete s.rip; },
  "rip.version": (ctx, args, version) => { const r = rip(ctx); if (version === "1") r.version = 1; else delete r.version; },
  "rip.network": (ctx, [n]) => { const r = rip(ctx); if (!r.networks.includes(n)) r.networks.push(n); },
  "rip.no-network": (ctx, [n]) => { const r = rip(ctx); need(r.networks.includes(n), `RIP does not run on ${n}`); r.networks = r.networks.filter(x => x !== n); },
  "rip.passive-default": ctx => { const r = rip(ctx); r.passive = [...new Set([...(r.passive || []), ...Object.entries(M.interfaces(ctx.model)).filter(([, ifc]) => M.addressesOf(ifc).length || M.dhcpClientOf(ifc)).map(([n]) => n)])]; },
  "rip.passive": (ctx, [i]) => { const r = rip(ctx); r.passive ||= []; if (!r.passive.includes(i)) r.passive.push(i); },
  "rip.no-passive": (ctx, [i]) => { const r = rip(ctx); need(r.passive?.includes(i), `${i} is not passive`); r.passive = r.passive.filter(x => x !== i); if (!r.passive.length) delete r.passive; },
  "rip.timers": (ctx, [update, timeout, garbage]) => { const r = rip(ctx); r.timers = {...r.timers, update: +update, timeout: +timeout, garbage: +garbage}; },
  "rip.no-timers": ctx => { const r = rip(ctx); for (const k of ["update", "timeout", "garbage"]) delete r.timers?.[k]; if (r.timers && !Object.keys(r.timers).length) delete r.timers; },
  "rip.timer": (ctx, [v], key) => { const r = rip(ctx); (r.timers ||= {})[key] = +v; },
  "rip.no-timer": (ctx, args, key) => { const r = rip(ctx); need(r.timers && r.timers[key] !== undefined, `The ${key} timer is not set`); delete r.timers[key]; if (!Object.keys(r.timers).length) delete r.timers; },
  "rip.split": (ctx, args, v) => { const r = rip(ctx); if (v === "simple") delete r.splitHorizon; else r.splitHorizon = v; },
  "rip.triggered": (ctx, args, v) => { const r = rip(ctx); if (v === "true") delete r.triggered; else r.triggered = false; },

  "acl6.enter": (ctx, [name]) => {
    const lists = (M.services(ctx.model).acl6 ||= {lists: {}}).lists;
    if (!Object.hasOwn(lists, name)) Object.defineProperty(lists, name, {value: [], enumerable: true, configurable: true});
    ctx.s.acl6 = name;
  },
  "acl6.remove": (ctx, [name]) => {
    const services = M.services(ctx.model), lists = services.acl6?.lists;
    need(lists && Object.hasOwn(lists, name), `No IPv6 access list named ${name}`);
    delete lists[name];
    if (!Object.keys(lists).length) delete services.acl6;
  },
  "acl6.bind": (ctx, [name], direction) => {
    const iface = curIface(ctx);
    need(M.addressesOf6(iface).length || M.hasLinkLocal6(iface), "Assign an IPv6 address to this interface first");
    (iface["openpacketrouter:acl6"] ||= {})[direction] = name;
  },
  "acl6.unbind": (ctx, [name], direction) => {
    const iface = curIface(ctx), bind = iface["openpacketrouter:acl6"];
    if (!bind?.[direction]) return;
    need(bind[direction] === name, `${name} is not applied in that direction`);
    delete bind[direction];
    if (!Object.keys(bind).length) delete iface["openpacketrouter:acl6"];
  },
  "acl6.rule": (ctx, args, form) => {
    const [action, proto, flags, order] = form.split("/");
    const list = M.services(ctx.model).acl6.lists[ctx.s.acl6];
    const seqs = aclModule.effectiveSeqs(list), seq = order === "seq" ? +args[0] : (seqs.at(-1) || 0) + 10;
    const [src, dst, first, second] = args.slice(order === "seq" ? 1 : 0);
    const port = value => value.includes("-") ? value : +value;
    const rule = {action, ...(proto !== "ip" ? {proto} : {}), ...(src !== "any" ? {src} : {}), ...(dst !== "any" ? {dst} : {})};
    if (flags === "type") rule.icmpType = +first;
    if (flags.startsWith("sport") || flags.startsWith("ports")) rule.sport = port(first);
    if (flags.startsWith("dport")) rule.dport = port(first);
    if (flags.startsWith("ports")) rule.dport = port(second);
    if (flags.endsWith("established")) rule.established = true;
    if (listed(list, rule)) return;
    need(seq <= aclModule.SEQ_MAX && !seqs.includes(seq), `Sequence number ${seq} is unavailable`);
    if (order === "seq") rule.seq = seq;
    const index = seqs.findIndex(n => n > seq);
    if (index < 0) list.push(rule);
    else {
      list.forEach((r, i) => { r.seq = seqs[i]; });
      list.splice(index, 0, rule);
    }
  },
  "acl6.no-rule": (ctx, [seq]) => {
    const list = M.services(ctx.model).acl6.lists[ctx.s.acl6], seqs = aclModule.effectiveSeqs(list);
    const index = seqs.indexOf(+seq);
    need(index >= 0, `No IPv6 access list rule numbered ${seq}`);
    list.forEach((r, i) => { r.seq = seqs[i]; });
    list.splice(index, 1);
  },

  // ---- IPv4 access lists (services.acl.lists, shaped like the spec's acl.lists; the binding is on the interface)
  "acl.enter": (ctx, [name], type) => {
    const s = M.services(ctx.model); s.acl ||= {lists: {}};
    const made = Object.hasOwn(s.acl.lists, name);
    if (type && /^\d+$/.test(name)) need((+name < 100) === (type === "standard"), "Numbers 1 to 99 are standard lists and 100 to 199 are extended lists");
    else if (type && made) need(isStandardList(s.acl, name) === (type === "standard"), `${name} is ${isStandardList(s.acl, name) ? "a standard list" : "an extended list"}: use ip access-list ${isStandardList(s.acl, name) ? "standard" : "extended"} ${name}`);
    if (!made) Object.defineProperty(s.acl.lists, name, {value: [], enumerable: true, configurable: true});
    if (type === "standard" && !/^\d+$/.test(name) && !s.acl.standard?.includes(name)) (s.acl.standard ||= []).push(name);
    ctx.s.acl = name;
  },
  "acl.remove": (ctx, [name], type) => {
    const a = M.services(ctx.model).acl; if (!a?.lists[name]) return;
    if (type) need(isStandardList(a, name) === (type === "standard"), `${name} is not a ${type} list`);
    const inUse = listInClassMap(ctx.model, name); need(!inUse, inUse);
    // An interface that still names the list keeps the name and permits everything until a list of that name exists again.
    delete a.lists[name];
    if (a.standard?.includes(name)) a.standard = a.standard.filter(x => x !== name);
    if (a.standard && !a.standard.length) delete a.standard;
    if (!Object.keys(a.lists).length) delete M.services(ctx.model).acl;
  },
  "acl.no-rule": (ctx, [n]) => { const list = acl(ctx); need(n >= 1 && n <= list.length, `This list has ${list.length} rule${list.length === 1 ? "" : "s"}`); removeAt(list, n - 1); },
  "acl.group": (ctx, [name], dir) => {
    // A list that does not exist yet is accepted: the interface permits everything until the list is created.
    const i = curIface(ctx); (i["openpacketrouter:acl"] ||= {})[dir] = name;
  },
  "acl.ungroup": (ctx, [name], dir) => {
    const i = curIface(ctx); if (!i["openpacketrouter:acl"]?.[dir]) return;
    need(name === undefined || i["openpacketrouter:acl"][dir] === name, `The ${dir}bound list here is ${i["openpacketrouter:acl"][dir]}, not ${name}`);
    delete i["openpacketrouter:acl"][dir]; if (!Object.keys(i["openpacketrouter:acl"]).length) delete i["openpacketrouter:acl"];
  },

  // ---- NAT (services.nat = {overload, static}, shaped like the spec's nat key; inside/outside is a flag on the interface)
  "nat.side": (ctx, args, side) => { curIface(ctx)["openpacketrouter:nat"] = side; },
  "nat.timeout": (ctx,[seconds],key) => {
    const nat = M.services(ctx.model).nat ||= {};
    (nat.timeouts ||= {})[key] = +seconds;
  },
  "nat.reset": (ctx,args,key) => {
    const s = M.services(ctx.model);
    if (!s.nat?.timeouts) return;
    delete s.nat.timeouts[key];
    if (!Object.keys(s.nat.timeouts).length) delete s.nat.timeouts;
    if (!Object.keys(s.nat).length) delete s.nat;
  },
  "nat.no-side": (ctx, args, side) => { const i = curIface(ctx); need(i["openpacketrouter:nat"], "This interface is neither inside nor outside"); if (!side || i["openpacketrouter:nat"] === side) delete i["openpacketrouter:nat"]; },
  "nat.overload": (ctx, [prefix]) => { const s = M.services(ctx.model); (s.nat ||= {}).overload = prefix ? {src: prefix} : true; },
  "nat.no-overload": ctx => { const n = M.services(ctx.model).nat; need(n && n.overload, "Overload is not configured"); delete n.overload; if (!Object.keys(n).length) delete M.services(ctx.model).nat; },
  // dynamic NAT with pools (services.nat.pools {NAME: {start, end, prefix}}, services.nat.dynamic [{acl, pool, overload?}], engine/src/nat.js)
  "nat.pool": (ctx, [name, start, end, value], form) => {
    const prefix = form === "mask" ? maskToPrefix(value) : +value;
    need(ipToInt(start) <= ipToInt(end), "The first address of a pool cannot be above its last");
    need(networkOf(start, prefix) === networkOf(end, prefix), `${start} and ${end} are not in one /${prefix} network`);
    need(ipToInt(end) - ipToInt(start) < 65536, "A pool holds at most 65536 addresses");
    const n = ((M.services(ctx.model).nat ||= {}).pools ||= {});
    if (n[name]?.start === start && n[name].end === end && n[name].prefix === prefix) return;
    need(!(n[name] && (M.services(ctx.model).nat.dynamic || []).some(d => d.pool === name)), `Pool ${name} is used by an \`ip nat inside source\` rule: remove the rule before redefining the pool`);
    n[name] = {start, end, prefix};
  },
  "nat.no-pool": (ctx, [name]) => {
    const nat = M.services(ctx.model).nat; need(nat?.pools?.[name], `No pool named ${name}`);
    need(!(nat.dynamic || []).some(d => d.pool === name), `Pool ${name} is used by an \`ip nat inside source\` rule: remove the rule first`);
    delete nat.pools[name]; if (!Object.keys(nat.pools).length) delete nat.pools;
    if (!Object.keys(nat).length) delete M.services(ctx.model).nat;
  },
  "nat.dynamic": (ctx, [acl, pool], form) => {
    const nat = M.services(ctx.model).nat ||= {};
    const overload = form === "overload", list = (nat.dynamic ||= []);
    if (list.some(d => d.acl === acl && d.pool === pool && !!d.overload === overload)) return;
    need(!list.some(d => d.acl === acl), `Access list ${acl} already selects hosts for another pool rule. Remove that rule first`);
    list.push({acl, pool, ...(overload ? {overload: true} : {})});
  },
  "nat.no-dynamic": (ctx, [acl, pool], form) => {
    const nat = M.services(ctx.model).nat, list = nat?.dynamic || [], at = list.findIndex(d => d.acl === acl && d.pool === pool && !!d.overload === (form === "overload"));
    need(at >= 0, "No rule like that");
    list.splice(at, 1); if (!list.length) delete nat.dynamic;
    if (!Object.keys(nat).length) delete M.services(ctx.model).nat;
  },
  "nat.static": (ctx, [inside, outside]) => { natStatic(ctx, {inside, outside}); },
  "nat.overload-src": (ctx, [src]) => { const s = M.services(ctx.model); (s.nat ||= {}).overload = {src: src ?? "any"}; },
  "nat.static-proto": (ctx, [inside, outside], proto) => { natStatic(ctx, {proto, inside, outside}); },
  "nat.no-static-proto": (ctx, [inside, outside], proto) => { natUnstatic(ctx, {proto, inside, outside}); },
  "nat.static-port": (ctx, [inside, insidePort, outside, outsidePort], proto) => { natStatic(ctx, {proto, inside, insidePort, outside, outsidePort}); },
  "nat.no-static": (ctx, [inside, outside]) => { natUnstatic(ctx, {inside, outside}); },
  "nat.no-static-port": (ctx, [inside, insidePort, outside, outsidePort], proto) => { natUnstatic(ctx, {proto, inside, insidePort, outside, outsidePort}); },

  // ---- TCP services
  "tcp.echo": (ctx, [port]) => { addTcp(ctx, port, "echo"); },
  "tcp.discard": (ctx, [port]) => { addTcp(ctx, port, "discard"); },
  "tcp.http": (ctx, [port]) => { addTcp(ctx, port, "http"); },
  "tcp.https": (ctx, [port]) => { addTcp(ctx, port, "https"); },
  "https.certificate": (ctx, [name]) => { M.services(ctx.model).certificate = name; },
  "https.no-certificate": ctx => { delete M.services(ctx.model).certificate; },
  "http.page": (ctx, [path, text]) => { const s = M.services(ctx.model); s.http ||= {}; s.http[path] = decodeURIComponent(text); },
  "http.no-page": (ctx, [path]) => { const s = M.services(ctx.model); need(s.http && path in s.http, `There is no page ${path}`); delete s.http[path]; if (!Object.keys(s.http).length) delete s.http; },
  "ntp.on": (ctx, [stratum]) => { M.services(ctx.model).ntp = Number(stratum ?? 8); },
  "ntp.off": (ctx, [value]) => { const s = M.services(ctx.model); need(value === undefined || +value === s.ntp, "That stratum is not configured"); need(s.ntp, "The NTP service is not running"); delete s.ntp; },
  "syslog.on": ctx => { M.services(ctx.model).syslog = true; },
  "syslog.off": ctx => { const s = M.services(ctx.model); need(s.syslog, "The syslog service is not running"); delete s.syslog; },
  "tcp.dialog": (ctx, [port]) => { addTcp(ctx, port, "dialog"); },
  "tcp.quickack": (ctx, [port]) => { addTcp(ctx, port, "quickack"); },
  "tcp.slow": (ctx, [port]) => { addTcp(ctx, port, "slow"); },
  "tcp.no-echo": (ctx, [port]) => { const t = M.services(ctx.model).tcp; need(t && t[port], `Nothing listens on TCP port ${port}`); delete t[port]; if (!Object.keys(t).length) delete M.services(ctx.model).tcp; },
};

/** DNS names with and without the final dot are the same name. */
function undotted(name) { return name.replace(/\.$/, ""); }
function static6Args([prefix, first, second, third]) {
  const out = typeof second === "string" ? first : undefined;
  const via = out ? second : first;
  need(!via || out || !addr6.isLinkLocal6(via), "A link-local next hop needs an exit interface before the address");
  return [parseCidr6(prefix).cidr, via && intToIp6(ip6ToInt(via)), out ? third : second, out];
}
