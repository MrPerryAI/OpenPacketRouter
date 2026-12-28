// EIGRP for IPv4 on a router: neighbors, the DUAL topology table, feasible successors and queries.
// A teaching model of Cisco's protocol, written from its published description (RFC 7868 and the Cisco documentation).
// FRRouting's eigrpd is partial, so this is covered by unit tests (engine/test/eigrp.test.js); see validate/eigrp/README.md.
//
//   - A router runs EIGRP on the interfaces its `networks` statements cover (address + wildcard mask; a bare address
//     means its classful network). Their subnets are advertised. A passive interface is advertised but sends no hellos.
//   - Hellos go to 224.0.0.10 (IP protocol 88) every `hello` seconds (5); a neighbor is lost after `hold` seconds (15)
//     of silence, on carrier loss, or when its K values or AS number differ (it is never accepted then).
//   - Metric = 256 * (K1 * 10^7/minimum-bandwidth + K3 * total-delay), delay in tens of microseconds. With the default
//     K values (1, 0, 1, 0, 0) a FastEthernet link alone is 28160. K2, K4 and K5 are computed with load 1 and
//     reliability 255, the values an idle interface reports.
//   - DUAL: a path is a feasible successor when the neighbor's own distance (reported distance) is below our feasible
//     distance. When the best path is lost and a feasible successor exists, it takes over at once with no query. When none
//     exists the prefix goes active: queries to every neighbor, wait for every reply, then pick the best path.
//   - Updates, queries and replies are acknowledged and retransmitted (every 2 s, 16 times, then the neighbor is reset).
//
// Redistribution: `redistribute` (static, connected, ospf, rip, bgp) makes those routes external EIGRP routes with a seed metric (distance 170 on the routers that learn them);
// the other direction (into OSPF) is in ospf.js.
//
// Simplifications: updates and queries are unicast to each neighbor (Cisco multicasts updates); the Init handshake is one
// step; no stuck-in-active timer; auto-summary advertises the classful summary but installs no Null0 route.
//
// Load sharing: every installed path carries traffic (IpNode.route in network.js), at most `maximumPaths` of them, best first.
// Each source and destination pair stays on one path, never packet by packet (the default of both Linux's multipath hash and
// IOS's CEF). With `variance`, a path's share of the pairs is the worst installed metric divided by its own, rounded down
// (IOS `traffic-share balanced`, from memory). The choice is seeded with the router ID, so it is not eigrpd's or a real
// router's choice for a given pair.

import {intToIp, ipToInt, maskOf, parseCidr, inSubnet, addressList} from "./addr.js";
import {ifaceMtu} from "./gre.js";
import {eigrpLength} from "./wire-routing.js";

export const EIGRP_GROUP = "224.0.0.10", EIGRP_MAC = "01:00:5e:00:00:0a";
export const EIGRP_DEFAULTS = {hello: 5, hold: 15, k: [1, 0, 1, 0, 0], variance: 1, maximumPaths: 4, rto: 2, maxTries: 16};
const UNREACHABLE = Infinity;
const key = (net, len) => `${intToIp(net)}/${len}`;
const majorLen = n => n < 0x80000000 ? 8 : n < 0xc0000000 ? 16 : 24;

/** Composite metric of a path vector {bw (kbit/s), delay (tens of microseconds)}. */
export function eigrpMetric(v, k = EIGRP_DEFAULTS.k) {
  if (v.delay === UNREACHABLE) return UNREACHABLE;
  const [k1, k2, k3, k4, k5] = k, bw = Math.floor(1e7 / v.bw);
  let m = k1 * bw + Math.floor(k2 * bw / (256 - 1)) + k3 * v.delay;
  if (k5) m = Math.floor(m * k5 / (255 + k4));
  return 256 * m;
}
/** Default interface bandwidth (kbit/s) and delay (microseconds) as Cisco reports them. */
export function eigrpInterfaceDefaults(a, link) {
  if (a.loopback) return {bw: 8000000, delay: 5000};
  if (a.tunnel) return {bw: 100, delay: 50000};
  if (a.serial) return {bw: Math.floor((link?.serial?.clockRate ?? a.serial.clockRate ?? 1544000) / 1000), delay: 20000};
  const mbit = a.ethernet?.speed ?? 1000;
  return {bw: mbit * 1000, delay: mbit <= 10 ? 1000 : mbit <= 100 ? 100 : 10};
}

