// DHCP (RFC 2131), the four-message exchange: DISCOVER → OFFER → REQUEST → ACK, modeled on the frames a
// dnsmasq server and a busybox udhcpc client put on the wire (validated in validate/dhcp/):
//   - the client has no address yet: it sends from 0.0.0.0:68 to 255.255.255.255:67, Ethernet broadcast;
//   - the client doesn't set the broadcast flag, so the server answers OFFER and ACK by unicast to the
//     client's MAC (dnsmasq writes the ARP entry itself: no ARP request on the wire);
//   - no answer: the client sends up to `tries` DISCOVERs, `interval` seconds apart, then gives up;
//   - broadcasts nobody listens to are dropped silently (no ICMP for broadcast, like Linux);
//   - an address is checked twice before it is used, as real equipment does: the server asks for it before it offers it
//     (`dnsmasq`'s ping check, `ip dhcp ping packets`), and the client asks by ARP after the ACK (`udhcpc -a`), declining
//     an address somebody answers for.
// Leases outlive cache flushes: they are server state, not caches.
//
// Beyond that validated first exchange the engine also models, as a TEACHING MODEL that validate/dhcp does not compare with
// Linux frame for frame: lease time and expiry on the server, renewal at T1 (unicast REQUEST), rebinding at T2 (broadcast
// REQUEST) and expiry on the client, RELEASE, NAK, one pool per directly attached subnet (chosen by the interface the request
// arrived on, or by giaddr when relayed), several relay targets per interface, and a client that starts by itself when its
// interface has carrier (the "dhcp" mode of an interface). The timers follow RFC 2131 (T1 = 1/2, T2 = 7/8 of the lease).

import {BROADCAST_MAC, ipToInt, intToIp, parseCidr, inSubnet, addressList} from "./addr.js";

const BCAST_IP = "255.255.255.255";
const OFFER_HOLD = 10;            // seconds a server keeps an offered address for the client that was offered it
const INFINITE = 0xffffffff;      // a lease time that never expires
const PING_PACKETS = 2, PING_WAIT = 0.5;   // the server's check before it offers a new address (`ip dhcp ping packets`; 0 turns it off)
const ARP_CHECK_WAIT = 0.5;       // the client's check of the address it was given
const DECLINE_WAIT = 10;          // seconds a client waits after DHCPDECLINE before it starts over (RFC 2131 3.1)
const PING_ID = 0x4448;
const maskLen = m => ipToInt(m).toString(2).replace(/0/g, "").length;

/**
 * A router (the Cisco-style DHCP server and relay) drops a client message that already carries option 82 but has giaddr 0.0.0.0, the shape a
 * snooping switch's insertion gives: the message did not come through a relay it trusts. `services.dhcpRelayTrustAll` (CLI `ip dhcp relay
 * information trust-all`, or `services.dhcpRelayTrusted` / `ip dhcp relay information trusted` on the receiving interface) accepts it. Teaching model: follows documented behaviour, not compared with real equipment. A plain server (a Linux
 * dnsmasq-style host) accepts such messages and echoes the option, so this applies to routers only.
 */
export const distrustsOption82 = (node, payload, ifname) => node.kind === "router" && !!payload.relayInfo && !payload.giaddr && !node.services?.dhcpRelayTrustAll
  && !(ifname && node.services?.dhcpRelayTrusted?.includes(ifname));

/** The interface, and its address, whose subnet holds the whole range, or undefined. */
function homeOf(node, range) {
  for (const iface of Object.values(node.ifaces)) {
    const address = addressList(iface).find(a => inSubnet(range[0], a.net, a.mask) && inSubnet(range[1], a.net, a.mask));
    if (address) return {iface, address};
  }
}

/**
 * The DHCP server service on a node: services.dhcp = {range: [first, last], lease?: s, router?, dns?, name?, mask?} for the
 * first pool, plus optional `pools: [{range, mask?, router?, dns?, lease?, name?}]`. A pool serves the subnet its range is in:
 * a request that arrives on an interface of that subnet, or a relayed one (giaddr) from it. A router can therefore serve several
 * directly attached networks with one pool each. Per-pool `lease` wins over the first pool's, which wins over 3600 s.
 * Replies are (offer | ack | nak); the binding table is node.dhcpBindings (see dhcpBindings()).
 */
