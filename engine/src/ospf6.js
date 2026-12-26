import {ipToInt} from "./addr.js";
// OSPFv3 (RFC 5340) on a router, single area, broadcast and serial networks.
// The broadcast model is validated against FRRouting's ospf6d in Linux namespaces (validate/ospf6/).
// Serial links follow the point-to-point model in ospf.js (OSPFv2).
//
//   - Packets are IPv6 next header 89, sent from the interface's link-local address. Hellos go to ff02::5 (Ethernet 33:33:00:00:00:05),
//     the DR and BDR listen on ff02::6 too. On serial, all packets go to ff02::5. On Ethernet, DD, LSR and direct ACKs go to the
//     neighbor's link-local address. Multicast has hop limit 1; ospf6d sends its unicast packets with hop limit 64.
//   - Neighbors, the DR and the BDR are named by router ID, not by address. A Hello carries the sender's interface ID.
//   - Four LSA types: router (0x2001, id 0: point-to-point links or transit-network entries naming the DR's interface ID and router ID),
//     network (0x2002, id = the DR's interface ID: attached routers), link (0x0008, link-local scope, id = the originator's interface
//     ID: link-local address and the interface's prefixes) and intra-area prefix (0x2009: prefixes, referenced to the router (id 0, the
//     prefixes of interfaces with no transit link, metric = interface cost) or to a network (id = the DR's interface ID, from the DR,
//     metric 0)).
//   - Link LSAs are flooded and exchanged on their own link only.
//   - Routes: SPF over router and network LSAs gives the distance to every router and network; the prefixes of the intra-area
//     prefix LSAs of each add their metric. A next hop is the link-local address from the neighbor's link LSA.
//
// Like ospf6d (and unlike RFC 2328's schedule) a new instance of our own LSA is originated exactly when its contents changed, at
// once; no MinLSInterval wait. ospf6d's election wait is observed to end after one hello interval (not the dead interval).
//
// Not modeled: several areas and ABRs (inter-area prefix LSAs), AS-external LSAs, other network types, instance
// IDs, authentication trailers, LSA aging out of the database (only the 30 minute refresh of our own LSAs), checksums, multi-packet
// LSUs, virtual links, ECMP forwarding.

import {lsaHeader, copyHeader, newerChecksum} from "./wire-routing.js";
import {intToIp6, ip6ToInt, parseCidr6, maskOf6} from "./addr6.js";

export const OSPF6_ALL_SPF = "ff02::5", OSPF6_ALL_SPF_MAC = "33:33:00:00:00:05";
export const OSPF6_ALL_DR = "ff02::6", OSPF6_ALL_DR_MAC = "33:33:00:00:00:06";
export const OSPF6_DEFAULTS = {hello: 10, dead: 40, retransmit: 5, priority: 1, cost: 10};
const T_ROUTER = 0x2001, T_NETWORK = 0x2002, T_LINK = 0x0008, T_EXTERNAL = 0x4005, T_INP = 0x2009;
const OPTIONS = 0x13;                                       // V6, E, R
const MAX_AGE = 3600, MAX_AGE_DIFF = 900, MIN_LS_ARRIVAL = 1, ACK_DELAY = 3, MAXAGE_KEEP = 60, REFRESH = 1800, INITIAL_SEQ = 0x80000001, MAX_DD_HEADERS = 80;
const SPF_DELAY = 0.05, SPF_HOLD_INIT = 0.05, SPF_HOLD_MAX = 5, LS_INFINITY = 0xffff;
const START_GAP = 0.03;                                    // ospf6d is started on one router after another (validate/ospf6 does it in node order)
const ST = {Down: 0, Init: 1, "2-Way": 2, ExStart: 3, Exchange: 4, Loading: 5, Full: 6};

const ridInt = r => r.split(".").reduce((a, o) => a * 256 + +o, 0);
const cmpRid = (a, b) => ridInt(a) - ridInt(b);
const ridLt = (a, b) => ridInt(a) < ridInt(b);
const key = (type, id, adv) => `${type}|${id}|${adv}`;
const isLl = ip => (ip6ToInt(ip) >> 118n) === 0x3fan;
const sj = x => JSON.stringify(x, (k, v) => typeof v === "bigint" ? v.toString() : v);
const ifidName = n => `0.0.0.${n}`;                         // how ospf6d prints an interface ID

export class Ospf6 {
  /** cfg: {routerId, interfaces: {ifname: {passive?, priority?, cost?, hello?, dead?, retransmit?}}}   (only the listed interfaces run OSPFv3, in area 0.0.0.0) */
  constructor(node, cfg = {}) {
    this.node = node; this.net = node.net;
    this.defaultOriginate = cfg.defaultOriginate;
    this.cfgRouterId = cfg.routerId; this.processId = cfg.processId;
    this.rid = cfg.routerId; this.area = "0.0.0.0";   // without one in the settings, chosen at start and kept
    this.opts = cfg.interfaces || {};
    this.ifs = new Map();                    // ifname -> interface state
    this.lsdb = new Map();                   // "type|id|adv" -> LSA {type, id, adv, seq, age0, t0, body, iface?, maxAge}
    this.routes = []; this.started = false; this.spfTimer = null; this.ddCounter = 0; this.lsaPass = null;
  }

  // ----- helpers -----
  get v6() { return this.node.v6; }
  log(ev, d) { this.node.log(ev, d); }
  _after(dt, fn) { const tok = {}; this.net._after(dt, () => { if (!this.retired && !tok.off) fn(); }, true); return tok; }
  _off(tok) { if (tok) tok.off = true; return null; }
  _linkUp(ifname) { return this.node.carrier(ifname); }
  enabled(ifname) { return Object.prototype.hasOwnProperty.call(this.opts, ifname); }
  /** The interface ID: the order of the node's interfaces after the loopback (Linux numbers them like this in a fresh namespace; the validator compares them by interface name). */
  ifid(ifname) {
    // numbered when first asked for, so that an interface added later does not renumber the others
    this.ids ||= new Map(Object.keys(this.node.ifaces).sort().map((name, i) => [name, i + 2]));
    if (!this.ids.has(ifname)) this.ids.set(ifname, this.ids.size + 2);
    return this.ids.get(ifname);
  }
  ifidMap() { return Object.fromEntries(Object.keys(this.node.ifaces).sort().filter(n => this.enabled(n)).map(n => [this.ifid(n), n])); }
  /** NIC acceptance of ff02::5 (every running interface) and ff02::6 (DR and BDR only). */
  joined(ifname, group) {
    const i = this.ifs.get(ifname); if (!i || !i.running) return false;
    return group === OSPF6_ALL_SPF || i.state === "DR" || i.state === "Backup";
  }
  _prefixes(ifname) { return this.v6.addrs.filter(a => a.iface === ifname).map(a => this.node.ifaces[ifname].loopback ? {net: ip6ToInt(a.ip), len: 128} : {net: a.net, len: a.prefix}); }
  _ll(ifname) { return this.v6.linkLocal(ifname); }

