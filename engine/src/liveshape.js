// Topology edits on a running network (engine/src/live.js calls this before it applies the configuration changes).
//
//   reshape(net, spec, {cut})  ->  {ok: true, shaped: false} | {ok: true, shaped: true, added, removed, linkMap} | {ok: false, reason}
//
// On real gear and in Packet Tracer, plugging in a cable, pulling one out or adding a device does not restart the network. The same here:
//   - a removed cable goes down as a cable pull does (both ends see the carrier go; spanning tree, routing and CDP/LLDP react), then it is gone;
//     in-flight frames on it are lost;
//   - a removed device is powered off: its cables go down first, then it disappears (its timers die with it);
//   - an added device is built from the new spec and boots fresh (new MAC addresses, protocols start from zero);
//   - an added cable is plugged into ports that already exist on the running devices (a switch port that did not exist yet is created, and spanning tree
//     is told about it); it comes up like carrier returning: link-up messages, spanning tree on the port starts at listening, routing adjacencies form;
//   - a cable that stays but whose settings changed (delay, shape, loss, cable type) is retuned in place (`retune`), nothing restarts;
//   - a device that only gained ports (an interface with no address, shutdown, media) keeps running.
// Every other device keeps everything it has learned: MAC tables, ARP caches, adjacencies, timers, leases.
//
// reshape() leaves `net.spec` as an intermediate spec: the NEW node and link order, but every device that already ran keeps its OLD configuration and every
// cable that stays keeps its OLD entry. applySpec then applies the remaining configuration changes (a device that changed restarts its protocols) exactly as
// it always did for a change of the same shape. It refuses ({ok: false}) only for cases it cannot do without guessing; the caller then rebuilds.

import {Network, l3Units} from "./network.js";

const refOf = e => `${e.node.name}:${e.name}`;
const key = (a, b) => `${a}|${b}`;
const node = (spec, name) => spec.nodes.find(n => n.name === name);
const canon = v => Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : v;
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const port = ref => ref.slice(ref.indexOf(":") + 1);
const dev = ref => ref.slice(0, ref.indexOf(":"));

/** The ports a device gained (an interface with no address in the new spec that the old one did not have), or null when anything else about it changed. */
export function gainedPorts(old, now) {
  if (old.kind === "switch") {
    const {startupConfig, hostname, management, descriptions, about, shutdown, media, macs, ...a} = old, {startupConfig: s2, hostname: h2, management: m2, descriptions: d2, about: ab2, shutdown: sh2, media: me2, macs: ma2, ...b} = now;
    if (!same(a, b)) return null;
    return Object.keys(me2 || {}).filter(p => !Object.hasOwn(media || {}, p));
  }
  const fresh = Object.keys(now.ifaces || {}).filter(p => !Object.hasOwn(old.ifaces || {}, p) && now.ifaces[p] === null);
  const {startupConfig, hostname, management, descriptions, about, shutdown, ifaces, media, macs, ...a} = old, {startupConfig: s2, hostname: h2, management: m2, descriptions: d2, about: ab2, shutdown: sh2, ifaces: i2, media: me2, macs: ma2, ...b} = now;
  if (!same(a, b)) return null;
  const rest = Object.fromEntries(Object.entries(i2 || {}).filter(([p]) => !fresh.includes(p)));
  if (!same(ifaces || {}, rest)) return null;
  const newMedia = Object.fromEntries(Object.entries(me2 || {}).filter(([p]) => !fresh.includes(p)));
  if (!same(media || {}, newMedia)) return null;
  return fresh;
}

/** Copy what a planned cable (from a network built from the new spec) says onto a live cable, keeping the live devices. */
export function retune(net, link, planned) {
  const hadReason = link.reason;
  for (const k of ["name", "delay", "cable", "media", "reason", "serial", "speed", "ethernetSpeed", "duplexMismatch", "facts", "noPower"]) link[k] = planned[k];
  for (const end of ["a", "b"]) {
    const live = link[end], want = planned[end];
    live.shaper = want.shaper;
    if (live.serial && want.serial) Object.assign(live.serial, want.serial);
    live.ethernet = want.ethernet;
  }
  link.generation = (link.generation || 0) + 1;   // frames queued or in flight under the old settings are gone, as when a cable is swapped
  if (!!hadReason !== !!link.reason) net._setLink(refOf(link.a), link.requestedUp !== false);
}