export function dhcpServer(node, cfg, excluded = []) {
  const ranges = excluded.map(([lo, hi]) => [ipToInt(lo), ipToInt(hi)]);
  const home = r => homeOf(node, r);
  // a pool with its own mask may be for a network reached through a relay
  if (!home(cfg.range) && cfg.mask === undefined) throw new Error(`${node.name}: DHCP range ${cfg.range.join("-")} is on none of its subnets`);
  const pools = [cfg, ...(cfg.pools || [])].map((q, i) => ({...q, name: q.name ?? `POOL${i + 1}`, lease: q.lease ?? (i ? cfg.lease : undefined) ?? 3600,
    mask: q.mask !== undefined ? ipToInt(q.mask) : (home(q.range)?.address.mask ?? ipToInt("255.255.255.0"))}));
  const leases = node.dhcpLeases || (node.dhcpLeases = new Map());         // chaddr -> ip (active leases)
  const bindings = node.dhcpBindings || (node.dhcpBindings = new Map());   // chaddr -> {mac, ip, pool, lease, bound, expires}
  const offers = node.dhcpOffers || (node.dhcpOffers = new Map());         // chaddr -> {ip, until}: an address held for a client between OFFER and REQUEST
  const now = () => node.net.time;
  const conflicts = node.dhcpConflicts ||= new Map();   // ip -> {ip, method, time, mac}: not handed out until cleared
  const record = (ip, method, mac = null) => {
    conflicts.set(ip, {ip, method, time: now(), mac});
    node.log("dhcp", `Address conflict at ${ip} (${method})`);
    node.net.logbus?.emit(node.name, {facility: "DHCPD", severity: 4, mnemonic: "PING_CONFLICT", text: `Address ${ip} is already in use: it is not handed out (show ip dhcp conflict)`});
  };
  // a client may keep an address it is itself the one found using
  const occupied = (ip, mac) => conflicts.has(ip) && conflicts.get(ip).mac !== mac;
  const probing = new Map();                                    // chaddr -> the newest DISCOVER, while its address is being checked
  /** Is the address already in use? Ask for it before offering it, as a real server does: ARP on the server's own network, ping
   *  behind a relay. An answer from the client itself does not count. */
  const probe = (ip, mac, relayed, iface, done) => {
    const probes = node.dhcpProbes ||= new Map(), packets = node.services?.dhcpPing ?? PING_PACKETS;
    let sent = 0, over = false;
    const finish = (used, by) => { over = true; probes.delete(ip); done(used, by); };
    probes.set(ip, by => { if (!over && by !== mac) finish(true, by ?? null); });
    const tick = () => {
      if (over) return;
      if (sent++ >= packets) return finish(false);
      if (relayed || iface.serial || iface.tunnel) node.sendIp({dst: ip, ttl: 255, proto: "icmp", icmp: {type: 8, code: 0, id: PING_ID, seq: sent}});
      else node.send(iface.name, {src: iface.mac, dst: BROADCAST_MAC, type: "arp", arp: {op: "request", sha: iface.mac, spa: iface.ip, tha: "00:00:00:00:00:00", tpa: ip}});
      node.net._after(PING_WAIT, tick);
    };
    tick();
  };
  const taken = (ip, mac) => [...leases].some(([m, a]) => a === ip && m !== mac) || [...offers].some(([m, o]) => m !== mac && o.ip === ip && o.until > now());
  const usable = (q, number) => number >= ipToInt(q.range[0]) && number <= ipToInt(q.range[1]) && !ranges.some(([lo, hi]) => number >= lo && number <= hi);
  const pick = (mac, q) => {
    const start = ipToInt(q.range[0]), end = ipToInt(q.range[1]);
    const previous = leases.get(mac), held = offers.get(mac);
    for (const keep of [previous, held && held.until > now() ? held.ip : undefined])
      if (keep !== undefined && usable(q, ipToInt(keep)) && !taken(keep, mac) && !occupied(keep, mac)) return keep;
    for (let a = start; a <= end; a++) {
      const excludedEnd = ranges.reduce((last, [lo, hi]) => a >= lo && a <= hi ? Math.max(last, hi) : last, a - 1);
      if (excludedEnd >= a) a = excludedEnd;
      else if (!taken(intToIp(a), mac) && !node.owns(intToIp(a)) && !occupied(intToIp(a), mac)) return intToIp(a);
    }
    return null;
  };
  const poolFor = (req, iface) => req.giaddr
    ? pools.find(q => inSubnet(q.range[0], (ipToInt(req.giaddr) & q.mask) >>> 0, q.mask))
    : pools.find(q => iface && iface.ip && inSubnet(q.range[0], iface.net, iface.mask) && inSubnet(q.range[1], iface.net, iface.mask));
  const grant = (mac, ip, q) => {
    const t = now(), b = {mac, ip, pool: q.name, lease: q.lease, bound: t, expires: q.lease >= INFINITE ? Infinity : t + q.lease};
    leases.set(mac, ip); bindings.set(mac, b); offers.delete(mac);
    if (b.expires !== Infinity) node.net._after(q.lease, () => {
      if (bindings.get(mac) !== b) return;
      bindings.delete(mac); leases.delete(mac); node.log("dhcp", `lease of ${ip} to ${mac} expired: the address is free again`);
    }, true);
  };
  const count = kind => {
    const stats = node.dhcpStats ||= {};
    stats[kind] = (stats[kind] || 0) + 1;
  };
  const reply = (kind, req, yiaddr, q, srv, iface) => {
    if (node.dhcpDisabled) return;
    count(kind);
    const nak = kind === "nak";
    const payload = {dhcp: kind, xid: req.xid, chaddr: req.chaddr, yiaddr, server: srv, giaddr: req.giaddr ?? null,
      mask: nak ? null : intToIp(q.mask), router: nak ? null : q.router ?? null, dns: nak ? null : q.dns ?? null, lease: nak ? null : q.lease,
      ...(!nak && q.domain ? {domain: q.domain} : {}), ...(!nak && q.option150 ? {option150: q.option150} : {}),   // the TFTP server address (RFC 5859), which IP phones use to find their call manager
      ...(req.relayInfo ? {relayInfo: req.relayInfo} : {})};   // a server echoes the relay agent information option back (RFC 3046)
    node.log("dhcp", `${kind.toUpperCase()} ${nak ? "to" : yiaddr + " to"} ${req.chaddr}${q.name ? ` (pool ${q.name})` : ""}${req.giaddr ? ` via relay ${req.giaddr}` : ""}`);
    if (req.giaddr) return node.sendIp({dst: req.giaddr, ttl: 64, proto: "udp", udp: {sport: 67, dport: 67, payload}});
    node.send(iface.name, {src: iface.mac, dst: req.chaddr, type: "ipv4", ip: {src: srv, dst: nak ? BCAST_IP : yiaddr, ttl: 64, proto: "udp",
      udp: {sport: 67, dport: 68, payload}}});
  };
  return (payload, p, ifname) => {
    if (!payload || !payload.dhcp) return undefined;
    if (["offer", "ack", "nak"].includes(payload.dhcp)) return undefined;   // server-to-client messages are not for a server
    if (["discover","request","release","decline","inform"].includes(payload.dhcp)) count(payload.dhcp);
    if (distrustsOption82(node, payload, ifname)) { node.log("dhcp", `${payload.dhcp.toUpperCase()} from ${payload.chaddr} on ${ifname}: option 82 with giaddr 0.0.0.0, dropped (ip dhcp relay information trust-all, or ip dhcp relay information trusted on this interface, accepts it)`); return undefined; }
    const iface = ifname ? node.ifaces[ifname] : home(cfg.range)?.iface;
    const q = poolFor(payload, iface);
    if (!q) { node.log("dhcp", `${payload.dhcp.toUpperCase()} ${payload.giaddr ? "via " + payload.giaddr : "on " + ifname}: no pool for that subnet`); return undefined; }
    const srv = payload.giaddr && p && node.owns(p.dst) ? p.dst : iface.ip;
    if (payload.dhcp === "discover") {
      const mac = payload.chaddr;
      if (probing.has(mac)) { probing.set(mac, payload); return undefined; }   // its address is still being checked
      const offer = () => {
        const ip = pick(mac, q);
        if (!ip) { node.log("dhcp", `DISCOVER from ${mac}: no address available`); return; }
        const held = offers.get(mac), known = leases.get(mac) === ip || (held?.ip === ip && held.until > now());
        offers.set(mac, {ip, until: now() + OFFER_HOLD});
        if (known || (node.services?.dhcpPing ?? PING_PACKETS) === 0) return reply("offer", payload, ip, q, srv, iface);
        probing.set(mac, payload);
        probe(ip, mac, payload.giaddr, iface, (used, by) => {
          payload = probing.get(mac); probing.delete(mac);
          if (used) { record(ip, "Address in use", by); offers.delete(mac); return offer(); }
          offers.set(mac, {ip, until: now() + OFFER_HOLD});
          reply("offer", payload, ip, q, srv, iface);
        });
      };
      offer();
    } else if (payload.dhcp === "request") {
      if (payload.server && !node.owns(payload.server)) { offers.delete(payload.chaddr); return undefined; }   // the client took another server's offer
      const wanted = payload.requested ?? payload.ciaddr, ip = pick(payload.chaddr, q);
      if (ip !== wanted) {
        node.log("dhcp", `REQUEST for ${wanted} from ${payload.chaddr}: not available`);
        if (wanted && usable(q, ipToInt(wanted))) reply("nak", payload, "0.0.0.0", q, srv, iface);   // ours to refuse: the client starts over
        return undefined;
      }
      grant(payload.chaddr, ip, q); reply("ack", payload, ip, q, srv, iface);
    } else if (payload.dhcp === "decline") {
      const ip = payload.requested, mac = payload.chaddr;
      if (ip && (!payload.server || node.owns(payload.server)) && (leases.get(mac) === ip || offers.get(mac)?.ip === ip)) {
        record(ip,"DHCPDECLINE");
        dhcpClearBindings(node,ip);
        offers.delete(mac);
      }
    } else if (payload.dhcp === "release") {
      if (leases.get(payload.chaddr) === payload.ciaddr) {
        leases.delete(payload.chaddr); bindings.delete(payload.chaddr); offers.delete(payload.chaddr);
        node.log("dhcp", `RELEASE of ${payload.ciaddr} from ${payload.chaddr}: the address is free again`);
      }
    }
    return undefined;
  };
}

