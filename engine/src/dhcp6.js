// DHCPv6 messages use link-local addresses. Router advertisements supply on-link prefixes and the default route.
import {intToIp6, ip6ToInt, multicastMac, parseCidr6} from "./addr6.js";

export const DHCP6_GROUP = "ff02::1:2", DHCP6_MAC = multicastMac(DHCP6_GROUP);
export const DHCP6_CLIENT = 546, DHCP6_SERVER = 547;
export const DHCP6_TYPE = {solicit: 1, advertise: 2, request: 3, renew: 5, rebind: 6, reply: 7, information: 11};
const LEASE = 600;

export class Dhcp6 {
  constructor(ip, config, pools = {}) {
    this.ip = ip;
    this.config = config;
    this.pools = pools;       // named pools: {prefix?: "2001:db8:1::/64", dns?, domain?}
    this.peers = new Map();   // relay: client link-local address -> its MAC
    this.clients = new Map();
    this.leases = new Map();
    this.nextXid = 1;
  }

  get node() { return this.ip.node; }

  send(iface, message, target = DHCP6_GROUP, mac = DHCP6_MAC) {
    const server = target !== DHCP6_GROUP;
    this.ip.frameOut(iface, mac, {
      src: this.ip.linkLocal(iface), dst: target, hl: 1, proto: "udp",
      udp: {sport: server ? DHCP6_SERVER : DHCP6_CLIENT, dport: server ? DHCP6_CLIENT : DHCP6_SERVER, payload: {dhcp6: message}},
    });
  }

  /** The client's port went down: the lease, the resolver and its timers go. The next advertisement starts over. */
  forget(iface) {
    const client = this.clients.get(iface);
    if (!client) return;
    client.xid = client.expiry = undefined;
    this.clients.delete(iface);
  }

  onAdvertisement(iface, ra) {
    if (this.config[iface]?.mode !== "client" || this.clients.has(iface)) return;
    if (!ra.managed && !ra.other) return;
    const clientId = this.node.ifaces[iface].mac;
    const client = {clientId, phase: ra.managed ? "solicit" : "information"};
    this.clients.set(iface, client);
    this.transact(iface, client);
  }

  transact(iface, client) {
    const xid = client.xid = this.nextXid++ & 0xffffff;
    const phase = client.phase;
    const message = {type: phase, xid, clientId: client.clientId, dnsRequested: true,
      ...(phase !== "information" ? {iaid: 1} : {}),
      ...(client.serverId && phase !== "rebind" ? {serverId: client.serverId} : {}),
      ...(client.address ? {address: client.address} : {})};
    const send = delay => {
      if (client.xid !== xid || client.phase !== phase) return;
      if (this.node.linkUp(this.node.ifaces[iface])) this.send(iface, message);
      this.node.net._after(delay, () => send(Math.min(delay * 2, 120)), true);
    };
    send(1);
  }

  /** What an interface serves: its own settings, or those of the named pool it points at (nothing while the pool does not exist). */
  serving(iface) {
    const cfg = this.config[iface];
    if (cfg?.mode !== "pool") return cfg;
    const pool = this.pools[cfg.pool];
    if (!pool) return null;
    if (!pool.prefix) return {mode: "information", dns: pool.dns, domain: pool.domain};
    const {net} = parseCidr6(pool.prefix);
    return {mode: "address", start: intToIp6(net + 0x1000n), end: intToIp6(net + 0xffffn), dns: pool.dns, domain: pool.domain};
  }

  unicast(src, dst, message, out = null) {
    const packet = {...(src ? {src} : {}), dst, hl: 32, proto: "udp", udp: {sport: DHCP6_SERVER, dport: DHCP6_SERVER, payload: {dhcp6: message}}};
    if (!out || this.ip.route(dst)?.iface === out) return this.ip.sendIp(packet);
    const source = src ?? this.ip.sourceAddress(out, dst);   // the relay names the port: the server is on that link
    if (source) this.ip.out({iface: out, nextHop: dst}, {...packet, src: source}, false);
  }

  receive(iface, packet, sourceMac) {
    const message = packet.udp.payload?.dhcp6;
    if (!message) return;
    if (message.type === "relay-reply") {   // from the server, back to the client on the link it came from
      const mac = this.peers.get(`${message.link}|${message.peer}`);
      if (mac && this.config[message.link]?.mode === "relay") this.send(message.link, message.message, message.peer, mac);
      return;
    }
    if (message.type === "relay-forward") {   // a client on another network, passed on by its router
      const cfg = this.serving(iface);
      if (!cfg || cfg.mode === "client" || cfg.mode === "relay") return;
      const reply = this.answer(iface, cfg, message.message);
      if (reply) this.unicast(packet.dst, packet.src, {type: "relay-reply", link: message.link, peer: message.peer, message: reply});
      return;
    }
    if (!packet.src.startsWith("fe80:")) return;
    const cfg = this.serving(iface);
    if (cfg?.mode === "client" && packet.udp.dport === DHCP6_CLIENT && packet.udp.sport === DHCP6_SERVER)
      return this.receiveReply(iface, message);
    if (!cfg || cfg.mode === "client" || packet.udp.dport !== DHCP6_SERVER || packet.udp.sport !== DHCP6_CLIENT) return;
    if (cfg.mode === "relay") {
      this.peers.set(`${iface}|${packet.src}`, sourceMac);
      return this.unicast(null, cfg.destination, {type: "relay-forward", link: iface, peer: packet.src, message}, cfg.out);
    }
    const reply = this.answer(iface, cfg, message);
    if (reply) this.send(iface, reply, packet.src, sourceMac);
  }

