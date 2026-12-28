import {tcpInput} from "./tcp.js";
// IPv6 basics for hosts and routers: addresses, neighbor discovery (NS/NA), ICMPv6 echo, static routes, forwarding.
//
// Behaviour follows the Linux kernel (validated frame for frame in validate/ipv6/):
//   - Resolving a next hop: a neighbor solicitation to the solicited-node multicast address (Ethernet 33:33:ff:xx:xx:xx),
//     up to 3 of them one second apart; the target answers with a unicast neighbor advertisement and learns the asker
//     from the solicitation's source link-layer option, so the echo reply needs no solicitation of its own.
//   - A packet the router cannot deliver after 3 solicitations gets "address unreachable" (ICMPv6 type 1 code 3) back.
//   - Neighbor entries have the states of neigh.js: a used stale entry is checked with solicitations to that address only, and removed if none is answered.
//   - Hop limit is decremented when forwarding; at 1 the router answers "time exceeded" (type 3); no route: type 1 code 0.
//   - No ICMPv6 errors about ICMPv6 errors.
//   - A solicitation for a forwarded packet is sent from the interface's link-local address (the packet's source is not ours), so the
//     host that answers does not learn the router's global address and solicits it itself when it replies (Linux ndisc_solicit).
//   - A host that uses a gateway route older than 60 s whose next hop has no valid neighbor entry sends one multicast solicitation from its
//     link-local address to that gateway (Linux rt6_probe), then at most once per 60 s per route.
// Router advertisements (radvd on Linux) and SLAAC (kernel accept_ra) are validated in validate/ipv6 `ipv6-ra`.
// Duplicate address detection is modelled when the node's `dad` key is true (validate/ipv6); otherwise addresses are used at once (nodad).
// Not modelled (the validators pin Linux to match):
// MLD reports, redirects, the deprecated (preferred lifetime) address state, the burst of advertisements a router daemon sends at start-up.
import {RIPNG_GROUP, RIPNG_MAC, RIPNG_PORT} from "./ripng.js";
import {OSPF6_ALL_SPF, OSPF6_ALL_SPF_MAC, OSPF6_ALL_DR, OSPF6_ALL_DR_MAC} from "./ospf6.js";
import {autonomousPrefix, advertisement6, ip6ToInt, intToIp6, parseCidr6, inSubnet6, solicitedNode, multicastMac, isLinkLocal6} from "./addr6.js";

import {Dhcp6, DHCP6_MAC, DHCP6_GROUP, DHCP6_SERVER, DHCP6_CLIENT} from "./dhcp6.js";
import {Acl} from "./acl.js";
import {nudState, nudUsed} from "./neigh.js";

export const ICMP6 = {unreach: 1, timeExceeded: 3, echoRequest: 128, echoReply: 129, rs: 133, ra: 134, ns: 135, na: 136};
const SLOT = 3.0;       // seconds between autoconfigured hosts coming up (the kernel's probe timing varies by about a second, so the next host must be clear of it)
const DAD_WAIT = 1.0;   // seconds: Linux retrans_time, one probe then one second
const PROBE_INTERVAL = 60;   // seconds: Linux rtr_probe_interval
const ALL_NODES_GROUP = "ff02::1", ALL_ROUTERS_GROUP = "ff02::2";
const ERR_NAME = {1: {0: "no route", 1: "administratively prohibited", 3: "address unreachable"}, 3: "time exceeded"};
export const errName6 = i => i.type === 3 ? ERR_NAME[3] : (ERR_NAME[1][i.code] || "unreachable");