/** The server's active bindings: [{mac, ip, pool, lease, bound, expires, remaining}] (simulated seconds; expires and remaining are null for an infinite lease). */
export function dhcpBindings(node) {
  const t = node.net.time;
  return [...(node.dhcpBindings || new Map()).values()].filter(b => b.expires > t).map(b =>
    ({mac: b.mac, ip: b.ip, pool: b.pool, lease: b.lease, bound: b.bound, expires: b.expires === Infinity ? null : b.expires, remaining: b.expires === Infinity ? null : +(b.expires - t).toFixed(3)}));
}

/** What is left of a pool's [first, last] range without the `taken` [first, last] ranges (exclusions, the server's own addresses), in order. */
export function dhcpFreeRanges([first, last], taken = []) {
  const out = [], end = ipToInt(last);
  let next = ipToInt(first);
  for (const [lo, hi] of taken.map(([a, b]) => [ipToInt(a), ipToInt(b)]).sort((a, b) => a[0] - b[0])) {
    if (hi < next || lo > end) continue;
    if (lo > next) out.push([intToIp(next), intToIp(lo - 1)]);
    next = hi + 1;
  }
  if (next <= end) out.push([intToIp(next), last]);
  return out;
}

/** The server's pools: [{name, interface, network, range, mask, router, dns, lease, size, leased}] (`interface` is null for a pool only reachable through a relay). */
export function dhcpPoolInfo(node) {
  const cfg = node.services && node.services.dhcp; if (!cfg) return [];
  const active = dhcpBindings(node), ex = (node.services.dhcpExcluded || []).map(([a, b]) => [ipToInt(a), ipToInt(b)]);
  return [cfg, ...(cfg.pools || [])].map((q, i) => {
    const name = q.name ?? `POOL${i + 1}`, lo = ipToInt(q.range[0]), hi = ipToInt(q.range[1]);
    const home = homeOf(node, q.range);
    const mask = q.mask ?? (home ? intToIp(home.address.mask) : "255.255.255.0"), prefix = maskLen(mask);
    let size = 0; for (let a = lo; a <= hi; a++) if (!ex.some(([x, y]) => a >= x && a <= y)) size++;
    return {name, interface: home ? home.iface.name : null, network: `${intToIp((lo & ipToInt(mask)) >>> 0)}/${prefix}`, range: [...q.range], mask, router: q.router ?? null, dns: q.dns ?? null,
      lease: q.lease ?? (i ? cfg.lease : undefined) ?? 3600, size, leased: active.filter(b => b.pool === name).length};
  });
}

