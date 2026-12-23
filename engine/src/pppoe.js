// PPP over Ethernet (RFC 2516) with its PPP inside (RFC 1661): LCP, then PAP (RFC 1334) or CHAP with MD5 (RFC 1994), then IPCP (RFC 1332).
// A router dials from a dialer interface (the client) or answers on an Ethernet port (the provider's side, the access concentrator).
// Each end sends LCP echoes (lcp-echo.js), so a session also ends when the line fails where neither router can see it.
// Not modelled: compression, IPv6, and several dialers on one port.
// validate/pppoe/ compares the messages each side sends, the address, the MTU, the CHAP response and the loss of a line with Linux
// pppd and pppoe-server.
import {BROADCAST_MAC, parseCidr, intToIp, ipToInt} from "./addr.js";
import {md5Response} from "./eap.js";
import {md5} from "./wireless-crypto.js";
import {fragment, ipLength} from "./gre.js";
import {lcpEcho} from "./lcp-echo.js";

/** RFC 2516 clause 7: PPPoE and PPP take 8 of an Ethernet frame's 1500 bytes. */
export const PPPOE_MTU = 1492;
const RETRY = 5, START = 0.5;
const toHex = bytes => [...bytes].map(b => b.toString(16).padStart(2, "0")).join("");

const WHY = {
  noPool: "no interface has this dialer pool number",
  noPpp: "set encapsulation ppp on the dialer",
  noCable: "the interface to the provider is down",
  shut: "the dialer is shut down",
  looking: "looking for a provider (no answer yet)",
  negotiating: "negotiating",
};

/** The dialer and server side of one router. `cfg`: {clients: {port: pool}, dialers: {name: {...}}, servers: {port: {...}}}. */
export class Pppoe {
  constructor(node, {clients = {}, dialers = {}, servers = {}, hostname}) {
    this.node = node; this.clients = clients; this.servers = servers; this.hostname = hostname;
    this.dialers = new Map(); this.sessions = new Map(); this.nextSession = 1;
    for (const [name, cfg] of Object.entries(dialers)) {
      const i = node.addAddr(name, null, {ppp: {up: false, state: "down", reason: null, attempt: 0}});
      this.dialers.set(name, {name, cfg, iface: i, port: Object.keys(clients).find(p => cfg.pool !== undefined && clients[p] === cfg.pool) ?? null});
    }
  }
  get net() { return this.node.net; }

  start() {
    const taken = new Map();   // one dialer on a port
    for (const d of this.dialers.values()) {
      d.shut = !!d.iface.adminDown;
      d.other = taken.get(d.port) ?? null;
      if (d.port && !d.other) taken.set(d.port, d.name);
      if (!this.usable(d)) continue;
      if (d.shut) d.iface.ppp.reason = WHY.shut;
      else this.dialAfter(d, START);
    }
  }
  /** Is the dialer set up well enough to dial? If not, say why. */
  usable(d) {
    const why = !d.port ? WHY.noPool : !d.cfg.ppp ? WHY.noPpp : d.other ? `${d.other} already dials through ${d.port}: one dialer to a port` : null;
    if (why) d.iface.ppp.reason = why;
    return !why;
  }
  /** `shutdown` or `no shutdown` on a dialer: end the session as a router does (LCP Terminate-Request, then PADT), or dial again. */
  adminSync() {
    for (const d of this.dialers.values()) {
      const shut = !!d.iface.adminDown, s = d.iface.ppp;
      if (shut === d.shut) continue;
      d.shut = shut;
      if (!this.usable(d)) continue;
      if (shut) {
        if (s.session !== null && s.session !== undefined && this.linkUpPort(d.port)) this.control(d.port, s.server, s.session, {protocol: "lcp", code: "Terminate-Request", id: 2});
        this.hangUp(d, WHY.shut, RETRY);
      } else {
        Object.assign(s, {failure: null, reason: WHY.looking});
        this.dialAfter(d, START);
      }
    }
  }
  dialAfter(d, delay) {
    const attempt = ++d.iface.ppp.attempt;
    this.net._after(delay, () => { if (d.iface.ppp.attempt === attempt) this.dial(d); });
  }
  linkUpPort(port) { const i = this.node.ifaces[port]; return !!i && this.node.linkUp(i) && !!i.link; }