  // ----- lifecycle -----
  /** Take changed interface settings without restarting; the router ID stays. A new router ID or process ID restarts. */
  reconfigure(next) {
    if (next.cfgRouterId !== this.cfgRouterId || next.processId !== this.processId) return false;
    const was = this.opts;
    this.opts = next.opts;
    this.defaultOriginate = next.defaultOriginate;
    this._lsas();
    if (this.waiting) this.start();
    if (!this.started) return true;
    for (const i of [...this.ifs.values()]) {
      const o = this.opts[i.name], old = was[i.name] || {};
      if (!o || ["passive", "hello", "dead", "retransmit"].some(k => o[k] !== old[k])) { this._ifDown(i); continue; }
      if ((o.priority ?? OSPF6_DEFAULTS.priority) !== i.priority) { i.priority = o.priority ?? OSPF6_DEFAULTS.priority; if (i.state !== "Waiting") this._elect(i); }
      i.cost = o.cost ?? OSPF6_DEFAULTS.cost;
    }
    for (const name of Object.keys(this.node.ifaces).sort()) if (!this.ifs.has(name) && this.enabled(name) && this._linkUp(name)) this._ifUp(name);
    this._lsas();
    return true;
  }
  start() {
    if (this.started) return;
    // the router ID comes from IPv4: without any such address OSPFv3 does not run until there is one
    this.rid ||= this.node.loopbackId() || Object.values(this.node.ifaces).filter(i => i.ip && !i.adminDown).map(i => i.ip).sort((a, b) => ipToInt(b) - ipToInt(a))[0];
    this.waiting = !this.rid;
    if (!this.rid) return;
    this.started = true;
    const idx = [...this.net.nodes.values()].filter(n => n.ospf6).indexOf(this.node);
    this._after(Math.max(0, idx) * START_GAP, () => {
      for (const ifname of Object.keys(this.node.ifaces).sort()) if (!this.ifs.has(ifname) && this.enabled(ifname) && this._linkUp(ifname)) this._ifUp(ifname);   // (after a reload the cable may have come back first)
      this._lsas();
    });
  }
  linkChange(ifname, up) {
    if (up && this.waiting && this.net.started) this.start();
    if (this.started && this.defaultOriginate && !this.enabled(ifname)) this._lsas();   // the default route may come or go with a port that runs no OSPFv3
    if (!this.started || !this.enabled(ifname)) return;
    if (up) { if (!this.ifs.has(ifname)) { this.log("ospf6", `${ifname} is up: OSPFv3 starts on it again`); this._ifUp(ifname); this._lsas(); } return; }
    const i = this.ifs.get(ifname); if (!i) return;
    this.log("ospf6", `${ifname} lost carrier: its neighbors are gone and its link leaves our router LSA`);
    this._ifDown(i); this._lsas();
  }
  _ifUp(ifname) {
    const o = this.opts[ifname] || {};
    const i = {name: ifname, ifid: this.ifid(ifname), priority: o.priority ?? OSPF6_DEFAULTS.priority, cost: o.cost ?? OSPF6_DEFAULTS.cost,
      hello: o.hello ?? OSPF6_DEFAULTS.hello, dead: o.dead ?? (o.hello ? o.hello * 4 : OSPF6_DEFAULTS.dead), rxmt: o.retransmit ?? OSPF6_DEFAULTS.retransmit,
      passive: !!this.node.ifaces[ifname].loopback || !!o.passive, state: "Down", dr: "0.0.0.0", bdr: "0.0.0.0", nbrs: new Map(), running: true, tHello: null, tWait: null, tAck: null, acks: [], changed: false};
    this.ifs.set(ifname, i);
    if (this.node.ifaces[ifname].serial) i.state = "Point-To-Point";
    else if (i.priority === 0) i.state = "DROther";
    else if (i.passive) i.state = "Waiting";
    else { i.state = "Waiting"; i.tWait = this._after(i.hello, () => { i.tWait = null; this.log("ospf6", `${ifname}: wait timer over, electing the DR`); this._elect(i); }); }
    this.log("ospf6", `${ifname} starts OSPFv3: ${i.state}, interface ID ${i.ifid}, cost ${i.cost}, hello ${i.hello} s, dead ${i.dead} s`);
    if (i.passive) { this.log("ospf6", `${ifname} is passive: its prefixes are advertised, but no Hellos are sent or accepted`); if (i.state === "Waiting") this._elect(i); return; }
    this._helloTick(i);
  }
  _ifDown(i) {
    for (const n of [...i.nbrs.values()]) this._killNbr(i, n, false);
    i.tHello = this._off(i.tHello); i.tWait = this._off(i.tWait); i.tAck = this._off(i.tAck);
    i.running = false; i.state = "Down"; this.ifs.delete(i.name);
    for (const [k, l] of [...this.lsdb]) if (l.iface === i.name && l.adv === this.rid) this.lsdb.delete(k);        // our own link LSA goes with the interface (ospf6d keeps the neighbors' copies)
  }

  // ----- sending -----
  _helloTick(i) {
    if (!i.running) return;
    this._sendHello(i);
    i.tHello = this._after(i.hello, () => this._helloTick(i));
  }
  _sendHello(i) {
    const nb = [...i.nbrs.values()].filter(n => ST[n.state] >= ST.Init).map(n => n.rid).sort(cmpRid);
    this._send(i, OSPF6_ALL_SPF, {type: "hello", ifid: i.ifid, priority: i.priority, options: OPTIONS, helloInterval: i.hello, deadInterval: i.dead, dr: i.dr, bdr: i.bdr, neighbors: nb}, 16 + 20 + 4 * nb.length);
  }
  _send(i, dst, body, size) {
    const a = this.node.ifaces[i.name], src = this._ll(i.name), ospf6 = {version: 3, routerId: this.rid, area: this.area, instance: 0, ...body, size};
    const ip6 = {src, dst, hl: dst === OSPF6_ALL_SPF || dst === OSPF6_ALL_DR ? 1 : 64, proto: "ospf6", ospf6};
    if (dst === OSPF6_ALL_SPF || dst === OSPF6_ALL_DR)
      return this.node.send(i.name, {src: a.mac, dst: dst === OSPF6_ALL_SPF ? OSPF6_ALL_SPF_MAC : OSPF6_ALL_DR_MAC, type: "ipv6", ip6});
    this.v6.out({iface: i.name, nextHop: dst}, ip6, false);
  }
  _to(i, n) { return i.state === "Point-To-Point" ? OSPF6_ALL_SPF : n.ll; }