export class Eigrp {
  /** cfg: {asn, routerId?, networks: [{network, wildcard?} | "a.b.c.d/len" | ifname], passive?: [ifname], passiveDefault?, k?: [k1..k5],
   *        autoSummary?, variance?, maximumPaths?, interfaces?: {ifname: {hello, hold, bandwidth, delay}},
   *        mode?: "named", name?: the named-mode instance name (the same protocol, configured differently)} */
  constructor(node, cfg) {
    this.node = node; this.net = node.net; this.cfg = cfg;
    this.asn = cfg.asn; this.mode = cfg.mode || "classic"; this.name = cfg.name || null;
    this.k = cfg.k || EIGRP_DEFAULTS.k;
    this.variance = cfg.variance ?? EIGRP_DEFAULTS.variance; this.maximumPaths = cfg.maximumPaths ?? EIGRP_DEFAULTS.maximumPaths;
    this.autoSummary = !!cfg.autoSummary;
    this.networks = (cfg.networks || []).map(x => typeof x === "string" ? (/^\d+\.\d+\.\d+\.\d+\/\d+$/.test(x) ? (c => ({net: c.net, mask: c.mask}))(parseCidr(x)) : x)
      : (m => ({net: (ipToInt(x.network) & m) >>> 0, mask: m}))(x.wildcard === undefined ? maskOf(majorLen(ipToInt(x.network))) : (~ipToInt(x.wildcard)) >>> 0));
    this.opts = cfg.interfaces || {};
    this.passive = new Set(cfg.passive || []);
    this.ifs = new Map();        // ifname -> {name, ip, net, prefix, bw, delay, hello, hold, passive, nbrs: Map(ip -> nbr), tHello}
    this.topo = new Map();       // "a.b.c.d/len" -> {net, len, cidr, paths: Map(neighborIp | "connected" -> path), fd, state, replies, origins, advertised}
    this.redist = [...(cfg.redistribute || [])].sort((a, b) => (b.source === "connected") - (a.source === "connected"));   // a subnet named twice takes the metric of `connected`
    this.defaultMetric = cfg.defaultMetric || null;
    this.ext = new Map();        // "a.b.c.d/len" -> {net, len, v}: routes of other protocols this router redistributes (they are external: distance 170)
    this.started = false; this.seqOut = 0;
  }

  // ----- helpers -----
  log(ev, d) { this.node.log(ev, d); }
  _after(dt, fn) { const tok = {}; this.net._after(dt, () => { if (!this.retired && !tok.off) fn(); }, true); return tok; }
  _off(tok) { if (tok) tok.off = true; return null; }
  /** Chosen once, when the process first has an address to choose from, and kept until it restarts. */
  routerId() {
    this.rid ??= this.cfg.routerId || this.node.loopbackId() || Object.values(this.node.ifaces).filter(i => i.ip && !i.adminDown).map(i => i.ip).sort((a, b) => ipToInt(b) - ipToInt(a))[0];
    return this.rid ?? "0.0.0.0";
  }
  _up(ifname) { const i = this.node.ifaces[ifname]; return !!(i && i.ip && this.node.linkUp(i)); }
  enabled(ifname) {
    const i = this.node.ifaces[ifname]; if (!i || !i.ip) return false;
    return this.networks.some(n => typeof n === "string" ? n === ifname : ((ipToInt(i.ip) & n.mask) >>> 0) === n.net);
  }
  joined(ifname) { return this.ifs.has(ifname); }
  /** A further address of an interface is advertised (never used for a neighbor) when a `network` statement covers it. */
  covers(ifname, a) { return this.networks.some(n => typeof n === "string" ? n === ifname : ((ipToInt(a.ip) & n.mask) >>> 0) === n.net); }
  _extra(a) { return (a.secondaries || []).filter(x => this.covers(a.name, x)).map(x => ({net: x.net, prefix: x.prefix})); }
  /** The further addresses, or the statements that cover them, changed while EIGRP runs. */
  syncAddresses() {
    if (!this.started) return;
    for (const i of this.ifs.values()) {
      const a = this.node.ifaces[i.name]; if (!a) continue;
      const was = i.extra, now = this._extra(a);
      i.extra = now;
      for (const x of [...was, ...now]) this._recompute(key(x.net, x.prefix), {net: x.net, len: x.prefix});
    }
    if (this.redist.length) this._scanExternals();
  }
  dist(v) { return eigrpMetric(v, this.k); }

