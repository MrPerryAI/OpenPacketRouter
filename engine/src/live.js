// Applying a changed spec to a network that is already running (the CLI keeps one live simulation, cli/src/backends/engine.js).
//
//   applySpec(net, spec, {cut})  ->  {ok: true, swapped: [device, ...], patched: [device, ...]} | {ok: false, reason}
//
// Independent settings are patched on live devices. Structural changes still use swap and carry.
// A change of SHAPE is applied live too (liveshape.js): a cable added or removed, a device added or removed. Nothing restarts: the new cable comes
// up, the removed one goes down as a pull does, a new device boots fresh, every other device keeps what it has learned. The result then carries
// `shaped` (and `linkMap`: old cable number -> new number, -1 for a cable that is gone). It still refuses (ok: false) when it cannot do that without
// guessing: a device's kind changed, a device renamed while cables changed, devices reordered.
// `Network.reload` (network.js) is the same swap for a device restarting from its startup configuration, with carrier loss around it.

import {rootGuardState} from "./stp.js";
import {applyModems} from "./wan.js";
import {reservedMacs, expandMacs} from "./macs.js";
import {withFactoryDefaults, attachManagement} from "./management.js";
import {setDeviceClock} from "./device-clock.js";
import {startDhcpClients} from "./dhcp.js";
import {Network, IpNode, l3Units, vlanHintsOf, setSecondaries} from "./network.js";
import {syncGroups} from "./igmp.js";
import {switchedOff} from "./poe.js";
import {modelOf} from "./models.js";
import {isHalf} from "./duplex.js";
import {inSubnet, parseCidr, onLink} from "./addr.js";
import {isTunnelName} from "./gre.js";
import {syncBalancer} from "./webservices.js";
import {syncBroker} from "./mqtt.js";
import {pruneHostFirewallHits} from "./hostwall.js";
import {reshape, retune} from "./liveshape.js";
import {handover} from "./link.js";
import {configTraps, startNetmgmtApps} from "./netmgmt.js";

const canon = v => Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : v;
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));   // key order is not a change
const tunnelSettings = n => Object.fromEntries(Object.entries(n.tunnels || {}).map(([name, cfg]) => [name, {...cfg, address: n.ifaces?.[name] ?? null}]));
/** Settings considered by the live patch planner. File storage, TFTP and controller settings can change on a running device. */
const core = n => {
  const {startupConfig, flash, pcFiles, hostname, management, descriptions, about, shutdown, pos, wlc, controller, services, macs, unplugged, ...rest} = n;   // (macs: compared by movedMacs; unplugged: not running)
  const {tftp, ...otherServices} = services || {};
  const channels = Object.entries(rest.channels || {}).filter(([, c]) => c.ports.length);   // a port-channel without members runs nothing
  delete rest.channels;
  if (rest.tunnels) {   // a tunnel's address travels with its settings: a change to either is patched in place (gre.js)
    const ifaces = {...rest.ifaces};
    rest.tunnels = tunnelSettings(n);
    for (const name of Object.keys(rest.tunnels)) delete ifaces[name];
    rest.ifaces = ifaces;
  }
  return {...rest, ...(channels.length ? {channels: Object.fromEntries(channels)} : {}), ...(Object.keys(otherServices).length ? {services: otherServices} : {})};
};
/** Where `shutdown` / `no shutdown` of a router, host or server interface (or an SVI) can be applied in place: {device, names, iface} or null (a port-channel: restart). */
const shutdownPatch = (net, before, now) => {
  const device = net.nodes.get(before.name) || net.aliases?.get(before.name);
  const names = new Set([...(before.shutdown || []), ...(now.shutdown || [])]);
  if (!device) return null;
  // (a loopback, subinterface or VLAN interface that was shut and has just been removed needs nothing)
  for (const x of [...names]) if (virtualName(x) && !(now.shutdown || []).includes(x) && !device.ifaces[x] && !device.l3?.ifaces[x]) names.delete(x);
  if (before.kind === "switch") for (const x of [...names]) if (!device.l3?.ifaces[x] && !(now.shutdown || []).includes(x) && !before.channels?.[x]) names.delete(x);
  const iface = x => before.kind === "switch" ? device.l3?.ifaces[x] : device.ifaces[x];
  // a port-channel carries no address: shut, it drops what it is given (its member ports are shut separately, in `blocked`); one without members does not run
  const bundle = x => before.kind === "switch" && (device.channels.has(x) || [before, now].some(n => n.channels?.[x]));
  const later = x => before.kind === "router" && isTunnelName(x) && !iface(x);   // a new tunnel takes its shutdown state when it is made
  return [...names].every(x => bundle(x) || later(x) || iface(x)) ? {device, names, now: new Set(now.shutdown || []), iface, bundle} : null;
};

// Use the same parsers and defaults as a cold boot, but install only the changed settings.
// Protocol objects own timers and references to live interfaces, so leave those objects alone.
const protocols = ["ospf", "ospf6", "rip", "ripng", "bgp", "eigrp", "lldp", "cdp", "hsrp", "vrrp", "telephony"];
const independent = new Set([
  ...protocols, "lldpPorts", "services", "routes", "gw", "routes6", "gw6", "acl", "acl6", "nat", "firewall", "nameServer",
  "errdisable", "stormControl", "portSecurity", "dhcpSnooping", "blocked", "staticMacs", "agingTime", "forwardLldp",
  "ipRouting", "secondary", "qos", "arpTimeout", "igmp", "vlans", "vlanDb", "vtp", "vlanNames", "vlanIds", "stp", "poe", "powerOff", "bootMonitor", "configRegister", "configOld", "vlanDatDeleted", "powerAdapter", "monitor", "pendingOspf", "pendingOspf6", "pendingHsrp", "pendingPools", "pendingVrrp", "routeNames", "defaultGateway", "dhcpDisabled", "portOptions", "lacpPriority", "channelBalance", "ospfInterfaces", "dot1x", "supplicant", "tunnels", "crypto",
]);

// A switch takes changes to its VLAN interfaces and routed ports in place too: it keeps its MAC table, spanning tree and protocols.
const switchIndependent = new Set(["ifaces", "ifaces6", "linkLocal6", "ipv6Enable", "slaac", "dad", "bandwidth"]);

// Settings of a whole switch that say nothing about spanning tree: cabling (applySpec retunes the cables they concern, so only a port whose
// link really goes up or down changes state), a port's channel protocol (read by the command line), and IPv6 routing and advertisements.
const switchRunning = new Set(["autoMdix", "media", "ethernet", "channelProtocol", "ipv6UnicastRouting", "ra"]);

// A router takes changes to its virtual interfaces (loopbacks and subinterfaces) in place too; the same settings on a physical port restart it.
const virtualName = name => /^Loopback\d+$|\.\d+$/.test(name);
const ifaceKeys = ["ifaces", "ifaces6", "linkLocal6", "bandwidth"];   // {interface: value}
const routerIfaceKeys = new Set([...ifaceKeys, "ipv6Enable", "nativeSubinterfaces"]);
/** The interfaces whose own settings differ between two versions of a node. */
function changedIfaces(a, b) {
  const names = new Set(ifaceKeys.flatMap(key => [...Object.keys(a[key] || {}), ...Object.keys(b[key] || {})]));
  const on = a.ipv6Enable || [], on2 = b.ipv6Enable || [], address = n => ["ifaces6", "linkLocal6"].some(key => a[key]?.[n] && b[key]?.[n]);
  const enabled = [...on, ...on2].filter(n => on.includes(n) !== on2.includes(n) && !address(n));   // beside an IPv6 address it changes nothing
  const was = a.nativeSubinterfaces || [], is = b.nativeSubinterfaces || [];
  const native = [...was, ...is].filter(n => was.includes(n) !== is.includes(n));
  return [...new Set([...[...names].filter(n => ifaceKeys.some(key => !same(a[key]?.[n], b[key]?.[n]) || n in (a[key] || {}) !== n in (b[key] || {}))), ...enabled, ...native])];
}