  // ----- receiving -----
  /** An OSPFv3 packet for this router (multicast ff02::5, ff02::6 when DR/BDR, or unicast to its link-local address). */
  receive(ifname, p) {
    const o = p.ospf6, i = this.ifs.get(ifname);
    if (!o || !i || !i.running) return;
    if (this.v6.ownsOn(ifname, p.src)) return;
    if (i.passive) { this.log("ospf6-drop", `${o.type} from ${p.src}: ${ifname} is passive`); return; }
    if (!isLl(p.src)) { this.log("ospf6-drop", `${o.type} from ${p.src}: not a link-local source`); return; }
    if (o.area !== this.area) { this.log("ospf6-drop", `${o.type} from ${p.src}: area ${o.area}`); return; }
    if (o.routerId === this.rid) { this.log("ospf6-drop", `${o.type} from ${p.src}: same router ID ${o.routerId} as mine`); return; }
    if (o.type === "hello") return this._onHello(i, p, o);
    const n = i.nbrs.get(o.routerId);
    if (!n) { this.log("ospf6-drop", `${o.type} from ${p.src}: not a known neighbor`); return; }
    if (o.type === "dd") this._onDD(i, n, o);
    else if (o.type === "lsr") this._onLsr(i, n, o);
    else if (o.type === "lsu") this._onLsu(i, n, o);
    else if (o.type === "ack") this._onAck(i, n, o);
    this._settle(i);
  }
  _onHello(i, p, h) {
    if (h.helloInterval !== i.hello || h.deadInterval !== i.dead) { this.log("ospf6-drop", `hello from ${p.src}: timers ${h.helloInterval}/${h.deadInterval} ≠ ${i.hello}/${i.dead}`); return; }
    let n = i.nbrs.get(h.routerId);
    if (!n) {
      n = {ll: p.src, rid: h.routerId, ifid: h.ifid, prio: h.priority, dr: h.dr, bdr: h.bdr, state: "Down", i, tInact: null, tRxmt: null, tDD: null,
        reqList: new Map(), rxmt: new Map(), summary: [], iAmMaster: false, ddSeq: 0, lastDD: null, lastRecv: null};
      i.nbrs.set(h.routerId, n);
    }
    const old = {prio: n.prio, isDr: n.dr === n.rid, isBdr: n.bdr === n.rid};
    n.ll = p.src; n.ifid = h.ifid; n.prio = h.priority; n.dr = h.dr; n.bdr = h.bdr;
    n.tInact = this._off(n.tInact);
    n.tInact = this._after(i.dead, () => { n.tInact = null; this.log("ospf6-dead", `${n.rid} on ${i.name}: no hello for ${i.dead} s, neighbor is down`); this._killNbr(i, n, true); this._settle(i); });
    if (n.state === "Down") this._setState(n, "Init");
    if (h.neighbors.includes(this.rid)) {
      if (n.state === "Init") { this._setState(n, "2-Way"); this._adjOk(i, n); }
    } else if (ST[n.state] >= ST["2-Way"]) { this.log("ospf6", `${n.rid} no longer lists us: back to Init`); this._resetAdj(n); this._setState(n, "Init"); }
    const isDr = h.dr === n.rid, isBdr = h.bdr === n.rid;
    if (i.state === "Waiting" && ((isDr && h.bdr === "0.0.0.0") || isBdr)) { this.log("ospf6", `${n.rid} names a ${isBdr ? "BDR" : "DR"} on ${i.name}: the wait is over`); i.tWait = this._off(i.tWait); this._elect(i); }
    else if (n.prio !== old.prio || isDr !== old.isDr || isBdr !== old.isBdr) i.changed = true;
    this._settle(i);
  }
  _settle(i) { if (i.changed && i.running) { i.changed = false; if (i.state !== "Waiting" && i.state !== "Down") this._elect(i); } }

  // ----- neighbor state -----
  _setState(n, s) {
    const old = n.state; if (old === s) return;
    n.state = s;
    this.log("ospf6-nbr", `${n.rid} on ${n.i.name}: ${old} → ${s}`);
    if ((ST[old] >= 2) !== (ST[s] >= 2)) n.i.changed = true;
    if ((old === "Full") !== (s === "Full")) this._lsas();
  }
  _killNbr(i, n, notify) {
    this._resetAdj(n); n.tInact = this._off(n.tInact);
    n.state = "Down"; i.nbrs.delete(n.rid);
    if (notify) { i.changed = true; this._lsas(); }
  }
  _resetAdj(n) { n.reqList.clear(); n.rxmt.clear(); n.summary = []; n.tRxmt = this._off(n.tRxmt); n.tDD = this._off(n.tDD); n.lastDD = null; n.lastRecv = null; }
  _needAdj(i, n) { return i.state === "Point-To-Point" || i.state === "DR" || i.state === "Backup" || n.rid === i.dr || n.rid === i.bdr; }
  _adjOk(i, n) {
    if (n.state === "2-Way") { if (this._needAdj(i, n)) this._exStart(i, n); }
    else if (ST[n.state] >= ST.ExStart && !this._needAdj(i, n)) { this.log("ospf6", `${n.rid}: no adjacency needed any more`); this._resetAdj(n); this._setState(n, "2-Way"); }
  }

  // ----- DR / BDR election (RFC 2328 9.4, with router IDs) -----
  _elect(i) {
    if (i.state === "Point-To-Point") return;
    if (!i.running) return;
    i.tWait = this._off(i.tWait);
    const oldDr = i.dr, oldBdr = i.bdr, oldState = i.state;
    let dr = i.dr, bdr = i.bdr;
    const run = () => {
      const cands = [];
      if (i.priority > 0) cands.push({rid: this.rid, prio: i.priority, dr, bdr});
      for (const n of i.nbrs.values()) if (ST[n.state] >= ST["2-Way"] && n.prio > 0) cands.push({rid: n.rid, prio: n.prio, dr: n.dr, bdr: n.bdr});
      const best = list => list.reduce((a, b) => !a || b.prio > a.prio || (b.prio === a.prio && ridLt(a.rid, b.rid)) ? b : a, null);
      const notDr = cands.filter(c => c.dr !== c.rid);
      const claimB = notDr.filter(c => c.bdr === c.rid);
      const nb = best(claimB.length ? claimB : notDr);
      const claimD = cands.filter(c => c.dr === c.rid);
      const nd = best(claimD);
      bdr = nb ? nb.rid : "0.0.0.0";
      dr = nd ? nd.rid : bdr;
    };
    run();
    const was = {dr: oldDr === this.rid, bdr: oldBdr === this.rid}, now = {dr: dr === this.rid, bdr: bdr === this.rid};
    if (was.dr !== now.dr || was.bdr !== now.bdr) { i.dr = dr; i.bdr = bdr; run(); }
    i.dr = dr; i.bdr = bdr;
    i.state = dr === this.rid ? "DR" : bdr === this.rid ? "Backup" : "DROther";
    if (i.state !== oldState || i.dr !== oldDr || i.bdr !== oldBdr) {
      this.log("ospf6-dr", `${i.name}: DR ${i.dr}, BDR ${i.bdr}; this router is ${i.state}`);
      for (const n of [...i.nbrs.values()]) if (ST[n.state] >= ST["2-Way"]) this._adjOk(i, n);
      this._lsas();
    }
  }