  // ----- lifecycle -----
  restart() {
    this.shutdown();
    this.retired = true; // outstanding callbacks belong to the old process
    this.node.eigrp = new Eigrp(this.node, this.cfg);
    this.node.eigrp.start();
  }
  start() {
    if (this.started) return; this.started = true; this.routerId();
    for (const ifname of Object.keys(this.node.ifaces).sort()) if (this.enabled(ifname) && this._up(ifname)) this._ifUp(ifname);
    if (this.redist.length) this._scanExternals();
  }
  /** The settings of one interface, from the configuration. */
  _params(ifname) {
    const a = this.node.ifaces[ifname], o = this.opts[ifname] || {}, d = eigrpInterfaceDefaults(a, a.link);
    const parent = a.parent ? this.node.ifaces[a.parent] : a;
    const dd = a.parent ? eigrpInterfaceDefaults(parent, parent.link) : d;
    return {name: ifname, ip: a.ip, net: a.net, mask: a.mask, prefix: a.prefix, extra: this._extra(a), bw: o.bandwidth ?? this.node.bandwidth?.[ifname] ?? dd.bw, delay: Math.round((o.delay ?? dd.delay) / 10) === 0 ? 1 : (o.delay ?? dd.delay) / 10,
      hello: o.hello ?? EIGRP_DEFAULTS.hello, hold: o.hold ?? EIGRP_DEFAULTS.hold,
      passive: !!this.node.ifaces[ifname].loopback || this.passive.has(ifname) || !!(this.cfg.passiveDefault && !(this.cfg.noPassive || []).includes(ifname))};
  }
  _ifUp(ifname) {
    const i = {...this._params(ifname), nbrs: new Map(), tHello: null};
    this.ifs.set(ifname, i);
    this.log("eigrp", `${ifname} (${i.ip}/${i.prefix}) runs EIGRP ${this.asn}${i.passive ? " as a passive interface: no hellos" : `: hello ${i.hello} s, hold ${i.hold} s`}`);
    for (const x of [i, ...i.extra]) this._recompute(key(x.net, x.prefix), {net: x.net, len: x.prefix});
    if (!i.passive) { this._hello(i); }
  }
  _ifDown(i) {
    this._off(i.tHello);
    this.ifs.delete(i.name);
    for (const n of [...i.nbrs.values()]) this._nbrDown(i, n, "carrier lost");
    for (const x of [i, ...i.extra]) this._recompute(key(x.net, x.prefix), {net: x.net, len: x.prefix});
  }
  linkChange(ifname, up) {
    if (!this.started || !this.enabled(ifname)) return;
    if (up) { if (!this.ifs.has(ifname)) this._ifUp(ifname); return; }
    const i = this.ifs.get(ifname); if (!i) return;
    this.log("eigrp", `${ifname} lost carrier: its neighbors are gone`);
    this._ifDown(i);
  }

  // ----- configuration changes -----
  /** Take a changed configuration (`next`: a process parsed from it) without restarting. False when a real router restarts the
   *  neighbor relations for it anyway: AS number, router ID, K values, classic or named mode. */
  reconfigure(next) {
    if (next.asn !== this.asn || next.mode !== this.mode || next.name !== this.name || next.cfg.routerId !== this.cfg.routerId || next.k.join() !== this.k.join()) return false;
    const resync = next.autoSummary !== this.autoSummary;
    for (const k of ["cfg", "networks", "opts", "passive", "variance", "maximumPaths", "autoSummary", "redist", "defaultMetric"]) this[k] = next[k];
    if (!this.started) return true;
    for (const i of [...this.ifs.values()]) {
      const want = this.enabled(i.name) && this._up(i.name) ? this._params(i.name) : null;
      if (!want || want.bw !== i.bw || want.delay !== i.delay) { this._goodbye(i); this._ifDown(i); continue; }
      const hellos = !want.passive && (i.passive || want.hello !== i.hello || want.hold !== i.hold);
      const drop = (want.passive && !i.passive) || resync;
      if (drop) this._goodbye(i);
      Object.assign(i, {passive: want.passive, hello: want.hello, hold: want.hold});
      if (i.passive) i.tHello = this._off(i.tHello);
      if (drop) for (const n of [...i.nbrs.values()]) this._nbrDown(i, n, "configuration changed");
      if (hellos) this._hello(i);
    }
    for (const ifname of Object.keys(this.node.ifaces).sort()) if (!this.ifs.has(ifname) && this.enabled(ifname) && this._up(ifname)) this._ifUp(ifname);
    if (this.redist.length || this.ext.size) this._scanExternals();
    if (!this.redist.length) this.tScan = this._off(this.tScan);
    this.syncAddresses();
    for (const t of [...this.topo.values()]) if (!t.dead) this._recompute(t.cidr, t);
    return true;
  }
  /** The process is going away: tell the neighbors, so they do not wait for the hold time. */
  shutdown() { for (const i of this.ifs.values()) this._goodbye(i); }
  _goodbye(i) { if (!i.passive) this._multicast(i, {op: "hello", goodbye: true, hold: i.hold}); }