  dial(d) {
    const s = d.iface.ppp;
    if (this.node.retired || s.up || d.iface.adminDown) return;
    if (!this.linkUpPort(d.port)) { s.state = "down"; s.reason = WHY.noCable; return; }
    Object.assign(s, {state: "discovering", reason: s.failure || WHY.looking, session: null, server: null, lcp: {}, ip: null});
    this.discovery(d.port, BROADCAST_MAC, {code: "PADI", session: 0, service: "", hostUniq: d.name});
    // nothing answered, or the negotiation stopped: start again
    const attempt = ++s.attempt;
    this.net._after(RETRY, () => { if (s.attempt === attempt && !s.up) this.dial(d); }, true);
  }

  discovery(port, dst, pppoe) {
    const i = this.node.ifaces[port];
    this.node.log("pppoe", `${pppoe.code} out ${port}`);
    this.node.send(port, {src: i.mac, dst, type: "pppoed", pppoe});
  }
  control(port, dst, session, ppp) {
    const i = this.node.ifaces[port];
    this.node.log("ppp", `${ppp.protocol.toUpperCase()} ${ppp.code} out ${port}`);
    this.node.send(port, {src: i.mac, dst, type: "pppoes", pppoe: {session}, ppp});
  }

  receive(port, f) {
    const i = this.node.ifaces[port];
    if (f.dst !== i.mac && f.dst !== BROADCAST_MAC) return;
    const server = this.servers[port], dialer = [...this.dialers.values()].find(d => d.port === port && !d.other);
    if (f.type === "pppoed") {
      const m = f.pppoe;
      if (server && m.code === "PADI") return this.discovery(port, f.src, {code: "PADO", session: 0, service: m.service, acName: this.hostname, hostUniq: m.hostUniq});
      if (server && m.code === "PADR") return this.serve(port, f.src, m);
      if (server && m.code === "PADT") return this.drop(`${port}|${f.src}|${m.session}`);
      if (!dialer) return;
      const s = dialer.iface.ppp;
      if (m.code === "PADO" && s.state === "discovering" && !s.server) { s.server = f.src; return this.discovery(port, f.src, {code: "PADR", session: 0, service: "", hostUniq: dialer.name}); }
      if (m.code === "PADS" && s.state === "discovering" && f.src === s.server) {
        s.session = m.session; s.state = "negotiating"; s.reason = WHY.negotiating;
        return this.control(port, f.src, m.session, {protocol: "lcp", code: "Configure-Request", id: 1, mru: PPPOE_MTU});
      }
      if (m.code === "PADT" && f.src === s.server && m.session === s.session) this.hangUp(dialer, "the provider ended the session", RETRY);
      return;
    }
    if (server) {
      const session = this.sessions.get(`${port}|${f.src}|${f.pppoe.session}`);
      return session && (f.ppp ? this.serverPpp(session, server, f.ppp) : session.up && this.node.onIp(session.iface.name, f.ip));
    }
    if (!dialer || f.src !== dialer.iface.ppp.server || f.pppoe.session !== dialer.iface.ppp.session) return;
    if (!f.ppp) return dialer.iface.ppp.up ? this.node.onIp(dialer.name, f.ip) : undefined;
    this.clientPpp(dialer, f.ppp);
  }