  // ----- database exchange (RFC 2328 10.6 - 10.9) -----
  _exStart(i, n) {
    this._resetAdj(n); this._setState(n, "ExStart");
    n.iAmMaster = true; n.ddSeq = 1 + (this.ddCounter++);
    this._sendInitDD(i, n);
  }
  _sendInitDD(i, n) { n.lastDD = {flags: {i: true, m: true, ms: true}, seq: n.ddSeq, headers: []}; this._emitDD(i, n); this._armDD(i, n); }
  _emitDD(i, n) {
    const d = n.lastDD;
    this._send(i, this._to(i, n), {type: "dd", mtu: 1500, options: OPTIONS, flags: {...d.flags}, seq: d.seq, headers: d.headers.map(copyHeader)}, 16 + 12 + 20 * d.headers.length);
  }
  _armDD(i, n) {
    n.tDD = this._off(n.tDD);
    n.tDD = this._after(i.rxmt, () => {
      n.tDD = null;
      if (n.state === "ExStart" || (n.state === "Exchange" && n.iAmMaster)) { this._emitDD(i, n); this._armDD(i, n); }
    });
  }
  _hdr(l) { return lsaHeader(3, l, l.age ?? this._age(l)); }
  _nextDD(i, n, ms) {
    const chunk = n.summary.splice(0, MAX_DD_HEADERS);
    n.lastDD = {flags: {i: false, m: n.summary.length > 0, ms}, seq: n.ddSeq, headers: chunk};
    this._emitDD(i, n);
    if (ms) this._armDD(i, n);
  }
  _seqMismatch(i, n, why) { this.log("ospf6-nbr", `${n.rid}: ${why}: back to ExStart`); this._exStart(i, n); }
  /** Is an LSA part of the exchange on interface i? (area scope: always; link scope: only its own link) */
  _inScope(l, i) { return l.type !== T_LINK || l.iface === i.name; }
  _onDD(i, n, d) {
    if (n.state === "Init") { this._setState(n, "2-Way"); this._adjOk(i, n); }
    if (ST[n.state] < ST.ExStart) return;
    if (n.state === "ExStart") {
      const f = d.flags;
      if (f.i && f.m && f.ms && d.headers.length === 0 && ridLt(this.rid, n.rid)) { n.iAmMaster = false; n.ddSeq = d.seq; }
      else if (!f.i && !f.ms && d.seq === n.ddSeq && ridLt(n.rid, this.rid)) n.iAmMaster = true;
      else return;
      n.tDD = this._off(n.tDD);
      n.summary = [...this.lsdb.values()].filter(l => !this._isMaxAge(l) && this._inScope(l, i)).sort((a, b) => a.type - b.type || cmpRid(a.id, b.id) || cmpRid(a.adv, b.adv)).map(l => this._hdr(l));
      for (const [k, l] of this.lsdb) if (this._isMaxAge(l) && this._inScope(l, i)) { n.rxmt.set(k, l); this._armRxmt(i, n); }
      this.log("ospf6-nbr", `${n.rid}: ${n.iAmMaster ? "we are the master" : "the neighbor is the master"}, exchanging ${n.summary.length} LSA header(s)`);
      this._setState(n, "Exchange");
      return this._exchange(i, n, d, true);
    }
    this._exchange(i, n, d, false);
  }
  _exchange(i, n, d, first) {
    const f = d.flags;
    if (!first) {
      const dup = n.lastRecv && n.lastRecv.seq === d.seq && n.lastRecv.i === f.i && n.lastRecv.m === f.m && n.lastRecv.ms === f.ms;
      if (dup) { if (!n.iAmMaster && n.lastDD) this._emitDD(i, n); return; }
      if (f.ms === n.iAmMaster) return this._seqMismatch(i, n, "master/slave bit mismatch");
      if (f.i) return this._seqMismatch(i, n, "unexpected initialize bit");
      if (n.iAmMaster ? d.seq !== n.ddSeq : d.seq !== n.ddSeq + 1) return this._seqMismatch(i, n, `DD sequence ${d.seq} out of order`);
      if (n.state !== "Exchange") return this._seqMismatch(i, n, "DD packet after the exchange finished");
    }
    n.lastRecv = {seq: d.seq, i: f.i, m: f.m, ms: f.ms};
    for (const h of d.headers) {
      const k = key(h.type, h.id, h.adv), mine = this.lsdb.get(k);
      if (!mine || this._cmp(h, this._hdr(mine)) > 0) n.reqList.set(k, h);
    }
    if (n.iAmMaster) {
      if (!n.lastDD.flags.m && !f.m) return this._exchangeDone(i, n);
      n.ddSeq++; this._nextDD(i, n, true);
    } else {
      n.ddSeq = d.seq; this._nextDD(i, n, false);
      if (!f.m && !n.lastDD.flags.m) this._exchangeDone(i, n);
    }
  }
  _exchangeDone(i, n) {
    n.tDD = this._off(n.tDD);
    if (n.reqList.size === 0) { this.log("ospf6-nbr", `${n.rid}: databases are in sync`); return this._setState(n, "Full"); }
    this._setState(n, "Loading"); this._sendLsr(i, n);
  }
  _sendLsr(i, n) {
    if (n.state !== "Loading") return;
    const reqs = [...n.reqList.values()].map(h => ({type: h.type, id: h.id, adv: h.adv}));
    for (let k = 0; k < reqs.length; k += 100) { const part = reqs.slice(k, k + 100); this._send(i, this._to(i, n), {type: "lsr", requests: part}, 16 + 12 * part.length); }
    n.tDD = this._off(n.tDD); n.tDD = this._after(i.rxmt, () => this._sendLsr(i, n));
  }
  _onLsr(i, n, r) {
    if (ST[n.state] < ST.Exchange) return;
    const out = [];
    for (const q of r.requests) {
      const l = this.lsdb.get(key(q.type, q.id, q.adv));
      if (!l || !this._inScope(l, i)) { this.log("ospf6-nbr", `${n.rid} asks for an LSA we don't have`); return this._seqMismatch(i, n, "bad LS request"); }
      out.push(l);
    }
    this._sendLsu(i, this._to(i, n), out);
  }
  _lsaSize(l) { return 20 + this._bodySize(l); }
  _bodySize(l) {
    const b = l.body, plen = len => 4 * Math.ceil(len / 32);
    if (l.type === T_EXTERNAL) return 8;
    if (l.type === T_ROUTER) return 4 + 16 * b.links.length;
    if (l.type === T_NETWORK) return 4 + 4 * b.attached.length;
    if (l.type === T_LINK) return 24 + b.prefixes.reduce((s, p) => s + 4 + plen(p.len), 0);
    return 12 + b.prefixes.reduce((s, p) => s + 4 + plen(p.len), 0);
  }
  _sendLsu(i, dst, lsas) {
    if (!lsas.length) return;
    this._send(i, dst, {type: "lsu", lsas: lsas.map(l => ({type: l.type, id: l.id, adv: l.adv, seq: l.seq, age: Math.min(MAX_AGE, this._age(l) + 1), body: l.body}))},
      16 + 4 + lsas.reduce((s, l) => s + this._lsaSize(l), 0));
  }

