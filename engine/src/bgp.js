// BGP-4 (RFC 4271) on a router: eBGP and iBGP sessions over TCP port 179, `network` statements, path selection,
// written from the RFC and validated against FRRouting's bgpd in Linux namespaces (validate/bgp/). Nothing here is
// copied from any implementation.
//
//   - cfg: {asn, routerId?, networks: ["10.1.0.0/24"], timers?: {keepalive, hold, connect},
//           neighbors: [{ip, remoteAs, localPref?, med?, nextHopSelf?, updateSource?, ebgpMultihop?, passive?, timers?}]}. A passive neighbor never dials, it only accepts.
//           The router ID is `routerId`, else the highest loopback address, else the highest interface address. An eBGP neighbor's address has to be on a
//           connected network unless it has `ebgpMultihop` (the TTL of the session's packets). A neighbor in another AS is an eBGP peer, in our AS an iBGP peer.
//   - Messages (OPEN, KEEPALIVE, UPDATE, NOTIFICATION) ride the engine's TCP (tcp.js) as `tcp.data = {bgp: {...}}`.
//     Active peers start after one second. On a simultaneous boot routers stagger their first attempt by 0.1 s.
//     A failed connection is retried after `connect` seconds, or when an unreachable peer becomes reachable.
//   - Hold time is negotiated to the smaller of the two OPENs, keepalives go out every `keepalive` seconds (a third
//     of the hold time by default). An eBGP session over a directly connected cable ends at once when the cable
//     loses carrier; an iBGP one ends when the hold timer runs out.
//   - A `network` statement is advertised only while the router has that exact prefix in its table (connected,
//     static, OSPF or RIP). Origin IGP.
//   - Path selection (RFC 4271 9.1.2.2, with bgpd's tie-breaks): reachable next hop; highest local preference
//     (default 100); shortest AS path; lowest origin; lowest MED; eBGP over iBGP; if both are eBGP the older path; lowest router
//     ID; lowest peer address. MED (lower wins, compared only between paths from the same neighbor AS, a missing MED counts as 0; a neighbor's `med` sets it on everything sent to that peer, and a received MED goes to iBGP peers but not to other ASes), then as above. Weight, communities and other policy are not modeled.
//   - Advertising: the best path goes to every peer. A route learned from an iBGP peer does not go to another iBGP
//     peer or back to that peer. An eBGP route does go back to the eBGP peer it came from, and with that peer's own AS
//     in the path: bgpd does this too (no split horizon, no sender-side loop check), and the receiver drops it as a
//     loop. To an eBGP peer our AS is prepended, and the next hop becomes our address on that cable unless it already
//     is on the peer's subnet (third-party next hop), except when that next hop is the peer itself (a route sent back to its source carries our address). To an iBGP peer the next hop and AS path stay, and the local
//     preference is carried. A received path that holds our own AS is a loop and is not accepted.
//   - Installed in the forwarding table: the best path of each prefix that is not locally originated, with its next
//     hop resolved through the other routes (distance 20 for eBGP, 200 for iBGP).
import {bgpLength} from "./wire-routing.js";
import {ipToInt, parseCidr, inSubnet, addressList, onLink, sourceFor} from "./addr.js";
import {tcpListen, tcpConnect, tcpWrite, tcpClose, tcpAbort} from "./tcp.js";

const PORT = 179, ORIGIN = {igp: 0, egp: 1, incomplete: 2};
const cmpIp = (a, b) => ipToInt(a) - ipToInt(b);
const MSG_LEN = bgpLength;