export class Ip6 {
  /** node: the IpNode; ifaces6: {eth0: "2001:db8::1/64"}; routes6: [["2001:db8:2::/64", "2001:db8::2"]]; gw6: default gateway. */
  constructor(node, {ifaces6 = {}, routes6 = [], gw6 = null, ra = null, ipv6UnicastRouting = null, slaac = null, dad = false, acl6 = null, dhcp6 = null, dhcp6Pools = {}, linkLocal6 = null} = {}) {
    this.node = node;
    this.acl = acl6 ? new Acl(acl6, true) : null;
    this.dad = !!dad;           // model duplicate address detection (Linux accept_dad=1, dad_transmits=1)
    this.dadUntil = new Map();
    this.waitingRa = new Set();
    this.dadState = new Map();  // "iface|address" -> "tentative" | "failed"; an address with no entry is usable
    this.ipv6UnicastRouting = ipv6UnicastRouting;
    this.ra = {};
    for (const port of new Set([...Object.keys(ifaces6), ...Object.keys(linkLocal6 || {})])) {
      const r = advertisement6(ifaces6[port], ipv6UnicastRouting, ra?.[port], Object.hasOwn(linkLocal6 || {}, port), !!node.ifaces[port]?.serial);
      if (r) this.ra[port] = r;
    }
    this.dhcp = dhcp6 ? new Dhcp6(this, dhcp6, dhcp6Pools) : null;
    this.slaac = slaac || [];   // interfaces that build an address and a default route from router advertisements
    this.configuredLinkLocal = linkLocal6 || {};   // interfaces whose link-local address is set by hand, not made from the MAC address
    this.addrs = Object.entries(ifaces6).map(([iface, cidr]) => ({iface, ...parseCidr6(cidr)}));
    this.routes = routes6.map(([dst, via, distance, iface]) => ({...parseCidr6(dst), via: via === null ? null : intToIp6(ip6ToInt(via)), distance: distance ?? 1, iface, born: 0}));
    if (gw6) this.routes.push({...parseCidr6("::/0"), via: gw6, born: 0});
    this.wasShut = new Set();   // ports shut down here that have not come up since
    this.onLink = new Map();  // prefix information from advertisements without SLAAC
    this.cache = new Map();     // iface|address -> {ip, mac, iface, confirmed?, checking?} (neigh.js)
    this.pending = new Map();   // iface|address -> {iface, packets, tries, forwarded}
  }
  /** Does this node route IPv6? A Layer 3 switch with `no ip routing` still does when `ipv6 unicast-routing` is set. */
  get forwards() { return this.node.forwarding || (!!this.node.bridge && this.ipv6UnicastRouting === true); }
  /** Every interface this node uses IPv6 on (addresses, advertisements sent, or addresses learned from advertisements). */
  ifaceNames() { return [...new Set([...this.addrs.map(a => a.iface), ...Object.keys(this.ra), ...Object.keys(this.dhcp?.config || {}), ...this.slaac, ...Object.keys(this.configuredLinkLocal)])]; }
  listeners() { return [...new Set([...this.slaac, ...Object.keys(this.dhcp?.config || {}).filter(i => this.dhcp.config[i].mode === "client")])]; }
  /** Start-up: a host asks for advertisements on every autoconfigured interface; a router schedules its periodic ones.
   *  Not modelled: the initial burst of unsolicited advertisements a router sends when its daemon starts. */
  start() {
    // Hosts do not boot in the same instant: each autoconfigured interface comes up three seconds after the previous one (in the order the nodes and
    // interfaces are listed), so a router's answer to one host is on the wire before the next host's solicitation. (Linux's order depends on
    // milliseconds otherwise; the validator enables the interfaces one second apart too.)
    let slot = 0;
    const listeners = this.listeners();
    if (!this.joining) for (const n of this.node.net.nodes.values()) { if (n === this.node) break; slot += n.v6?.listeners().length || 0; }
    listeners.forEach((iface, i) => { const at = this.joining ? 0 : (slot + i) * SLOT; if (at === 0) this.bringUp(iface); else this.node.net._after(at, () => this.bringUp(iface)); });
    const previous = this.previousDad;
    this.previousDad = null;
    const retained = new Set(previous?.dad ? previous.ifaceNames() : []);
    const check = (iface, ip) => {
      if (!retained.has(iface) || !previous.holds(iface, ip)) return this.startDad(iface, ip);
      // A live edit keeps the result or the remaining time of the original probe.
      const key = iface + "|" + ip, state = previous.dadState.get(key);
      if (state) this.dadState.set(key, state);
      if (state === "tentative") {
        if (previous.waitingRa.has(key)) this.waitingRa.add(key);
        this.finishDadAt(iface, ip, previous.dadUntil.get(key));
      }
    };
    if (this.dad) for (const iface of this.ifaceNames()) if (!listeners.includes(iface)) {
      check(iface, this.linkLocal(iface));
      for (const a of this.addrs) if (a.iface === iface) check(iface, a.ip);
    }
    for (const iface of Object.keys(this.ra)) this.scheduleRa(iface);
  }
  /** The link of a port changed. A switch's VLAN interface asks for an advertisement whenever it comes up; a computer's port does so
   *  when it was shut down here (a cable or the far end going away does not take what it learned). */
  carrier(iface, up) {
    if (!up) { if (this.node.ifaces[iface]?.adminDown) this.wasShut.add(iface); return; }
    if (this.node.bridge ? this.slaac.includes(iface) : this.wasShut.delete(iface) && this.listeners().includes(iface)) this.bringUp(iface);
  }
  /** An autoconfigured interface comes up: its link-local address is probed first (when DAD is on), and the first router solicitation follows once
   *  that address is usable (Linux sends it when the probe completes). */
  bringUp(iface) {
    if (this.node.ifaces[iface]?.adminDown) this.wasShut.add(iface);
    if (!this.dad) return this.solicitRouter(iface);
    const ll = this.linkLocal(iface);
    this.startDad(iface, ll);
    this.node.net._after(DAD_WAIT, () => { if (this.usable(iface, ll)) this.solicitRouter(iface); });
  }
  solicitRouter(iface) {
    if (this.node.linkUp(this.node.ifaces[iface])) this.sendRs(iface);
    if (this.dhcp?.config[iface]?.mode === "client") {
      this.node.net._after(4, () => {
        if (!this.dhcp.clients.has(iface)) this.solicitRouter(iface);
      }, true);
    }
  }
  /** Duplicate address detection (Linux ndisc DAD, dad_transmits=1, retrans 1 s, no random delay because router_solicitation_delay is 0 here):
   *  the address is tentative, one neighbor solicitation from :: goes to its solicited-node group, and after a second without an advertisement
   *  for it (or a solicitation for it from another node probing the same address) it is usable. Otherwise it is marked failed and never used. */
  startDad(iface, ip) {
    if (!this.dad) return;
    const key = `${iface}|${ip}`, i = this.node.ifaces[iface], group = solicitedNode(ip);
    this.dadState.set(key, "tentative");
    this.node.log("dad", `probing ${ip} on ${iface}`);
    this.node.send(iface, {src: i.mac, dst: multicastMac(group), type: "ipv6",
      ip6: {src: "::", dst: group, hl: 255, proto: "icmp6", icmp: {type: ICMP6.ns, code: 0, target: ip}}});
    this.finishDadAt(iface, ip, this.node.net.time + DAD_WAIT);
  }
  finishDadAt(iface, ip, deadline) {
    const key = iface + "|" + ip;
    this.dadUntil.set(key, deadline);
    this.node.net._after(deadline - this.node.net.time, () => {
      if (this.dadUntil.get(key) !== deadline) return;
      this.dadUntil.delete(key);
      const waiting = this.waitingRa.delete(key);
      if (this.dadState.get(key) !== "tentative") return;
      this.dadState.delete(key);
      if (waiting && this.node.v6 === this && this.node.ifaces[iface] && this.linkLocal(iface) === ip) this.announce(iface);
    });
  }
  dadFail(iface, ip) {
    this.dadState.set(`${iface}|${ip}`, "failed");
    this.node.log("dad-failed", `${ip} on ${iface} is already in use: duplicate address, not using it`);
  }
  usable(iface, ip) { return !this.dadState.has(`${iface}|${ip}`); }
  /** Add an address to a running node (like `ip addr add`); it goes through duplicate address detection when that is on. */
  addAddress(iface, cidr, origin = {}) {
    const a = {iface, ...parseCidr6(cidr), ...origin};
    if (this.addrs.some(x => x.iface === iface && x.ip === a.ip)) return false;
    this.addrs.push(a); this.startDad(iface, a.ip);
    return true;
  }
  /** Is the address ours on this interface, tentative or failed ones included (DAD needs to see those)? */
  holds(iface, ip) { return ip === this.linkLocal(iface) || this.addrs.some(a => a.iface === iface && a.ip === ip); }
  owns(ip) { return this.addrs.some(a => a.ip === ip && this.usable(a.iface, a.ip)); }
  /** The interface's link-local address, built from its MAC like Linux (EUI-64): fe80::/64 with the U/L bit flipped. Used only as the
   *  source of solicitations for forwarded packets, and answered like any local address. */
  linkLocal(iface) { return this.configuredLinkLocal[iface] ? intToIp6(ip6ToInt(this.configuredLinkLocal[iface])) : intToIp6((0xfe80n << 112n) | this.eui64(iface)); }
  /** The 64-bit interface identifier Linux derives from the MAC (EUI-64: ff:fe in the middle, universal/local bit flipped). */
  eui64(iface) {
    // A serial line has no MAC. Borrow the router's first Ethernet identifier.
    const port = this.node.ifaces[iface];
    const mac = port.serial ? Object.values(this.node.ifaces).find(i => i.mac && !i.loopback)?.mac : port.mac;
    if (!mac) {
      // With no Ethernet port (or on a dialer, which has no MAC either), derive a stable local identifier from the saved node name.
      let id = 0xcbf29ce484222325n;
      for (const c of this.node.name) id = BigInt.asUintN(64, (id ^ BigInt(c.codePointAt(0))) * 0x100000001b3n);
      return id & 0xfcffffffffffffffn;
    }
    const m = mac.split(":").map(x => parseInt(x, 16));
    const g = [((m[0] ^ 2) << 8) | m[1], (m[2] << 8) | 0xff, (0xfe << 8) | m[3], (m[4] << 8) | m[5]];
    return g.reduce((a, x) => (a << 16n) | BigInt(x), 0n);
  }
  ownsOn(iface, ip) { return this.holds(iface, ip) && this.usable(iface, ip); }
  /** Does the NIC on `iface` accept frames to this multicast MAC (a solicited-node group we have joined)? */
  joined(iface, mac) {
    if (mac === DHCP6_MAC && this.dhcp?.config[iface] && this.dhcp.config[iface].mode !== "client") return true;
    if (mac === RIPNG_MAC && this.node.ripng && this.node.ripng.joined(iface)) return true;
    if (this.node.ospf6 && ((mac === OSPF6_ALL_SPF_MAC && this.node.ospf6.joined(iface, OSPF6_ALL_SPF)) || (mac === OSPF6_ALL_DR_MAC && this.node.ospf6.joined(iface, OSPF6_ALL_DR)))) return true;
    if (mac === multicastMac(ALL_NODES_GROUP)) return true;
    if (mac === multicastMac(ALL_ROUTERS_GROUP) && (this.forwards || this.ipv6UnicastRouting)) return true;
    return [...this.addrs.filter(a => a.iface === iface).map(a => a.ip), this.linkLocal(iface)].some(ip => multicastMac(solicitedNode(ip)) === mac);
  }
  /** confirmed: a solicited advertisement. Anything else leaves an unchanged entry in the state it has. */
  remember(iface, ip, mac, confirmed = false) {
    const key = `${iface}|${ip}`, old = this.cache.get(key);
    if (!confirmed && old?.mac === mac) return old;
    const e = {ip, mac, iface, ...(confirmed ? {confirmed: this.node.net.time} : {})};
    this.cache.set(key, e);
    return e;
  }
  neighborState(iface, ip) { const e = this.cache.get(`${iface}|${ip}`); return e && nudState(this.node.net, e); }
  /** TCP acknowledged new data from `ip`: the next hop works. Routers check their IPv6 neighbors too, so this is for every device. */
  confirmNeighbor(ip) {
    const r = this.route(ip), e = r && this.cache.get(`${r.iface}|${r.nextHop}`);
    if (e) e.confirmed = this.node.net.time;
  }
  /** Something was sent to this entry: check it if it is old, asking that address only (neigh.js). */
  used(e, src) {
    const key = `${e.iface}|${e.ip}`;
    nudUsed(this.node.net, e, () => this.cache.get(key), () => {
      const i = this.node.ifaces[e.iface], spa = src && this.ownsOn(e.iface, src) ? src : this.linkLocal(e.iface);
      this.node.log("ns", `is ${e.ip} still at ${e.mac}? asking that address only`);
      this.node.send(e.iface, {src: i.mac, dst: e.mac, type: "ipv6",
        ip6: {src: spa, dst: e.ip, hl: 255, proto: "icmp6", icmp: {type: ICMP6.ns, code: 0, target: e.ip, slla: i.mac}}});
    }, () => { this.cache.delete(key); this.node.log("ndp-failed", `no answer from ${e.ip} at ${e.mac}: forgetting it`); });
  }
  flush() { this.cache.clear(); this.pending.clear(); }