  // ----- flooding (RFC 2328 13) -----
  _onLsu(i, n, u) {
    if (ST[n.state] < ST.Exchange) return;
    for (const rl of u.lsas) {
      const k = key(rl.type, rl.id, rl.adv), mine = this.lsdb.get(k);
      const rMax = rl.age >= MAX_AGE;
      if (rMax && !mine && ![...this.ifs.values()].some(x => [...x.nbrs.values()].some(m => m.state === "Exchange" || m.state === "Loading"))) { this._ack(i, n, rl); continue; }
      const c = mine ? this._cmp(rl, this._hdr(mine)) : 1;
      if (c > 0) {
        if (mine && this.net.time - mine.t0 < MIN_LS_ARRIVAL) continue;   // MinLSArrival (13, 5a): too soon after the last copy, not acknowledged, so it is sent again
        for (const x of this.ifs.values()) for (const m of x.nbrs.values()) m.rxmt.delete(k);
        const req = n.reqList.get(k); if (req && this._cmp(rl, req) >= 0) n.reqList.delete(k);
        const self = rl.adv === this.rid;
        const inst = this._install({...rl, iface: rl.type === T_LINK ? i.name : null}, false);
        const back = !self && this._flood(inst, n);   // one of ours that came back is not passed on: the new instance must not arrive too soon after it
        this.log("ospf6-lsa", `${this._name(rl)} from ${n.rid}: ${mine ? "newer, seq " + rl.seq.toString(16) : "new"}`);
        if (!back && !(i.state === "Backup" && n.rid !== i.dr)) this._delayAck(i, rl);
        if (self) this._fightBack(inst);
      } else if (c === 0) {
        if (n.rxmt.has(k)) { n.rxmt.delete(k); if (i.state === "Backup" && n.rid === i.dr) this._delayAck(i, rl); }
        else this._ack(i, n, rl);
        const req = n.reqList.get(k); if (req && this._cmp(rl, req) >= 0) n.reqList.delete(k);
      } else {
        const req = n.reqList.get(k);
        if (req) { this._seqMismatch(i, n, "bad LS request (older LSA than asked for)"); return; }
        if (!(mine.maxAge && mine.seq === 0xffffffff)) this._sendLsu(i, this._to(i, n), [mine]);
      }
    }
    this._checkLoading(n);
    this._gcMaxAge();
  }
  _checkLoading(n) {
    if (n.state !== "Loading" || n.reqList.size) return;
    n.tDD = this._off(n.tDD); this.log("ospf6-nbr", `${n.rid}: everything requested has arrived`); this._setState(n, "Full");
  }
  /** Flood lsa out of the interfaces its scope reaches. Returns true when it went back out the interface it arrived on. */
  _flood(lsa, from) {
    const k = key(lsa.type, lsa.id, lsa.adv); let back = false;
    for (const i of this.ifs.values()) {
      if (lsa.type === T_LINK && lsa.iface !== i.name) continue;
      let added = false;
      for (const n of i.nbrs.values()) {
        if (ST[n.state] < ST.Exchange) continue;
        if (n.state === "Exchange" || n.state === "Loading") {
          const req = n.reqList.get(k);
          if (req) { const c = this._cmp(lsa, req); if (c < 0) continue; n.reqList.delete(k); this._after(0, () => this._checkLoading(n)); if (c === 0) continue; }   // it came from another neighbor
        }
        if (from && n === from) continue;
        n.rxmt.set(k, lsa); added = true; this._armRxmt(i, n);
      }
      if (!added) continue;
      const here = from && from.i === i;
      if (here && (i.dr === from.rid || i.bdr === from.rid)) continue;
      if (here && i.state === "Backup") continue;
      this._sendLsu(i, i.state === "Point-To-Point" || i.state === "DR" || i.state === "Backup" ? OSPF6_ALL_SPF : OSPF6_ALL_DR, [lsa]);
      if (here) back = true;
    }
    return back;
  }
  _armRxmt(i, n) {
    if (n.tRxmt) return;
    n.tRxmt = this._after(i.rxmt, () => {
      n.tRxmt = null;
      if (ST[n.state] < ST.Exchange || !n.rxmt.size) return;
      this._sendLsu(i, this._to(i, n), [...n.rxmt.values()]);
      this._armRxmt(i, n);
    });
  }
  _ack(i, n, l) { this._send(i, this._to(i, n), {type: "ack", headers: [this._hdr(l)]}, 16 + 20); }
  _delayAck(i, l) {
    i.acks.push(this._hdr(l));
    if (!i.tAck) i.tAck = this._after(ACK_DELAY, () => {
      i.tAck = null; const hs = i.acks; i.acks = [];
      if (!i.running || !hs.length) return;
      this._send(i, i.state === "Point-To-Point" || i.state === "DR" || i.state === "Backup" ? OSPF6_ALL_SPF : OSPF6_ALL_DR, {type: "ack", headers: hs}, 16 + 20 * hs.length);
    });
  }
  _onAck(i, n, a) {
    if (ST[n.state] < ST.Exchange) return;
    for (const h of a.headers) { const k = key(h.type, h.id, h.adv), l = n.rxmt.get(k); if (l && this._cmp(h, this._hdr(l)) === 0) n.rxmt.delete(k); }
    this._gcMaxAge();
  }
  _gcMaxAge() {
    if (this.tMaxAge || ![...this.lsdb.values()].some(l => this._isMaxAge(l))) return;
    this.tMaxAge = this._after(MAXAGE_KEEP, () => {
      this.tMaxAge = null;
      const busy = [...this.ifs.values()].some(x => [...x.nbrs.values()].some(m => m.state === "Exchange" || m.state === "Loading"));
      if (!busy) for (const [k, l] of this.lsdb) {
        if (!this._isMaxAge(l)) continue;
        if (![...this.ifs.values()].some(x => [...x.nbrs.values()].some(m => m.rxmt.has(k)))) { this.lsdb.delete(k); this._spf(); }
      }
      this._gcMaxAge();
    });
  }