function canPatch(a, b) {
  const virtual = b.kind === "router" && changedIfaces(a, b).every(virtualName);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every(key => independent.has(key) || (b.kind === "switch" && (switchIndependent.has(key) || switchRunning.has(key))) ||
    (virtual && routerIfaceKeys.has(key)) || same(a[key], b[key]));
}

/** A router's loopbacks and subinterfaces come, go and change address while it runs. Only those interfaces are touched: the protocols see
 *  them go down and come back, and everything else keeps its neighbors, its routes and its router ID. */
function patchVirtual(device, plan, names, now) {
  const started = device.net.started, shut = new Set(now.shutdown || []), fresh = [], readdressed = [];
  device.nativeSubinterfaces = now.nativeSubinterfaces || [];
  for (const name of names) {
    let i = device.ifaces[name];
    const next = plan.ifaces[name];
    if (!next) {
      if (!i) continue;
      if (started) device.linkChange(name, false);
      forget(device, name);
      forget6(device, name);
      delete device.ifaces[name];
    } else if (!i) {
      i = device.addAddr(name, null);
      copyAddress(i, next);
      if (shut.has(name)) i.adminDown = true;
      fresh.push(name);
    } else if (addressOf(i) !== addressOf(next)) {
      if (started && i.ip) for (const p of [device.ospf, device.bgp, device.eigrp, device.rip]) p?.linkChange(name, false);
      forget(device, name);
      copyAddress(i, next);
      readdressed.push(name);
    }
    const kept = device.ifaces[name];
    if (kept?.parent) kept.native = device.nativeSubinterfaces.includes(name);
  }
  patchVirtual6(device, plan, names);
  // A subinterface can gain or lose an advertised prefix without restarting IPv6.
  if (device.v6) for (const name of names) {
    const next = plan.v6?.ra[name];
    if (same(device.v6.ra[name], next)) continue;
    if (!next) delete device.v6.ra[name];
    else {
      device.v6.ra[name] = next;
      if (started) device.v6.scheduleRa(name);
    }
  }
  if (!started) return;
  for (const name of [...fresh, ...readdressed]) {
    const i = device.ifaces[name];
    if (i.dhcp && device.net.autoDhcp) startDhcpClients(device);
    if (!device.linkUp(i)) continue;
    if (fresh.includes(name)) device.linkChange(name, true);
    else for (const p of [device.ospf, device.bgp, device.eigrp, device.rip]) p?.linkChange(name, true);
  }
  // a redistributed connected route may have changed
  if (device.ospf?.started) { device.ospf._originateExternals(); device.ospf._gcMaxAge(); }
}

function copyAddress(i, next) {
  for (const k of ["ip", "prefix", "net", "mask", "dhcp", "dhcpLease"]) delete i[k];
  for (const k of ["ip", "prefix", "net", "mask", "dhcp"]) if (next[k] !== undefined) i[k] = next[k];
}

/** What an interface learned under its old address. */
function forget(ip, name) {
  for (const [a, e] of ip.arp) if (e.iface === name) ip.arp.delete(a);
  for (const [a, q] of ip.pending) if (q.iface === name) ip.pending.delete(a);
  const c = ip.dhcpClients?.get(name);
  if (c) { c.gen++; ip.dhcpClients.delete(name); ip.routes = ip.routes.filter(r => r.dhcp !== name); }
}

/** The IPv6 neighbors of an interface that is removed: their timers must not speak from it any more. */
function forget6(ip, name) {
  for (const table of [ip.v6?.cache, ip.v6?.pending]) for (const [key, e] of table || []) if (e.iface === name) table.delete(key);
}

/** The IPv6 addresses of the changed virtual interfaces. */
function patchVirtual6(device, plan, names) {
  const of = (v6, name) => (v6?.addrs || []).filter(a => a.iface === name);
  if (!device.v6) {
    if (!plan.v6) return;
    device.v6 = plan.v6;
    device.v6.node = device;
    if (device.v6.acl) device.v6.acl.node = device;
    if (device.net.started) device.v6.start();
    return;
  }
  let changed = false;
  for (const name of names) {
    const was = of(device.v6, name), next = of(plan.v6, name);
    const local = device.v6.configuredLinkLocal[name], nextLocal = plan.v6?.configuredLinkLocal[name];
    if (same(was.map(a => `${a.ip}/${a.prefix}`), next.map(a => `${a.ip}/${a.prefix}`)) && local === nextLocal) continue;
    changed = true;
    if (local !== nextLocal) {   // OSPFv3 and RIPng speak from this address: they take the interface up afresh
      for (const p of [device.ospf6, device.ripng]) if (p?.started && device.ifaces[name]) p.linkChange(name, false);
      device.v6.configuredLinkLocal = {...device.v6.configuredLinkLocal};
      if (nextLocal !== undefined) device.v6.configuredLinkLocal[name] = nextLocal; else delete device.v6.configuredLinkLocal[name];
      if (device.ripng?.started && device.ifaces[name] && device.linkUp(device.ifaces[name])) device.ripng.linkChange(name, true);
    }
    for (const a of was) device.v6.dadState.delete(`${name}|${a.ip}`);
    device.v6.addrs = [...device.v6.addrs.filter(a => a.iface !== name), ...next];
    if (device.net.started) for (const a of next) if (device.ifaces[name]) device.v6.startDad(name, a.ip);
    const rip = device.ripng;
    if (!rip?.started) continue;
    for (const r of rip.sorted()) if (r.type === "connected" && r.iface === name && r.metric < 16 && !next.some(a => a.net === r.net && a.prefix === r.len)) rip._delete(r);
    if (rip.ifs.has(name)) for (const a of next) rip._connected(name, a);
    else if (device.ifaces[name] && device.linkUp(device.ifaces[name])) rip.linkChange(name, true);
  }
  if (changed && device.ospf6?.started) {
    for (const name of names) if (device.ifaces[name] && device.linkUp(device.ifaces[name])) device.ospf6.linkChange(name, true);
    device.ospf6._lsas();
  }
}