  // ---------------------------------------------------------------- the client
  clientPpp(d, m) {
    const s = d.iface.ppp, send = ppp => this.control(d.port, s.server, s.session, ppp);
    if (m.protocol === "lcp") {
      if (m.code === "Echo-Request") return send({...m, code: "Echo-Reply"});
      if (m.code === "Echo-Reply") { s.lcp.pending = 0; return; }
      if (m.code === "Configure-Request") {
        s.lcp.auth = m.auth || null;
        s.peerMru = m.mru ?? PPPOE_MTU;
        send({...m, code: "Configure-Ack"});
        s.lcp.theirs = true;
      } else if (m.code === "Configure-Ack") s.lcp.mine = true;
      else if (m.code === "Terminate-Request") { send({protocol: "lcp", code: "Terminate-Ack", id: m.id}); return this.hangUp(d, s.failure || "the provider closed the link", RETRY); }
      else return;
      if (s.lcp.mine && s.lcp.theirs && !s.lcp.done) {
        s.lcp.done = true;
        const lcp = s.lcp;
        lcpEcho(this.net, lcp, {alive: () => s.lcp === lcp, send, fail: () => {
          this.node.log("ppp", `${d.name}: the provider stopped answering`);
          send({protocol: "lcp", code: "Terminate-Request", id: 2});
          this.hangUp(d, "the provider stopped answering", RETRY);
        }});
        if (!s.lcp.auth) return this.askAddress(d);
        s.state = "authenticating";
        if (s.lcp.auth === "pap") {
          const id = d.cfg.pap;
          if (!id?.username) return this.refuse(d, "the provider asks for PAP, and the dialer has no PAP name and password");
          send({protocol: "pap", code: "Authenticate-Request", id: 1, name: id.username, password: id.password});
        } else if (!d.cfg.chap?.password) return this.refuse(d, "the provider asks for CHAP, and the dialer has no CHAP password");
      }
      return;
    }
    if (m.protocol === "chap") {
      if (m.code === "Challenge") return send({protocol: "chap", code: "Response", id: m.id, name: d.cfg.chap?.hostname || this.hostname, value: md5Response(m.id, d.cfg.chap?.password ?? "", m.value)});
      if (m.code === "Success") return this.askAddress(d);
    }
    if (m.protocol === "pap" && m.code === "Authenticate-Ack") return this.askAddress(d);
    if ((m.protocol === "chap" && m.code === "Failure") || (m.protocol === "pap" && m.code === "Authenticate-Nak"))
      return this.refuse(d, "the provider refused the name or password");
    if (m.protocol !== "ipcp") return;
    if (m.code === "Configure-Nak") return send({protocol: "ipcp", code: "Configure-Request", id: m.id + 1, address: m.address});
    if (m.code === "Configure-Request") { s.peerAddress = m.address; send({...m, code: "Configure-Ack"}); }
    else if (m.code === "Configure-Ack") s.ip = m.address;
    if (s.ip && s.peerAddress && !s.up) this.up(d.iface, s.ip, s.peerAddress);
  }
  askAddress(d) {
    const s = d.iface.ppp;
    s.state = "addressing";
    this.control(d.port, s.server, s.session, {protocol: "ipcp", code: "Configure-Request", id: 1, address: "0.0.0.0"});
  }
  refuse(d, why) {
    const s = d.iface.ppp;
    s.failure = why;
    this.node.log("ppp", `${d.name}: ${why}`);
    this.control(d.port, s.server, s.session, {protocol: "lcp", code: "Terminate-Request", id: 2});
    this.hangUp(d, why, RETRY * 4);
  }
  hangUp(d, why, again) {
    const s = d.iface.ppp;
    if (s.session !== null && s.session !== undefined && this.linkUpPort(d.port)) this.discovery(d.port, s.server, {code: "PADT", session: s.session});
    this.down(d.iface);
    Object.assign(s, {state: "down", reason: why, session: null, server: null, lcp: {}});
    this.dialAfter(d, again);
  }