/** Forget every binding (`clear ip dhcp binding *`), or only the one for an address. Returns how many went. */
export function dhcpClearBindings(node, ip = null) {
  let n = 0;
  for (const [mac, b] of [...(node.dhcpBindings || new Map())]) if (!ip || b.ip === ip) { node.dhcpBindings.delete(mac); node.dhcpLeases?.delete(mac); node.dhcpOffers?.delete(mac); n++; }
  return n;
}

/** Forget recorded address conflicts (`clear ip dhcp conflict *`), or only the one for an address. Returns how many went. */
export function dhcpClearConflicts(node, ip = null) {
  let n = 0;
  for (const key of [...(node.dhcpConflicts?.keys() || [])]) if (!ip || key === ip) { node.dhcpConflicts.delete(key); n++; }
  return n;
}

/**
 * A DHCP relay on a router, modeled on dnsmasq's relay mode (`--dhcp-relay=CLIENT_SIDE_ADDR,SERVER`; Debian and
 * Ubuntu busybox builds leave out `dhcprelay`): services.dhcpRelay = {server: "a.b.c.d", clients?: ["lan", ...]}
 * (default: every interface but the one toward the server), or {helpers: {"lan": ["a.b.c.d", "e.f.g.h"], ...}}: each listed
 * interface relays to its own list of servers. A relay applies only to the interfaces it is configured on, so a router can
 * serve one LAN itself and relay another.
 *   - requests from clients go to the server by unicast, 67 → 67, from the client-side address, which is also giaddr;
 *     so the router's ARP request on the server side says "tell <client-side address>", and the server, which can't
 *     learn its gateway from that, ARPs for it before answering;
 *   - answers come back to giaddr:67 and go to the client by unicast: its MAC, the offered address, from 67 to 68.
 */
