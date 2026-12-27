// GRE tunnel interfaces of a router: GRE over IPv4 (RFC 2784; the key field is RFC 2890), written from the RFCs.
//
// A tunnel is a point-to-point interface with no cable and no MAC address. What is sent out of it is wrapped in a GRE header and a new IPv4
// packet (protocol 47, TTL 255) from the tunnel's source to its destination, which the routing table carries like any other packet. The data
// plane follows the Linux kernel's `ip link add type gre` (validate/gre). The up/down rules and keepalives follow the documented behaviour
// of real routers (a teaching model, not compared with equipment):
//   - line protocol is up while the source interface is up with an address and a route to the destination exists;
//   - it goes down when the best route to the destination leads back into the tunnel (recursive routing), and tries again later;
//   - with keepalives, the router sends a GRE packet that holds its own reply (inner packet addressed back to itself, GRE protocol type 0):
//     the far router only has to decapsulate and route it. After `retries` periods with none back, line protocol goes down.
//
// Spec: a router's `tunnels` {"Tunnel0": {source: "eth0" | "a.b.c.d", destination: "a.b.c.d", key?, mtu?, keepalive?: {seconds, retries}, protection?: "IPSEC-PROFILE"}};
// the tunnel's address is in `ifaces` like any other interface's.
// Not modeled: IPv6 in or around the tunnel, checksum and sequence number fields, path MTU discovery on the outer packet, multipoint tunnels.

import {hasAddress} from "./addr.js";
import {frameBytes} from "./link.js";
import {countSent, countReceived, wireOctets} from "./counters.js";

export const GRE_KEEPALIVE = {seconds: 10, retries: 3};
const GRE_IPV4 = 0x0800, GRE_KEEPALIVE_TYPE = 0, TTL = 255, RECURSION_HOLD = 60, TICK = 1;
export const isTunnelName = name => /^Tunnel\d+$/.test(name);
/** Bytes of GRE header: 4, and 4 more for a key. */
export const greHeader = gre => 4 + (gre.key !== undefined ? 4 : 0);
/** The largest packet the tunnel carries unfragmented: what is left of 1500 bytes after the new IPv4 and GRE headers, or the configured value. */
export const tunnelMtu = cfg => cfg.mtu ?? 1500 - 20 - greHeader(cfg);
/** The IP MTU of an interface: 1500 bytes, or what a tunnel carries. Routing protocols split their messages to fit it. */
export const ifaceMtu = a => a?.tunnel ? tunnelMtu(a.tunnel.cfg) : 1500;
/** The IPv4 total length of a packet. */
/** The priority mark a packet carries, for the header put in front of it: routers copy it, so that the mark still counts on the way. */
const CONTROL = ["ospf", "eigrp", "vrrp", "hsrp"];   // sent with CS6 (pcap.js)
export const priority = p => { const dscp = p.dscp ?? (CONTROL.includes(p.proto) ? 48 : undefined); return dscp === undefined ? {} : {dscp}; };
export const ipLength = p => frameBytes({type: "ipv4", ip: p}) - 14;
/** The packet a GRE or ESP packet carries (itself otherwise): what a front end follows hop by hop. ESP's is followed, never shown. */
export const innerPacket = p => p?.proto === "gre" && p.gre.inner ? innerPacket(p.gre.inner) : p?.proto === "esp" ? innerPacket(p.esp.inner) : p;

/** Cut a packet into IPv4 fragments that fit `mtu`. Every fragment keeps the whole message; `frag` says which bytes it stands for. */
export function fragment(p, mtu, id) {
  const data = p.frag?.bytes ?? ipLength(p) - 20, base = p.frag?.offset ?? 0, step = (mtu - 20) & ~7, out = [];
  for (let at = 0; at < data; at += step)
    out.push({...p, frag: {id: p.frag?.id ?? id, offset: base + at, bytes: Math.min(step, data - at), more: at + step < data || !!p.frag?.more, total: p.frag?.total ?? data}});
  return out;
}

export const tunnelState = cfg => ({cfg, up: false, reason: "not started", missed: 0, next: 0, holdUntil: 0});

export class Tunnels {
  constructor(node) { this.node = node; this.started = false; this.ticking = false; }

  get net() { return this.node.net; }
  list() { return Object.values(this.node.ifaces).filter(i => i.tunnel); }