function patchSettings(device, plan, was, now) {
  const changed = key => !same(was[key], now[key]);
  for (const key of ["portOptions","lacpPriority"]) if (changed(key)) device[key] = now[key];
  const sw = !!device.table;
  if (sw && !device.l3 && plan.l3) addL3(device, plan, now);
  (device.l3 || device).dhcpDisabled = now.dhcpDisabled;   // the services of a multilayer switch run on its IP side
  const ip = device.l3 || device, target = plan.l3 || (sw && device.l3 ? emptyL3(device, now) : plan);
  const virtual = !sw && now.kind === "router" ? changedIfaces(was, now) : [];
  if (!sw && changed("bandwidth")) ip.bandwidth = target.bandwidth;   // before the interfaces: a new one is costed from it
  if (virtual.length) patchVirtual(device, plan, virtual, now);
  if (sw && device.l3) {
    const interfaces = ["ifaces", "ifaces6", "linkLocal6", "ipv6Enable", "slaac"].some(changed);
    if (interfaces) patchL3Ifaces(device, target);
    if (["ifaces6", "linkLocal6", "ipv6Enable", "slaac", "dad", "ipv6UnicastRouting", "ra"].some(changed)) patchL3v6(device, target);
    if (changed("bandwidth")) ip.bandwidth = target.bandwidth;
    if (changed("ipRouting")) ip.forwarding = now.ipRouting ?? true;
  }
  if (now.kind === "router" || sw) patchSecondary(ip, now);   // after the interfaces, which may be new
  // before the protocols: a port's speed is part of its cost
  if (sw && (changed("media") || changed("ethernet"))) for (const [port, i] of Object.entries(device.ifaces)) if (plan.ifaces[port] && !i.channel) Object.assign(i, {media: plan.ifaces[port].media, ethernet: plan.ifaces[port].ethernet});
  if (device.cdp && changed("hostname")) device.cdp.hostname = now.hostname ?? now.name;
  if (device.tunnels && !same(tunnelSettings(was), tunnelSettings(now))) device.tunnels.reconfigure(plan.tunnels);   // first: the protocols below may run over them
  for (const key of protocols) {
    const routed = (sw || virtual.length) && (key === "ospf" || key === "rip" || key === "eigrp");
    // a router that just got its first IPv6 address may now have the IPv6 routing it had configured
    const missing = virtual.length && (key === "ripng" || key === "ospf6") && !device[key] && plan?.[key];
    if (!(key === "lldp" && changed("lldpPorts")) && !changed(key) && !missing && !(routed && (changed("ipRouting") || changed("bandwidth") || changed("ethernet")))) continue;
    // on a switch the routing protocols and backup gateways live on its Layer 3 side
    const own = sw && key !== "cdp" && key !== "lldp";
    const host = own ? device.l3 : device, next = own ? plan.l3 : plan;
    if (!host) continue;
    // Most edits go into the running process, as on real equipment, so neighbors the edit does not touch stay up.
    if (host[key] && next?.[key] && host[key].reconfigure?.(next[key])) continue;
    if (key === "bgp") closeSessions(host.bgp);
    else host[key]?.shutdown?.();
    // Each scheduled callback checks the old instance's retirement flag.
    if (host[key]) host[key].retired = true;
    host[key] = next?.[key] ?? null;
    if (host[key]) {
      Object.assign(host[key], {node: host, net: device.net});
      if (device.net.started) host[key].start();
    }
  }
  if (changed("services")) {
    preserveFiles(ip, target);
    for (const key of ["ftpFiles", "mailboxes"]) ip[key] = target[key];
    if (!same(was.services?.ntp, now.services?.ntp)) ip._ntpd = null;
    ip.services = target.services;
    pruneHostFirewallHits(ip);
    syncBalancer(ip);
    syncBroker(ip);
    if (ip.kind === "host" || ip.kind === "server") syncGroups(ip);
    ip._dhcpd = ip._dhcpRelay = null;   // built from the old settings; leases and bindings are kept on the device
    if (device.net.started) startNetmgmtApps(ip);
  }
  if (changed("routes") || changed("gw")) {
    if (ip.routes) ip.routes = [...target.routes, ...ip.routes.filter(r => r.dhcp)];
    ip.parkedStatic = [];
    if (ip.ospf?.started) { ip.ospf._originateExternals(); ip.ospf._gcMaxAge(); }   // a redistributed or default route may have come or gone
  }
  if (ip.v6 && (changed("routes6") || changed("gw6")))
    ip.v6.routes = [...(target.v6?.routes || []), ...ip.v6.routes.filter(r => r.learned)];
  if ((changed("routes6") || changed("gw6")) && ip.ospf6?.started) ip.ospf6._lsas();   // a default route may have come or gone
  for (const [key, live, next] of [["acl", ip, target], ["acl6", ip.v6, target.v6]]) {   // (no target.v6: the last interface with IPv6 is gone)
    if (!live || !changed(key)) continue;
    if (live.acl) next?.acl?.carryCounters(live.acl);
    live.acl = next?.acl ?? null;
  }
  if (changed("acl")) attachManagement(ip, now.management, now.acl);
  if (changed("qos")) {   // frames already waiting keep their place
    if (ip.qos) target.qos?.carry(ip.qos);
    ip.qos = target.qos;
    if (ip.qos) ip.qos.node = ip;
  }
  if (changed("arpTimeout")) ip.arpTimeout = now.arpTimeout || {};
  if (changed("nameServer")) ip.nameServer = target.nameServer;
  if (changed("ipRouting") && !sw) ip.forwarding = target.forwarding;
  if (device.ipsec && changed("crypto")) device.ipsec.reconfigure(plan.ipsec.cfg);
  else if (device.ipsec && (changed("acl") || changed("tunnels"))) device.ipsec.check();   // a list or tunnel an SA was agreed for may be gone
  for (const key of ["nat", "firewall"]) if (changed(key)) {
    preserveFlows(ip, target, key);
    ip[key] = target[key];
    if (ip[key]) ip[key].node = ip;
  }
  if (changed("supplicant")) patchSupplicant(device, plan);
  if (device.table) patchSwitch(device, plan, was, now, changed);
}

/** A Layer 3 side with nothing on it: what a switch without interfaces or protocols would have. */
function emptyL3(device, now) {
  const l3 = new IpNode(device.net, device.name, "router", {});
  l3.forwarding = now.ipRouting ?? true;
  return l3;
}

/** The switch gets its first VLAN interface, routed port or routing protocol while it runs. */
function addL3(device, plan, now) {
  device.l3 = emptyL3(device, now);
  device.l3.bridge = device;
  device.l3.services = plan.l3.services;
  device.l3mac ||= device._mac(":bridge");
  attachManagement(device.l3, now.management, now.acl);
  device.sviStarted = device.net.started;
}

/** Further addresses come and go without taking the interface down: what was learned in a subnet that left is forgotten, and the routing
 *  protocols bring their advertisements up to date. */
function patchSecondary(ip, now) {
  const touched = Object.values(ip.ifaces).filter(i => !same((i.secondaries || []).map(a => `${a.ip}/${a.prefix}`), now.secondary?.[i.name] || []));
  if (!touched.length) return;
  setSecondaries(ip, now.secondary);
  for (const i of touched) {
    for (const [a, e] of ip.arp) if (e.iface === i.name && !onLink(i, a)) ip.arp.delete(a);
    for (const [a, q] of ip.pending) if (q.iface === i.name && !onLink(i, a)) ip.pending.delete(a);
  }
  ip._dhcpd = null;   // a pool's mask may have come from one of them
  if (ip.net.started) for (const p of [ip.ospf, ip.eigrp, ip.rip]) p?.syncAddresses();
}

const addressOf = i => i.dhcp ? "dhcp" : i.ip ? `${i.ip}/${i.prefix}` : null;