/** Make `device` (built by a throwaway network) a device of `net`: its own clock and MAC addresses, no cables. */
function adopt(net, next, config) {
  next.net = net;
  next.bootTime = net.time;
  for (const unit of [next.stp, next.guard, next.dtp, next.cdp, next.vtp, next.ospf, next.bgp, next.eigrp, next.rip, next.ripng, next.ospf6, next.vrrp, next.hsrp, next.lldp, ...(next.channels?.values() || []), ...l3Units(next)]) if (unit) unit.net = net;
  // (a device whose addresses are stored was built with them; the others are numbered on from the running network)
  if (!next.macs && !next.storedMac) for (const iface of Object.values(next.ifaces)) if (iface.mac && !iface.parent) iface.mac = net._mac(iface.bssBlock);
  for (const iface of Object.values(next.ifaces)) if (iface.parent) iface.mac = next.ifaces[iface.parent].mac;
  if (!next.macs) for (const ch of next.channels?.values() || []) ch.adoptMac();
  if (!next.macs && next.stp && !config.stp.mac) next.stp.mac = net._mac();
  if (next.l3) next.l3.net = net;
  if (next.l3 && !next.macs) {
    next.l3mac = net._mac();
    for (const iface of Object.values(next.l3.ifaces)) iface.mac = iface.routedOf ? net._mac() : next.l3mac;
  }
  for (const iface of Object.values(next.ifaces)) if (!iface.channel) { iface.link = null; iface.peer = null; iface.shaper = undefined; }
}