  // ----- hellos and neighbors -----
  _hello(i) {
    this._off(i.tHello);
    this._multicast(i, {op: "hello", hold: i.hold});
    i.tHello = this._after(i.hello, () => this._hello(i));
  }
  _multicast(i, body) {
    const a = this.node.ifaces[i.name];
    const eigrp = {asn: this.asn, k: [...this.k], routerId: this.routerId(), ...body};
    this.node.send(i.name, {src: a.mac, dst: EIGRP_MAC, type: "ipv4", ip: {src: i.ip, dst: EIGRP_GROUP, ttl: 1, proto: "eigrp", eigrp}});
  }
  _unicast(i, to, body) {
    const eigrp = {asn: this.asn, k: [...this.k], routerId: this.routerId(), ...body};
    this.node.out({iface: i.name, nextHop: to}, {src: i.ip, dst: to, ttl: 1, proto: "eigrp", eigrp}, false);
  }
  receive(ifname, p) {
    const e = p.eigrp, i = this.ifs.get(ifname);
    if (!e || !i || this.node.owns(p.src)) return;
    if (e.asn !== this.asn) return;
    if (!inSubnet(p.src, i.net, ipToInt(intToIp(i.mask)))) { this.log("eigrp-drop", `${e.op} from ${p.src}: not on ${ifname}'s subnet`); return; }
    if (e.op === "hello") return this._onHello(i, p, e);
    let n = i.nbrs.get(p.src); if (!n) return;
    if (e.op === "update" && e.init && n.initSeen !== e.initId) {
      if (n.initSeen !== undefined && !e.answer) {      // a second start-up update: the neighbor restarted and lost our table (one that only answers our own restart is not another restart)
        this._nbrDown(i, n, "it restarted");
        n = this._addNbr(i, p.src, e.routerId, n.hold, true);
      }
      n.initSeen = e.initId; n.seqIn = e.seq - 1;
    }
    this._refreshHold(i, n);
    if (e.ack) this._onAck(i, n, e.ack);
    if (e.op === "ack") return;
    this._unicast(i, n.ip, {op: "ack", ack: e.seq});
    if (e.seq <= n.seqIn) return;                       // a retransmission we already handled
    n.seqIn = e.seq;
    if (e.op === "update") this._onUpdate(i, n, e);
    else if (e.op === "query") this._onQuery(i, n, e);
    else if (e.op === "reply") this._onReply(i, n, e);
  }
  _onHello(i, p, e) {
    if (i.passive) return;
    if (e.k.join() !== this.k.join()) { this.log("eigrp-drop", `hello from ${p.src}: K values ${e.k.join(",")} differ from ours ${this.k.join(",")}`); return; }
    const n = i.nbrs.get(p.src);
    if (e.goodbye) { if (n) this._nbrDown(i, n, "it said goodbye"); return; }
    if (n) { this._refreshHold(i, n, e.hold); return; }
    this._addNbr(i, p.src, e.routerId, e.hold);
  }
  _addNbr(i, ip, rid, hold, answer = false) {
    const n = {ip, rid, iface: i.name, hold, up: this.net.time, seqIn: 0, tHold: null, out: [], srtt: 0, rto: 0, sentSeq: 0, lastSent: 0};
    i.nbrs.set(ip, n); this._refreshHold(i, n, hold);
    this.log("eigrp", `new neighbor ${ip} on ${i.name}`);
    this._hello(i);                                     // let it hear us now rather than at the next interval
    this._sendFull(i, n, answer);
    return n;
  }
  _refreshHold(i, n, hold) {
    if (hold !== undefined) n.hold = hold;
    n.tHold = this._off(n.tHold);
    n.tHold = this._after(n.hold, () => { this.log("eigrp", `neighbor ${n.ip} on ${i.name}: hold time expired`); this._nbrDown(i, n, "hold time expired"); });
  }
  _nbrDown(i, n, why) {
    if (i.nbrs.get(n.ip) !== n) return;
    this._off(n.tHold); n.dead = true; for (const o of n.out) this._off(o.tRto);
    i.nbrs.delete(n.ip);
    this.log("eigrp", `neighbor ${n.ip} on ${i.name} is down: ${why}`);
    for (const t of [...this.topo.values()]) {
      const had = t.paths.delete(n.ip), waiting = t.state === "active" && t.replies.delete(n.ip);
      if (had || waiting) this._recompute(t.cidr, t);
    }
  }