/** VLAN interfaces and routed ports come, go and change address: only the interfaces that changed go down for the protocols and come back. */
function patchL3Ifaces(device, target) {
  const ip = device.l3, moved = [];
  const drop = name => {
    for (const [a, e] of ip.arp) if (e.iface === name) ip.arp.delete(a);
    for (const [a, q] of ip.pending) if (q.iface === name) ip.pending.delete(a);
    const c = ip.dhcpClients?.get(name);
    if (c) { c.gen++; ip.dhcpClients.delete(name); ip.routes = ip.routes.filter(r => r.dhcp !== name); }
  };
  const want = name => target.ifaces[name];
  for (const [name, i] of Object.entries(ip.ifaces)) {
    const next = want(name);
    if (next && !i.dhcp === !next.dhcp && (next.dhcp || addressOf(i) === addressOf(next))) continue;
    if (device.net.started) ip.linkChange(name, false);
    drop(name);
    for (const k of ["ip", "prefix", "net", "mask", "dhcp", "dhcpLease"]) delete i[k];
    if (!next) {
      forget6(ip, name);
      delete ip.ifaces[name];
      if (i.routedOf) { device.routed.delete(name); moved.push(name); }
    }
  }
  const fresh = [];
  for (const [name, next] of Object.entries(target.ifaces)) {
    let i = ip.ifaces[name];
    if (i && addressOf(i) === addressOf(next)) continue;
    const routed = !/^(?:vlan|Loopback)\d+$/.test(name);
    if (!i) { i = device.addL3Iface(name, null); if (routed) moved.push(name); }
    for (const k of ["ip", "prefix", "net", "mask", "dhcp"]) if (next[k] !== undefined) i[k] = next[k];
    i.adminDown = next.adminDown;
    fresh.push(name);
  }
  if (moved.length) moveBridgePorts(device, moved);
  if (!device.net.started) return;
  for (const name of fresh) {
    const i = ip.ifaces[name];
    if (i.svi) i.oper = ip.linkUp(i);
    if (i.dhcp && device.net.autoDhcp) startDhcpClients(ip);
    if (ip.linkUp(i)) ip.linkChange(name, true);
  }
}

// Send withdrawals while the old interface, MAC and link-local address are still usable.
// Wait for carrier and the final interface table before announcing the replacement.
function prepareAdvertisements(device, target, was, now, pending, swapping) {
  const before = (device.l3 || device).v6, after = (target.l3 || target).v6;
  const down = (n, port, ip) => n.shutdown?.includes(port) || n.blocked?.includes(port) ||
    n.shutdown?.includes(ip?.node.ifaces[port]?.parent);
  for (const port of new Set([...Object.keys(before?.ra || {}), ...Object.keys(after?.ra || {})])) {
    const old = !down(was, port, before) && before?.ra[port], next = !down(now, port, after) && after?.ra[port];
    const moved = before?.configuredLinkLocal[port] !== after?.configuredLinkLocal[port];
    if (old && (!next || moved)) before.announce(port, {...old, routerLifetime: 0});
    // linkChange announces when a routed interface or its parent comes back up.
    if (!swapping && after?.ipv6UnicastRouting && down(was, port, before)) continue;
    if (next && (moved || !same(old, next))) pending.push([now.name, port]);
  }
}

function patchL3v6(device, target) {
  const ip = device.l3;
  const previous = ip.v6;
  ip.v6 = target.v6;
  if (!ip.v6) return;
  ip.v6.node = ip;
  if (ip.v6.acl) ip.v6.acl.node = ip;
  for (const name of ip.v6.ifaceNames()) if (!ip.ifaces[name]) { device.addL3Iface(name, null); if (!/^vlan\d+$/.test(name)) moveBridgePorts(device, [name]); }
  if (!device.net.started) return;
  if (previous) ip.v6.carryLearned(previous);
  Object.assign(ip.v6, {previousDad: previous, joining: true});   // a running switch asks for advertisements at once, not in its boot turn
  ip.v6.start();
}

/** Ports that became routed ports leave the bridge; ones that stopped being routed join it as ports that have just come up. */
function moveBridgePorts(device, moved) {
  const tree = device.stp, trees = () => !tree ? [] : tree.perVlan ? [...tree.inst.values()] : [tree];
  for (const port of moved) {
    const freed = !device.routed.has(port), up = freed && !!device.ifaces[port]?.link?.up;
    device.flushPort(port);
    device.dtp?.linkChange(port, up);
    if (!freed) for (const t of trees()) { t.linkChange(port, false); t.ports.delete(port); }
    else if (tree && !tree.perVlan) { tree.addPort(port); if (up) tree.linkChange(port, true); }
  }
  tree?.perVlan && tree.syncMembership();
  for (const t of trees()) t.renumber();
}

/** Tell each BGP neighbor the session is over; otherwise it holds the old one until its hold timer runs out. */
function closeSessions(bgp) {
  for (const p of bgp?.peers.values() || []) {
    if (p.state === "Established") bgp._send(p, {type: "notification", code: 6, sub: 6});
    for (const c of [...p.cands]) bgp._kill(p, c, true);
    if (p.cur) bgp._down(p, true);
  }
}

function patchSwitch(device, plan, was, now, changed) {
  if (changed("channelBalance")) for (const ch of device.channels.values()) ch.balance = now.channelBalance ?? modelOf(now)?.loadBalance;
  if (changed("errdisable")) device.errdisableConfig = plan.errdisableConfig;
  if (changed("stormControl")) {
    for (const port of new Set([...device.storm.keys(), ...plan.storm.keys()])) {
      if (same(was.stormControl?.[port], now.stormControl?.[port])) continue;
      if (plan.storm.has(port)) device.storm.set(port, plan.storm.get(port));
      else device.storm.delete(port);
    }
  }
  if (changed("dhcpSnooping")) {
    if (device.guard && plan.guard) {
      for (const key of ["table", "rate", "stats", "opt82Stats"]) plan.guard[key] = device.guard[key];
      plan.snooping.dropped = device.snooping.dropped;
    }
    device.snooping = plan.snooping;
    device.guard = plan.guard;
    if (device.guard) Object.assign(device.guard, {sw: device, net: device.net});
  }
  if (changed("portSecurity") || changed("blocked")) {
    // Addresses learned before enforcement have never passed the port's admission check.
    for (const [key, port] of device.table) if (plan.portSec?.has(port) && !device.portSec?.has(port)) {
      device.table.delete(key);
      device.seen.delete(key);
    }
    preserveSecurePorts(device, plan);
    device.portSec = plan.portSec;
    device.agePortSecurity();
  }
  if (changed("blocked")) {
    for (const port of new Set([...(was.blocked || []), ...(now.blocked || [])])) {
      const down = plan.blocked.has(port);
      if (device.blocked.has(port) === down) continue;
      if (down) {
        device.blocked.add(port);
        if (device.errdisabled.delete(port)) device.net.setLink(`${device.name}:${port}`, true);
      } else device.blocked.delete(port);
      if (device.ifaces[port]) device.ifaces[port].adminDown = down;
    }
  }
  if (changed("staticMacs")) {
    device.staticFdb = plan.staticFdb;
    for (const k of [...device.table.keys()]) if (device._staticPort(k)) { device.table.delete(k); device.seen.delete(k); }
  }
  if (changed("agingTime")) device.setAgingTime(plan.agingTime);
  if (changed("forwardLldp")) device.forwardLldp = plan.forwardLldp;
  if (changed("monitor")) patchMirror(device, now);   // before the tree: a replaced tree must see the new destinations
  if (changed("lacpPriority") || changed("portOptions")) {
    for (const ch of device.channels.values()) for (const m of ch.members) {
      if (changed("lacpPriority") || was.portOptions?.[m.name]?.portPriority !== now.portOptions?.[m.name]?.portPriority) m.ntt = true;
    }
    const tree = device.stp;
    for (const t of tree?.perVlan ? tree.inst.values() : [tree]) if (t?.rstp) {
      for (const p of t.ports.values()) if (was.portOptions?.[p.name]?.linkType !== now.portOptions?.[p.name]?.linkType) {
        t.linkTypeChanged(p.name);
      }
    }
  }
  if (changed("stp")) patchTree(device, plan, was, now);
  if (changed("vlans") || changed("vlanDb") || changed("vtp") || (plan.dot1x && !device.vlans)) patchVlans(device, plan, was, now);
  if (changed("vtp") || changed("vlanDb") || changed("vlans")) patchVtp(device, plan, now);
  patchIgmp(device, plan, now, changed);
  if (changed("dot1x") || changed("vlanNames")) patchDot1x(device, plan);
}