  // ----- the database -----
  _age(l) { return l.maxAge ? MAX_AGE : Math.min(MAX_AGE, Math.floor(l.age0 + (this.net.time - l.t0))); }
  _isMaxAge(l) { return l.maxAge || this._age(l) >= MAX_AGE; }
  _name(l) {
    const t = {[T_EXTERNAL]: "external default LSA", [T_ROUTER]: "router LSA", [T_NETWORK]: "network LSA", [T_LINK]: "link LSA", [T_INP]: "intra-area-prefix LSA"}[l.type];
    return `${t} ${l.id} of ${l.adv}`;
  }
  _cmp(a, b) {
    if (a.seq !== b.seq) return a.seq > b.seq ? 1 : -1;
    const sum = newerChecksum(3, a, b); if (sum) return sum;
    const aa = a.age ?? this._age(a), ba = b.age ?? this._age(b);
    const am = aa >= MAX_AGE, bm = ba >= MAX_AGE;
    if (am !== bm) return am ? 1 : -1;
    if (Math.abs(aa - ba) > MAX_AGE_DIFF) return aa < ba ? 1 : -1;
    return 0;
  }
  _install(r, self) {
    const k = key(r.type, r.id, r.adv), old = this.lsdb.get(k);
    const l = {type: r.type, id: r.id, adv: r.adv, seq: r.seq, age0: r.age, t0: this.net.time, body: r.body, iface: r.iface || null, maxAge: r.age >= MAX_AGE, self};
    if (old && old.tRefresh) old.tRefresh = this._off(old.tRefresh);
    this.lsdb.set(k, l);
    if (self && !l.maxAge) l.tRefresh = this._after(REFRESH, () => { l.tRefresh = null; this._reoriginate(l); });
    if (!old || sj(old.body) !== sj(l.body) || old.maxAge !== l.maxAge) this._spf();
    if (l.maxAge) this._gcMaxAge();
    return l;
  }
  _fightBack(r) {
    const k = key(r.type, r.id, r.adv), got = this.lsdb.get(k), want = this._wantBody(got);
    if (!want) { this.log("ospf6-lsa", `${this._name(r)}: a stale copy of one of ours came back, flushing it`); got.maxAge = true; this._flood(got, null); return; }
    got.self = true; this._emit(got.type, got.id, want, Math.max(got.seq + 1, r.seq + 1), got.iface);
  }
  _wantBody(l) {
    if (l.type === T_EXTERNAL) return this._defaultBody();
    if (l.type === T_ROUTER) return this._routerBody();
    if (l.type === T_NETWORK) return this._networkBody(l.id);
    if (l.type === T_LINK) { const i = [...this.ifs.values()].find(x => x.ifid === +l.id.split(".")[3]); return i ? this._linkBody(i) : null; }
    if (l.type === T_INP) return l.id === "0.0.0.0" ? this._inpRouterBody() : this._inpNetworkBody(l.id);
    return null;
  }

  // ----- originating our LSAs -----
  /** Something happened that changes what we originate: one pass, at once. A new instance appears exactly when the contents changed. */
  _lsas() { if (!this.started) return; if (this.lsaPass) return; this.lsaPass = this._after(0, () => { this.lsaPass = null; this._originateAll(); }); }
  _defaultBody() {
    if (!this.defaultOriginate) return null;
    const usable = r => { const out = r.iface ?? this.v6.route(r.via)?.iface; return !!out && this._linkUp(out); };
    if (this.defaultOriginate !== "always" && !this.v6.routes.some(r => r.prefix === 0 && usable(r))) return null;
    return {metric: this.defaultOriginate === "always" ? 1 : 10, type2: true};
  }
  _originateAll() {
    for (const i of [...this.ifs.values()].sort((a, b) => a.ifid - b.ifid)) this._originate(T_LINK, ifidName(i.ifid), this._linkBody(i), i.name);
    this._originate(T_ROUTER, "0.0.0.0", this._routerBody(), null);
    const seen = new Set();
    for (const i of this.ifs.values()) { const b = this._networkBody(ifidName(i.ifid)); if (b) { seen.add(ifidName(i.ifid)); this._originate(T_NETWORK, ifidName(i.ifid), b, null); } }
    for (const l of [...this.lsdb.values()]) if (l.type === T_NETWORK && l.adv === this.rid && !seen.has(l.id) && !l.maxAge) this._flushOwn(l, "no longer the DR with neighbors");
    const external = this._defaultBody();
    if (external) this._originate(T_EXTERNAL, "0.0.0.0", external, null);
    else {
      const old = this.lsdb.get(key(T_EXTERNAL, "0.0.0.0", this.rid));
      if (old && !old.maxAge) this._flushOwn(old, "default route withdrawn");
    }
    const inp = this._inpRouterBody();
    if (inp.prefixes.length) this._originate(T_INP, "0.0.0.0", inp, null);
    else { const l = this.lsdb.get(key(T_INP, "0.0.0.0", this.rid)); if (l && !l.maxAge) this._flushOwn(l, "no prefixes left"); }
    const seenInp = new Set();
    for (const i of this.ifs.values()) { const b = this._inpNetworkBody(ifidName(i.ifid)); if (b) { seenInp.add(ifidName(i.ifid)); this._originate(T_INP, ifidName(i.ifid), b, null); } }
    for (const l of [...this.lsdb.values()]) if (l.type === T_INP && l.id !== "0.0.0.0" && l.adv === this.rid && !seenInp.has(l.id) && !l.maxAge) this._flushOwn(l, "no longer the DR with neighbors");
    this._gcMaxAge();
  }
  _flushOwn(l, why) {
    this.log("ospf6-lsa", `${this._name(l)}: ${why}: flushing it`);
    l.maxAge = true; if (l.tRefresh) l.tRefresh = this._off(l.tRefresh); this._flood(l, null); this._spf();
  }
  _linkBody(i) { return {priority: i.priority, options: OPTIONS, ll: this._ll(i.name), prefixes: this._prefixes(i.name).map(p => ({net: p.net, len: p.len}))}; }
  /** transit link: a Full adjacency with the DR (or, as the DR, with anyone) */
  _transit(i) {
    if (i.state === "DR") return [...i.nbrs.values()].some(m => m.state === "Full") ? {ifid: i.ifid, nIfid: i.ifid, nRid: this.rid} : null;
    const dn = i.dr !== "0.0.0.0" ? i.nbrs.get(i.dr) : null;
    return (i.state === "Backup" || i.state === "DROther") && dn && dn.state === "Full" ? {ifid: i.ifid, nIfid: dn.ifid, nRid: dn.rid} : null;
  }
  _routerBody() {
    const links = [];
    for (const i of [...this.ifs.values()].sort((a, b) => a.ifid - b.ifid)) {
      if (i.state === "Point-To-Point") {
        for (const n of i.nbrs.values()) if (n.state === "Full")
          links.push({type: 1, metric: i.cost, ifid: i.ifid, nIfid: n.ifid, nRid: n.rid});
      } else {
        const t = this._transit(i);
        if (t) links.push({metric: i.cost, ...t});
      }
    }
    return {flags: this.defaultOriginate ? 2 : 0, options: OPTIONS, links};
  }
  _networkBody(id) {
    const i = [...this.ifs.values()].find(x => ifidName(x.ifid) === id);
    if (!i || i.state !== "DR") return null;
    const full = [...i.nbrs.values()].filter(m => m.state === "Full").map(m => m.rid);
    if (!full.length) return null;
    return {options: OPTIONS, attached: [this.rid, ...full].sort(cmpRid)};
  }
  /** the prefixes of the interfaces without a transit link, advertised by the router with the interface's cost */
  _inpRouterBody() {
    const prefixes = [];
    for (const i of [...this.ifs.values()].sort((a, b) => a.ifid - b.ifid)) {
      if (this._transit(i)) continue;
      for (const p of this._prefixes(i.name)) prefixes.push({net: p.net, len: p.len, metric: i.cost});
    }
    return {ref: {type: T_ROUTER, id: "0.0.0.0", adv: this.rid}, prefixes};
  }
  /** as the DR with a Full neighbor: the prefixes of the link (ours and those in the neighbors' link LSAs), metric 0 */
  _inpNetworkBody(id) {
    const i = [...this.ifs.values()].find(x => ifidName(x.ifid) === id);
    if (!i || !this._networkBody(id)) return null;
    const set = new Map();
    for (const p of this._prefixes(i.name)) set.set(`${p.net}/${p.len}`, {net: p.net, len: p.len, metric: 0});
    for (const m of i.nbrs.values()) if (m.state === "Full") {
      const l = this.lsdb.get(key(T_LINK, ifidName(m.ifid), m.rid));
      if (l && !this._isMaxAge(l)) for (const p of l.body.prefixes) set.set(`${p.net}/${p.len}`, {net: p.net, len: p.len, metric: 0});
    }
    const prefixes = [...set.values()].sort((a, b) => (a.net < b.net ? -1 : a.net > b.net ? 1 : 0) || a.len - b.len);
    return {ref: {type: T_NETWORK, id, adv: this.rid}, prefixes};
  }
  _originate(type, id, body, iface) {
    const k = key(type, id, this.rid), cur = this.lsdb.get(k);
    if (cur && !cur.maxAge && sj(cur.body) === sj(body)) return;
    this._emit(type, id, body, cur ? cur.seq + 1 : INITIAL_SEQ, iface);
  }
  _emit(type, id, body, seq, iface) {
    const l = this._install({type, id, adv: this.rid, seq, age: 0, body, iface}, true);
    this.log("ospf6-lsa", `originate ${this._name(l)}, seq ${seq.toString(16)}`);
    this._flood(l, null);
  }
  _reoriginate(l) { const body = this._wantBody(l); if (body) this._emit(l.type, l.id, body, l.seq + 1, l.iface); }