  // ----- reliable delivery -----
  /** Put an update, query or reply in the neighbor's queue. Reliable transport has one packet on the way at a time, and as eigrpd does,
   *  what has to wait is gathered: entries join a packet of the same kind that has not left yet, up to the interface's MTU. So that the
   *  changes one event causes all find each other, a packet at the head of an empty queue leaves when the event has been handled. */
  _send(i, n, body) {
    const room = ifaceMtu(this.node.ifaces[i.name]) - 20;
    const {init, initId, answer, entries, ...rest} = body;              // only the first packet of a start-up update says it is one
    let first = init ? this._queue(i, n, {...body, entries: []}) : null;
    for (const e of entries) {
      let o = first || this._waiting(n, body.op, e);
      const size = eigrpLength({entries: [e]}) - 20;
      // eigrpd starts a new packet when an internal route of the largest size (29 bytes) might not fit
      if (!o || o.pkt.entries.length && o.length + Math.max(29, size) > room) o = this._queue(i, n, {...rest, entries: []});
      o.pkt.entries.push(e); o.length += size;
      if (first) first = o;
    }
  }
  /** The waiting packet an entry may join: the newest of its kind, unless a later packet says something about the same prefix (news about
   *  one prefix must arrive in the order it was said). */
  _waiting(n, op, e) {
    for (let k = n.out.length - 1; k >= 0; k--) {
      const o = n.out[k];
      if (o.tries) break;
      if (o.pkt.op === op && !o.pkt.init) return o;
      if (o.pkt.entries.some(x => x.net === e.net && x.len === e.len)) break;
    }
    return null;
  }
  _queue(i, n, body) {
    const seq = ++n.sentSeq, o = {seq, pkt: {...body, seq}, length: 20, tries: 0, tRto: null, at: 0};
    n.out.push(o);
    if (n.out[0] === o) this._after(0, () => { if (n.out[0] === o && !o.tries) this._tx(i, n, o); });
    return o;
  }
  _tx(i, n, o) {
    if (n.dead) return;
    if (++o.tries > EIGRP_DEFAULTS.maxTries) { this._nbrDown(i, n, "retry limit exceeded"); return; }
    o.at = this.net.time;
    this._unicast(i, n.ip, o.pkt);
    o.tRto = this._after(EIGRP_DEFAULTS.rto, () => this._tx(i, n, o));
  }
  _onAck(i, n, seq) {
    const now = this.net.time;
    for (const o of [...n.out]) if (o.seq <= seq) {
      this._off(o.tRto); n.out.splice(n.out.indexOf(o), 1);
      if (o.tries === 1) { const ms = Math.max(1, Math.round((now - o.at) * 1000)); n.srtt = n.srtt ? Math.round(n.srtt * 7 / 8 + ms / 8) : ms; n.rto = Math.max(200, n.srtt * 6); }
    }
    if (n.out.length && !n.out[0].tries) this._tx(i, n, n.out[0]);
  }


  // ----- redistribution -----
  /** Every second, and when a cable changes: the routes of the sources named in `redistribute` become (or stop being) external routes of this router. */
  _scanExternals() {
    if (!this.started) return;
    const want = new Map(), table = this.node.routingTable();
    for (const r of this.redist) {
      const m = r.metric || this.defaultMetric; if (!m) continue;      // a route with no metric to start from is not redistributed
      const v = {bw: m[0], delay: m[1], hops: 0};
      const add = (net, len) => { const k = key(net, len); if (!want.has(k) && !this._ownInterface(net, len)) want.set(k, {net, len, v, source: r.source}); };
      if (r.source === "connected") { for (const [name, a] of Object.entries(this.node.ifaces)) if (a.ip && this.node.linkUp(a)) for (const x of addressList(a)) if (!(this.enabled(name) && (x === a || this.covers(name, x)))) add(x.net, x.prefix); }
      else {
        for (const x of table) if (x.protocol === r.source && x.prefix > 0) add(x.net, x.prefix);
        for (const a of this.node.subnetsOf(r.source)) add(a.net, a.prefix);
      }
    }
    const changed = [];
    for (const [k, x] of want) { const old = this.ext.get(k); if (!old || old.v.bw !== x.v.bw || old.v.delay !== x.v.delay) changed.push(x); }
    for (const [k, x] of this.ext) if (!want.has(k)) changed.push(x);
    this.ext = want;
    for (const x of changed) this._recompute(key(x.net, x.len), x);
    this._off(this.tScan); this.tScan = this._after(1, () => this._scanExternals());
  }
  _ownInterface(net, len) { for (const i of this.ifs.values()) if ([i, ...i.extra].some(x => x.net === net && x.prefix === len)) return true; return false; }