/** IGMP snooping turns on, off or changes while the switch runs: what it has learned stays. */
function patchIgmp(device, plan, now, changed) {
  if (changed("igmp")) {
    if (!plan.igmp) { device.igmp?.stop(); device.igmp = null; }
    else if (device.igmp) device.igmp.configure(now.igmp);
    else {
      device.igmp = plan.igmp;
      device.igmp.sw = device;
      if (device.net.started) device.igmp.start();
    }
  }
  if (changed("vlanIds") || changed("vlanNames")) device.vlanHints = vlanHintsOf(now);
  if (["vlans", "vlanDb", "vlanIds", "vlanNames", "channels"].some(changed)) device.igmp?.sync();
}

function patchDot1x(device, plan) {
  if (device.dot1x) {
    device.dot1x.configure(plan.dot1x?.config ?? {ports: {}});
    if (!plan.dot1x) device.dot1x = null;
  } else if (plan.dot1x) {
    device.dot1x = plan.dot1x;
    device.dot1x.sw = device;
    for (const port of Object.keys(plan.dot1x.config.ports || {})) if (device.dot1x.enforced(port)) device.flushPort(port);
    device.syncSvis();
    if (device.net.started) device.dot1x.start();
  }
}

/** A PC's 802.1X settings changed: it logs off what it was and starts again. */
function patchSupplicant(device, plan) {
  const old = device.supplicant;
  if (old) for (const [port, s] of old.ports) { s.gen++; if (s.status === "authorized") old.send(port, "Logoff"); }
  device.supplicant = plan.supplicant ?? null;
  if (device.supplicant) device.supplicant.node = device;
  if (device.net.started) device.supplicant?.start();
}

/** Only the destination ports change: a new destination leaves spanning tree, a freed one joins it as a port that has just come up. */
function patchMirror(device, now) {
  const before = device.mirrorDest;
  device._setupMonitor(now.monitor);
  const moved = [...new Set([...before, ...device.mirrorDest])].filter(p => before.has(p) !== device.mirrorDest.has(p));
  if (!moved.length) return;
  const tree = device.stp, trees = () => !tree ? [] : tree.perVlan ? [...tree.inst.values()] : [tree];
  for (const port of moved) {
    const freed = !device.mirrorDest.has(port), up = freed && !!device.ifaces[port]?.link?.up;
    device.flushPort(port);
    device.dtp?.linkChange(port, up);
    device.cdp?.linkChange(port, up);
    if (!freed) for (const t of trees()) { t.linkChange(port, false); t.ports.delete(port); }
    else if (tree && !tree.perVlan) { tree.addPort(port); if (up) tree.linkChange(port, true); }
  }
  tree?.perVlan && tree.syncMembership();
  for (const t of trees()) t.renumber();
}

// Replacing a tree bypasses linkChange. Close its guard events before a
// replacement can hear another superior BPDU and start a new block.
function releaseRootGuards(tree) {
  if (!tree) return;
  for (const instance of tree.perVlan ? tree.inst.values() : [tree]) {
    for (const port of instance.ports.values()) rootGuardState(instance.sw, port, false);
  }
}

function patchTree(device, plan, was, now) {
  const tree = device.stp;
  if (!tree?.perVlan || !same({...was.stp, edge:null}, {...now.stp, edge:null})) {
    // Retire only spanning tree. Its timers must never send from the old bridge again.
    releaseRootGuards(tree);
    if (tree) tree.retired = true;
    for (const instance of tree?.inst?.values() || []) instance.retired = true;
    device.stp = plan.stp;
    if (device.stp) {
      Object.assign(device.stp, {sw:device, net:device.net});
      if (tree && !now.stp.mac) device.stp.mac = tree.mac;
      if (device.net.started) device.stp.start();
    }
  } else {
    tree.opts = {...tree.opts, edge: now.stp.edge};
    for (const port of device.bridgePorts()) {
      const edge = now.stp.edge?.[port] ?? (tree.opts.portfastDefault && !now.vlans?.[port]?.trunk);
      tree.edgeOf[port] = !!edge;
      for (const inst of tree.inst.values()) {
        const p = inst.ports.get(port);
        if (p && tree.rapid) p.adminEdge = !!edge;
      }
    }
  }
}

function patchVtp(device, plan, now) {
  if (!plan.vtp) { device.vtp?.stop(); device.vtp = null; }
  else if (device.vtp) device.vtp.configure(now.vtp);
  else {
    device.vtp = plan.vtp;
    Object.assign(device.vtp, {sw: device, net: device.net});
    if (device.net.started) device.vtp.start();
  }
}

function patchVlans(device, plan, was, now) {
  const aware = !!device.vlans;
  device.vlanDb = plan.vlanDb;
  device.vlans = plan.vlans;
  device._vc.clear();
  device.checkBundles();
  if (!device.dtp && plan.dtp) {
    device.dtp = plan.dtp;
    Object.assign(device.dtp, {sw:device, net:device.net});
    if (device.net.started) device.dtp.start();
  } else if (device.dtp && !plan.dtp) {
    for (const port of device.bridgePorts()) device.dtp.linkChange(port, false);
    device.dtp = null;
  }
  for (const port of device.bridgePorts()) {
    if (!same(was.vlans?.[port], now.vlans?.[port])) device.dtp?.linkChange(port, !!device.ifaces[port].link?.up);
  }
  if (device.stp?.perVlan) device.stp.syncMembership();
  for (const [key, port] of [...device.table]) {
    const [vid, mac] = key.split("|");
    const id = aware ? +vid : 1;
    if (device.vlans && !device.vcfg(port).member.has(id)) {
      device.table.delete(key); device.seen.delete(key);
    } else if (aware !== !!device.vlans) {
      const dest = `${device.vlans ? id : 0}|${mac}`;
      device.table.set(dest, port); device.seen.set(dest, device.seen.get(key));
      device.table.delete(key); device.seen.delete(key);
    }
  }
  device.dot1x?.checkVlans();
}

function preserveFlows(old, next, key) {
  if (key === "nat" && old.nat && next.nat) { next.nat.conns = old.nat.conns; next.nat.simple = old.nat.simple.filter(x => next.nat.pools[x.pool]); for (const [k, v] of Object.entries(old.nat.pools)) if (next.nat.pools[k]) next.nat.pools[k].misses = v.misses; next.nat.hits = old.nat.hits; next.nat.misses = old.nat.misses; }
  if (key === "firewall" && old.firewall && next.firewall) {   // the connection table, the detector's memory and the counters outlive a configuration change
    for (const k of ["conns", "stats", "seen", "alerts", "barred", "lastAlert"]) next.firewall[k] = old.firewall[k];
    next.firewall.acl.carryCounters(old.firewall.acl);
  }
}

/** Hand the running devices the stored addresses of the edited spec. True for one whose address was replaced: it has to be built again. */
function keepMacs(device, node) {
  if (!node.macs || node.kind === "hub") return false;
  const now = new Map(expandMacs(node.macs)), moved = !!device.macs && [...now].some(([where, mac]) => device.macs[where] && device.macs[where] !== mac);
  device.macs = {...device.macs, ...Object.fromEntries(now)};
  return moved;
}