  /** The server's answer to one client message, or null. */
  answer(iface, cfg, message) {
    const serverId = this.node.ifaces[iface].mac;
    if (message.serverId && message.serverId !== serverId) return null;
    const reply = {type: "reply", xid: message.xid, serverId, clientId: message.clientId,
      ...(message.dnsRequested && cfg.dns ? {dns: cfg.dns} : {}), ...(cfg.domain ? {domain: cfg.domain} : {})};
    if (message.type === "information") return reply;
    if (cfg.mode !== "address" || !message.clientId || message.iaid === undefined) return null;
    if (!["solicit", "request", "renew", "rebind"].includes(message.type)) return null;
    const key = `${iface}|${message.clientId}|${message.iaid}`;
    let lease = this.leases.get(key);
    if (!lease && message.type === "solicit") {
      const used = new Set([...this.leases.values()].filter(row => row.iface === iface).map(row => row.address));
      const end = ip6ToInt(cfg.end);
      for (let candidate = ip6ToInt(cfg.start); candidate <= end; candidate++) {
        const address = intToIp6(candidate);
        if (used.has(address) || this.ip.ownsOn(iface, address)) continue;
        lease = {iface, address};
        this.leases.set(key, lease);
        break;
      }
    }
    reply.type = message.type === "solicit" ? "advertise" : "reply";
    reply.iaid = message.iaid;
    if (!lease || (message.address && message.address !== lease.address)) {
      reply.status = message.type === "solicit" ? "NoAddrsAvail" : "NoBinding";
      return reply;
    }
    reply.address = lease.address;
    reply.preferredLifetime = reply.validLifetime = LEASE;
    reply.t1 = LEASE / 2;
    reply.t2 = LEASE * 0.8;
    const until = message.type === "solicit" && lease.bound ? lease.until
      : this.node.net.time + (message.type === "solicit" ? 60 : LEASE);
    lease.until = until;
    lease.client = message.clientId;
    if (message.type !== "solicit") lease.bound = true;
    this.node.net._after(until - this.node.net.time, () => {
      if (this.leases.get(key) === lease && lease.until === until) this.leases.delete(key);
    }, true);
    return reply;
  }

  receiveReply(iface, message) {
    const client = this.clients.get(iface);
    if (!client || message.xid !== client.xid || message.clientId !== client.clientId || !message.serverId) return;
    if (client.phase === "solicit" && message.type === "advertise" && message.iaid === 1 && message.address) {
      Object.assign(client, {phase: "request", serverId: message.serverId, address: message.address});
      return this.transact(iface, client);
    }
    if (message.type !== "reply" || !["information", "request", "renew", "rebind"].includes(client.phase)) return;
    if (client.serverId && client.serverId !== message.serverId && client.phase !== "rebind") return;
    if (client.phase === "information") {
      Object.assign(client, {phase: "informed", dns: message.dns, domain: message.domain});
      return;
    }
    if (message.iaid !== 1 || !message.address || !(message.validLifetime > 0)) return;
    const address = message.address;
    if (client.address && client.address !== address) {
      this.ip.addrs = this.ip.addrs.filter(a => !(a.iface === iface && a.ip === client.address && a.dhcp6));
      this.ip.dadState.delete(`${iface}|${client.address}`);
    }
    Object.assign(client, {phase: "bound", serverId: message.serverId, address, dns: message.dns, domain: message.domain});
    this.ip.addAddress(iface, `${address}/128`, {dhcp6: true});
    const expiry = client.expiry = this.node.net.time + message.validLifetime;
    for (const [delay, phase] of [[message.t1, "renew"], [message.t2, "rebind"]]) {
      this.node.net._after(delay, () => {
        if (client.expiry !== expiry) return;
        client.phase = phase;
        this.transact(iface, client);
      }, true);
    }
    this.node.net._after(message.validLifetime, () => {
      if (client.expiry !== expiry) return;
      this.ip.addrs = this.ip.addrs.filter(a => !(a.iface === iface && a.ip === address && a.dhcp6));
      this.ip.dadState.delete(`${iface}|${address}`);
      Object.assign(client, {phase: "solicit", address: undefined, serverId: undefined, dns: undefined});
      this.transact(iface, client);
    }, true);
  }

  /** The addresses leased now: who holds each one, on which port, and for how many more seconds. */
  bindings() {
    return [...this.leases.values()].filter(row => row.bound).map(row => ({address: row.address, client: row.client, interface: row.iface, seconds: Math.max(0, Math.round(row.until - this.node.net.time))}));
  }

  status() {
    return Object.entries(this.config).map(([iface, cfg]) => {
      if (cfg.mode === "relay") return {interface: iface, mode: "relay", destination: cfg.destination, leases: []};
      if (cfg.mode !== "client") {
        return {interface: iface, mode: cfg.mode, ...(cfg.pool ? {pool: cfg.pool, waiting: !this.pools[cfg.pool]} : {}), dns: this.serving(iface)?.dns,
          leases: [...this.leases.values()].filter(row => row.iface === iface && row.bound).map(row => row.address)};
      }
      const client = this.clients.get(iface);
      return {interface: iface, mode: "client", state: client?.phase ?? "waiting",
        ...(client?.expiry > this.node.net.time ? {address: client.address} : {}),
        ...(client?.dns ? {dns: client.dns} : {}), ...(client?.domain ? {domain: client.domain} : {})};
    });
  }
}