  // ----- topology table (DUAL) -----
  _entry(net, len) {
    const cidr = key(net, len);
    let t = this.topo.get(cidr);
    if (!t) { t = {net, len, cidr, mask: maskOf(len), paths: new Map(), fd: UNREACHABLE, state: "passive", replies: new Set(), origins: [], advertised: null}; this.topo.set(cidr, t); }
    return t;
  }
  /** The connected prefix of an EIGRP interface is a path of our own. */
  _own(t) {
    for (const i of this.ifs.values()) if ([i, ...i.extra].some(x => x.net === t.net && x.prefix === t.len)) { const v = {bw: i.bw, delay: i.delay, hops: 0}; return {via: null, iface: i.name, v, rd: 0, d: this.dist(v), connected: true}; }
    const x = this.ext.get(t.cidr);
    if (x) return {via: null, iface: null, v: x.v, rd: 0, d: this.dist(x.v), connected: true, ext: x.source ?? true};   // the protocol it came from travels with it (RFC 7868 external protocol ID)
    return null;
  }
  _paths(t) {
    const own = this._own(t); if (own) return [own];                       // a connected network has no other path (eigrpd and Cisco list "via Connected" only)
    const out = [];
    for (const [ip, p] of t.paths) { const i = this.ifs.get(p.iface); if (i && i.nbrs.has(ip)) out.push({via: ip, ...p}); }
    return out.sort((a, b) => a.d - b.d || (a.via || "").localeCompare(b.via || ""));
  }
  /** Re-run DUAL for one prefix after its paths changed: the best path that meets the feasibility condition (reported distance
   *  below our feasible distance) is the successor; with none, the prefix goes active. */
  _recompute(cidr, e) {
    const t = this._entry(e.net, e.len);
    if (t.state === "active") return this._maybeFinish(t);
    const paths = this._paths(t);
    if (!paths.length) {
      if (t.succ !== undefined && [...this.ifs.values()].some(i => i.nbrs.size)) return this._goActive(t);   // lost its last path: ask the neighbors
      this._advertiseIfChanged(t, null); this._answerOrigins(t); this._drop(t); return;
    }
    const feasible = paths.filter(p => p.connected || p.rd < t.fd || (p.via === t.succ && p.d <= t.fd));   // the successor stays one while its own distance has not grown
    if (feasible.length) this._setPassive(t, paths, feasible); else this._goActive(t);
  }
  _setPassive(t, paths, feasible) {
    const pick = feasible[0];
    t.fd = pick.d; t.state = "passive"; t.succ = pick.via;
    this._install(t, paths);
    this._advertiseIfChanged(t, pick);
    this._answerOrigins(t);
  }
  _goActive(t) {
    t.state = "active"; t.replies = new Set(); t.succ = undefined; t.advertised = "gone";   // the queries say so
    this.log("eigrp", `${t.cidr}: no feasible successor, now active: queries sent`);
    this._uninstall(t);
    let any = false;
    const asked = new Set(t.origins.map(o => o.n.ip));                      // whoever asked us waits for our reply instead
    for (const i of this.ifs.values()) for (const n of i.nbrs.values()) if (!asked.has(n.ip)) { any = true; t.replies.add(n.ip); this._send(i, n, {op: "query", entries: [{net: t.net, len: t.len, ...this._vec(t, null)}]}); }
    if (!any) this._maybeFinish(t);
  }
  _vec(t, pick) { return pick ? {bw: pick.v.bw, delay: pick.v.delay, hops: pick.v.hops, ...(pick.ext ? {ext: pick.ext} : {})} : {bw: 1, delay: UNREACHABLE, hops: 255}; }
  _maybeFinish(t) {
    if (t.state !== "active" || t.replies.size) return;
    const paths = this._paths(t);
    if (!paths.length) { t.fd = UNREACHABLE; t.state = "passive"; this._advertiseIfChanged(t, null); this._answerOrigins(t); this._drop(t); return; }
    t.fd = UNREACHABLE; this._setPassive(t, paths, paths);
    this.log("eigrp", `${t.cidr}: replies in, passive again via ${paths[0].via || "connected"}`);
  }
  _drop(t) { this._uninstall(t); t.succ = undefined; t.fs = []; if (!t.paths.size && !this._own(t)) { t.dead = true; this.topo.delete(t.cidr); } }
  _install(t, paths) { t.fib = paths.filter(p => !p.connected && (p.rd < t.fd || p.d === t.fd) && p.d <= t.fd * this.variance).slice(0, this.maximumPaths); }
  _uninstall(t) { t.fib = []; }

