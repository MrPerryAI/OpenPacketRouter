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

import {withFactoryDefaults, attachManagement} from "./management.js";
import {setDeviceClock} from "./device-clock.js";
import {Network} from "./network.js";
import {inSubnet, parseCidr} from "./addr.js";
import {reshape, retune} from "./liveshape.js";

const canon = v => Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : v;
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));   // key order is not a change
/** Settings considered by the live patch planner. File storage, TFTP and controller settings can change on a running device. */
const core = n => {
  const {startupConfig, flash, hostname, management, descriptions, about, shutdown, pos, wlc, controller, services, ...rest} = n;
  const {tftp, ...otherServices} = services || {};
  const channels = Object.entries(rest.channels || {}).filter(([, c]) => c.ports.length);   // a port-channel without members runs nothing
  delete rest.channels;
  return {...rest, ...(channels.length ? {channels: Object.fromEntries(channels)} : {}), ...(Object.keys(otherServices).length ? {services: otherServices} : {})};
};
/** Where `shutdown` / `no shutdown` of a router, host or server interface (or an SVI) can be applied in place: {device, names, iface} or null (a port-channel: restart). */
const shutdownPatch = (net, before, now) => {
  const device = net.nodes.get(before.name) || net.aliases?.get(before.name);
  const names = new Set([...(before.shutdown || []), ...(now.shutdown || [])]);
  if (!device) return null;
  const iface = x => before.kind === "switch" ? device.l3?.ifaces[x] : device.ifaces[x];
  // a port-channel carries no address: shut, it drops what it is given (its member ports are shut separately, in `blocked`); one without members does not run
  const bundle = x => before.kind === "switch" && (device.channels.has(x) || [before, now].some(n => n.channels?.[x]));
  return [...names].every(x => bundle(x) || iface(x)) ? {device, names, now: new Set(now.shutdown || []), iface, bundle} : null;
};

// Use the same parsers and defaults as a cold boot, but install only the changed settings.
// Protocol objects own timers and references to live interfaces, so leave those objects alone.
const protocols = ["ospf", "ospf6", "rip", "ripng", "bgp", "eigrp", "lldp", "cdp", "hsrp", "vrrp"];
const independent = new Set([
  ...protocols, "services", "routes", "gw", "routes6", "gw6", "acl", "acl6", "nat", "firewall", "nameServer",
  "errdisable", "stormControl", "portSecurity", "dhcpSnooping", "blocked", "agingTime", "forwardLldp",
  "ipRouting", "vlans", "vlanDb", "vlanNames", "vlanIds", "stp", "poe", "powerAdapter", "monitor", "ospfInterfaces", "dot1x", "supplicant",
]);

function canPatch(a, b) {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every(key => independent.has(key) || same(a[key], b[key]));
}

function patchSettings(device, plan, was, now) {
  const changed = key => !same(was[key], now[key]);
  const ip = device.l3 || device, target = plan.l3 || plan;
  if (device.cdp && changed("hostname")) device.cdp.hostname = now.hostname ?? now.name;
  for (const key of protocols) {
    if (!changed(key)) continue;
    // Most edits go into the running process, as on real equipment, so neighbors the edit does not touch stay up.
    if (device[key] && plan[key] && device[key].reconfigure?.(plan[key])) continue;
    if (key === "bgp") closeSessions(device.bgp);
    else device[key]?.shutdown?.();
    // Each scheduled callback checks the old instance's retirement flag.
    if (device[key]) device[key].retired = true;
    device[key] = plan[key];
    if (device[key]) {
      Object.assign(device[key], {node: device, net: device.net});
      if (device.net.started) device[key].start();
    }
  }
  if (changed("services")) {
    preserveFiles(ip, target);
    for (const key of ["ftpFiles", "mailboxes"]) ip[key] = target[key];
    if (!same(was.services?.ntp, now.services?.ntp)) ip._ntpd = null;
    ip.services = target.services;
    ip._dhcpd = ip._dhcpRelay = null;   // built from the old settings; leases and bindings are kept on the device
  }
  if (changed("routes") || changed("gw")) {
    if (ip.routes) ip.routes = [...target.routes, ...ip.routes.filter(r => r.dhcp)];
    ip.parkedStatic = [];
    if (ip.ospf?.started) { ip.ospf._originateExternals(); ip.ospf._gcMaxAge(); }   // a redistributed or default route may have come or gone
  }
  if (ip.v6 && (changed("routes6") || changed("gw6")))
    ip.v6.routes = [...target.v6.routes, ...ip.v6.routes.filter(r => r.learned)];
  for (const [key, live, next] of [["acl", ip, target], ["acl6", ip.v6, target.v6]]) {
    if (!live || !changed(key)) continue;
    if (live.acl) next.acl?.carryCounters(live.acl);
    live.acl = next.acl;
  }
  if (changed("acl")) attachManagement(ip, now.management, now.acl);
  if (changed("nameServer")) ip.nameServer = target.nameServer;
  if (changed("ipRouting")) ip.forwarding = target.forwarding;
  for (const key of ["nat", "firewall"]) if (changed(key)) {
    preserveFlows(ip, target, key);
    ip[key] = target[key];
    if (ip[key]) ip[key].node = ip;
  }
  if (changed("supplicant")) patchSupplicant(device, plan);
  if (device.table) patchSwitch(device, plan, was, now, changed);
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
    preserveSecurePorts(device, plan);
    device.portSec = plan.portSec;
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
  if (changed("agingTime")) device.setAgingTime(plan.agingTime);
  if (changed("forwardLldp")) device.forwardLldp = plan.forwardLldp;
  if (changed("monitor")) patchMirror(device, now);   // before the tree: a replaced tree must see the new destinations
  if (changed("stp")) patchTree(device, plan, was, now);
  if (changed("vlans") || changed("vlanDb") || (plan.dot1x && !device.vlans)) patchVlans(device, plan, was, now);
  if (changed("dot1x") || changed("vlanNames")) patchDot1x(device, plan);
}