export function applySpec(net, spec, {cut = new Set()} = {}) {
  spec = withFactoryDefaults(spec);
  net.reserved = reservedMacs(spec);
  if (!net.spec) return {ok: false, reason: "the devices or cables changed"};
  const shape = reshape(net, spec, {cut});
  if (!shape.ok) return shape;
  const before = net.spec;
  if (before.nodes.length === spec.nodes.length && before.nodes.some((n, i) => n.kind !== spec.nodes[i].kind)) return {ok: false, reason: "a device's kind changed"};
  if (before.nodes.length !== spec.nodes.length || before.links.length !== spec.links.length) return {ok: false, reason: "the devices or cables changed"};
  const renames = new Map();
  before.nodes.forEach((n, i) => { if (n.name !== spec.nodes[i].name) renames.set(n.name, spec.nodes[i].name); });
  if (renames.size > 1) return {ok: false, reason: "more than one device was renamed"};
  const rn = ref => { const [d, ...rest] = String(ref).split(":"); return renames.has(d) ? [renames.get(d), ...rest].join(":") : ref; };
  const settings = new Set(), changed = new Set(), light = new Set();
  before.nodes.forEach((n, i) => {
    const now = spec.nodes[i];
    if (keepMacs(net.nodes.get(n.name) || net.node(now.name), now)) changed.add(n.name);
    const a = core(n), b = core(now);
    if (!same(a, b) || !same(n.descriptions, now.descriptions) || n.hostname !== now.hostname) {
      if (!canPatch(a, b)) changed.add(n.name);
      else { settings.add(n.name); light.add(n.name); }
    }
    else if (!same(n.shutdown || [], now.shutdown || []) || !same(n.management ?? null, now.management ?? null) ||
      !same(n.wlc, now.wlc) || n.controller !== now.controller) light.add(n.name);
  });
  const retuned = [];   // cables that stay but whose settings changed: applied to the cable in place, the devices at its ends keep running
  for (let j = 0; j < before.links.length; j++) {
    const [a, b, ...rest] = before.links[j], now = spec.links[j];
    if (rn(a) !== now[0] || rn(b) !== now[1]) return {ok: false, reason: "a cable was moved"};
    const mapped = rest.map(x => x && x.dce ? {...x, dce: rn(x.dce)} : x);
    // a PPP serial line also depends on what each router is called and on its accounts (cable.js pppProblem)
    const accounts = ref => { const [d, port] = ref.split(":"), k = before.nodes.findIndex(n => n.name === d), was = before.nodes[k], is = spec.nodes[k];
      return is?.encapsulation?.[port] === "ppp" && (was.hostname !== is.hostname || was.name !== is.name || !same(was.management?.users ?? null, is.management?.users ?? null)); };
    if (!same([rn(a), rn(b), ...mapped], now) || accounts(a) || accounts(b)) retuned.push(j);
  }
  // A device without power takes its new settings without running: nothing it would send leaves it. One that just lost
  // power goes down as it is first, so its neighbours see the carrier drop and nothing else.
  const dead = new Set(before.nodes.filter((n, i) => switchedOff(spec.nodes[i]) && !same(n, spec.nodes[i])).map(n => n.name));
  const dying = new Set(before.nodes.filter((n, i) => dead.has(n.name) && !switchedOff(n)).map(n => n.name));
  if (dying.size) {
    net.spec = {...before, nodes: before.nodes.map(n => dying.has(n.name) ? {...n, powerOff: true} : n)};
    net.syncAdmin(cut, true);
  }
  // a running switch whose cabling settings changed: its cables are looked at again, and those that now differ are retuned
  const recabled = new Set();
  before.nodes.forEach((n, i) => {
    const now = spec.nodes[i];
    if (n.kind === "switch" && !changed.has(n.name) && ["autoMdix", "media", "ethernet"].some(k => !same(n[k], now[k]))) for (const [j, l] of spec.links.entries())
      if (!retuned.includes(j) && l.slice(0, 2).some(ref => ref.startsWith(now.name + ":"))) recabled.add(j);
  });
  const plan = settings.size || changed.size ? Network.fromSpec(spec) : null;
  net.vtpMark = net.vtpSeq;   // the last VTP message sent before this change (vtp.js)
  const pendingRa = [];
  if (net.started) before.nodes.forEach((was, i) => {
    if (dead.has(was.name) || !(light.has(was.name) || changed.has(was.name))) return;
    const device = net.node(was.name), now = spec.nodes[i];
    prepareAdvertisements(device, plan?.node(now.name) || device, was, now, pendingRa, changed.has(was.name));
  });
  const swapped = [], patched = [], subs = [];   // subs: subinterfaces and loopbacks whose own shutdown changed
  const readdressed = new Set();   // devices whose interfaces changed by configuration
  // A device whose only changes are interface shutdowns and management settings keeps running: a shut interface goes down (or comes back) and its
  // neighbours see the carrier change (syncAdmin below), a new banner, password or logging setting just takes effect. Nothing restarts.
  for (const name of light) {
    if (changed.has(name)) continue;
    const i = before.nodes.findIndex(n => n.name === name), was = before.nodes[i], now = spec.nodes[i];
    if (!same(was.management ?? null, now.management ?? null)) { const device = net.nodes.get(name) || net.aliases?.get(name); attachManagement(device.l3 || device, now.management, now.acl); }
    if (settings.has(name)) {
      if (changedIfaces(was, now).length) readdressed.add(name);
      const device = net.node(name);
      net._forDevice(device, () => patchSettings(device, plan.node(name), was, now));
    }
    if (!same(was.shutdown || [], now.shutdown || [])) {
      const patch = shutdownPatch(net, was, now);
      if (!patch) { changed.add(name); continue; }
      for (const x of patch.names) {
        if ((patch.iface(x)?.parent || patch.iface(x)?.loopback) && patch.now.has(x) !== !!patch.iface(x).adminDown) { subs.push([patch.device, x]); readdressed.add(name); }
        if (patch.now.has(x)) (patch.device.l3 || patch.device).v6?.forgetLearned(x);
        if (!patch.bundle(x)) { if (patch.iface(x)) patch.iface(x).adminDown = patch.now.has(x); }
        else if (patch.now.has(x)) patch.device.blocked.add(x);
        else patch.device.blocked.delete(x);
      }
    }
    patched.push(name);
  }
  for (const [i, now] of spec.nodes.entries()) {
    const was = before.nodes[i];
    if (changed.has(was.name) || same(was.services?.tftp, now.services?.tftp)) continue;
    const owner = net.node(now.name), device = owner.l3 || owner;
    if (!device.tftpTransfers) continue;
    for (const transfer of device.tftpTransfers.values()) transfer.close();
    device.tftpTransfers.clear();
    device.tftpWrites.clear();
    device.services = now.services || {};
  }
  for (const name of dead) { changed.delete(name); light.delete(name); }
  const template = changed.size || dead.size || retuned.length || recabled.size ? plan || Network.fromSpec(spec) : null;
  for (const name of changed) { swap(net, template, name, spec); swapped.push(renames.get(name) ?? name); }
  for (const name of dead) swap(net, template, name, spec, {fresh: true});   // nothing carried over: it starts when power returns
  for (const j of recabled) if (cabling(net.links[j]) !== cabling(template.links[j])) retuned.push(j);
  for (const j of retuned) {
    const link = net.links[j], half = isHalf(link);
    retune(net, link, template.links[j]);
    if (isHalf(link) !== half) for (const end of [link.a, link.b]) {   // rapid spanning tree treats a half-duplex port as shared
      const tree = end.node.stp;
      for (const t of tree?.perVlan ? tree.inst.values() : [tree]) if (t?.rstp && t.ports.has(end.name)) net._forDevice(end.node, () => t.linkTypeChanged(end.name));
    }
  }
  net.spec = spec;
  if (template) net.consoles = template.consoles;
  if ((template || shape.shaped) && spec.nodes.some(n => n.kind === "modem")) applyModems(net, spec);   // a modem's speed and delay sit on its ports and its line (wan.js)
  net.syncAdmin(cut, true);
  for (const [name, port] of pendingRa) {
    const device = net.node(name);
    (device.l3 || device).v6?.announce(port);
  }
  // OSPFv3 that waits for a router ID takes it as soon as an interface that is up has an IPv4 address, cable or not
  if (net.started) for (const device of net.nodes.values()) { const ip = device.l3 || device; if (ip.ospf6?.waiting) net._forDevice(device, () => ip.ospf6.start()); }
  // a dialer has no cable: PPPoE hears of its shutdown here
  if (net.started) for (const name of patched) { const device = net.nodes.get(name) || net.aliases?.get(name); if (device?.pppoe) net._forDevice(device, () => device.pppoe.adminSync()); }
  // a subinterface or a loopback has no cable to tell its protocols that it went down or came back
  for (const [device, x] of subs) { const ip = device.l3 || device; if (net.started && net.nodes.get(device.name) === device) net._forDevice(device, () => ip.linkChange(x, ip.linkUp(ip.ifaces[x]))); }
  for (const name of patched) net.node(renames.get(name) ?? name).syncSvis?.();
  if (net.started) for (const name of readdressed) {
    const device = net.node(renames.get(name) ?? name), ip = device.l3 || device;
    if (ip.bgp) net._forDevice(device, () => ip.bgp.interfacesChanged());
  }
  for (const name of patched) { const device = net.nodes.get(name) || net.aliases?.get(name); if (device?.tunnels) net._forDevice(device, () => device.tunnels.refresh()); }
  net.wireless.sync(spec);
  bounceMoved(net, before.nodes, spec.nodes);
  configTraps(net, before, spec);
  // Batch consoles settle topology or protocol changes, never fast-forward a policy edit.
  const settle = [...light].some(name => {
    const i = before.nodes.findIndex(n => n.name === name);
    const a = before.nodes[i], b = spec.nodes[i];
    return [...protocols, "lldpPorts", ...switchIndependent, "ipRouting", "tunnels", "forwardLldp", "igmp", "blocked", "shutdown", "vlans", "poe", "powerOff", "bootMonitor", "powerAdapter", "monitor", ...switchRunning].some(k => !same(a[k], b[k])) ||
      !same({...a.stp, edge:null}, {...b.stp, edge:null}) ||
      !!(a.vtp || b.vtp) && ["vtp", "vlanDb"].some(k => !same(a[k], b[k]));
  });
  return {ok: true, swapped, patched, settle, ...(shape.shaped ? {shaped: true, added: shape.added, removed: shape.removed, linkMap: shape.linkMap} : {})};
}