export class Bgp {
  constructor(node, cfg) {
    this.node = node; this.net = node.net; this.asn = cfg.asn; this.cfgRouterId = cfg.routerId || null; this.rid = null;
    this.networks = (cfg.networks || []).map(c => parseCidr(c));
    this.timers = {keepalive: null, hold: 180, connect: 120, ...(cfg.timers || {})};
    this.peers = new Map();
    for (const n of cfg.neighbors || []) {
      const t = {...this.timers, ...(n.timers || {})}; if (t.keepalive == null) t.keepalive = Math.floor(t.hold / 3);
      this.peers.set(n.ip, {ip: n.ip, ebgpMultihop: n.ebgpMultihop, updateSource: n.updateSource, remoteAs: n.remoteAs, ebgp: n.remoteAs !== cfg.asn, localPref: n.localPref ?? null, med: n.med ?? null, nextHopSelf: !!n.nextHopSelf, passive: !!n.passive, t,
        state: "Idle", conn: null, cur: null, cands: [], initDone: false, connectAt: 0, rid: null, hold: null, keepalive: null, adjIn: new Map(), adjOut: new Map(), adjOutFrom: new Map(), gen: 0, timers: {}});
    }
    this.paths = new Map();   // cidr -> [path]; path {cidr, net, mask, len, from: peer ip | null, ebgp, rid, t, origin, asPath, nextHop, localPref}
    this.best = new Map();    // cidr -> best path
    this.started = false; this.advTimer = null; this.decTimer = null; this.rank = new Map(); this.rankN = 0; this.initTimer = null; this.initPending = new Map();
    this.keepaliveTimer = null;
  }
  log(ev, d) { this.node.log(ev, d); }
  _after(dt, fn) { const tok = {}; this.net._after(dt, () => { if (!this.retired && !tok.off) fn(); }, true); return tok; }
  _off(tok) { if (tok) tok.off = true; return null; }
  routerId() {
    if (this.rid) return this.rid;
    const preferred = this.cfgRouterId || this.node.loopbackId();
    if (preferred) return (this.rid = preferred);
    const ips = Object.values(this.node.ifaces).filter(i => i.ip).map(i => i.ip).sort(cmpIp);
    return ips.length ? (this.rid = ips[ips.length - 1]) : "0.0.0.0";   // no address yet: chosen when there is one
  }

  // ----- lifecycle -----
  start({stagger = this._stagger(), peerStarts = null} = {}) {
    if (this.started) return; this.started = true; this.routerId();
    tcpListen(this.node, PORT, conn => this._accept(conn));
    // `peerStarts`: when bgpd took the peer out of Idle (Idle to Connect in its log), a second or more after the peer was enabled.
    // Until then it refuses incoming connections, and the dialer tries again after its connect timer.
    for (const p of this.peers.values()) this._enable(p, stagger, peerStarts?.[p.ip]);
    this._scan();
  }
  _enable(p, stagger, at) {
    p.enabledAt = at ?? this.net.time + 1;
    const delay = p.enabledAt - this.net.time;
    if (!p.passive) this._arm(p, "connect", delay + stagger, () => this._connect(p));
    else this._after(delay, () => { if (p.state === "Idle") this._setState(p, "Active"); });
  }