  // ----- SPF -----
  _spf() {
    if (this.spfTimer || !this.started) return;
    const now = this.net.time, hold = this.spfHold ?? SPF_HOLD_INIT;
    const wait = this.spfLast != null && now - this.spfLast < hold;
    if (!wait) this.spfHold = SPF_HOLD_INIT;
    this.spfTimer = this._after(wait ? this.spfLast + hold - now : SPF_DELAY, () => {
      this.spfTimer = null;
      if (wait) this.spfHold = Math.min(hold * 2, SPF_HOLD_MAX);
      this.spfLast = this.net.time; this._runSpf();
    });
  }
  /** Dijkstra over router and network LSAs (the same back-link checks as OSPFv2); then every intra-area prefix LSA of a reached vertex adds its prefixes. */
  _runSpf() {
    const me = this.rid, rl = new Map(), nl = new Map(), inps = [];
    for (const l of this.lsdb.values()) {
      if (this._isMaxAge(l)) continue;
      if (l.type === T_ROUTER) rl.set(l.adv, l); else if (l.type === T_NETWORK) nl.set(`${l.adv}|${l.id}`, l); else if (l.type === T_INP) inps.push(l);
    }
    const dist = new Map();                    // vertex key -> {dist, hops}
    const vk = (t, a, id) => t === "r" ? `r|${a}` : `n|${a}|${id}`;
    const root = rl.get(me);
    const routes = new Map();
    if (root) {
      const done = new Set(), cand = new Map();
      cand.set(vk("r", me), {t: "r", adv: me, id: "0.0.0.0", dist: 0, hops: [], root: true});
      while (cand.size) {
        let V = null;
        for (const c of cand.values()) if (!V || c.dist < V.dist || (c.dist === V.dist && c.t === "n" && V.t !== "n")) V = c;
        const vkey = vk(V.t, V.adv, V.id); cand.delete(vkey); done.add(vkey); dist.set(vkey, V);
        const consider = (W, cost, hops) => {
          const wk = vk(W.t, W.adv, W.id);
          if (done.has(wk)) return;
          const d = V.dist + cost, cur = cand.get(wk);
          if (cur && cur.dist < d) return;
          if (cur && cur.dist === d) { for (const h of hops) if (!cur.hops.some(x => x.iface === h.iface && x.gw === h.gw)) cur.hops.push(h); return; }
          cand.set(wk, {...W, dist: d, hops: [...hops], root: false});
        };
        if (V.t === "r") {
          const lsa = rl.get(V.adv);
          for (const link of lsa.body.links) {
            if (link.type === 1) {
              const peer = rl.get(link.nRid);
              if (!peer?.body.links.some(x => x.type === 1 && x.nRid === V.adv && x.ifid === link.nIfid && x.nIfid === link.ifid)) continue;
              const iface = this._ifaceOfId(link.ifid);
              const gw = V.root && this.ifs.get(iface)?.nbrs.get(link.nRid)?.ll;
              if (V.root && !gw) continue;
              consider({t: "r", adv: link.nRid, id: "0.0.0.0"}, link.metric, V.root ? [{iface, gw}] : V.hops);
              continue;
            }
            const n = nl.get(`${link.nRid}|${ifidName(link.nIfid)}`);
            if (!n || !n.body.attached.includes(V.adv)) continue;
            // the network must also be what that router's own link points to, and name us back
            const hops = V.root ? [{iface: this._ifaceOfId(link.ifid), gw: null}] : V.hops;
            consider({t: "n", adv: link.nRid, id: ifidName(link.nIfid)}, link.metric, hops);
          }
        } else {
          const n = nl.get(`${V.adv}|${V.id}`);
          for (const r of n.body.attached) {
            const w = rl.get(r); if (!w || r === me) continue;
            const back = w.body.links.find(x => x.type !== 1 && x.nRid === V.adv && ifidName(x.nIfid) === V.id); if (!back) continue;
            let hops = V.hops;
            if (V.root || V.hops.every(h => h.gw === null)) {       // the router is on a link we are on: its link-local address is the next hop
              const ll = this.lsdb.get(key(T_LINK, ifidName(back.ifid), r));
              hops = V.hops.map(h => ({iface: h.iface, gw: ll && !this._isMaxAge(ll) ? ll.body.ll : null}));
            }
            consider({t: "r", adv: r, id: "0.0.0.0"}, 0, hops);
          }
        }
      }
    }
    for (const l of inps) {
      const rf = l.body.ref;
      const v = dist.get(rf.type === T_ROUTER ? vk("r", rf.adv) : vk("n", rf.adv, rf.id));
      if (!v) continue;
      for (const p of l.body.prefixes) {
        if (this._own(p) || !v.hops.length || v.hops.some(h => !h.gw)) continue;
        const cost = v.dist + p.metric, k = `${p.net}/${p.len}`, cur = routes.get(k);
        if (cur && cur.cost < cost) continue;
        if (cur && cur.cost === cost) { for (const h of v.hops) if (!cur.hops.some(x => x.iface === h.iface && x.gw === h.gw)) cur.hops.push(h); continue; }
        routes.set(k, {cidr: `${intToIp6(p.net)}/${p.len}`, net: p.net, len: p.len, mask: maskOf6(p.len), cost, hops: [...v.hops]});
      }
    }
    // An external type 2 default: the lowest advertised metric wins, and the internal cost to its router breaks a tie.
    let best = [Infinity, Infinity];
    for (const l of this.lsdb.values()) {
      if (l.type !== T_EXTERNAL || this._isMaxAge(l) || l.adv === this.rid) continue;
      const v = dist.get(vk("r", l.adv));
      if (!v?.hops.length || v.hops.some(h => !h.gw) || l.body.metric > best[0] || (l.body.metric === best[0] && v.dist >= best[1])) continue;
      best = [l.body.metric, v.dist];
      routes.set("0/0", {cidr: "::/0", net: 0n, len: 0, mask: 0n, cost: l.body.metric, hops: [...v.hops]});
    }
    const out = [...routes.values()].map(r => ({...r, hops: [...r.hops].sort((a, b) => (a.gw < b.gw ? -1 : a.gw > b.gw ? 1 : 0) || a.iface.localeCompare(b.iface))}))
      .sort((a, b) => (a.net < b.net ? -1 : a.net > b.net ? 1 : 0) || a.len - b.len);
    const before = sj(this.routes.map(r => [r.cidr, r.cost, r.hops]));
    this.routes = out;
    if (before !== sj(out.map(r => [r.cidr, r.cost, r.hops]))) this.log("ospf6-spf", `SPF: ${out.length} route(s): ${out.map(r => `${r.cidr} via ${r.hops.map(h => h.gw).join("/")} cost ${r.cost}`).join(", ") || "none"}`);
  }
  _ifaceOfId(ifid) { return [...this.ifs.values()].find(i => i.ifid === ifid)?.name; }
  /** Is this one of the prefixes our own interfaces hold? (connected routes win) */
  _own(p) { return this.v6.addrs.some(a => a.net === p.net && a.prefix === p.len); }