  // ---------------------------------------------------------------- the provider's side
  serve(port, mac, m) {
    for (const [key, x] of this.sessions) if (x.port === port && x.mac === mac) this.drop(key);
    const number = this.nextSession++, cfg = this.servers[port];
    let name; for (let k = 1; ; k++) if (!this.node.ifaces[name = `Virtual-Access${k}`]) break;
    const iface = this.node.addAddr(name, null, {ppp: {up: false, state: "negotiating", server: mac, session: number, port}});
    const session = {port, mac, number, iface, lcp: {}};
    this.sessions.set(`${port}|${mac}|${number}`, session);
    this.discovery(port, mac, {code: "PADS", session: number, service: m.service, hostUniq: m.hostUniq});
    this.control(port, mac, number, {protocol: "lcp", code: "Configure-Request", id: 1, mru: PPPOE_MTU, ...(cfg.auth ? {auth: cfg.auth} : {})});
  }
  serverPpp(session, cfg, m) {
    const send = ppp => this.control(session.port, session.mac, session.number, ppp);
    const accept = (name, ok, reply) => {
      session.user = name;
      send(reply);
      if (!ok) { this.node.log("ppp", `refused ${name}: wrong name or password`); send({protocol: "lcp", code: "Terminate-Request", id: 2}); }
      else session.authenticated = true;
    };
    const secret = name => Object.hasOwn(cfg.users || {}, name) ? cfg.users[name] : undefined;
    if (m.protocol === "lcp") {
      if (m.code === "Echo-Request") return send({...m, code: "Echo-Reply"});
      if (m.code === "Echo-Reply") { session.lcp.pending = 0; return; }
      if (m.code === "Configure-Request") { send({...m, code: "Configure-Ack"}); session.lcp.theirs = true; }
      else if (m.code === "Configure-Ack") session.lcp.mine = true;
      else if (m.code === "Terminate-Request") { send({protocol: "lcp", code: "Terminate-Ack", id: m.id}); return this.drop(`${session.port}|${session.mac}|${session.number}`); }
      else return;
      if (session.lcp.mine && session.lcp.theirs && !session.lcp.done) {
        session.lcp.done = true;
        const key = `${session.port}|${session.mac}|${session.number}`;
        lcpEcho(this.net, session.lcp, {alive: () => this.sessions.get(key) === session, send, fail: () => {
          this.node.log("ppp", `${session.iface.name}: the caller stopped answering`);
          send({protocol: "lcp", code: "Terminate-Request", id: 2});
          this.discovery(session.port, session.mac, {code: "PADT", session: session.number});
          this.drop(key);
        }});
      }
      if (session.lcp.mine && session.lcp.theirs && !session.challenge && cfg.auth === "chap") {
        session.challenge = toHex(md5(new TextEncoder().encode(`${this.hostname} ${session.mac} ${session.number}`)));
        send({protocol: "chap", code: "Challenge", id: session.number & 255, value: session.challenge, name: this.hostname});
      }
      return;
    }
    if (m.protocol === "chap" && m.code === "Response" && session.challenge) {
      const password = secret(m.name), ok = password !== undefined && md5Response(m.id, password, session.challenge) === m.value;
      return accept(m.name, ok, {protocol: "chap", code: ok ? "Success" : "Failure", id: m.id});
    }
    if (m.protocol === "pap" && m.code === "Authenticate-Request" && cfg.auth === "pap") {
      const ok = secret(m.name) !== undefined && secret(m.name) === m.password;
      return accept(m.name, ok, {protocol: "pap", code: ok ? "Authenticate-Ack" : "Authenticate-Nak", id: m.id});
    }
    if (m.protocol !== "ipcp" || (cfg.auth && !session.authenticated)) return;
    if (m.code === "Configure-Request") {
      session.address ??= this.lease(cfg);
      if (!session.address) { this.node.log("ppp", "no address left in the pool"); return send({protocol: "lcp", code: "Terminate-Request", id: 2}); }
      if (m.address !== session.address) return send({protocol: "ipcp", code: "Configure-Nak", id: m.id, address: session.address});
      send({...m, code: "Configure-Ack"});
      send({protocol: "ipcp", code: "Configure-Request", id: 1, address: cfg.address});
      session.acked = true;
    } else if (m.code === "Configure-Ack" && session.acked && !session.up) { session.up = true; this.up(session.iface, cfg.address, session.address); }
  }
  lease(cfg) {
    const used = new Set([...this.sessions.values()].map(s => s.address));
    const [first, last] = cfg.pool.map(ipToInt);
    for (let a = first; a <= last; a++) if (!used.has(intToIp(a >>> 0))) return intToIp(a >>> 0);
    return null;
  }
  drop(key) {
    const x = this.sessions.get(key);
    if (!x) return;
    this.sessions.delete(key);
    this.down(x.iface);
    delete this.node.ifaces[x.iface.name];
  }