  /** Longest-prefix match over connected prefixes and static routes. */
  route(dst, maxPrefix = 128, seen = null) {
    let best = null;
    const v = ip6ToInt(dst);
    for (const a of this.addrs) if (a.prefix <= maxPrefix && this.node.linkUp(this.node.ifaces[a.iface]) && this.usable(a.iface, a.ip) && (v & a.mask) === a.net && (!best || a.prefix > best.prefix))
      best = {prefix: a.prefix, iface: a.iface, nextHop: dst, why: `connected ${intToIp6(a.net)}/${a.prefix} on ${a.iface}`};
    for (const r of this.onLink.values()) if (r.prefix <= maxPrefix && (v & r.mask) === r.net && (!best || r.prefix > best.prefix) && this.node.linkUp(this.node.ifaces[r.iface]))
      best = {prefix: r.prefix, iface: r.iface, nextHop: dst, why: `on-link ${r.cidr} on ${r.iface}`};
    const wins = (prefix, distance) => prefix <= maxPrefix && (!best || prefix > best.prefix ||
      (prefix === best.prefix && distance < (best.distance ?? 0)));
    for (const r of this.routes) if ((v & r.mask) === r.net && wins(r.prefix, r.distance ?? 1)) {
      if (r.iface && !this.ifaceNames().includes(r.iface)) continue;   // typed before the port speaks IPv6: not usable yet
      let out = r.iface ? {iface: r.iface} : this.addrs.find(a => inSubnet6(r.via, a.net, a.mask)), hop = r.via ?? dst;
      // A router's next hop on no connected prefix is looked up in the other routes, never in the default route.
      if (!out && this.forwards && !seen?.has(r)) {
        const to = this.route(r.via, 128, new Set([...(seen || []), r]));
        if (to && to.prefix > 0) { out = to; hop = to.nextHop; }
      }
      if (out && this.node.linkUp(this.node.ifaces[out.iface])) best = {prefix: r.prefix, iface: out.iface, nextHop: hop, route: r, distance: r.distance ?? 1, why: `route ${r.cidr} via ${r.via ?? r.iface}`};
    }
    if (this.node.ripng) for (const r of this.node.ripng.fib()) if ((v & r.mask) === r.net && wins(r.len, 120))
      best = {prefix: r.len, iface: r.iface, nextHop: r.gw, distance: 120, why: `RIPng route ${r.cidr} via ${r.gw} (metric ${r.metric})`};
    if (this.node.ospf6) for (const r of this.node.ospf6.fib()) if ((v & r.mask) === r.net && wins(r.len, 110))
      best = {prefix: r.len, iface: r.iface, nextHop: r.gw, distance: 110, why: `OSPFv3 route ${r.cidr} via ${r.gw} (cost ${r.metric})`};
    return best;
  }