export function dhcpRelay(node, cfg) {
  const pending = new Map();                                // xid -> client interface
  const towardServer = () => cfg.server && node.route(cfg.server)?.iface;
  const targets = ifname => cfg.helpers ? (cfg.helpers[ifname] || [])
    : cfg.server && !(ifname === towardServer() || (cfg.clients && !cfg.clients.includes(ifname))) ? [cfg.server] : [];
  const relay = (payload, p, ifname) => {
    if (!payload || !payload.dhcp) return undefined;
    if (["discover", "request", "decline"].includes(payload.dhcp)) {
      const to = targets(ifname);
      if (!to.length) return undefined;
      if (distrustsOption82(node, payload, ifname)) { node.log("dhcp-relay", `${payload.dhcp.toUpperCase()} from ${payload.chaddr} on ${ifname}: option 82 with giaddr 0.0.0.0, dropped (ip dhcp relay information trust-all, or ip dhcp relay information trusted on this interface, accepts it)`); return undefined; }
      const giaddr = payload.giaddr || node.ifaces[ifname].ip;
      if (payload.dhcp !== "decline") pending.set(payload.xid, ifname);   // a DECLINE gets no answer
      for (const server of to) {
        node.log("dhcp-relay", `${payload.dhcp.toUpperCase()} from ${payload.chaddr} on ${ifname} → server ${server} (giaddr ${giaddr})`);
        node.sendIp({src: giaddr, dst: server, ttl: 64, proto: "udp", udp: {sport: 67, dport: 67, payload: {...payload, giaddr}}});
      }
    } else if (["offer", "ack", "nak"].includes(payload.dhcp) && pending.has(payload.xid)) {
      const out = node.ifaces[pending.get(payload.xid)];
      if (payload.dhcp !== "offer") pending.delete(payload.xid);
      node.log("dhcp-relay", `${payload.dhcp.toUpperCase()} ${payload.yiaddr} for ${payload.chaddr} → unicast on ${out.name}`);
      node.send(out.name, {src: out.mac, dst: payload.chaddr, type: "ipv4", ip: {src: out.ip, dst: payload.dhcp === "nak" ? BCAST_IP : payload.yiaddr, ttl: 64, proto: "udp",
        udp: {sport: 67, dport: 68, payload}}});
    }
    return undefined;
  };
  /** Does this message belong to the relay (a client's request heard on a relayed interface, or an answer to one it forwarded)? */
  relay.handles = (payload, ifname) => !!payload && (["discover", "request", "decline"].includes(payload.dhcp) ? targets(ifname).length > 0 : pending.has(payload.xid));
  return relay;
}

/** What answers on UDP 67 for a node: its relay for the interfaces it relays, its server for the rest (a router can do both). */
export function dhcpPort67(node) {
  const sv = node.services, server = sv.dhcp ? (node._dhcpd ||= dhcpServer(node, sv.dhcp, sv.dhcpExcluded)) : null;
  const relay = sv.dhcpRelay ? (node._dhcpRelay ||= dhcpRelay(node, sv.dhcpRelay)) : null;
  if (!server) return relay;
  if (!relay) return server;
  return (payload, p, ifname) => relay.handles(payload, ifname) ? relay(payload, p, ifname) : server(payload, p, ifname);
}

// ---------------------------------------------------------------- the client