/** What a cable's two ports make of it: whether it works and why not, its speed and its duplex. */
const cabling = l => JSON.stringify([l.reason, l.speed, l.ethernetSpeed, !!l.duplexMismatch, l.media, l.a.ethernet ?? null, l.b.ethernet ?? null]);

/** A port that joins or leaves a port-channel goes down and up again, as on a real switch: both ends forget what they learned on it and LACP starts over. */
function bounceMoved(net, before, now) {
  const bundle = (n, p) => Object.keys(n.channels || {}).find(c => n.channels[c].ports.includes(p));
  const moved = new Map();   // cable -> one of its ends (both may have moved)
  now.forEach((n, i) => {
    for (const p of new Set([before[i], n].flatMap(x => Object.values(x.channels || {}).flatMap(c => c.ports)))) {
      const end = bundle(before[i], p) !== bundle(n, p) && net.node(n.name).ifaces[p];
      if (end?.link) moved.set(end.link, end);
    }
  });
  for (const [link, end] of moved) {
    for (const e of [end, end.peer]) e.node.flushPort?.(e.name);
    if (!link.up) continue;
    link.generation = (link.generation || 0) + 1;   // frames in flight are lost
    for (const up of [false, true]) net._setLink(`${end.node.name}:${end.name}`, up);
  }
}

/** `fresh`: a device that lost power (poe.js). It takes the old one's place with nothing carried over, and starts when power returns. */
export function swap(net, template, name, spec, {fresh = false} = {}) {
  const old = net.node(name);
  name = old.name;
  const index = net.spec.nodes.findIndex(n => n.name === name);
  const config = spec.nodes[index], next = template.node(config.name);
  const links = [...new Map(Object.values(old.ifaces).filter(i => i.link && !i.channel).map(i => [i.link.id, i])).values()];   // (a port-channel is not a cable)

  next.net = net; next.bootTime = old.bootTime;
  for (const unit of [next.stp, next.guard, next.dtp, next.cdp, next.vtp, next.ospf, next.bgp, next.eigrp, next.rip, next.ripng, next.ospf6, next.vrrp, next.hsrp, next.lldp, ...(next.channels?.values() || []), ...l3Units(next)]) if (unit) unit.net = net;
  if (!next.macs && !next.storedMac) for (const iface of Object.values(next.ifaces)) if (iface.mac && !iface.parent) iface.mac = (old.ifaces[iface.name]?.bssBlock === iface.bssBlock && (old.ifaces[iface.name]?.ownMac || old.ifaces[iface.name]?.mac)) || net._mac(iface.bssBlock);
  for (const iface of Object.values(next.ifaces)) if (iface.parent) iface.mac = next.ifaces[iface.parent].mac;
  if (!next.macs) for (const ch of next.channels?.values() || []) ch.adoptMac();
  if (!next.macs && next.stp && !config.stp.mac) next.stp.mac = old.stp && !net.spec.nodes[index].stp?.mac ? old.stp.mac : net._mac();
  if (next.l3) next.l3.net = net;
  if (next.l3 && !next.macs) {
    next.l3mac = old.l3mac || net._mac();
    for (const iface of Object.values(next.l3.ifaces)) iface.mac = iface.routedOf ? (old.l3?.ifaces[iface.name]?.mac || net._mac()) : next.l3mac;   // a routed port keeps its own MAC
  }
  next.thing?.keep(old.thing, fresh);   // what a lamp, lock or PLC is doing
  if (fresh) Object.assign(next, {off: true, unpowered: true});
  else {
    carry(old, next, net.spec.nodes[index]);
    const v6 = (next.l3 || next).v6;
    if (v6?.dad) v6.previousDad = (old.l3 || old).v6;
  }

  releaseRootGuards(old.stp);
  old.retired = true;
  if (old.l3) old.l3.retired = true;
  old.successor = next;   // a frame waiting under a policy leaves by this one, whatever it is called now
  net.nodes = new Map([...net.nodes].map(([key, node]) => node === old ? [next.name, next] : [key, node]));
  net.aliases ||= new Map();
  for (const [alias, node] of net.aliases) if (node === old) net.aliases.set(alias, next);
  if (name !== next.name) net.aliases.set(name, next);
  const cableChanged = [];
  for (const iface of links) {
    const link = iface.link, planned = template.links[link.id], replacement = next.ifaces[iface.name];
    const end = link.a === iface ? "a" : "b", other = end === "a" ? "b" : "a";
    const peer = link[other];
    if (peer.node === old) {
      const localPeer = next.ifaces[peer.name];
      localPeer.link = link; localPeer.peer = replacement; link[other] = localPeer;
      replacement.peer = localPeer;
    } else {
      peer.peer = replacement; peer.shaper = handover(net, peer.shaper, planned[other].shaper);
      replacement.peer = peer;
    }
    replacement.shaper = handover(net, iface.shaper, replacement.shaper);
    link[end] = replacement; replacement.link = link;
    const hadReason = link.reason;
    for (const k of ["name", "delay", "cable", "media", "reason", "serial", "speed", "ethernetSpeed", "duplexMismatch", "facts", "noPower"]) link[k] = planned[k];
    if (peer.node !== old && peer.serial && planned[other].serial) Object.assign(peer.serial, planned[other].serial);
    if (!!hadReason !== !!link.reason) cableChanged.push(link);
  }
  if (!fresh) net._forDevice(next, () => { next.start(); next.cdp?.adopt(old.cdp); next.lldp?.adopt(old.lldp); });
  for (const port of next.errdisableCleared || []) net.setLink(`${next.name}:${port}`, true);   // the cable was held down by the err-disable; now only the shutdown holds the port
  for (const link of cableChanged) net._setLink(`${link.a.node.name}:${link.a.name}`, link.requestedUp !== false);
  if (!fresh) net.log(next.name, "reconfigured", "The device took a new configuration");
}