  // ----- configuration changes -----
  /** Take changed `network` and `neighbor` statements without restarting: only a neighbor that is removed or moved to another AS
   *  loses its session. A new AS number or router ID restarts the process. New timers apply from the next session, as on real routers. */
  reconfigure(next) {
    if (next.asn !== this.asn || next.cfgRouterId !== this.cfgRouterId) return false;
    this.timers = next.timers;
    for (const n of this.networks) if (!next.networks.some(x => x.cidr === n.cidr)) this._removePath(n.cidr, null);
    this.networks = next.networks;
    for (const p of [...this.peers.values()]) if (next.peers.get(p.ip)?.remoteAs !== p.remoteAs || next.peers.get(p.ip)?.updateSource !== p.updateSource || next.peers.get(p.ip)?.ebgpMultihop !== p.ebgpMultihop) this._forget(p);
    for (const q of next.peers.values()) {
      const p = this.peers.get(q.ip);
      if (!p) { this.peers.set(q.ip, q); if (this.started) this._enable(q, 0); continue; }
      const dial = p.passive !== q.passive, pref = p.localPref !== q.localPref;
      Object.assign(p, {localPref: q.localPref, med: q.med, nextHopSelf: q.nextHopSelf, passive: q.passive, t: q.t});
      if (pref && p.ebgp) for (const [cidr, l] of this.paths) this.paths.set(cidr, l.map(x => x.from === p.ip ? {...x, localPref: p.localPref ?? 100} : x));
      if (dial && this.started && p.state !== "Established") { if (p.passive) this._disarm(p, "connect"); else this._retry(p, 0); }
    }
    if (this.started) { this._originate(); this._decide(); this._scheduleAdv(); }
    return true;
  }
  /** `no neighbor`: end its session (Cease, peer de-configured) and drop what it sent. */
  _forget(p) {
    if (p.state === "Established") this._send(p, {type: "notification", code: 6, sub: 3});
    for (const c of [...p.cands]) this._kill(p, c, true);
    if (p.cur) { p.cur.dead = true; this._down(p, true); }   // dead: what still arrives on that connection is nobody's
    for (const name of Object.keys(p.timers)) this._disarm(p, name);
    this.peers.delete(p.ip);
    this._scheduleKeepalives();
  }
  /** Give routers that boot together distinct first connection times. */
  _stagger() { const r = [...this.net.nodes.values()].filter(n => n.bgp); return 0.1 * (r.length - 1 - r.indexOf(this.node)); }
  _arm(p, name, dt, fn) { if (name === "connect") p.connectAt = this.net.time + dt; this._off(p.timers[name]); p.timers[name] = this._after(dt, fn); }
  _disarm(p, name) { p.timers[name] = this._off(p.timers[name]); }
  /** Every second: does a `network` prefix come or go, does a next hop become reachable or not. */
  _scan() { if (!this.started) return; this._originate(); this._after(1, () => this._scan()); }
  linkChange(ifname, up) {
    if (!this.started) return;
    const i = this.node.ifaces[ifname]; if (!i || !i.ip) return;
    for (const p of this.peers.values()) {
      if (!onLink(i, p.ip)) continue;
      if (up && p.waitingForRoute && this.node.route(p.ip, true)) this._retry(p, 0);
      if (!up && p.ebgp && p.state !== "Idle") {
        this.log("bgp", `${ifname} lost carrier: session with ${p.ip} ends`);
        this._down(p, false);
      }
    }
    this._originate();
  }

  /** Interfaces changed by configuration: a session whose update-source address is gone ends, and a neighbor that waited for
   *  its source or for a route is dialed at once. */
  interfacesChanged() {
    if (!this.started) return;
    for (const p of this.peers.values()) {
      if (p.updateSource && p.cur && this.node.ifaces[p.updateSource]?.ip !== p.cur.conn.laddr) this._down(p, false);
      else if (p.waitingForRoute && !p.cur) this._retry(p, 0);
    }
    this._originate();
  }