function patchDot1x(device, plan) {
  if (device.dot1x) {
    device.dot1x.configure(plan.dot1x?.config ?? {ports: {}});
    if (!plan.dot1x) device.dot1x = null;
  } else if (plan.dot1x) {
    device.dot1x = plan.dot1x;
    device.dot1x.sw = device;
    for (const port of Object.keys(plan.dot1x.config.ports || {})) if (device.dot1x.enforced(port)) device.flushPort(port);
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

function patchTree(device, plan, was, now) {
  const tree = device.stp;
  if (!tree?.perVlan || !same({...was.stp, edge:null}, {...now.stp, edge:null})) {
    // Retire only spanning tree. Its timers must never send from the old bridge again.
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
}

function preserveFlows(old, next, key) {
  if (key === "nat" && old.nat && next.nat) { next.nat.conns = old.nat.conns; next.nat.simple = old.nat.simple.filter(x => next.nat.pools[x.pool]); for (const [k, v] of Object.entries(old.nat.pools)) if (next.nat.pools[k]) next.nat.pools[k].misses = v.misses; next.nat.hits = old.nat.hits; next.nat.misses = old.nat.misses; }
  if (key === "firewall" && old.firewall && next.firewall) {   // the connection table, the detector's memory and the counters outlive a configuration change
    for (const k of ["conns", "stats", "seen", "alerts", "barred", "lastAlert"]) next.firewall[k] = old.firewall[k];
    next.firewall.acl.carryCounters(old.firewall.acl);
  }
}

export function applySpec(net, spec, {cut = new Set()} = {}) {
  spec = withFactoryDefaults(spec);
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
    if (!same([rn(a), rn(b), ...mapped], now)) retuned.push(j);
  }
  const plan = settings.size ? Network.fromSpec(spec) : null;
  const swapped = [], patched = [];
  // A device whose only changes are interface shutdowns and management settings keeps running: a shut interface goes down (or comes back) and its
  // neighbours see the carrier change (syncAdmin below), a new banner, password or logging setting just takes effect. Nothing restarts.
  for (const name of light) {
    if (changed.has(name)) continue;
    const i = before.nodes.findIndex(n => n.name === name), was = before.nodes[i], now = spec.nodes[i];
    if (!same(was.shutdown || [], now.shutdown || [])) {
      const patch = shutdownPatch(net, was, now);
      if (!patch) { changed.add(name); continue; }
      for (const x of patch.names) {
        if (!patch.bundle(x)) patch.iface(x).adminDown = patch.now.has(x);
        else if (patch.now.has(x)) patch.device.blocked.add(x);
        else patch.device.blocked.delete(x);
      }
    }
    if (!same(was.management ?? null, now.management ?? null)) { const device = net.nodes.get(name) || net.aliases?.get(name); attachManagement(device.l3 || device, now.management, now.acl); }
    if (settings.has(name)) {
      const device = net.node(name);
      net._forDevice(device, () => patchSettings(device, plan.node(name), was, now));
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
  const template = changed.size || retuned.length ? plan || Network.fromSpec(spec) : null;
  for (const name of changed) { swap(net, template, name, spec); swapped.push(renames.get(name) ?? name); }
  for (const j of retuned) retune(net, net.links[j], template.links[j]);
  net.spec = spec;
  if (template) net.consoles = template.consoles;
  net.syncAdmin(cut, true);
  net.wireless.sync(spec);
  bounceMoved(net, before.nodes, spec.nodes);
  // Batch consoles settle topology or protocol changes, never fast-forward a policy edit.
  const settle = [...light].some(name => {
    const i = before.nodes.findIndex(n => n.name === name);
    const a = before.nodes[i], b = spec.nodes[i];
    return [...protocols, "forwardLldp", "blocked", "shutdown", "vlans", "poe", "powerAdapter", "monitor"].some(k => !same(a[k], b[k])) ||
      !same({...a.stp, edge:null}, {...b.stp, edge:null});
  });
  return {ok: true, swapped, patched, settle, ...(shape.shaped ? {shaped: true, added: shape.added, removed: shape.removed, linkMap: shape.linkMap} : {})};
}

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
  for (const unit of [next.stp, next.guard, next.dtp, next.cdp, next.ospf, next.bgp, next.eigrp, next.rip, next.ripng, next.vrrp, next.hsrp, next.lldp, ...(next.channels?.values() || [])]) if (unit) unit.net = net;
  for (const iface of Object.values(next.ifaces)) if (iface.mac && !iface.parent) iface.mac = (old.ifaces[iface.name]?.bssBlock === iface.bssBlock && (old.ifaces[iface.name]?.ownMac || old.ifaces[iface.name]?.mac)) || net._mac(iface.bssBlock);
  for (const iface of Object.values(next.ifaces)) if (iface.parent) iface.mac = next.ifaces[iface.parent].mac;
  for (const ch of next.channels?.values() || []) ch.adoptMac();
  if (next.stp && !config.stp.mac) next.stp.mac = old.stp && !net.spec.nodes[index].stp?.mac ? old.stp.mac : net._mac();
  if (next.l3) {
    next.l3.net = net;
    next.l3mac = old.l3mac || net._mac();
    for (const iface of Object.values(next.l3.ifaces)) iface.mac = iface.routedOf ? (old.l3?.ifaces[iface.name]?.mac || net._mac()) : next.l3mac;   // a routed port keeps its own MAC
  }
  if (fresh) Object.assign(next, {off: true, unpowered: true});
  else carry(old, next, net.spec.nodes[index]);

  old.retired = true;
  if (old.l3) old.l3.retired = true;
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
      peer.peer = replacement; peer.shaper = planned[other].shaper;
      replacement.peer = peer;
    }
    link[end] = replacement; replacement.link = link;
    const hadReason = link.reason;
    for (const k of ["name", "delay", "cable", "media", "reason", "serial", "speed", "ethernetSpeed", "duplexMismatch"]) link[k] = planned[k];
    if (peer.node !== old && peer.serial && planned[other].serial) Object.assign(peer.serial, planned[other].serial);
    if (!!hadReason !== !!link.reason) cableChanged.push(link);
  }
  if (!fresh) net._forDevice(next, () => next.start());
  for (const port of next.errdisableCleared || []) net.setLink(`${next.name}:${port}`, true);   // the cable was held down by the err-disable; now only the shutdown holds the port
  for (const link of cableChanged) net._setLink(`${link.a.node.name}:${link.a.name}`, link.requestedUp !== false);
  if (!fresh) net.log(next.name, "reconfigured", "The device took a new configuration");
}

/** What a restart in this model would lose but the device would not. */
function carry(old, next, oldConfig) {
  const keepArp = (from, to) => {
    if (!from?.arp || !to?.arp) return;
    for (const [ip, e] of from.arp) {
      const a = from.ifaces[e.iface], b = to.ifaces[e.iface];
      if (a && b && a.ip === b.ip && a.prefix === b.prefix) to.arp.set(ip, e);
    }
  };
  keepArp(old, next); keepArp(old.l3, next.l3);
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
  for (const key of ["nat", "firewall"]) preserveFlows(old, next, key);
  preserveFiles(old, next);
  for (const [before, after] of [[old, next], [old.l3, next.l3]]) {
    if (!before || !after) continue;
    if (before.management?.clock === after.management?.clock) after.clockOffset = before.clockOffset;
    else setDeviceClock(after, after.management?.clock);
  }
  for (const key of ["ntpLog", "syslogLog", "dhcpLeases"]) if (old[key]) next[key] = old[key];
  if (old.v6?.cache && next.v6?.cache) for (const [ip, e] of old.v6.cache) if (next.ifaces[e.iface]) next.v6.cache.set(ip, e);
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
      n.secure = new Set([...n.configured, ...n.sticky, ...n.dynamic].slice(0, n.max)); n.violations = c.violations; n.last = c.last;
    }
  }
}