  start() { this.started = true; this.refresh(); }
  _tick() {
    if (this.ticking || !this.list().length) return;
    this.ticking = true;
    this.net._after(TICK, () => {
      this.ticking = false;
      if (this.node.retired) return;
      for (const i of this.list()) this._keepalive(i);
      this.refresh();
    }, true);
  }

  /** Decide every tunnel's line protocol again. */
  refresh() {
    if (!this.started) return;
    for (const i of this.list()) this._set(i, this._check(i));
    this._tick();
  }

  /** The address the tunnel sends from: the configured one, or the address of the source interface while that is up. Null when neither works. */
  sourceAddress(cfg) {
    const n = this.node;
    if (/^\d/.test(cfg.source ?? "")) return Object.values(n.ifaces).some(i => !i.tunnel && hasAddress(i, cfg.source) && n.linkUp(i)) ? cfg.source : null;
    const i = n.ifaces[cfg.source];
    return i && !i.tunnel && i.ip && n.linkUp(i) ? i.ip : null;
  }

  /** "ok", "none" (no route) or "recursive": follow the route to the destination, through other tunnels if need be. */
  _path(name, dst, seen = new Set([name])) {
    const r = this.node.route(dst);
    if (!r) return "none";
    const out = this.node.ifaces[r.iface];
    if (!out?.tunnel) return "ok";
    if (seen.has(r.iface)) return "recursive";
    seen.add(r.iface);
    return this._path(r.iface, out.tunnel.cfg.destination, seen);
  }

  /** Why line protocol is down, or null. */
  _check(i) {
    const t = i.tunnel, {source, destination, keepalive} = t.cfg;
    if (i.adminDown) return "the interface is shut down";
    if (!source) return "no tunnel source is configured";
    if (!destination) return "no tunnel destination is configured";
    if (!this.sourceAddress(t.cfg)) return `the tunnel source ${source} is down or has no address`;
    const path = t.holdUntil > this.net.time ? "recursive" : this._path(i.name, destination);
    if (path === "recursive") return `recursive routing: the best route to ${destination} is through the tunnel itself`;
    if (path === "none") return `there is no route to the tunnel destination ${destination}`;
    if (keepalive && t.missed >= keepalive.retries) return `keepalives to ${destination} are not answered`;
    return null;
  }

  _set(i, reason) {
    const t = i.tunnel, up = !reason, recursive = !!reason?.startsWith("recursive");
    if (recursive && !(t.holdUntil > this.net.time)) t.holdUntil = this.net.time + RECURSION_HOLD;
    t.reason = reason;
    if (up === t.up) return;
    t.up = up;
    const bus = this.net.logbus, name = this.node.name;
    this.node.log("tunnel", `${i.name} line protocol is ${up ? "up" : `down: ${reason}`}`);
    if (recursive) bus?.emit(name, {facility: "TUN", severity: 5, mnemonic: "RECURDOWN", text: `${i.name} temporarily disabled due to recursive routing: the best route to ${t.cfg.destination} is through the tunnel itself`});
    if (i.adminDown) bus?.emit(name, {facility: "LINK", severity: 5, mnemonic: "CHANGED", text: `Interface ${i.name} is now administratively down`});
    bus?.emit(name, {facility: "LINEPROTO", severity: 5, mnemonic: "UPDOWN", text: `Line protocol on ${i.name} is now ${up ? "up" : "down"}`});
    this.node.linkChange(i.name, up);
  }

  _keepalive(i) {
    const t = i.tunnel, k = t.cfg.keepalive;
    if (!k) { t.missed = 0; return; }
    if (this.net.time < t.next || i.adminDown) return;
    const src = this.sourceAddress(t.cfg), dst = t.cfg.destination;
    if (!src || !dst || this._path(i.name, dst) !== "ok") return;
    if (t.missed >= k.retries) this._set(i, this._check(i));
    t.next = this.net.time + k.seconds;
    t.missed++;
    const key = t.cfg.key !== undefined ? {key: t.cfg.key} : {};
    const reply = {src: dst, dst: src, ttl: TTL, proto: "gre", gre: {protocol: GRE_KEEPALIVE_TYPE, ...key}};
    countSent(this.net, this.node, i.name, {type: "tunnel", ip: reply});   // the far end counts it in
    this.node.sendIp({src, dst, ttl: TTL, proto: "gre", gre: {protocol: GRE_IPV4, ...key, inner: reply}});
  }