  // ----- advertising -----
  _advertiseIfChanged(t, pick) {
    if (!pick && t.advertised === null) return;
    const sig = pick ? `${pick.v.bw}/${pick.v.delay}/${pick.v.hops}` : "gone";
    if (t.advertised === sig) return;
    t.advertised = sig;
    for (const i of this.ifs.values()) {
      if (i.passive) continue;
      for (const n of i.nbrs.values()) this._sendEntries(i, n, "update", [t], true);
    }
  }
  _entriesFor(i, ts, poison = false) {
    const out = [], summaries = new Map();
    for (const t of ts) {
      const paths = this._paths(t), pick = paths.find(p => p.via === t.succ && (t.succ !== undefined)) || paths[0];
      if (!pick) { out.push({net: t.net, len: t.len, ...this._vec(t, null)}); continue; }
      if (pick.iface === i.name) { if (poison) out.push({net: t.net, len: t.len, ...this._vec(t, null)}); continue; }   // split horizon (a change of successor onto this interface is poisoned once)
      let net = t.net, len = t.len;
      if (this.autoSummary && len > majorLen(t.net) && ((ipToInt(i.ip) & maskOf(majorLen(t.net))) >>> 0) !== ((t.net & maskOf(majorLen(t.net))) >>> 0)) {
        len = majorLen(t.net); net = (t.net & maskOf(len)) >>> 0;
        const k = key(net, len), prev = summaries.get(k), d = pick.d;
        if (!prev || d < prev.d) summaries.set(k, {net, len, d, bw: pick.v.bw, delay: pick.v.delay, hops: pick.v.hops});
        continue;
      }
      out.push({net, len, bw: pick.v.bw, delay: pick.v.delay, hops: pick.v.hops, ...(pick.ext ? {ext: pick.ext} : {})});
    }
    return [...out, ...[...summaries.values()].map(({d, ...e}) => e)];
  }
  _sendEntries(i, n, op, ts, poison) {
    const entries = this._entriesFor(i, ts, poison); if (entries.length) this._send(i, n, {op, entries});
  }
  _sendFull(i, n, answer) {
    const ts = [...this.topo.values()].filter(t => t.state === "passive" && (t.succ !== undefined));
    const entries = this._entriesFor(i, ts);
    this.net.eigrpStarts = (this.net.eigrpStarts || 0) + 1;   // tells one start-up update from the next, across restarts
    this._send(i, n, {op: "update", init: true, initId: this.net.eigrpStarts, ...(answer ? {answer: true} : {}), entries});
  }

