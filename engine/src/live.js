// Applying a changed spec to a network that is already running (the CLI keeps one live simulation, cli/src/backends/engine.js).
//
//   applySpec(net, spec, {cut})  ->  {ok: true, swapped: [device, ...], patched: [device, ...]} | {ok: false, reason}
//
// The devices whose settings changed (and the devices at the ends of a cable whose settings changed) are rebuilt from the new spec and put in
// the old one's place, like a router restarting with a new configuration (a change that is only an interface `shutdown` / `no shutdown` is applied in
// place instead: `patched`; the interface goes down or up and its neighbours see the carrier change, nothing restarts): their protocols start again (OSPF re-forms its adjacencies, spanning
// tree re-elects) while every other device, the cables, the event queue, the clock and the frame counters keep running. What a device learned
// and a restart would not lose in this model is carried over: ARP caches and MAC tables (for ports and addresses that still exist), NAT
// translations, DHCP leases (server side) and addresses a DHCP client obtained, NTP and syslog logs, port security's secured addresses.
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
/** Configuration that needs a device swap. File storage, TFTP and controller settings can change on a running device. */
const core = n => {
  const {startupConfig, flash, hostname, management, descriptions, about, shutdown, pos, wlc, controller, services, ...rest} = n;
  const {tftp, ...otherServices} = services || {};
  return {...rest, ...(Object.keys(otherServices).length ? {services: otherServices} : {})};
};
/** Where `shutdown` / `no shutdown` of a router, host or server interface (or an SVI) can be applied in place: {device, names, iface} or null (a port-channel: restart). */
const shutdownPatch = (net, before, now) => {
  const device = net.nodes.get(before.name) || net.aliases?.get(before.name);
  const names = new Set([...(before.shutdown || []), ...(now.shutdown || [])]);
  if (!device || (before.kind === "switch" && [...names].some(x => device.channels?.has(x)))) return null;
  const iface = x => before.kind === "switch" ? device.l3?.ifaces[x] : device.ifaces[x];
  return [...names].every(x => iface(x)) ? {device, names, now: new Set(now.shutdown || []), iface} : null;
};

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
  const changed = new Set(), light = new Set();
  before.nodes.forEach((n, i) => {
    const now = spec.nodes[i];
    if (!same(core(n), core(now))) changed.add(n.name);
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
  const swapped = [], patched = [];
  // A device whose only changes are interface shutdowns and management settings keeps running: a shut interface goes down (or comes back) and its
  // neighbours see the carrier change (syncAdmin below), a new banner, password or logging setting just takes effect. Nothing restarts.
  for (const name of light) {
    if (changed.has(name)) continue;
    const i = before.nodes.findIndex(n => n.name === name), was = before.nodes[i], now = spec.nodes[i];
    if (!same(was.shutdown || [], now.shutdown || [])) {
      const patch = shutdownPatch(net, was, now);
      if (!patch) { changed.add(name); continue; }
      for (const x of patch.names) patch.iface(x).adminDown = patch.now.has(x);
    }
    if (!same(was.management ?? null, now.management ?? null)) { const device = net.nodes.get(name) || net.aliases?.get(name); attachManagement(device.l3 || device, now.management, now.acl); }
    patched.push(name);
  }
  for (const [i, now] of spec.nodes.entries()) {
    const was = before.nodes[i];
    if (changed.has(was.name) || same(was.services?.tftp, now.services?.tftp)) continue;
    const device = net.node(now.name);
    for (const transfer of device.tftpTransfers.values()) transfer.close();
    device.tftpTransfers.clear();
    device.tftpWrites.clear();
    device.services = now.services || {};
  }
  const template = changed.size || retuned.length ? Network.fromSpec(spec) : null;
  for (const name of changed) { swap(net, template, name, spec); swapped.push(renames.get(name) ?? name); }
  for (const j of retuned) retune(net, net.links[j], template.links[j]);
  net.spec = spec;
  if (template) net.consoles = template.consoles;
  net.syncAdmin(cut, true);
  net.wireless.sync(spec);
  return {ok: true, swapped, patched, ...(shape.shaped ? {shaped: true, added: shape.added, removed: shape.removed, linkMap: shape.linkMap} : {})};
}

function swap(net, template, name, spec) {
  const old = net.node(name);
  name = old.name;
  const index = net.spec.nodes.findIndex(n => n.name === name);
  const config = spec.nodes[index], next = template.node(config.name);
  const links = [...new Map(Object.values(old.ifaces).filter(i => i.link).map(i => [i.link.id, i])).values()];

  next.net = net;
  for (const unit of [next.stp, next.guard, next.dtp, next.cdp, next.ospf, next.bgp, next.eigrp, next.rip, next.ripng, next.vrrp, next.hsrp, next.lldp, ...(next.channels?.values() || [])]) if (unit) unit.net = net;
  for (const iface of Object.values(next.ifaces)) if (iface.mac && !iface.parent) iface.mac = (old.ifaces[iface.name]?.bssBlock === iface.bssBlock && old.ifaces[iface.name]?.mac) || net._mac(iface.bssBlock);
  for (const iface of Object.values(next.ifaces)) if (iface.parent) iface.mac = next.ifaces[iface.parent].mac;
  if (next.stp && !config.stp.mac) next.stp.mac = old.stp && !net.spec.nodes[index].stp?.mac ? old.stp.mac : net._mac();
  if (next.l3) {
    next.l3.net = net;
    next.l3mac = old.l3mac || net._mac();
    for (const iface of Object.values(next.l3.ifaces)) iface.mac = iface.routedOf ? (old.l3?.ifaces[iface.name]?.mac || net._mac()) : next.l3mac;   // a routed port keeps its own MAC
  }
  carry(old, next, net.spec.nodes[index]);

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
  net._forDevice(next, () => next.start());
  for (const port of next.errdisableCleared || []) net.setLink(`${next.name}:${port}`, true);   // the cable was held down by the err-disable; now only the shutdown holds the port
  for (const link of cableChanged) net.setLink(`${link.a.node.name}:${link.a.name}`, link.requestedUp !== false);
  net.log(next.name, "reconfigured", "The device took a new configuration");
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
  if (old.nat && next.nat) { next.nat.conns = old.nat.conns; next.nat.simple = old.nat.simple.filter(x => next.nat.pools[x.pool]); for (const [k, v] of Object.entries(old.nat.pools)) if (next.nat.pools[k]) next.nat.pools[k].misses = v.misses; next.nat.hits = old.nat.hits; next.nat.misses = old.nat.misses; }
  if (old.firewall && next.firewall) {   // the connection table, the detector's memory and the counters outlive a configuration change
    for (const k of ["conns", "stats", "seen", "alerts", "barred", "lastAlert"]) next.firewall[k] = old.firewall[k];
    next.firewall.acl.carryCounters(old.firewall.acl);
  }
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
  for (const [before, after] of [[old, next], [old.l3, next.l3]]) {
    if (!before || !after) continue;
    if (before.management?.clock === after.management?.clock) after.clockOffset = before.clockOffset;
    else setDeviceClock(after, after.management?.clock);
  }
  for (const key of ["ntpLog", "syslogLog", "dhcpLeases"]) if (old[key]) next[key] = old[key];
  if (old.v6?.cache && next.v6?.cache) for (const [ip, e] of old.v6.cache) if (next.ifaces[e.iface]) next.v6.cache.set(ip, e);
  if (old.table && next.table) {   // a switch: the MAC table, for the ports it still has
    for (const [k, port] of old.table) if ((next.ifaces[port] || next.channels?.has(port)) && next.vlanActive(+k.split("|")[0])) { next.table.set(k, port); next.seen.set(k, old.seen.get(k)); }
    for (const [port, c] of old.portSec || []) {
      const n = next.portSec.get(port), shut = next.blocked.has(port) && !old.blocked.has(port);   // shutdown by hand: the port goes down, so what it learned dynamically is forgotten
      if (n) {   // what the port learned stays secured (up to the new limit); a configured or saved address comes from the new settings
        n.dynamic = shut ? new Set() : new Set([...c.dynamic]); n.sticky = new Set([...n.sticky, ...(n.stickyOn ? c.sticky : [])]);
        n.secure = new Set([...n.configured, ...n.sticky, ...n.dynamic].slice(0, n.max)); n.violations = c.violations; n.last = c.last;
      }
    }
    next.errdisableCleared = [];
    for (const [port, e] of old.errdisabled || []) {
      if (next.blocked.has(port) && !old.blocked.has(port)) { next.errdisableCleared.push(port); continue; }   // `shutdown` ends an err-disable: the port is now administratively down, and `no shutdown` starts clean
      const entry = {cause: e.cause, since: e.since}; next.errdisabled.set(port, entry);   // otherwise it stays err-disabled, and its recovery timer keeps its remaining time
      if (e.recoverAt !== undefined) next._armErrdisable(port, entry, Math.max(0, e.recoverAt - next.net.time));
    }
  }
}