  // ----- sessions -----
  // If both ends dial around the same instant, a
  // pair usually opens two TCP connections: a connection collision (RFC 4271 6.8). Until an OPEN picks the survivor, a peer holds up to two
  // candidate connections in p.cands ({role: "out"|"in", conn, sent, parked, queue}). The survivor is the one opened by the router with the
  // higher BGP identifier; the other is closed quietly. A router that has not dialed yet parks an incoming connection: it sends no OPEN on it
  // and holds what arrives until its own dial, as bgpd does (its first OPEN goes out on the connection it opened itself).
  _setState(p, s) { if (p.state !== s) { this.log("bgp", `neighbor ${p.ip} (AS ${p.remoteAs}): ${p.state} → ${s}`); p.state = s; } }
  _kill(p, c, orderly, notify) {
    if (c.dead) return; if (notify && c.sent) this._sendOn(p, c, {type: "notification", code: 6, sub: 7});
    c.dead = true; p.cands = p.cands.filter(x => x !== c);
    if (c.conn) { if (orderly && this._cableUp(p)) tcpClose(c.conn); else tcpAbort(c.conn); }
  }
  _retry(p, dt) { if (p.passive) return; this._arm(p, "connect", dt, () => { if (p.state !== "Established" && !p.cur) { for (const c of [...p.cands]) this._kill(p, c, false); this._connect(p); } }); }
  /** An eBGP neighbor without ebgp-multihop has to be on a connected network (a loopback's own network is not one). */
  _allowed(p) {
    return !p.ebgp || !!p.ebgpMultihop || Object.values(this.node.ifaces).some(i =>
      !i.loopback && i.ip && this.node.linkUp(i) && (onLink(i, p.ip) || i.ppp?.peer === p.ip));
  }
  _connect(p) {
    if (p.state === "Established" || p.cur || p.cands.some(c => c.role === "out")) return;
    const source = this.node.ifaces[p.updateSource];
    p.waitingForRoute = !this._allowed(p) || !this.node.route(p.ip, true) || !!p.updateSource && (!source?.ip || !this.node.linkUp(source));
    if (p.waitingForRoute) {
      if (!p.cands.length) this._setState(p, "Active");
      this._retry(p, p.t.connect);
      return;
    }
    const c = {role: "out", conn: null, sent: false, parked: false, queue: [], dead: false};
    c.conn = tcpConnect(this.node, p.ip, PORT, (ev, n, data) => this._cevent(p, c, ev, data), {address: source?.ip, ttl: p.ebgp ? p.ebgpMultihop : undefined});
    if (!c.conn) { if (!p.cands.length) this._setState(p, "Active"); this._retry(p, p.t.connect); return; }
    p.cands.push(c); if (p.state === "Idle" || p.state === "Active") this._setState(p, "Connect");
    this._retry(p, p.t.connect);
    for (const o of [...p.cands]) if (o.parked) { o.parked = false; this._replay(p, o); }
  }
  _replay(p, c) { const q = c.queue; c.queue = []; for (const [ev, data] of q) { if (c.dead) break; this._cevent(p, c, ev, data); } }
  _accept(conn) {
    const p = this.peers.get(conn.raddr);
    // bgpd's socket accepts every connection: while the neighbor is still shut down (not yet enabled), it closes the connection at once, after the dialer's OPEN is already on its way
    if (!p || p.enabledAt > this.net.time) { conn.onEvent = ev => { if (ev === "connected") tcpClose(conn); }; return true; }
    if (!this._allowed(p) || p.cur || p.state === "Established" || p.cands.some(c => c.role === "in")) return false;
    if (p.ebgp) conn.ttl = p.ebgpMultihop;
    const c = {role: "in", conn, sent: false, parked: !p.passive && !p.cands.some(x => x.role === "out") && (p.state === "Idle") && p.connectAt - this.net.time <= 2, queue: [], dead: false};
    conn.onEvent = (ev, n, data) => this._cevent(p, c, ev, data);
    p.cands.push(c); if (p.state === "Idle" || p.state === "Active") this._setState(p, "Connect");
    return true;
  }
  _cevent(p, c, ev, data) {
    if (c.dead) return;
    if (ev === "expired") return this._gone(p, c);   // TCP gave up on a handshake the peer never finished, parked or not
    if (c.parked && ev !== "connected") { c.queue.push([ev, data]); return; }
    if (ev === "connected") {
      if (c.parked) return;
      if (c.role === "out" || !p.cands.some(x => x.role === "out")) this._disarm(p, "connect");
      this._openOn(p, c);
    }
    else if (ev === "data") { if (data && data.bgp) this._recv(p, c, data.bgp); }
    else if (ev === "eof" || ev === "reset") { if (p.cur === c) this._down(p, false); else this._gone(p, c); }
    else if (ev === "refused" || ev === "icmp") { if (p.cur === c) return; this._gone(p, c); }
  }
  _gone(p, c) {
    this._kill(p, c, false);
    if (!p.cur && !p.cands.length && p.state !== "Established") { this._setState(p, "Active"); this._retry(p, p.t.connect); }
  }
  // RFC 4271 section 8.2.2: a connection waiting for the peer's OPEN has a large hold timer (4 minutes), so one the peer has forgotten does not wait for ever
  _openOn(p, c) { if (c.sent) return; c.sent = true;
    this._after(240, () => { if (c.dead || p.cur === c || !p.cands.includes(c)) return; this.log("bgp", `neighbor ${p.ip}: no OPEN within 4 minutes`); this._sendOn(p, c, {type: "notification", code: 4, sub: 0}); this._gone(p, c); });
    this._sendOn(p, c, {type: "open", as: this.asn, hold: p.t.hold, routerId: this.routerId()}); if (p.state !== "OpenConfirm") this._setState(p, "OpenSent"); }
  _sendOn(p, c, m) { if (!c || !c.conn) return; this.log("bgp", `to ${p.ip}: ${m.type}${m.nlri && m.nlri.length ? " " + m.nlri.join(",") : ""}${m.withdrawn && m.withdrawn.length ? " withdraw " + m.withdrawn.join(",") : ""}`); m.sentAt = this.net.time; tcpWrite(c.conn, MSG_LEN(m), {bgp: m}); }
  _send(p, m) { this._sendOn(p, p.cur, m); }
  _recv(p, c, m) {
    this.log("bgp", `from ${p.ip}: ${m.type}`);
    if (m.type === "open") {
      if (p.cur && p.cur !== c) return;
      if (p.cur && p.state !== "OpenSent") return;
      if (m.as !== p.remoteAs) { this._openOn(p, c); this._sendOn(p, c, {type: "notification", code: 2, sub: 2}); p.cur = c; p.conn = c.conn; return this._down(p, true); }
      const other = p.cands.find(o => o !== c);
      if (other && !other.sent) this._kill(p, other, false);   // an attempt that never connected is no competitor
      else if (other) {
        const winner = ipToInt(this.routerId()) > ipToInt(m.routerId) ? "out" : "in";
        if (c.role !== winner) { this._kill(p, c, true, true); return; }
        this._kill(p, other, true, true);
      }
      this._openOn(p, c); p.cur = c; p.conn = c.conn; p.cands = [];
      p.rid = m.routerId; p.hold = Math.min(p.t.hold, m.hold); p.keepalive = Math.min(p.t.keepalive, Math.floor(p.hold / 3)) || 0;
      this._disarm(p, "connect");
      this._send(p, {type: "keepalive"}); this._setState(p, "OpenConfirm"); this._armHold(p);
      this._startKeepalives(p);
      return;
    }
    if (c !== p.cur) return;
    if (m.type === "notification") return this._down(p, false);
    if (m.type === "keepalive") {
      if (p.state === "OpenConfirm") {
        this._setState(p, "Established"); p.upAt = this.net.time; this._armHold(p);
        // FRR transfers an accepted connection to its configured peer here.
        if (c.role === "in") this._startKeepalives(p);
        this._initial(p);
      }
      else if (p.state === "Established") this._armHold(p);
    } else if (m.type === "update") {
      if (p.state !== "Established") return;
      this._armHold(p); this._update(p, m);
    }
  }
  /** bgpd sends its table 1.1 s after the router's first session is up (a 1 s coalescing timer plus two 50 ms work-queue passes; one more pass when
   *  a neighbor has an inbound policy), to every session that is up by then, each ended by an empty UPDATE (End-of-RIB). A session that comes up
   *  later has its own timer. */
  _initial(p) {
    p.initDone = false; this.initPending.set(p, p.cur);
    if (this.initTimer) return;
    const extra = [...this.peers.values()].some(x => x.localPref != null) ? 0.05 : 0;
    this.initTimer = this._after(1.1 + extra, () => {
      this.initTimer = null; const todo = [...this.initPending]; this.initPending.clear();
      for (const [q, cur] of todo) { if (q.cur !== cur || q.state !== "Established") continue; this._sendAll(q); this._send(q, {type: "update", withdrawn: [], nlri: [], eor: true}); q.initDone = true; }
    });
  }
  _armHold(p) { if (p.hold) this._arm(p, "hold", p.hold, () => { this.log("bgp", `neighbor ${p.ip}: hold timer expired`); this._send(p, {type: "notification", code: 4, sub: 0}); this._down(p, true); }); }
  _startKeepalives(p) {
    if (!p.keepalive) return;
    p.keepaliveAt = this.net.time + p.keepalive;
    this._scheduleKeepalives();
  }
  // One timer per router wakes at the earliest keepalive deadline and sends for the peers due then; every peer's keepalives are exactly one keepalive interval apart.
  _scheduleKeepalives() {
    this.keepaliveTimer = this._off(this.keepaliveTimer);
    const due = Math.min(...[...this.peers.values()].map(p => p.keepaliveAt ?? Infinity));
    if (!Number.isFinite(due)) return;
    this.keepaliveTimer = this._after(due - this.net.time, () => {
      for (const p of this.peers.values()) {
        if (p.keepaliveAt == null || p.keepaliveAt > this.net.time + 1e-9) continue;
        this._send(p, {type: "keepalive"});
        p.keepaliveAt = this.net.time + p.keepalive;
      }
      this._scheduleKeepalives();
    });
  }
  /** End a session: forget its routes, close the connection (FIN if the cable lets it out), retry later. */
  _down(p, close) {
    const had = p.state === "Established";
    this._disarm(p, "hold");
    p.keepaliveAt = null;
    this._scheduleKeepalives();
    this.initPending.delete(p);
    for (const c of [...p.cands]) this._kill(p, c, false);
    if (p.conn) { const c = p.conn; p.conn = null; p.cur = null; if (close && this._cableUp(p)) tcpClose(c); else tcpAbort(c); }   // with the cable out the closing segments cannot leave, and bgpd's socket does not send them when the cable returns
    p.cur = null; p.initDone = false;
    p.adjOut.clear(); p.adjOutFrom.clear(); p.rid = null;
    const lost = [...p.adjIn.keys()]; p.adjIn.clear();
    for (const cidr of lost) this._removePath(cidr, p.ip);
    this._setState(p, p.passive ? "Active" : "Idle");
    this._retry(p, 1);
    if (had || lost.length) this._decide();
  }
  _cableUp(p) { const r = this.node.route(p.ip, true); const i = r && this.node.ifaces[r.iface]; return !!(i && i.link && i.link.up); }