  // ----- views -----
  /** Routes for the forwarding table (Ip6.route): the lowest next hop of every OSPFv3 route. */
  fib() { return this.routes.map(r => ({cidr: r.cidr, net: r.net, len: r.len, mask: r.mask, metric: r.cost, iface: r.hops[0].iface, gw: r.hops[0].gw})); }
  /** [{routerId, iface, state, role, ifState}]: role is the neighbor's, ifState our interface's */
  neighbors() {
    const out = [];
    for (const i of [...this.ifs.values()].sort((a, b) => a.name.localeCompare(b.name))) for (const n of [...i.nbrs.values()].sort((a, b) => cmpRid(a.rid, b.rid)))
      out.push({routerId: n.rid, iface: i.name, state: n.state, role: i.state === "Point-To-Point" ? "-" : n.rid === i.dr ? "DR" : n.rid === i.bdr ? "BDR" : "DROther", ifState: i.state === "Backup" ? "BDR" : i.state});
    return out;
  }
  /** Every interface OSPFv3 is enabled on, also those whose cable is out (ospf6d lists them as Down). */
  interfaces() {
    return Object.keys(this.node.ifaces).sort().filter(n => this.enabled(n)).map(n => {
      const i = this.ifs.get(n);
      return i ? {iface: n, ifid: i.ifid, state: i.state === "Backup" ? "BDR" : i.state, cost: i.cost, priority: i.priority, dr: i.dr, bdr: i.bdr, passive: i.passive}
        : {iface: n, ifid: this.ifid(n), state: "Down", cost: (this.opts[n] || {}).cost ?? OSPF6_DEFAULTS.cost, priority: (this.opts[n] || {}).priority ?? OSPF6_DEFAULTS.priority, dr: "0.0.0.0", bdr: "0.0.0.0", passive: !!(this.opts[n] || {}).passive};
    });
  }
  /** [{network, cost, via: [{gw, iface}]}] */
  describe() { return this.routes.map(r => ({network: r.cidr, cost: r.cost, via: r.hops.map(h => ({gw: h.gw, iface: h.iface}))})); }
  /** The link state database without MaxAge entries: [{type, id, adv, iface?, ...contents}] with interface IDs as numbers. */
  database() {
    const T = {[T_EXTERNAL]: "as-external", [T_ROUTER]: "router", [T_NETWORK]: "network", [T_LINK]: "link", [T_INP]: "intra-area-prefix"};
    const pf = ps => ps.map(p => ({prefix: `${intToIp6(p.net)}/${p.len}`, ...(p.metric !== undefined ? {metric: p.metric} : {})}));
    return [...this.lsdb.values()].filter(l => !this._isMaxAge(l)).sort((a, b) => a.type - b.type || cmpRid(a.id, b.id) || cmpRid(a.adv, b.adv)).map(l => {
      const base = {type: T[l.type], id: +l.id.split(".")[3], adv: l.adv, seq: l.seq};
      if (l.type === T_EXTERNAL) return {...base, prefix: "::/0", metric: l.body.metric};
      if (l.type === T_ROUTER) return {...base, links: l.body.links.map(x => ({...x}))};
      if (l.type === T_NETWORK) return {...base, attached: [...l.body.attached]};
      if (l.type === T_LINK) return {...base, iface: l.iface, ll: l.body.ll, prefixes: pf(l.body.prefixes)};
      return {...base, ref: {type: T[l.body.ref.type], id: +l.body.ref.id.split(".")[3], adv: l.body.ref.adv}, prefixes: pf(l.body.prefixes)};
    });
  }
}
