// DHCPv6 messages use link-local addresses. Router advertisements supply on-link prefixes and the default route.
import {intToIp6, ip6ToInt, multicastMac} from "./addr6.js";

export const DHCP6_GROUP = "ff02::1:2", DHCP6_MAC = multicastMac(DHCP6_GROUP);
export const DHCP6_CLIENT = 546, DHCP6_SERVER = 547;
export const DHCP6_TYPE = {solicit: 1, advertise: 2, request: 3, renew: 5, rebind: 6, reply: 7, information: 11};
const LEASE = 600;

export class Dhcp6 {
  constructor(ip, config) {
    this.ip = ip;
    this.config = config;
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

  receive(iface, packet, sourceMac) {
    const message = packet.udp.payload?.dhcp6;
    if (!message || !packet.src.startsWith("fe80:")) return;
    const cfg = this.config[iface];
    if (cfg?.mode === "client" && packet.udp.dport === DHCP6_CLIENT && packet.udp.sport === DHCP6_SERVER)
      return this.receiveReply(iface, message);
    if (!cfg || cfg.mode === "client" || packet.udp.dport !== DHCP6_SERVER || packet.udp.sport !== DHCP6_CLIENT) return;
    const serverId = this.node.ifaces[iface].mac;
    if (message.serverId && message.serverId !== serverId) return;
    const reply = {type: "reply", xid: message.xid, serverId, clientId: message.clientId,
      ...(message.dnsRequested ? {dns: cfg.dns} : {})};
    if (message.type === "information") return this.send(iface, reply, packet.src, sourceMac);
    if (cfg.mode !== "address" || !message.clientId || message.iaid === undefined) return;
    if (!["solicit", "request", "renew", "rebind"].includes(message.type)) return;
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
      return this.send(iface, reply, packet.src, sourceMac);
    }
    reply.address = lease.address;
    reply.preferredLifetime = reply.validLifetime = LEASE;
    reply.t1 = LEASE / 2;
    reply.t2 = LEASE * 0.8;
    const until = message.type === "solicit" && lease.bound ? lease.until
      : this.node.net.time + (message.type === "solicit" ? 60 : LEASE);
    lease.until = until;
    if (message.type !== "solicit") lease.bound = true;
    this.node.net._after(until - this.node.net.time, () => {
      if (this.leases.get(key) === lease && lease.until === until) this.leases.delete(key);
    }, true);
    this.send(iface, reply, packet.src, sourceMac);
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
      Object.assign(client, {phase: "informed", dns: message.dns});
      return;
    }
    if (message.iaid !== 1 || !message.address || !(message.validLifetime > 0)) return;
    const address = message.address;
    if (client.address && client.address !== address) {
      this.ip.addrs = this.ip.addrs.filter(a => !(a.iface === iface && a.ip === client.address && a.dhcp6));
      this.ip.dadState.delete(`${iface}|${client.address}`);
    }
    Object.assign(client, {phase: "bound", serverId: message.serverId, address, dns: message.dns});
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

  status() {
    return Object.entries(this.config).map(([iface, cfg]) => {
      if (cfg.mode !== "client") {
        return {interface: iface, mode: cfg.mode, dns: cfg.dns,
          leases: [...this.leases.values()].filter(row => row.iface === iface && row.bound).map(row => row.address)};
      }
      const client = this.clients.get(iface);
      return {interface: iface, mode: "client", state: client?.phase ?? "waiting",
        ...(client?.expiry > this.node.net.time ? {address: client.address} : {}),
        ...(client?.dns ? {dns: client.dns} : {})};
    });
  }
}