/** The client of one interface (node.dhcpClients: ifname → Client). States: discovering, requesting, bound, renewing, rebinding, failed, released. */
class Client {
  constructor(node, i, {tries = 3, interval = 1, persistent = false} = {}) {
    Object.assign(this, {node, i, net: node.net, tries, interval, persistent, state: "init", gen: 0, leaseGen: 0, sent: 0, xid: 0, res: null});
  }
  after(dt, fn) { const g = this.gen; this.net._after(dt, () => { if (g === this.gen) fn(); }, true); }
  raw(payload, src = "0.0.0.0") {
    this.node.send(this.i.name, {src: this.i.mac, dst: BROADCAST_MAC, type: "ipv4", ip: {src, dst: BCAST_IP, ttl: 64, proto: "udp", udp: {sport: 68, dport: 67, payload}}});
  }
  newXid() { return this.xid = this.net._dhcpXid = ((this.net._dhcpXid || 0x1000) + 1); }
  /** (Re)start from INIT: a new transaction, DISCOVER now, more after `interval` (explicit: `tries` of them; automatic: with growing gaps, for ever). */
  start() {
    this.gen++; this.state = "discovering"; this.sent = 0; this.res = null; this.newXid();
    this.discover();
  }
  discover() {
    if (this.state !== "discovering") return;
    if (this.sent >= this.tries) { this.state = "failed"; this.node.log("dhcp", `no offer after ${this.tries} DISCOVERs`); return; }
    this.sent++; this.node.log("dhcp", `DISCOVER (try ${this.sent})`);
    this.raw({dhcp: "discover", xid: this.xid, chaddr: this.i.mac});
    this.after(this.persistent ? Math.min(2 ** (this.sent - 1), 64) : this.interval, () => this.discover());
  }
  /** The frame hook: true when the frame was ours (an answer to the transaction this client has open). */
  handle(ifname, f) {
    if (this.state === "checking" && ifname === this.i.name && f.type === "arp" && f.arp.sha !== this.i.mac &&
      (f.arp.spa === this.ack.yiaddr || (f.arp.spa === "0.0.0.0" && f.arp.tpa === this.ack.yiaddr))) { this.decline(f.arp.sha); return true; }
    const p = f.type === "ipv4" && f.ip.proto === "udp" && f.ip.udp.dport === 68 && f.ip.udp.payload, i = this.i;
    if (ifname !== i.name || !p || !p.dhcp || p.xid !== this.xid || f.dst !== i.mac && f.dst !== BROADCAST_MAC) return false;
    if (p.dhcp === "offer" && this.state === "discovering") {
      this.state = "requesting"; this.node.log("dhcp", `OFFER ${p.yiaddr} from ${p.server}: requesting it`);
      this.raw({dhcp: "request", xid: this.xid, chaddr: i.mac, requested: p.yiaddr, server: p.server});
      if (this.persistent) this.after(2, () => { if (this.state === "requesting") { this.node.log("dhcp", "no ACK: starting over"); this.start(); } });
    } else if (p.dhcp === "ack" && this.state === "requesting") this.check(p);
    else if (p.dhcp === "ack" && ["renewing", "rebinding"].includes(this.state)) this.bind(p);
    else if (p.dhcp === "nak" && ["requesting", "renewing", "rebinding"].includes(this.state)) {
      this.node.log("dhcp", `NAK from ${p.server}: the server refused the address`);
      if (this.state !== "requesting") { this.deconfigure("refused"); this.persistent = true; this.start(); }
      else if (this.persistent) this.start();
      else this.state = "failed";
    }
    return true;
  }
  /** A new address is asked for by ARP before it is used: whoever answers already has it. */
  check(p) {
    this.state = "checking"; this.ack = p;
    this.node.send(this.i.name, {src: this.i.mac, dst: BROADCAST_MAC, type: "arp", arp: {op: "request", sha: this.i.mac, spa: "0.0.0.0", tha: "00:00:00:00:00:00", tpa: p.yiaddr}});
    const g = this.gen;
    this.net._after(ARP_CHECK_WAIT, () => { if (g === this.gen && this.state === "checking") { this.state = "requesting"; this.bind(p); } });
  }
  decline(mac) {
    const p = this.ack;
    this.node.log("dhcp", `${p.yiaddr} is already used by ${mac}: sending DHCPDECLINE and asking again in ${DECLINE_WAIT} s`);
    this.raw({dhcp: "decline", xid: this.xid, chaddr: this.i.mac, requested: p.yiaddr, server: p.server});
    this.gen++; this.state = "declined";
    this.after(DECLINE_WAIT, () => this.start());
  }
  bind(p) {
    const i = this.i, node = this.node, t = this.net.time, prefix = parseCidr(`${p.yiaddr}/${maskLen(p.mask)}`);
    const renewed = this.state !== "requesting";
    this.state = "bound"; this.gen++; this.leaseGen++;
    Object.assign(i, {ip: p.yiaddr, prefix: prefix.prefix, net: prefix.net, mask: prefix.mask});
    node.routes = node.routes.filter(r => r.dhcp !== i.name);
    if (p.router) node.routes.push({...parseCidr("0.0.0.0/0"), via: p.router, dhcp: i.name});
    const lease = p.lease ?? 3600, finite = lease < INFINITE;
    i.dhcpLease = {state: "bound", server: p.server, ip: p.yiaddr, mask: p.mask, router: p.router ?? null, dns: p.dns ?? null, lease, bound: t, ...(p.option150 ? {tftp: p.option150} : {}), ...(p.domain ? {domain: p.domain} : {}),
      t1: finite ? t + lease / 2 : null, t2: finite ? t + lease * 0.875 : null, expires: finite ? t + lease : null};
    node.log("dhcp", `ACK: ${p.yiaddr}/${prefix.prefix} from ${p.server}, lease ${p.lease} s${renewed ? " (renewed)" : ""}`);
    this.res = {ok: true, ip: p.yiaddr, server: p.server, lease: p.lease};
    this.persistent = true;
    if (finite) this.timers(lease);
  }
  /** The lease clocks: renew at T1, rebind at T2, give up at the end. */
  timers(lease) {
    const g = this.leaseGen, at = (dt, fn) => this.net._after(dt, () => { if (g === this.leaseGen) fn(); }, true);
    at(lease / 2, () => { if (this.state === "bound") { this.state = "renewing"; this.mark("renewing"); this.renew(); } });
    at(lease * 0.875, () => { if (["bound", "renewing"].includes(this.state)) { this.state = "rebinding"; this.mark("rebinding"); this.rebind(); } });
    at(lease, () => { if (this.state !== "released") { this.deconfigure("lease expired"); this.start(); } });
  }
  mark(state) { if (this.i.dhcpLease) this.i.dhcpLease.state = state; }
  /** Renewing: unicast REQUEST to the server that gave the lease, again after half the time left until T2. */
  renew() {
    const l = this.i.dhcpLease, g = this.leaseGen; if (!l || this.state !== "renewing") return;
    this.newXid();
    this.node.log("dhcp", `renewing ${l.ip} with ${l.server} (REQUEST, unicast)`);
    this.node.sendIp({src: l.ip, dst: l.server, ttl: 64, proto: "udp", udp: {sport: 68, dport: 67, payload: {dhcp: "request", xid: this.xid, chaddr: this.i.mac, ciaddr: l.ip}}});
    const gap = Math.max(1, (l.t2 - this.net.time) / 2);
    if (l.t2 !== null && this.net.time + gap < l.t2) this.net._after(gap, () => { if (g === this.leaseGen) this.renew(); }, true);
  }
  /** Rebinding: broadcast REQUEST from our address to any server, again after half the time left. */
  rebind() {
    const l = this.i.dhcpLease, g = this.leaseGen; if (!l || this.state !== "rebinding") return;
    this.newXid();
    this.node.log("dhcp", `rebinding ${l.ip} (REQUEST, broadcast)`);
    this.raw({dhcp: "request", xid: this.xid, chaddr: this.i.mac, ciaddr: l.ip}, l.ip);
    const gap = Math.max(1, ((l.expires ?? Infinity) - this.net.time) / 2);
    if (l.expires !== null && this.net.time + gap < l.expires) this.net._after(gap, () => { if (g === this.leaseGen) this.rebind(); }, true);
  }
  /** Drop the address, its default route and the DNS server it came with. */
  deconfigure(why) {
    const i = this.i, node = this.node;
    this.leaseGen++;
    if (i.ip) node.log("dhcp", `${i.ip} removed from ${i.name} (${why})`);
    for (const k of ["ip", "prefix", "net", "mask"]) delete i[k];
    node.routes = node.routes.filter(r => r.dhcp !== i.name);
    i.dhcpLease = null;
  }
  /** Carrier came back: ask to keep the lease we hold (rebinding), or start over. */
  linkUp() {
    if (this.i.media === "wireless" && this.i.dhcp) this.tries = Infinity; // carrier restores automatic retries after a manual renew
    if (this.state === "released") return;
    const l = this.i.dhcpLease;
    if (l && (l.expires === null || l.expires > this.net.time) && ["bound", "renewing", "rebinding"].includes(this.state)) {
      this.state = "rebinding"; this.mark("rebinding"); this.rebind();
    } else if (this.state !== "bound") { this.persistent = true; this.start(); }
  }
  release() {
    const l = this.i.dhcpLease, node = this.node;
    this.gen++; this.leaseGen++; this.state = "released";
    if (!l) return false;
    node.log("dhcp", `releasing ${l.ip} to ${l.server}`);
    node.sendIp({src: l.ip, dst: l.server, ttl: 64, proto: "udp", udp: {sport: 68, dport: 67, payload: {dhcp: "release", xid: this.xid, chaddr: this.i.mac, ciaddr: l.ip}}});
    this.net._after(0.2, () => this.deconfigure("released"), true);   // the RELEASE needs its ARP exchange first
    return true;
  }
}