  frameOut(iface, mac, p) { const i = this.node.ifaces[iface]; this.node.send(iface, {src: i.mac, dst: mac, type: "ipv6", ip6: p}); }

  /** Originate a packet from this node. Returns false when there is no route. */
  sendIp(p) {
    const r = this.route(p.dst);
    if (!r) { this.node.log("no-route", `no route to ${p.dst}`); return false; }
    if (!p.src) {
      const src = this.sourceAddress(r.iface, p.dst);
      if (!src) return false;
      p = {...p, src};
    }
    this.out(r, p, false);
    return true;
  }
  sourceAddress(iface, dst) {
    const addresses = this.addrs.filter(a => a.iface === iface && this.usable(iface, a.ip));
    return (addresses.find(a => inSubnet6(dst, a.net, a.mask)) || addresses[0])?.ip;
  }
  out(r, p, forwarded) {
    if (this.node.ifaces[r.iface].serial) return this.frameOut(r.iface, null, p);
    const e = this.cache.get(`${r.iface}|${r.nextHop}`);
    if (e) { this.frameOut(r.iface, e.mac, p); this.used(e, p.src); return; }
    let q = this.pending.get(`${r.iface}|${r.nextHop}`);
    if (q) { q.packets.push(p); return; }
    q = {iface: r.iface, packets: [p], tries: 0, forwarded, probe: this.routeProbeDue(r, p) ? r.nextHop : null};
    this.pending.set(`${r.iface}|${r.nextHop}`, q);
    this.solicit(r.nextHop, q);
  }
  /** Router reachability probing (Linux rt6_probe, hosts only: a node that forwards does not do it). Using a route through a gateway whose
   *  neighbor entry is not valid sends one multicast solicitation from the link-local address to the gateway, once the route is older than
   *  PROBE_INTERVAL (a route that was never probed counts from the moment it was added) and then at most once per interval. An entry learned
   *  from a received solicitation or advertisement is valid, so it needs no probe. Sent right after the packet that triggered it
   *  (the kernel does it from a work queue, so on the wire it follows the first packet). */
  routeProbeDue(r, p) {
    const rt = r.route, now = this.node.net.time;
    if (this.forwards || !rt || r.nextHop === p.dst || this.cache.has(`${r.iface}|${r.nextHop}`)) return false;
    if (now - (rt.probedAt ?? rt.born ?? 0) < PROBE_INTERVAL) return false;
    rt.probedAt = now;
    return true;
  }
  sendProbe(iface, target) {
    // Linux sends it from a work queue, after the whole synchronous veth exchange the triggering packet starts (request, answer and all):
    // so it follows the answer on the wire, not just the request. Deferred past any round trip here.
    this.node.net._after(0.05, () => this.sendProbeNow(iface, target));
  }
  sendProbeNow(iface, target) {
    const i = this.node.ifaces[iface], group = solicitedNode(target);
    this.node.log("ns", `probing gateway ${target}`);
    this.node.send(iface, {src: i.mac, dst: multicastMac(group), type: "ipv6",
      ip6: {src: this.linkLocal(iface), dst: group, hl: 255, proto: "icmp6", icmp: {type: ICMP6.ns, code: 0, target, slla: i.mac}}});
  }
  solicit(target, q) {
    if (this.pending.get(`${q.iface}|${target}`) !== q) return;
    if (q.tries >= 3) {
      this.pending.delete(`${q.iface}|${target}`);
      this.node.log("ndp-failed", `no neighbor advertisement from ${target} after 3 tries: dropping ${q.packets.length} packet(s)`);
      for (const p of q.packets) if (q.forwarded) this.icmpError(p, ICMP6.unreach, 3);
      if (q.probe) this.sendProbe(q.iface, q.probe);
      return;
    }
    q.tries++;
    const i = this.node.ifaces[q.iface], first = q.packets[0];
    // Like Linux (ndisc_solicit): the packet's own source when it is a local address on this interface, else the link-local address.
    // So a router resolving a host for a forwarded packet does not teach the host its global address, and the host must solicit it back.
    const spa = first.src && this.ownsOn(q.iface, first.src) ? first.src : this.linkLocal(q.iface);
    const group = solicitedNode(target);
    this.node.log("ns", `who has ${target}? (try ${q.tries})`);
    this.node.send(q.iface, {src: i.mac, dst: multicastMac(group), type: "ipv6",
      ip6: {src: spa, dst: group, hl: 255, proto: "icmp6", icmp: {type: ICMP6.ns, code: 0, target, slla: i.mac}}});
    this.node.net._after(1.0, () => this.solicit(target, q));
  }
  learn(ip, mac, iface, confirmed = false) {
    const e = this.remember(iface, ip, mac, confirmed);
    const q = this.pending.get(`${iface}|${ip}`);
    if (q) { this.pending.delete(`${iface}|${ip}`); for (const p of q.packets) this.frameOut(iface, mac, p); this.used(e, q.packets[0]?.src); if (q.probe) this.sendProbe(iface, q.probe); }
  }