  // ----- tables -----
  _removePath(cidr, from) {
    const l = (this.paths.get(cidr) || []).filter(x => x.from !== from);
    if (l.length) this.paths.set(cidr, l); else this.paths.delete(cidr);
  }
  _addPath(path) {
    // an unchanged re-advertisement keeps the path's age (it still counts as the oldest for the tie-break), as in bgpd
    const old = (this.paths.get(path.cidr) || []).find(x => x.from === path.from);
    if (old && old.origin === path.origin && old.nextHop === path.nextHop && old.localPref === path.localPref && old.ebgp === path.ebgp && old.rid === path.rid && JSON.stringify(old.asPath) === JSON.stringify(path.asPath)) path.t = old.t;
    this._removePath(path.cidr, path.from); this.paths.set(path.cidr, [...(this.paths.get(path.cidr) || []), path]); }
  /** A prefix with the exact length is in the router's table (not through BGP). */
  _inTable(n) {
    return this.node.routingTable(true).some(r => r.net === n.net && r.mask === n.mask);
  }
  _originate() {
    let changed = false;
    for (const n of this.networks) {
      const have = (this.paths.get(n.cidr) || []).some(x => x.from === null), want = this._inTable(n);
      if (want && !have) { this._addPath({cidr: n.cidr, net: n.net, mask: n.mask, len: n.prefix, from: null, ebgp: false, rid: this.routerId(), t: this.net.time, origin: "igp", asPath: [], nextHop: "0.0.0.0", localPref: 100}); changed = true; }
      if (!want && have) { this._removePath(n.cidr, null); changed = true; }
    }
    // a path whose next hop became (un)reachable changes validity
    if (changed || this._validityChanged()) this._decide();
  }
  _reachable(p) { return p.from === null || !!this.node.route(p.nextHop, true); }
  _validityChanged() { for (const [cidr, b] of this.best) if (!this._reachable(b)) return true; for (const l of this.paths.values()) for (const p of l) if (this._reachable(p) !== (p.valid !== false)) return true; return false; }
  _update(p, m) {
    let changed = false;
    for (const cidr of m.withdrawn || []) if (p.adjIn.delete(cidr)) { this._removePath(cidr, p.ip); changed = true; }
    if (m.nlri && m.nlri.length) {
      const a = m.attrs;
      for (const cidr of m.nlri) {
        if (a.asPath.includes(this.asn)) {                  // our own AS in the path: a loop, treated as a withdrawal
          if (p.adjIn.delete(cidr)) { this._removePath(cidr, p.ip); changed = true; } continue;
        }
        const c = parseCidr(cidr); p.adjIn.set(cidr, true); this.rank.set(cidr, ++this.rankN);
        this._addPath({cidr, net: c.net, mask: c.mask, len: c.prefix, from: p.ip, ebgp: p.ebgp, rid: p.rid, t: this.net.time, origin: a.origin, asPath: [...a.asPath],
          nextHop: a.nextHop, med: a.med ?? 0, localPref: p.ebgp ? (p.localPref ?? 100) : (a.localPref ?? 100)});
        changed = true;
      }
    }
    if (changed) this._decide();
  }
  /** RFC 4271 9.1.2.2 with bgpd's tie-breaks: negative when a is better than b. */
  _cmp(a, b) {
    return (b.localPref - a.localPref) || (a.asPath.length - b.asPath.length) || (ORIGIN[a.origin] - ORIGIN[b.origin]) || (a.asPath[0] === b.asPath[0] ? (a.med ?? 0) - (b.med ?? 0) : 0) || ((a.ebgp ? 0 : 1) - (b.ebgp ? 0 : 1))
      || ((a.ebgp && b.ebgp) ? a.t - b.t : 0) || cmpIp(a.rid, b.rid) || (a.from === null ? -1 : b.from === null ? 1 : cmpIp(a.from, b.from));
  }
  /** bgpd runs best-path selection from a work queue that holds each batch for 50 ms; routes received (or lost) within that time are decided together. */
  _decide() { if (this.decTimer) return; this.decTimer = this._after(0.05, () => { this.decTimer = null; this._decideNow(); }); }
  _decideNow() {
    const before = new Map(this.best); this.best = new Map();
    for (const [cidr, l] of this.paths) {
      for (const p of l) p.valid = this._reachable(p);
      const ok = l.filter(p => p.valid).sort((a, b) => this._cmp(a, b));
      if (ok.length) this.best.set(cidr, ok[0]);
    }
    let diff = before.size !== this.best.size;
    for (const [cidr, b] of this.best) if (before.get(cidr) !== b) diff = true;
    if (diff) { this.log("bgp", `best paths: ${[...this.best.keys()].sort().join(", ") || "none"}`); this._scheduleAdv(); }
  }