/** The frame hook of a node's DHCP clients, called for every frame it receives: true when a client took the frame. */
export function dhcpClientFrame(node, ifname, f) {
  const c = node.dhcpClients && node.dhcpClients.get(ifname);
  return !!c && c.handle(ifname, f);
}
/** Carrier change on an interface in DHCP mode (called by the node). */
export function dhcpLinkChange(node, ifname, up) {
  const c = node.dhcpClients && node.dhcpClients.get(ifname);
  if (c && up && node.net.autoDhcp !== false) c.linkUp();
  if (!up && c?.i.media === "wireless" && c.persistent) {
    c.gen++; c.deconfigure("wireless disconnected"); c.state = "init";
  }
}

/** Start a client on every interface in DHCP mode (called when the node starts, if the network runs its clients by itself). */
export function startDhcpClients(node) {
  for (const i of Object.values(node.ifaces)) if (i.dhcp && !i.serial && i.mac) {
    const map = node.dhcpClients ||= new Map();
    if (!map.has(i.name)) map.set(i.name, new Client(node, i, {tries: Infinity, persistent: true}));
    const c = map.get(i.name);
    if (c.state === "init" && (i.media !== "wireless" || node.linkUp(i))) c.start();
  }
}

/** Every interface in DHCP mode with its lease: [{iface, state, ip, server, mask, router, dns, lease, bound, t1, t2, expires, remaining}]. */
export function dhcpClientInfo(node) {
  const t = node.net.time;
  return Object.values(node.ifaces).filter(i => i.dhcp).map(i => {
    const c = node.dhcpClients?.get(i.name), l = i.dhcpLease;
    return {iface: i.name, state: l ? l.state : c ? (c.state === "init" ? "discovering" : c.state) : "idle", ip: i.ip ?? null,
      ...(l ? {server: l.server, mask: l.mask, router: l.router, dns: l.dns, ...(l.domain ? {domain: l.domain} : {}), lease: l.lease, bound: l.bound, t1: l.t1, t2: l.t2, expires: l.expires,
        remaining: l.expires === null ? null : +Math.max(0, l.expires - t).toFixed(3)} : {})};
  });
}

/** True when no cabled client is still working toward an address (all bound, failed or released): warm-up loops stop on it. */
export function dhcpSettled(net) {
  for (const node of net.nodes.values()) for (const n of [node.l3 || node]) for (const c of n.dhcpClients?.values() || [])
    if (["discovering", "requesting", "init", "checking", "declined"].includes(c.state) && (c.i.svi || c.i.media === "wireless" ? c.node.linkUp(c.i) : c.i.link && c.i.link.up !== false)) return false;
  return true;
}

/** Let the clients that start by themselves finish (or run out of `max` simulated seconds). */
export function dhcpWarmup(net, {max = 10} = {}) {
  if (!net.autoDhcp || ![...net.nodes.values()].some(n => Object.values((n.l3 || n).ifaces).some(i => i.dhcp))) return;   // (nothing starts a clock on a network that has no client)
  net._start();
  const done = () => dhcpSettled(net) && !net.wireless.stations().some(s => ["scanning", "authenticating", "associating", "handshake"].includes(s.state));
  net.run(net.time + max, done);
  // a client that found its address in use waits before it asks again: give it that time
  const waiting = () => [...net.nodes.values()].some(n => [...(n.l3 || n).dhcpClients?.values() || []].some(c => c.state === "declined"));
  if (waiting()) net.run(net.time + DECLINE_WAIT + 5, done);
}