  // ----- receiving routing information -----
  /** A path through a neighbor: its advertised vector with this interface's bandwidth and delay added. */
  _pathFrom(i, x) {
    const v = {bw: Math.min(x.bw, i.bw), delay: x.delay + i.delay, hops: (x.hops || 0) + 1};
    return {iface: i.name, v, rd: this.dist(x), d: this.dist(v), ...(x.ext ? {ext: x.ext} : {})};
  }
  _learn(i, n, entries) {
    for (const x of entries) {
      const t = this._entry(x.net, x.len);
      if (x.delay === UNREACHABLE) t.paths.delete(n.ip);
      else {
        t.paths.set(n.ip, this._pathFrom(i, x));
      }
      if (t.state === "active") { this._maybeFinish(t); continue; }
      this._recompute(t.cidr, t);
    }
  }
  _onUpdate(i, n, e) { this._learn(i, n, e.entries); }
  _onQuery(i, n, e) {
    for (const x of e.entries) {
      const t = this._entry(x.net, x.len);
      const wasSucc = t.succ === n.ip;
      if (x.delay === UNREACHABLE) t.paths.delete(n.ip);
      else t.paths.set(n.ip, this._pathFrom(i, x));
      if (t.state === "active") { this._reply(i, n, t); continue; }
      if (wasSucc) { t.origins.push({i, n}); this._recompute(t.cidr, t); if (t.state === "passive") this._answerOrigins(t); }
      else { this._recompute(t.cidr, t); this._reply(i, n, t); }
    }
  }
  _answerOrigins(t) { const o = t.origins; t.origins = []; for (const {i, n} of o) if (!n.dead) this._reply(i, n, t); }
  _reply(i, n, t) {
    const paths = this._paths(t), pick = t.state === "passive" ? paths.find(p => p.via === t.succ) || paths[0] : null;
    const e = pick && pick.iface !== i.name ? {net: t.net, len: t.len, ...this._vec(t, pick)} : {net: t.net, len: t.len, ...this._vec(t, null)};
    this._send(i, n, {op: "reply", entries: [e]});
  }
  _onReply(i, n, e) {
    for (const x of e.entries) {
      const t = this._entry(x.net, x.len);
      if (x.delay === UNREACHABLE) t.paths.delete(n.ip);
      else t.paths.set(n.ip, this._pathFrom(i, x));
      if (t.state === "active") { t.replies.delete(n.ip); this._maybeFinish(t); }
      else this._recompute(t.cidr, t);
    }
  }

  // ----- what the rest of the router sees -----
  /** Learned routes for the forwarding table: one per prefix (the best successor), with `paths` when several are installed. */
  fib() {
    const out = [];
    for (const t of this.topo.values()) {
      if (t.state !== "passive" || !t.fib || !t.fib.length) continue;
      const p = t.fib[0], worst = Math.max(...t.fib.map(x => x.d));
      const paths = t.fib.length > 1 ? {paths: t.fib.map(x => ({gw: x.via, iface: x.iface, metric: x.d, share: Math.floor(worst / x.d)}))} : {};
      out.push({cidr: t.cidr, net: t.net, len: t.len, mask: t.mask, gw: p.via, iface: p.iface, metric: p.d, ext: !!p.ext, ...paths});
    }
    return out.sort((a, b) => a.net - b.net || a.len - b.len);
  }
  /** Every installed path as `show ip route` lists it (equal and, with variance, unequal cost). */
  describe() {
    const routes = [];
    for (const t of [...this.topo.values()].sort((a, b) => a.net - b.net || a.len - b.len)) if (t.state === "passive") {
      for (const p of t.fib || []) routes.push({network: t.cidr, nextHop: p.via, iface: p.iface, metric: p.d, reported: p.rd, external: !!p.ext});
    }
    return routes;
  }
  neighbors() {
    const now = this.net.time, out = [];
    let h = 0;
    for (const i of [...this.ifs.values()].sort((a, b) => a.name.localeCompare(b.name))) for (const n of [...i.nbrs.values()].sort((a, b) => ipToInt(a.ip) - ipToInt(b.ip)))
      out.push({handle: h++, address: n.ip, iface: i.name, hold: n.hold, uptime: Math.max(0, Math.round(now - n.up)), srtt: n.srtt, rto: n.rto, queue: n.out.length, seq: n.seqIn});
    return out;
  }
  /** Topology table as `show ip eigrp topology` lists it. */
  topology(allLinks = false) {
    const rows = [];
    for (const t of [...this.topo.values()].sort((a, b) => a.net - b.net || a.len - b.len)) {
      const paths = this._paths(t).filter(p => allLinks || t.state === "active" || p.connected || p.rd < t.fd || p.via === t.succ);   // like Cisco: successors and feasible successors; allLinks lists the rest
      rows.push({prefix: t.cidr, state: t.state === "active" ? "A" : "P", fd: t.fd === UNREACHABLE ? null : t.fd,
        paths: paths.map(p => ({via: p.via, iface: p.iface, metric: p.d, reported: p.rd, external: !!p.ext, successor: t.state === "passive" && (p.via === t.succ || !!t.fib?.some(f => f.via === p.via)),
          feasible: !!p.connected || p.rd < t.fd}))});
    }
    return rows;
  }
  /** Interfaces running EIGRP as `show ip eigrp interfaces` lists them. */
  interfaces() {
    return [...this.ifs.values()].sort((a, b) => a.name.localeCompare(b.name)).map(i => ({iface: i.name, peers: i.nbrs.size, passive: !!i.passive, hello: i.hello, hold: i.hold, bandwidth: i.bw, delay: i.delay * 10}));
  }
}