  /** An IPv4 packet leaves through tunnel interface `i`. */
  send(i, p) {
    const t = i.tunnel;
    if (!t.up) { this.node.log("drop", `${p.src} → ${p.dst}: ${i.name} is down (${t.reason})`); return; }
    const mtu = tunnelMtu(t.cfg);
    if (ipLength(p) <= mtu) return this._encapsulate(i, p);
    if (p.df) {
      this.node.log("drop", `${p.src} → ${p.dst}: ${ipLength(p)} bytes do not fit the ${mtu}-byte MTU of ${i.name} and the packet may not be fragmented`);
      return this.node.icmpError(p, 3, 4, null, {mtu});
    }
    for (const f of fragment(p, mtu, this.net._fragId = (this.net._fragId || 0) + 1)) this._encapsulate(i, f);
  }

  _encapsulate(i, inner) {
    const t = i.tunnel, dst = t.cfg.destination;
    if (this._path(i.name, dst) === "recursive") return this._set(i, this._check(i));
    this.node.log("gre", `${inner.src} → ${inner.dst} goes into ${i.name}: a GRE header and a new IPv4 header to ${dst}`);
    const outer = {src: this.sourceAddress(t.cfg), dst, ttl: TTL, ...priority(inner), proto: "gre", gre: {protocol: GRE_IPV4, ...(t.cfg.key !== undefined ? {key: t.cfg.key} : {}), inner}};
    countSent(this.net, this.node, i.name, {type: "tunnel", ip: inner});
    if (t.cfg.protection) return this.node.ipsec.tunnel(i.name, t.cfg.protection, outer);
    this.node.sendIp(outer);
  }

  /** A GRE packet addressed to this router. */
  receive(p, decrypted = false) {
    const g = p.gre;
    const i = this.list().find(i => !i.adminDown && i.tunnel.cfg.destination === p.src && this.sourceAddress(i.tunnel.cfg) === p.dst && i.tunnel.cfg.key === g.key);
    if (!i) {
      this.node.log("gre-drop", `GRE from ${p.src}: no tunnel here has that source, destination${g.key !== undefined ? " and key " + g.key : " (without a key)"}`);
      return this.node.icmpError(p, 3, 3, p.dst);   // port unreachable, as a Linux router with GRE loaded answers (validate/gre)
    }
    if (i.tunnel.cfg.protection && !decrypted) {
      this.node.ipsec.counters(i.name, p.src, this.node.ipsec.tunnelWant(i.name, i.tunnel.cfg.protection, p.dst, p.src)?.proxy ?? {src: null, dst: null, proto: "gre"}).recvErrors++;
      return this.node.log("ipsec", `dropped GRE from ${p.src}: ${i.name} is protected by IPsec and this was not encrypted`);
    }
    if (g.protocol === GRE_KEEPALIVE_TYPE) {
      i.tunnel.missed = 0;
      return this.refresh();
    }
    this.node.log("gre", `GRE from ${p.src}: taken off, ${g.inner.src} → ${g.inner.dst} arrives on ${i.name}`);
    countReceived(this.net, this.node, i.name, wireOctets({type: "tunnel", ip: g.inner}));
    this.node.onIp(i.name, g.inner);   // the inner packet is new to this interface: its access list applies
  }

  /** Take a changed configuration (`next`: the same router built from the new spec) without restarting anything else. */
  reconfigure(next) {
    const n = this.node, wanted = new Map(next.list().map(i => [i.name, i]));
    for (const i of this.list()) if (!wanted.has(i.name)) {
      if (i.tunnel.up) { i.tunnel.up = false; n.linkChange(i.name, false); }
      delete n.ifaces[i.name];
    }
    for (const [name, want] of wanted) {
      let i = n.ifaces[name];
      if (!i?.tunnel) i = n.ifaces[name] = {name, node: n, link: null, mac: null, tunnel: tunnelState(want.tunnel.cfg)};
      const moved = i.ip !== want.ip || i.prefix !== want.prefix;
      if (moved && i.tunnel.up) n.linkChange(name, false);
      for (const k of ["ip", "prefix", "net", "mask", "adminDown"]) if (want[k] === undefined) delete i[k]; else i[k] = want[k];
      if (moved && i.tunnel.up) n.linkChange(name, true);
      if (JSON.stringify(i.tunnel.cfg) !== JSON.stringify(want.tunnel.cfg)) Object.assign(i.tunnel, {cfg: want.tunnel.cfg, missed: 0, next: 0, holdUntil: 0});
    }
    this.refresh();
    return true;
  }
}