/** What a restart in this model would lose but the device would not. */
function carry(old, next, oldConfig) {
  if (old.seenVlans && next.seenVlans) next.seenVlans = old.seenVlans;   // VLANs frames have arrived in (IGMP snooping covers them)
  const keepArp = (from, to) => {
    if (!from?.arp || !to?.arp) return;
    for (const [ip, e] of from.arp) {
      const a = from.ifaces[e.iface], b = to.ifaces[e.iface];
      if (a && b && a.ip === b.ip && a.prefix === b.prefix) { const {checking, ...kept} = e; to.arp.set(ip, kept); }   // (a check in progress was the old device's timer)
    }
  };
  keepArp(old, next); keepArp(old.l3, next.l3);
  for (const i of next.tunnels?.list() || []) {   // a tunnel that was up stays up, so the routing protocols over it start at once
    const t = old.ifaces[i.name]?.tunnel;
    if (t && same(t.cfg, i.tunnel.cfg)) Object.assign(i.tunnel, {up: t.up, reason: t.reason, missed: t.missed, holdUntil: t.holdUntil});
  }
  // a DHCP client keeps the address (and the routes) it was given while the interface is still a DHCP client
  const own = new Set([...(oldConfig.routes || []).map(([dst, via]) => `${parseCidr(dst).cidr}|${via}`), ...(oldConfig.gw ? [`0.0.0.0/0|${oldConfig.gw}`] : [])]);
  if (next.routes) for (const [name, i] of Object.entries(next.ifaces)) {
    const o = old.ifaces[name];
    if (i.media === "wireless" || !i.dhcp || !o?.dhcp || !o.ip) continue;
    Object.assign(i, {ip: o.ip, prefix: o.prefix, net: o.net, mask: o.mask});
    for (const r of old.routes || [])
      if (r.via && !own.has(`${r.cidr}|${r.via}`) && inSubnet(r.via, o.net, o.mask) && !next.routes.some(x => x.cidr === r.cidr && x.via === r.via)) next.routes.push(r);
  }
  const oldAcl6 = (old.l3 || old).v6?.acl, nextAcl6 = (next.l3 || next).v6?.acl;
  if (oldAcl6 && nextAcl6) nextAcl6.carryCounters(oldAcl6);
  if ((old.l3 || old).acl && (next.l3 || next).acl) (next.l3 || next).acl.carryCounters((old.l3 || old).acl);
  if (old.qos && next.qos) next.qos.carry(old.qos);
  for (const key of ["nat", "firewall"]) preserveFlows(old, next, key);
  preserveFiles(old, next);
  if (old.broker && next.broker) Object.assign(next.broker, {retained: old.broker.retained, last: old.broker.last});   // the broker's messages outlive a settings change
  for (const [before, after] of [[old, next], [old.l3, next.l3]]) {
    if (!before || !after) continue;
    if (before.management?.clock === after.management?.clock) after.clockOffset = before.clockOffset;
    else setDeviceClock(after, after.management?.clock);
  }
  for (const key of ["ntpLog", "syslogLog", "dhcpLeases", "dhcpConflicts", "dhcpStats", "webLog", "monitorData", "flowData", "trafficSent"]) if (old[key]) next[key] = old[key];
  if (old.v6?.cache && next.v6?.cache) for (const [key, e] of old.v6.cache) if (next.ifaces[e.iface]) { const {checking, ...kept} = e; next.v6.cache.set(key, kept); }
  if (old.igmp && next.igmp) next.igmp.vlans = new Map([...old.igmp.vlans].map(([vid, v]) => [vid, {...v, gen: 0, report: null}]));   // the multicast table stays
  if (old.groupReceived) next.groupReceived = old.groupReceived;
  if (old.table && next.table) {   // a switch: the MAC table, for the ports it still has
    for (const [k, port] of old.table) if ((next.ifaces[port] || next.channels?.has(port)) && next.vlanActive(+k.split("|")[0])) { next.table.set(k, port); next.seen.set(k, old.seen.get(k)); }
    preserveSecurePorts(old, next);
    next.errdisableCleared = [];
    for (const [port, e] of old.errdisabled || []) {
      if (next.blocked.has(port) && !old.blocked.has(port)) { next.errdisableCleared.push(port); continue; }   // `shutdown` ends an err-disable: the port is now administratively down, and `no shutdown` starts clean
      const entry = {cause: e.cause, since: e.since}; next.errdisabled.set(port, entry);   // otherwise it stays err-disabled, and its recovery timer keeps its remaining time
      if (e.recoverAt !== undefined) next._armErrdisable(port, entry, Math.max(0, e.recoverAt - next.net.time));
    }
  }
}

function preserveFiles(old, next) {
  if (old.ftpDownloads) next.ftpDownloads = old.ftpDownloads;
  if (old.ftpFiles && next.services?.ftp) {
    const previous = old.services.ftp.files || {}, configured = next.services.ftp.files || {};
    next.ftpFiles = new Map(old.ftpFiles);
    for (const name of Object.keys(previous)) if (!Object.hasOwn(configured, name)) next.ftpFiles.delete(name);
    for (const [name, file] of Object.entries(configured)) {
      if (!same(previous[name], file)) next.ftpFiles.set(name, file);
    }
  }
  if (next.services?.mail && old.mailboxes) {
    next.mailboxes = new Map([...old.mailboxes].filter(([user]) => Object.hasOwn(next.services.mail.users, user)));
  }
}

function preserveSecurePorts(old, next) {
  for (const [port, c] of old.portSec || []) {
    const n = next.portSec.get(port), shut = next.blocked.has(port) && !old.blocked.has(port);   // shutdown by hand: the port goes down, so what it learned dynamically is forgotten
    if (n) {   // what the port learned stays secured (up to the new limit); a configured or saved address comes from the new settings
      n.dynamic = shut ? new Set() : new Set([...c.dynamic]); n.sticky = new Set([...n.sticky, ...(n.stickyOn ? c.sticky : [])]);
      // times carry over only while aging stays on, and never for a typed address that was removed or is not aging
      n.times = shut || !c.agingTime ? new Map() : new Map([...c.times].filter(([mac]) => !c.configured.has(mac) || n.configured.has(mac) && c.agingStatic));
      // an address that had aged out stays out until it is heard again
      n.secure = new Set([...[...n.configured].filter(mac => !c.configured.has(mac) || c.secure.has(mac) || !n.agingTime || !n.agingStatic), ...n.sticky, ...n.dynamic].slice(0, n.max)); n.violations = c.violations; n.last = c.last;
    }
  }
}