/**
 * Client action: get an address for `src`'s interface (default the first one marked "dhcp"), the way `udhcpc -n -q -t TRIES -T INTERVAL` does.
 * Returns {ok, ip, server, lease} and configures the interface, or {ok: false, error: "no offer"}. Scripting this on a network that has not
 * started turns the automatic clients off (the script is the DHCP client); the lease then lives on, renewing and expiring like any other.
 */
export function dhcp(net, src, {iface, tries = 3, interval = 1} = {}) {
  if (!net.started) net.autoDhcp = false;
  const node = net.node(src);
  const i = iface ? node.ifaces[iface] : Object.values(node.ifaces).find(x => x.dhcp) || Object.values(node.ifaces)[0];
  const map = node.dhcpClients ||= new Map(), old = map.get(i.name);
  if (old) { old.gen++; old.leaseGen++; }
  // a server set to ping an address more often than usual answers later (half a second a ping): keep asking until it can have finished
  const pings = Math.max(...[...net.nodes.values()].map(n => (n.l3 || n).services?.dhcpPing ?? 0));
  if (pings > PING_PACKETS) tries += Math.ceil(pings / 2 / interval);
  const c = new Client(node, i, {tries, interval});
  map.set(i.name, c);
  c.start();
  net.waitFor(net.time + tries * interval + 0.5, () => c.res);
  if (!c.res && ["checking", "declined"].includes(c.state)) net.waitFor(net.time + DECLINE_WAIT + tries * interval + 2, () => c.res || c.state === "failed");
  // An explicit renew temporarily replaces the automatic client. Keep trying after
  // the command returns if Wi-Fi or the AP's uplink was not ready in time.
  if (!c.res && i.dhcp && i.media === "wireless" && net.autoDhcp && map.get(i.name) === c && c.state === "failed") {
    c.tries = Infinity;
    c.persistent = true;
    c.start();
  }
  return c.res || {ok: false, error: "no offer"};
}

/** Client action: send RELEASE for the interface's lease and drop the address (`ipconfig /release`). */
export function dhcpRelease(net, src, {iface} = {}) {
  const node = net.node(src), i = iface ? node.ifaces[iface] : Object.values(node.ifaces).find(x => x.dhcp);
  if (!i || !i.dhcp) return {ok: false, error: "no interface in DHCP mode"};
  const c = node.dhcpClients?.get(i.name);
  if (!c || !i.dhcpLease) return {ok: false, error: "no lease to release", iface: i.name};
  const released = i.dhcpLease.ip, server = i.dhcpLease.server;
  c.release();
  net.run(net.time + 0.5);
  return {ok: true, iface: i.name, released, server};
}

/** Client action: renew the lease with its server (`ipconfig /renew`); with no lease, ask for one like `dhcp`. */
export function dhcpRenew(net, src, {iface, timeout = 3} = {}) {
  net._start();
  const node = net.node(src), i = iface ? node.ifaces[iface] : Object.values(node.ifaces).find(x => x.dhcp);
  if (!i || !i.dhcp) return {ok: false, error: "no interface in DHCP mode"};
  const c = node.dhcpClients?.get(i.name);
  if (!c || !i.dhcpLease || c.state === "released") return dhcp(net, src, {iface: i.name, tries: 3, interval: 1});
  const before = i.dhcpLease.bound, was = c.state;
  if (was !== "rebinding") { c.state = "renewing"; c.mark("renewing"); c.renew(); }   // past T2 it is already asking every server
  const done = () => c.state === "bound" && i.dhcpLease && i.dhcpLease.bound > before;
  net.waitFor(net.time + timeout, done);
  if (done()) return {ok: true, ip: i.ip, server: i.dhcpLease.server, lease: i.dhcpLease.lease, renewed: true};
  if (i.dhcpLease && ["renewing", "rebinding"].includes(c.state)) {
    if (c.state === "renewing" && was === "bound" && !(net.time >= i.dhcpLease.t1)) { c.state = was; c.mark(was); }
    // Unanswered: the server may be gone or have a new address, so a second client asks any server. The first one keeps the
    // lease and its timers, and stands down only if the second is given an address.
    const map = node.dhcpClients, probe = new Client(node, i, {tries: 3, interval: 1});
    map.set(i.name, probe);
    probe.start();
    net.waitFor(net.time + 5, () => probe.res || probe.state === "failed");
    if (probe.res) {
      c.gen++; c.leaseGen++;
      Object.assign(probe, {tries: c.tries, interval: c.interval});
      return {ok: true, ip: i.ip, server: i.dhcpLease.server, lease: i.dhcpLease.lease};
    }
    probe.gen++; map.set(i.name, c);
  }
  return {ok: false, error: "no answer from the DHCP server", iface: i.name};
}