  aclAllows(dir, iface, packet) {
    const result = this.acl?.check(dir, iface, packet);
    if (!result || result.permit) return true;
    this.node.log("acl-drop", `${packet.src} → ${packet.dst} dropped by ${result.list} on ${iface} (${dir})`);
    return false;
  }

  /** A frame of type "ipv6" arrived on `iface`. */
  receive(iface, p, sourceMac) {
    if (p.proto === "icmp6" && p.icmp.type === ICMP6.rs) return this.onRs(iface, p);
    if (p.proto === "icmp6" && p.icmp.type === ICMP6.ra) return this.onRa(iface, p);
    if (p.proto === "icmp6" && p.icmp.type === ICMP6.ns) return this.onNs(iface, p);
    if (p.proto === "icmp6" && p.icmp.type === ICMP6.na) return this.onNa(iface, p);
    if (!this.aclAllows("in", iface, p)) return;
    if (this.node.qos && !this.node.qos.ingress(iface, p, true)) return;
    if (this.dhcp && p.proto === "udp" && [DHCP6_SERVER, DHCP6_CLIENT].includes(p.udp.dport) &&
        (p.dst === DHCP6_GROUP || this.ownsOn(iface, p.dst) || this.owns(p.dst))) return this.dhcp.receive(iface, p, sourceMac);
    if (this.owns(p.dst) || this.ownsOn(iface, p.dst)) return this.deliver(iface, p);
    if (p.dst === RIPNG_GROUP) { if (this.node.ripng && this.node.ripng.joined(iface)) this.deliver(iface, p); return; }   // link-local multicast: never routed
    if (p.dst === OSPF6_ALL_SPF || p.dst === OSPF6_ALL_DR) { if (this.node.ospf6 && this.node.ospf6.joined(iface, p.dst)) this.deliver(iface, p); return; }
    if (p.dst.startsWith("ff")) return;   // multicast we did not ask for
    if (!this.forwards) { this.node.log("drop", `${p.src} → ${p.dst}: not for me and I don't route`); return; }
    if (p.hl <= 1) { this.node.log("ttl-expired", `${p.src} → ${p.dst}: hop limit ran out here`); return this.icmpError(p, ICMP6.timeExceeded, 0); }
    const r = this.route(p.dst);
    if (!r) { this.node.log("no-route", `no route to ${p.dst}`); return this.icmpError(p, ICMP6.unreach, 0); }
    if (!this.aclAllows("out", r.iface, p)) return;
    this.node.log("route", `${p.src} → ${p.dst}: ${r.why} (hop limit ${p.hl} → ${p.hl - 1})`);
    this.out(r, {...p, hl: p.hl - 1}, true);
  }
  /** A host asks for advertisements: from its link-local address (it has no other yet) to all routers, with its MAC as the source link-layer option. */
  sendRs(iface) {
    const i = this.node.ifaces[iface];
    this.node.log("rs", `asking for router advertisements on ${iface}`);
    this.node.send(iface, {src: i.mac, dst: multicastMac(ALL_ROUTERS_GROUP), type: "ipv6",
      ip6: {src: this.linkLocal(iface), dst: ALL_ROUTERS_GROUP, hl: 255, proto: "icmp6", icmp: {type: ICMP6.rs, code: 0, slla: i.mac}}});
  }
  // A frame already on the cable must survive the next command in a pasted configuration.
  // Keep its delivery separate from the protocol timers retired on device replacement.
  announce(iface, settings) {
    const source = this.linkLocal(iface);
    const send = () => this.node.net._forDevice(undefined, () => this.sendRa(iface, null, null, settings));
    if (this.usable(iface, source)) return send();
    // Never withdraw a tentative address. A later edit can replace this IPv6 instance.
    if (settings?.routerLifetime === 0 || this.dadState.get(`${iface}|${source}`) !== "tentative") return;
    this.waitingRa.add(iface + "|" + source);
  }
  /** A router advertisement for the interface's prefix: to `dst` (the asker's link-local address and MAC) or to all nodes. */
  sendRa(iface, dst = null, dstMac = null, r = this.ra[iface]) {
    const i = this.node.ifaces[iface];
    if (!r || !i || !this.node.linkUp(i)) return;
    const info = prefix => ({cidr: parseCidr6(prefix).cidr, onLink: true, autonomous: autonomousPrefix(r, prefix), validLifetime: r.validLifetime, preferredLifetime: r.preferredLifetime});
    const pf = r.prefix && info(r.prefix), more = r.extraPrefix && info(r.extraPrefix);
    this.node.log("ra", `advertising ${[pf, more].filter(Boolean).map(x => x.cidr).join(" and ") || "itself as a router, with no prefix,"} on ${iface}` + (dst ? ` to ${dst}` : ""));
    this.node.send(iface, {src: i.mac, dst: dstMac || multicastMac(ALL_NODES_GROUP), type: "ipv6",
      ip6: {src: this.linkLocal(iface), dst: dst || ALL_NODES_GROUP, hl: 255, proto: "icmp6", icmp: {type: ICMP6.ra, code: 0, curHopLimit: 64, routerLifetime: r.routerLifetime, slla: i.mac,
        ...(r.managed ? {managed: true} : {}), ...(r.other ? {other: true} : {}),
        ...(pf ? {prefix: pf} : {}), ...(more ? {extraPrefix: more} : {})}}});
  }
  scheduleRa(iface) {
    const settings = this.ra[iface];
    this.node.net._after(settings.interval, () => {
      if (this.node.v6 !== this || this.ra[iface] !== settings) return;
      this.sendRa(iface);
      this.scheduleRa(iface);
    }, true);
  }
  onRs(iface, p) {
    if (!this.ra[iface] || (!this.forwards && !this.ipv6UnicastRouting)) return;
    // radvd answers a solicitation from a real address with a unicast advertisement; the engine does the same.
    if (p.src === "::" || !p.icmp.slla) return this.sendRa(iface);
    if (this.dhcp?.config[iface]) this.remember(iface, p.src, p.icmp.slla);
    this.sendRa(iface, p.src, p.icmp.slla);
  }
  /** Lifetimes of what an advertisement gave. A newer advertisement moves the end; the earlier timer then finds nothing to do. */
  expireAddress(own, until) {
    own.validUntil = until;
    this.node.net._after(until - this.node.net.time, () => { if (this.node.v6 === this && own.validUntil === until && this.addrs.includes(own)) { this.addrs = this.addrs.filter(x => x !== own); this.node.log("slaac", `${own.ip}/64 on ${own.iface}: valid lifetime over, address removed`); } }, true);
  }
  expireRoute(route, until) {
    route.until = until;
    this.node.net._after(until - this.node.net.time, () => { if (this.node.v6 === this && this.routes.includes(route)) { this.routes = this.routes.filter(r => r !== route); this.node.log("slaac", `default router ${route.via} on ${route.iface}: router lifetime over, route removed`); } }, true);
  }
  expireOnLink(key, r, until) {
    r.until = until;
    this.node.net._after(until - this.node.net.time, () => { if (this.onLink.get(key) === r) this.onLink.delete(key); }, true);
  }
  forgetLearned(iface) {
    this.addrs = this.addrs.filter(a => !(a.slaac || a.dhcp6) || a.iface !== iface);
    this.dhcp?.forget(iface);
    this.routes = this.routes.filter(r => !r.learned || r.iface !== iface);
    for (const [key, r] of this.onLink) if (r.iface === iface) this.onLink.delete(key);
  }
  /** A switch's IPv6 side is built again when one VLAN interface changes: the interfaces that still autoconfigure keep what they learned. */
  carryLearned(previous) {
    const kept = x => this.slaac.includes(x.iface) && previous.slaac.includes(x.iface), now = this.node.net.time;
    for (const a of previous.addrs) if (a.slaac && kept(a) && !this.addrs.some(x => x.iface === a.iface && x.ip === a.ip)) {
      const own = {...a};
      this.addrs.push(own);
      if (own.validUntil !== undefined) this.expireAddress(own, Math.max(now, own.validUntil));
    }
    for (const r of previous.routes) if (r.learned && kept(r)) {
      const route = {...r};
      this.routes.push(route);
      this.expireRoute(route, Math.max(now, route.until));
    }
    for (const [key, r] of previous.onLink) if (kept(r)) {
      const own = {...r};
      this.onLink.set(key, own);
      this.expireOnLink(key, own, Math.max(now, own.until));
    }
  }
  /** A router advertisement on an autoconfigured interface: remember the router (its link-layer address, from the source option), build an
   *  address from the advertised /64 prefix and our interface identifier, and use the router as the default gateway.
   *  Lifetimes expire: an address built from a prefix is dropped when its valid lifetime runs out without a newer advertisement, and a default
   *  router when its router lifetime does (Linux does both; a lifetime of 0 in an advertisement removes the router at once). The preferred
   *  lifetime is carried but not modelled (no deprecated state). */
  onRa(iface, p) {
    const c = p.icmp;
    if (!this.listeners().includes(iface) || (this.forwards && !(this.node.bridge && this.slaac.includes(iface))) || p.hl !== 255 || !p.src.startsWith("fe80:")) return;
    if (c.slla) this.remember(iface, p.src, c.slla);
    for (const pf of [c.prefix, c.extraPrefix]) {
      const autonomous = pf?.autonomous && parseCidr6(pf.cidr).prefix === 64 && this.slaac.includes(iface);
      if (pf?.onLink && !autonomous) {
        const r = {...parseCidr6(pf.cidr), iface}, key = `${iface}|${r.cidr}`;
        if (pf.validLifetime === 0) this.onLink.delete(key);
        else {
          this.onLink.set(key, r);
          this.expireOnLink(key, r, this.node.net.time + pf.validLifetime);
        }
      }
      if (autonomous && pf.onLink) {
        const net = parseCidr6(pf.cidr), a = {iface, ...parseCidr6(`${intToIp6(net.net | this.eui64(iface))}/64`), slaac: true};
        let own = this.addrs.find(x => x.iface === iface && x.ip === a.ip);
        if (!own) { own = a; this.addrs.push(a); this.node.log("slaac", `built ${a.ip}/64 on ${iface} from ${pf.cidr}`); this.startDad(iface, a.ip); }
        if (own.slaac && Number.isFinite(pf.validLifetime)) this.expireAddress(own, this.node.net.time + pf.validLifetime);
      }
    }
    this.routes = this.routes.filter(r => !(r.learned && r.iface === iface && r.via === p.src));
    if (c.routerLifetime > 0) {
      const route = {...parseCidr6("::/0"), via: p.src, iface, learned: true, born: this.node.net.time};
      this.routes.push(route); this.node.log("slaac", `default route via ${p.src} on ${iface}`);
      this.expireRoute(route, this.node.net.time + c.routerLifetime);
    }
    this.dhcp?.onAdvertisement(iface, c);
  }
  /** What autoconfiguration built, for reports and the Linux comparison. */
  learned() {
    return {addresses: this.addrs.filter(a => a.slaac).map(a => ({iface: a.iface, address: a.ip, prefixLength: a.prefix})),
            routes: this.routes.filter(r => r.learned).map(r => ({iface: r.iface, destination: "::/0", via: r.via}))};
  }
  onNs(iface, p) {
    const c = p.icmp;
    if (!this.holds(iface, c.target)) return;
    const i = this.node.ifaces[iface], state = this.dadState.get(`${iface}|${c.target}`);
    if (p.src === "::") {   // another node probing an address (duplicate address detection)
      if (state === "tentative") return this.dadFail(iface, c.target);   // we are probing the same one: both lose
      if (state) return;
      this.node.log("na", `${c.target} is being probed by another node: defending it`);
      return this.node.send(iface, {src: i.mac, dst: multicastMac(ALL_NODES_GROUP), type: "ipv6",
        ip6: {src: c.target, dst: ALL_NODES_GROUP, hl: 255, proto: "icmp6", icmp: {type: ICMP6.na, code: 0, target: c.target, tlla: i.mac, flags: {R: this.forwards, S: false, O: true}}}});
    }
    if (state) return;   // a tentative or failed address answers nothing
    if (c.slla && p.src !== "::") this.remember(iface, p.src, c.slla);   // the asker is learned from the solicitation
    this.node.log("na", `${p.src} asked who has ${c.target}: answering with ${i.mac}`);
    this.node.send(iface, {src: i.mac, dst: c.slla, type: "ipv6",
      ip6: {src: c.target, dst: p.src, hl: 255, proto: "icmp6", icmp: {type: ICMP6.na, code: 0, target: c.target, ...(p.dst.startsWith("ff") ? {tlla: i.mac} : {}), flags: {R: this.forwards, S: true, O: true}}}});
  }
  onNa(iface, p) {
    const c = p.icmp;
    if (this.dadState.get(`${iface}|${c.target}`) === "tentative") return this.dadFail(iface, c.target);   // someone answers for the address we are probing
    if (!this.ownsOn(iface, p.dst)) return;
    const mac = c.tlla || this.cache.get(`${iface}|${c.target}`)?.mac;   // the answer to a solicitation sent to the address alone carries no address option
    if (mac && (this.pending.has(`${iface}|${c.target}`) || this.cache.has(`${iface}|${c.target}`))) this.learn(c.target, mac, iface, !!c.flags?.S);
  }
  deliver(iface, p) {
    this.node.net._local(this.node, p);
    if (p.proto === "tcp") return tcpInput(this.node, p);
    if (p.proto === "ospf6") { if (this.node.ospf6) this.node.ospf6.receive(iface, p); return; }
    if (p.proto === "udp") { if (p.udp.dport === RIPNG_PORT && this.node.ripng) this.node.ripng.receive(iface, p); return; }
    if (p.proto === "icmp6" && p.icmp.type === ICMP6.echoRequest) {
      this.node.log("echo-reply", `answering ping from ${p.src}`);
      const reply = {src: p.dst, dst: p.src, hl: 64, proto: "icmp6", icmp: {type: ICMP6.echoReply, code: 0, id: p.icmp.id, seq: p.icmp.seq, ...(p.icmp.size !== undefined ? {size: p.icmp.size} : {})}};
      // a link-local asker is answered on the link it asked from: no route leads there
      if (isLinkLocal6(p.src)) this.out({iface, nextHop: p.src}, reply, false);
      else this.sendIp(reply);
    }
  }
  icmpError(orig, type, code) {
    if (orig.proto === "icmp6" && orig.icmp.type < 128) return;   // never an error about an error
    const back = this.route(orig.src); if (!back) return;
    const src = this.sourceAddress(back.iface, orig.src); if (!src) return;
    this.sendIp({src, dst: orig.src, hl: 64, proto: "icmp6",
      icmp: {type, code, orig: {src: orig.src, dst: orig.dst, proto: orig.proto, id: orig.icmp?.id, seq: orig.icmp?.seq}}});
  }
}