  // ----- advertising -----
  // Updates go out 0.01 s after the best paths change (batching, and so every route changed in the same event is sent together). The advertisement interval itself is 0, as in recent FRR for eBGP and iBGP.
  _scheduleAdv() { if (this.advTimer) return; this.advTimer = this._after(0.01, () => { this.advTimer = null; for (const p of this.peers.values()) if (p.state === "Established" && p.initDone) this._sendAll(p); }); }
  _export(p, b) {
    if (b.from === p.ip && !p.ebgp) return null;       // iBGP: never back to the peer it came from. eBGP: ospf-style split horizon is not applied (bgpd sends it back, with the peer's own AS in the path; the peer drops it as a loop)
    if (!p.ebgp && b.from !== null && !b.ebgp && this.peers.get(b.from) && !this.peers.get(b.from).ebgp) return null;   // iBGP to iBGP: no
    const r = this.node.route(p.ip, true);
    if (!r && (p.ebgp || !p.cur)) return null;
    const mine = r && !p.updateSource ? sourceFor(this.node.ifaces[r.iface], r.nextHop) : p.cur.conn.laddr;   // an iBGP session outlives a cable cut until the hold timer expires: what it was told stays announced, and bgpd keeps using the session's own address
    const i = r && this.node.ifaces[r.iface];
    if (p.ebgp) {
      const third = b.from !== null && !p.nextHopSelf && b.nextHop !== p.ip && addressList(i).some(a => inSubnet(p.ip, a.net, a.mask) && inSubnet(b.nextHop, a.net, a.mask));
      return {origin: b.origin, asPath: [this.asn, ...b.asPath], nextHop: third ? b.nextHop : mine, ...(p.med != null ? {med: p.med} : {})};   // MED is not passed on to another AS: only the one a peer's out policy sets
    }
    return {origin: b.origin, asPath: [...b.asPath], nextHop: b.from === null || p.nextHopSelf ? mine : b.nextHop, localPref: b.localPref, ...(p.med != null ? {med: p.med} : b.med ? {med: b.med} : {})};
  }
  _sendAll(p) {
    const want = new Map();
    const via = new Map();
    for (const [cidr, b] of this.best) { const a = this._export(p, b); if (a) { want.set(cidr, JSON.stringify(a)); via.set(cidr, b.from); } }
    const withdrawn = [...p.adjOut.keys()].filter(c => !want.has(c)).sort();
    if (withdrawn.length) { for (const c of withdrawn) { p.adjOut.delete(c); p.adjOutFrom.delete(c); } this._send(p, {type: "update", withdrawn, nlri: []}); }
    const groups = new Map();
    // bgpd announces again whenever the best path changes to one learned from another neighbor, even if the attributes it sends are the same as before
    for (const [cidr, sig] of [...want].sort((a, b) => ((this.rank.get(a[0]) || 0) - (this.rank.get(b[0]) || 0)) || (a[0] < b[0] ? -1 : 1))) if (p.adjOut.get(cidr) !== sig || p.adjOutFrom.get(cidr) !== via.get(cidr)) { p.adjOut.set(cidr, sig); p.adjOutFrom.set(cidr, via.get(cidr)); (groups.get(sig) || groups.set(sig, []).get(sig)).push(cidr); }
    for (const [sig, nlri] of groups) this._send(p, {type: "update", withdrawn: [], attrs: JSON.parse(sig), nlri});
  }