  // ---------------------------------------------------------------- the interface
  up(iface, ip, peer) {
    const c = parseCidr(`${ip}/32`);
    Object.assign(iface, {ip, prefix: 32, net: c.net, mask: c.mask});
    Object.assign(iface.ppp, {up: true, state: "up", reason: null, failure: null, peer, mtu: Math.min(PPPOE_MTU, iface.ppp.peerMru ?? PPPOE_MTU)});
    this.node.log("ppp", `${iface.name} is up: ${ip}, the other end ${peer}`);
    this.node.linkChange(iface.name, true);
  }
  down(iface) {
    if (!iface.ppp.up) return;
    iface.ppp.up = false;
    delete iface.ip; delete iface.net; delete iface.mask; delete iface.prefix; delete iface.ppp.peer;
    this.node.log("ppp", `${iface.name} is down`);
    this.node.linkChange(iface.name, false);
  }
  /** A cable changed: sessions over that port end, and dialling starts again when it returns. */
  linkChange(port, up) {
    for (const [key, x] of [...this.sessions]) if (x.port === port && !up) this.drop(key);
    for (const d of this.dialers.values()) if (d.port === port && !d.other && !d.shut) {
      if (up) this.dialAfter(d, START);
      else { d.iface.ppp.session = null; this.down(d.iface); Object.assign(d.iface.ppp, {state: "down", reason: WHY.noCable, server: null, lcp: {}, attempt: d.iface.ppp.attempt + 1}); }
    }
  }
  mtuOf(iface) {
    const dialer = this.dialers.get(iface.name);
    return Math.min(dialer?.cfg.mtu ?? PPPOE_MTU, iface.ppp.mtu ?? PPPOE_MTU);
  }
  /** Send an IP packet out a dialer or a session interface, cutting it to the interface's MTU. */
  send(iface, ip) {
    const s = iface.ppp;
    if (!s.up) return;
    const mtu = this.mtuOf(iface);
    if (ipLength(ip) > mtu) {
      if (ip.df) { this.node.log("drop", `${ip.src} → ${ip.dst}: ${ipLength(ip)} bytes do not fit the ${mtu}-byte MTU of ${iface.name} and the packet may not be fragmented`); return this.node.icmpError(ip, 3, 4, null, {mtu}); }
      const id = this.net._fragId = (this.net._fragId || 0) + 1;
      for (const part of fragment(ip, mtu, id)) this.frame(iface, part);
      return;
    }
    this.frame(iface, ip);
  }
  frame(iface, ip) {
    const s = iface.ppp, port = s.port ?? this.dialers.get(iface.name)?.port, out = this.node.ifaces[port];
    if (out) this.node.send(port, {src: out.mac, dst: s.server, type: "pppoes", pppoe: {session: s.session}, proto: "ipv4", ip});
  }

  /** What `show pppoe session` reports. */
  describe() {
    const client = [...this.dialers.values()].map(d => ({interface: d.name, over: d.port, state: d.iface.ppp.state, reason: d.iface.ppp.reason,
      session: d.iface.ppp.session ?? null, address: d.iface.ip ?? null, peer: d.iface.ppp.peer ?? null, mtu: this.mtuOf(d.iface)}));
    const server = [...this.sessions.values()].map(x => ({interface: x.iface.name, over: x.port, state: x.up ? "up" : "negotiating", reason: null,
      session: x.number, address: x.address ?? null, mac: x.mac, user: x.user ?? null}));
    return [...client, ...server];
  }
}