export function reshape(net, spec, {cut = new Set()} = {}) {
  const before = net.spec;
  const oldNames = before.nodes.map(n => n.name), newNames = spec.nodes.map(n => n.name);
  const oldSet = new Set(oldNames), newSet = new Set(newNames);
  const removedNodes = oldNames.filter(n => !newSet.has(n)), addedNodes = newNames.filter(n => !oldSet.has(n));
  // a rename (same number of devices, same kinds, one name changed) is not a shape change: applySpec handles it
  const renameOnly = before.nodes.length === spec.nodes.length && removedNodes.length > 0 && before.nodes.every((n, i) => n.kind === spec.nodes[i].kind);
  const oldKeys = new Map(before.links.map(l => [key(l[0], l[1]), l])), newKeys = new Map(spec.links.map(l => [key(l[0], l[1]), l]));
  if (renameOnly) {   // the cables are the same ones under the new name
    const to = new Map(before.nodes.map((n, i) => [n.name, spec.nodes[i].name])), rn = ref => `${to.get(dev(ref)) ?? dev(ref)}:${port(ref)}`;
    const mapped = new Set(before.links.map(l => key(rn(l[0]), rn(l[1]))));
    return mapped.size === newKeys.size && [...newKeys.keys()].every(k => mapped.has(k)) ? {ok: true, shaped: false} : {ok: false, reason: "a device was renamed while the cables changed"};
  }
  const removedLinks = [...oldKeys.keys()].filter(k => !newKeys.has(k)), addedLinks = [...newKeys.keys()].filter(k => !oldKeys.has(k));
  if (!removedNodes.length && !addedNodes.length && !removedLinks.length && !addedLinks.length) {
    if (oldNames.some((n, i) => n !== newNames[i])) return {ok: false, reason: "the devices were reordered"};
    return {ok: true, shaped: false};
  }

  // ---- checks first: nothing is touched until the change is known to be doable
  const kept = newNames.filter(n => oldSet.has(n));
  if (kept.some(n => node(before, n).kind !== node(spec, n).kind)) return {ok: false, reason: "a device's kind changed"};
  if (kept.some((n, i) => n !== oldNames.filter(x => newSet.has(x))[i])) return {ok: false, reason: "the devices were reordered"};
  const gains = new Map();   // kept device -> ports it gained
  for (const n of kept) { const g = gainedPorts(node(before, n), node(spec, n)); if (g && g.length) gains.set(n, g); }
  for (const k of addedLinks) {
    for (const ref of newKeys.get(k).slice(0, 2)) {
      const name = dev(ref), p = port(ref);
      if (!oldSet.has(name)) continue;   // a new device builds its own ports
      const device = net.node(name);
      if (device.ifaces[p]) { if (device.ifaces[p].link) return {ok: false, reason: `${ref} is already cabled`}; continue; }
      if (device.kind !== "switch" && device.kind !== "hub" && !(gains.get(name) || []).includes(p)) return {ok: false, reason: `${ref} does not exist on the running device`};
    }
  }
  for (const k of removedLinks) {
    const l = net.links.find(x => key(refOf(x.a), refOf(x.b)) === k);
    if (!l) return {ok: false, reason: "a cable of the running network was not found"};
  }
  let template;
  try { template = Network.fromSpec(spec, {autoDhcp: net.autoDhcp}); } catch (e) { return {ok: false, reason: String(e.message || e)}; }

  // ---- 1. cables that go: a cable pull
  const linkOf = k => net.links.find(x => key(refOf(x.a), refOf(x.b)) === k);
  const pulled = removedLinks.map(linkOf);
  const oldIds = new Map(net.links.map(l => [l, l.id]));
  for (const l of pulled) {
    if (l.up) net._setLink(refOf(l.a), false);
    l.generation = (l.generation || 0) + 1;
    for (const e of [l.a, l.b]) { e.link = null; e.peer = null; e.shaper = undefined; if (e.serial) e.serial.line = "down"; }
    net.links.splice(net.links.indexOf(l), 1);
  }
  // ---- 2. devices that go: powered off (their cables are already pulled above, so the neighbours saw the carrier go)
  for (const name of removedNodes) {
    const old = net.node(name);
    for (const e of Object.values(old.ifaces)) if (e.link && !e.channel) {   // a device's cable to a device that stays was in removedLinks; nothing is left, but be safe
      const l = e.link; if (l.up) net._setLink(refOf(l.a), false); l.generation = (l.generation || 0) + 1;
      for (const x of [l.a, l.b]) { x.link = null; x.peer = null; x.shaper = undefined; }
      const at = net.links.indexOf(l); if (at >= 0) net.links.splice(at, 1);
    }
    old.retired = true; if (old.l3) old.l3.retired = true;
    net.nodes.delete(name);
    for (const [alias, n] of net.aliases || []) if (n === old) net.aliases.delete(alias);
    net.log(name, "removed", "The device was removed from the network");
  }
  // ---- 3. ports a kept device gained (interfaces with no address: they exist, cabled or not)
  for (const [name, ports] of gains) {
    const device = net.node(name), config = node(spec, name);
    for (const p of ports) {
      if (device.kind === "switch") continue;
      const serial = config.media && config.media[p] === "serial" ? {serial: {encap: config.encapsulation?.[p] ?? "hdlc", clockRate: config.clockRate?.[p] ?? null, dce: false}} : {};
      device.addAddr(p, null, serial);
      if (config.media?.[p]) device.ifaces[p].media = config.media[p];
      if ((config.shutdown || []).includes(p)) device.ifaces[p].adminDown = true;
    }
  }
  // ---- 4. new devices: built from the new spec, powered on fresh
  const born = [];
  for (const name of addedNodes) {
    const next = template.node(name);
    adopt(net, next, node(spec, name));
    net.nodes.set(name, next); born.push(next);
  }
  // ---- 5. new cables, plugged into the (now existing) ports
  const fresh = [];
  spec.links.forEach((entry, j) => {
    const [a, b, ms] = entry;
    if (!addedLinks.includes(key(a, b))) return;
    const l = net.link(a, b, {delay: (ms ?? 1) / 1000}), planned = template.links[j];
    l.up = false; l.requestedUp = undefined; l.held = false;
    for (const k of ["name", "cable", "media", "reason", "serial", "speed", "ethernetSpeed", "duplexMismatch", "facts", "noPower"]) l[k] = planned[k];
    for (const [end, want, ref] of [["a", planned.a, a], ["b", planned.b, b]]) {
      const live = l[end];
      live.shaper = want.shaper; live.ethernet = want.ethernet;
      if (live.serial && want.serial) Object.assign(live.serial, want.serial);
      const cfg = node(spec, dev(ref)); if (cfg.media?.[port(ref)] && !live.media) live.media = cfg.media[port(ref)];
      if (live.node.kind === "switch") live.node.portAdded?.(live.name);
    }
    fresh.push(l);
  });
  // ---- 6. the cables in the new spec's order, numbered as the spec numbers them
  const byKey = new Map(net.links.map(l => [key(refOf(l.a), refOf(l.b)), l]));
  net.links = spec.links.map(([a, b], j) => { const l = byKey.get(key(a, b)); l.id = j; return l; });
  const linkMap = new Map(); for (const [l, id] of oldIds) linkMap.set(id, net.links.includes(l) ? l.id : -1);
  net.nodes = new Map(newNames.map(n => [n, net.nodes.get(n)]));
  // ---- the intermediate spec: new order, old configuration for what already ran
  const intermediate = {...spec,
    nodes: spec.nodes.map(n => oldSet.has(n.name) ? (gains.has(n.name) ? n : node(before, n.name)) : n),
    links: spec.links.map(l => oldKeys.get(key(l[0], l[1])) || l)};
  net.spec = intermediate;
  net.consoles = template.consoles;
  // ---- 7. boot the new devices, then bring the new cables up
  for (const next of born) {
    net._forDevice(next, () => next.start());
    if (net.logbus?.restarted) net.logbus.restarted(next.name);
    net.log(next.name, "added", "The device was added to the network and powered on");
  }
  net.syncAdmin(cut, true);
  for (const l of fresh) if (!l.held) net._setLink(refOf(l.a), true);
  return {ok: true, shaped: true, added: {nodes: addedNodes, links: addedLinks}, removed: {nodes: removedNodes, links: removedLinks}, linkMap, template};
}