  // ----- forwarding table and reports -----
  fib() {
    const out = [];
    for (const b of this.best.values()) {
      if (b.from === null) continue;
      const r = this.node.route(b.nextHop, true); if (!r) continue;
      out.push({cidr: b.cidr, net: b.net, len: b.len, mask: b.mask, iface: r.iface, gw: r.nextHop, ebgp: b.ebgp, asPath: b.asPath});
    }
    return out;
  }
  neighbors() {
    return [...this.peers.values()].sort((a, b) => cmpIp(a.ip, b.ip)).map(p => ({ip: p.ip, remoteAs: p.remoteAs, state: p.state, routerId: p.rid, received: p.adjIn.size, advertised: p.adjOut.size,
      external: p.ebgp, upSeconds: p.state === "Established" && p.upAt !== undefined ? Math.max(0, Math.round(this.net.time - p.upAt)) : null,
      holdTime: p.state === "Established" ? p.hold : null, keepalive: p.state === "Established" ? p.keepalive : null, configuredHold: p.t.hold, configuredKeepalive: p.t.keepalive,
      nextHopSelf: p.nextHopSelf, passive: p.passive, localPref: p.localPref, med: p.med}));
  }
  /** clear ip bgp: end each Established session (all, or the one with this address) with a Cease / administrative reset NOTIFICATION; the dialing end reconnects a second later.
   *  Returns how many neighbors were reset, or null when no neighbor has that address. */
  reset(ip = null) {
    const list = [...this.peers.values()].filter(p => !ip || p.ip === ip);
    if (!list.length) return null;
    for (const p of list) {
      if (p.state === "Established") { this._send(p, {type: "notification", code: 6, sub: 4}); this._down(p, true); }
      this._retry(p, 1);
    }
    return list.length;
  }
  describe() {
    const out = [];
    for (const [cidr, l] of this.paths) for (const p of l)
      out.push({prefix: cidr, from: p.from || "local", best: this.best.get(cidr) === p, valid: p.valid !== false, nextHop: p.nextHop, asPath: p.asPath.join(" "), origin: p.origin, localPref: p.localPref, med: p.med ?? 0});
    return out.sort((a, b) => ipToInt(a.prefix.split("/")[0]) - ipToInt(b.prefix.split("/")[0]) || (a.prefix < b.prefix ? -1 : a.prefix > b.prefix ? 1 : 0) || (a.from < b.from ? -1 : 1));
  }
}
