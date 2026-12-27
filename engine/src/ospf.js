// OSPFv2 (RFC 2328) on a router, with several areas and ABRs, written from the RFC and validated against FRRouting's ospfd in
// Linux namespaces (validate/ospf/). Nothing here is copied from any implementation.
//
//   - A router runs OSPF on the interfaces its `networks` list names (an interface name, or a prefix that holds
//     the interface's address). Its router ID is `routerId`, or its highest interface address.
//   - Every interface is a broadcast network (Ethernet) or, with `interfaces.<if>.type: "point-to-point"`, a
//     point-to-point one. Defaults: hello 10 s, dead 40 s, retransmit 5 s, priority 1, cost from the interface bandwidth against a 100 Mb/s
//     reference (`referenceBandwidth`; 0 keeps a fixed cost of 10).
//   - Packets are IP protocol 89 with TTL 1. Hellos go to 224.0.0.5 (MAC 01:00:5e:00:00:05). On a broadcast
//     network Database Description, Link State Request and direct acknowledgments are unicast to the neighbor,
//     flooded updates go to 224.0.0.5 (from the DR and BDR) or to 224.0.0.6, the DR/BDR group (from the others);
//     on point-to-point everything goes to 224.0.0.5.
//   - Neighbor states Down, Init, 2-Way, ExStart, Exchange, Loading, Full; the master (higher router ID) and
//     slave exchange database summaries (RFC 2328 10.6), then request and flood what is missing (13).
//   - DR and BDR election on broadcast networks (9.4): the wait timer (the dead interval) delays the first
//     election, except that a hello naming a DR/BDR ends the wait at once. There is no preemption.
//   - Router LSAs (a point-to-point link and a stub for each point-to-point interface; a transit link to the DR
//     or a stub for each broadcast one) and network LSAs (from the DR, listing fully adjacent routers).
//     Unlike RFC 2328 (MinLSInterval), and like ospfd 8.4, a changed LSA is reoriginated at once, so a neighbor may get two
//     instances within MinLSArrival and drop the second until it is retransmitted. A received copy newer than ours that claims
//     to be ours is superseded or flushed (13.4).
//   - SPF (16) over the LSDB with the usual back-link checks; routes cost the path plus the stub metric.
//     SPF retains equal-cost paths. The forwarding table installs up to maximumPaths next hops per prefix.
//
//   - Areas: `networks` entries are an interface or prefix (area 0) or {network, area}. Every area has its own
//     database, flooding, DR elections and SPF; a router with interfaces up in the backbone and another area is an ABR
//     (B bit in its router LSAs). An ABR originates a type 3 summary LSA into each area for every prefix it reaches
//     outside that area (12.4.3: into the backbone only intra-area routes; not for a route whose way out is through
//     the target area) and computes inter-area routes (16.2) from the backbone's summaries.
//
// Not modeled: virtual links,
// demand circuits, non-broadcast and point-to-multipoint networks, LSA aging out of the database (only the
// 30 minute refresh of our own LSAs), checksums (LSAs carry none), fragments of a single LSA larger than the MTU.

import {lsaLength, signOspf, verifyOspf} from "./ospf-auth.js";
import {lsaHeader, copyHeader, newerChecksum} from "./wire-routing.js";
import {intToIp, ipToInt, parseCidr, inSubnet, addressList} from "./addr.js";
import {ifaceMtu} from "./gre.js";

export const OSPF_ALL_SPF = "224.0.0.5", OSPF_ALL_SPF_MAC = "01:00:5e:00:00:05";
export const OSPF_ALL_DR = "224.0.0.6", OSPF_ALL_DR_MAC = "01:00:5e:00:00:06";
export const OSPF_DEFAULTS = {hello: 10, dead: 40, retransmit: 5, priority: 1, cost: 10};
const TYPES = ["broadcast", "point-to-point"];
const MAX_AGE = 3600, MAX_AGE_DIFF = 900, MIN_LS_ARRIVAL = 1, MAXAGE_KEEP = 60, SPF_HOLD_INIT = 0.05, SPF_HOLD_MAX = 5, REFRESH = 1800, ABR_TASK_DELAY = 7, INITIAL_SEQ = 0x80000001;
const ST = {Down: 0, Init: 1, "2-Way": 2, ExStart: 3, Exchange: 4, Loading: 5, Full: 6};
const key = (area, type, id, adv) => `${type === 5 ? "-" : area}|${type}|${id}|${adv}`;       // type 5 (AS external) is flooded in every area; the rest belong to one
const AREA0 = "0.0.0.0", LS_INFINITY = 0xffffff;
const normArea = a => { if (typeof a === "number" || /^\d+$/.test(String(a))) { const n = +a; return [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255].join("."); } return String(a); };
const ipLt = (a, b) => ipToInt(a) < ipToInt(b);
const cmpIp = (a, b) => ipToInt(a) - ipToInt(b);
const E_BIT = 0x02, N_BIT = 0x08;

// Stub/NSSA are a teaching model: follows the published standard / documented behaviour, not compared frame-for-frame with real equipment.
const areaOptions = type => type === "stub" ? 0 : type === "nssa" ? N_BIT : E_BIT;

export class Ospf {
  /** cfg: {routerId?, networks: [ifname | "a.b.c.d/len"], passive?: [ifname], interfaces?: {ifname: {type, priority, cost, hello, dead, retransmit}}} */
  constructor(node, cfg = {}) {
    this.node = node; this.net = node.net;
    // networks: an interface name or prefix (area 0), or {network, area}
    this.networks = (cfg.networks || []).map(x => { const m = typeof x === "object" ? x.network : x; return {m: /^\d+\./.test(m) ? parseCidr(m) : m, area: typeof x === "object" && x.area !== undefined ? normArea(x.area) : AREA0}; });
    this.opts = cfg.interfaces || {};

    this.maximumPaths = cfg.maximumPaths ?? 4;
    this.areaConfig = new Map(Object.entries(cfg.areas || {}).map(([a,c]) => [normArea(a),c]));
    this.authConfigured = [...this.areaConfig.values(), ...Object.values(this.opts)].some(c => c.authentication && c.authentication !== "null");
    this.defaultOriginate = cfg.defaultOriginate;
    this.referenceBandwidth = cfg.referenceBandwidth ?? 100;   // Mb/s, as real routers (100 unless set): Fast and Gigabit Ethernet cost 1, a 1.544 Mb/s serial line 65. 0 keeps the old fixed cost of 10 on every interface (the validation networks use it)
    this.passive = new Set(cfg.passive || []);
    // ranges: [{area, network: "10.1.0.0/16", notAdvertise?}]: an ABR summarizes the intra-area routes of `area` inside the prefix as one summary LSA (12.4.3)
    this.ranges = (cfg.ranges || []).map(r => { const c = parseCidr(r.network); return {area: normArea(r.area), net: c.net, mask: c.mask, notAdvertise: !!r.notAdvertise}; });
    for (const [n, o] of Object.entries(this.opts)) if (o.type !== undefined && !TYPES.includes(o.type)) throw new Error(`${node.name}: ${n} type must be one of ${TYPES.join(", ")}`);
    // redistribute: [{source: "connected" | "static", metric?: 20, metricType?: 2}] makes this router an ASBR (type 5 LSAs)
    this.redist = (cfg.redistribute || []).map(r => ({source: r.source, metric: r.metric ?? 20, eType: r.metricType ?? 2}))
      .sort((a, b) => (b.source === "connected") - (a.source === "connected"));   // a subnet named twice takes the metric of `connected`
    this.externals = new Map(); this.asbrSummaries = new Map(); this.asbrs = new Map();
    this.cfgRouterId = cfg.routerId || null; this.processId = cfg.processId ?? 1;
    this.rid = null;
    this.ifs = new Map();                    // ifname -> interface state
    this.lsdb = new Map();                   // "type|id|adv" -> LSA {type, id, adv, seq, age0, t0, rcvd, body, maxAge}
    this.removerPasses = [];                 // when the MaxAge remover ran (for the validator)
    this.routes = []; this.started = false; this.spfTimer = null; this.ddCounter = 0;
  }

  // ----- helpers -----
  log(ev, d) { this.node.log(ev, d); }
  mismatch(text) {
    this.log("ospf-drop",text);
    this.net.logbus?.emit(this.node.name,{facility:"OSPF",severity:4,mnemonic:"MISMATCH",text});
  }
  _after(dt, fn) { const tok = {}; this.net._after(dt, () => { if (!this.retired && !tok.off) fn(); }, true); return tok; }
  _off(tok) { if (tok) tok.off = true; return null; }
  _linkUp(ifname) { return this.node.carrier(ifname); }
  /** The area an interface runs OSPF in (the first matching `networks` entry), or null. */
  areaOf(ifname) {
    const i = this.node.ifaces[ifname]; if (!i || !i.ip) return null;
    const n = this.networks.find(n => typeof n.m === "string" ? n.m === ifname : inSubnet(i.ip, n.m.net, n.m.mask));
    return n ? n.area : null;
  }
  enabled(ifname) { return this.areaOf(ifname) !== null; }
  /** A further address is advertised, never used for a neighbor, when a `network` statement covers it in the area of the interface's first address. */
  covers(ifname, a) {
    const n = this.networks.find(n => typeof n.m === "string" ? n.m === ifname : inSubnet(a.ip, n.m.net, n.m.mask));
    return !!n && n.area === this.areaOf(ifname);
  }
  /** The further addresses changed while OSPF runs: the router LSA, the external routes and the routing table follow. */
  syncAddresses() {
    if (!this.started) return;
    this._lsas(); this._spf();
    if (this.redist.length || this.defaultOriginate) { this._originateExternals(); this._gcMaxAge(); }
  }
  /** The areas this router is configured in: those of its OSPF interfaces, up or not (ospfd keeps an area, with an empty router LSA, while its cable is down). */
  areas() { return [...new Set(Object.keys(this.node.ifaces).map(n => this.areaOf(n)).filter(a => a !== null))].sort((a, b) => cmpIp(a, b)); }
  /** An area border router (3): configured in two or more areas, one of them the backbone. */
  isAbr() { const a = this.areas(); return a.length > 1 && a.includes(AREA0); }
  /** Does the backbone have a Full neighbor? Without one an ABR advertises only intra-area routes (ospfd: ospf_act_bb_connection), and here its router LSA
   *  drops the B bit (ospfd keeps the bit while a backbone port is up; setting it that early here moves router LSA sequence numbers away from ospfd's). */
  _backboneActive() { return [...this.ifs.values()].some(i => i.area === AREA0 && [...i.nbrs.values()].some(n => n.state === "Full")); }
  routerId() {
    if (this.rid) return this.rid;
    const preferred = this.cfgRouterId || this.node.loopbackId();
    if (preferred) return this._takeId(preferred);
    const ips = Object.values(this.node.ifaces).filter(i => i.ip).map(i => i.ip).sort(cmpIp);
    return ips.length ? this._takeId(ips[ips.length - 1]) : "0.0.0.0";   // no address yet: chosen when there is one
  }
  _takeId(id) {
    // what a process without any address wrote about itself goes away with its first router ID
    for (const [k, l] of this.lsdb || []) if (l.adv === "0.0.0.0") { this._off(l.tRefresh); this.lsdb.delete(k); }
    return (this.rid = id);
  }
  /** Is the NIC/IP layer to accept 224.0.0.5 (every running interface) or 224.0.0.6 (DR and BDR only)? */
  joined(ifname, group) {
    const i = this.ifs.get(ifname); if (!i || !i.running) return false;
    return group === OSPF_ALL_SPF || i.state === "DR" || i.state === "Backup";
  }

  // ----- lifecycle -----
  start() {
    if (this.started) return; this.started = true; this.routerId();
    for (const ifname of Object.keys(this.node.ifaces).sort()) if (this.enabled(ifname) && this._linkUp(ifname)) this._ifUp(ifname);
    this._lsas();
    if (this.redist.some(r => ["eigrp", "rip", "bgp"].includes(r.source))) this._after(0.5, () => { this._originateExternals(); this._gcMaxAge(); });
  }
  /** End every adjacency and start the process again (clear ip ospf process). */
  restart() {
    if (!this.started) return;
    for (const i of [...this.ifs.values()]) this._ifDown(i);
    for (const [k, l] of this.lsdb) { this._off(l.tRefresh); this.lsdb.delete(k); }
    this.tRedist = this._off(this.tRedist);
    this.rid = null;
    this.started = false; this.start(); this._spf();
  }
  linkChange(ifname, up) {
    if (this.started && this.node.routes.length) this._spf();   // a static route coming or going can cover or uncover an OSPF one
    if (this.started && (this.defaultOriginate || this.redist.length) && !this.enabled(ifname)) this._after(0, () => { this._originateExternals(); this._gcMaxAge(); });   // a redistributed connected or static route may come or go
    if (!this.started || !this.enabled(ifname)) return;
    if (up) { if (!this.ifs.has(ifname)) { this.log("ospf", `${ifname} is up: OSPF starts on it again`); this._ifUp(ifname); this._lsas(this.ifs.get(ifname)); } return; }
    const i = this.ifs.get(ifname); if (!i) return;
    this.log("ospf", `${ifname} lost carrier: its neighbors are gone and its link leaves our router LSA`);
    this._ifDown(i); this._lsas(i);
  }
  /** The settings of one interface, from the configuration. */
  _params(ifname) {
    const a = this.node.ifaces[ifname], o = this.opts[ifname] || {};
    const parent = a.parent ? this.node.ifaces[a.parent] : a;
    // Mb/s: the `bandwidth` setting, else 1.544 for a serial line (as real routers: the clock rate does not matter) or the Ethernet speed
    const kbps = this.node.bandwidth?.[ifname] ?? this.node.bandwidth?.[a.parent];
    const bandwidth = kbps ? kbps / 1000 : a.tunnel ? 0.1 : a.serial ? 1.544 : parent.ethernet?.speed ?? 1000;
    const cost = this.referenceBandwidth ? Math.min(65535, Math.max(1, Math.round(this.referenceBandwidth / bandwidth))) : OSPF_DEFAULTS.cost;
    const area = this.areaOf(ifname), settings = this.areaConfig.get(area), md5Keys = o.messageDigestKeys || {};
    const ids = Object.keys(md5Keys).map(Number).sort((a, b) => a - b);
    return {name: ifname, area, areaType: settings?.type ?? "normal", bandwidth,
      authType: o.authentication ?? settings?.authentication ?? "null", authKey: o.authenticationKey, md5Keys,
      // the newest MD5 key: the one added last (messageDigestYoungest), else the highest number
      txKeyId: ids.includes(o.messageDigestYoungest) ? o.messageDigestYoungest : ids.at(-1), ip: a.ip, mask: intToIp(a.mask), net: a.net, prefix: a.prefix,
      // a serial line (cable.js) and a tunnel (gre.js) are point-to-point; a loopback is its own type unless it is set to point-to-point
      type: a.loopback && o.type !== "point-to-point" ? "loopback" : o.type || (a.serial || a.tunnel ? "point-to-point" : "broadcast"),
      priority: o.priority ?? OSPF_DEFAULTS.priority,
      // as IOS, a loopback costs 1. ospfd advertises one with metric 0 whatever is configured (net.frrLoopback, set by tools/run_ospf.mjs)
      cost: a.loopback && o.type !== "point-to-point" && this.net.frrLoopback ? 0 : o.cost ?? (a.loopback ? 1 : cost),
      hello: o.hello ?? OSPF_DEFAULTS.hello, dead: o.dead ?? (o.hello ? o.hello * 4 : OSPF_DEFAULTS.dead), rxmt: o.retransmit ?? OSPF_DEFAULTS.retransmit,
      passive: !!a.loopback || this.passive.has(ifname)};
  }
  _ifUp(ifname) {
    const i = {...this._params(ifname), state: "Down", dr: "0.0.0.0", bdr: "0.0.0.0", nbrs: new Map(), running: true, tHello: null, tWait: null, tAck: null, acks: [], changed: false};
    this.ifs.set(ifname, i);
    if (i.type === "point-to-point" || i.priority === 0) i.ackBase = this.net.time;
    if (i.type === "loopback") i.state = "Loopback";          // no neighbors, no designated router
    else if (i.type === "point-to-point") i.state = "Point-To-Point";
    else if (i.priority === 0) i.state = "DROther";
    else { i.state = "Waiting"; i.tWait = this._after(i.dead, () => { i.tWait = null; this.log("ospf", `${ifname}: wait timer over, electing the DR`); this._elect(i); }); }
    this.log("ospf", `${ifname} (${i.ip}/${i.prefix}) starts OSPF as ${i.type}: ${i.state}, cost ${i.cost}, hello ${i.hello} s, dead ${i.dead} s`);
    if (i.passive) { this.log("ospf", `${ifname} is passive: its subnet is advertised, but no Hellos are sent or accepted`); return; }
    this._helloTick(i);                      // the first Hello goes out at once
  }
  _ifDown(i) {
    for (const n of [...i.nbrs.values()]) this._killNbr(i, n, false);
    i.tHello = this._off(i.tHello); i.tWait = this._off(i.tWait); i.tAck = this._off(i.tAck);
    i.running = false; i.state = "Down"; this.ifs.delete(i.name);
  }

  // ----- configuration changes -----
  /** Take a changed configuration (`next`: a process parsed from it) without restarting. An interface's adjacencies are reset only
   *  when its area, its area's type, its network type or its passive setting changes. Authentication settings are taken in place: a
   *  neighbor they no longer match ages out by the dead timer. A new router ID or process ID restarts the process. */
  reconfigure(next) {
    if (next.cfgRouterId !== this.cfgRouterId || next.processId !== this.processId) return false;
    const typeOf = (config, area) => config.get(area)?.type ?? "normal", was = this.areaConfig;
    for (const k of ["networks", "opts", "passive", "ranges", "redist", "defaultOriginate", "referenceBandwidth", "maximumPaths", "areaConfig", "authConfigured"]) this[k] = next[k];
    if (!this.started) return true;
    const elect = [], retyped = new Set([...was.keys(), ...this.areaConfig.keys()].filter(a => typeOf(was, a) !== typeOf(this.areaConfig, a)));
    for (const i of [...this.ifs.values()]) {
      const want = this.enabled(i.name) ? this._params(i.name) : null;
      if (!want || want.area !== i.area || want.type !== i.type || want.passive !== i.passive || want.areaType !== i.areaType) { this._ifDown(i); continue; }
      // a new newest key (or a new secret for it) starts a rollover: every neighbor has to show it has it
      if (want.txKeyId !== i.txKeyId || want.md5Keys[want.txKeyId] !== i.md5Keys[i.txKeyId] || want.authType !== i.authType)
        for (const n of i.nbrs.values()) { delete n.hasNewest; if (want.authType !== i.authType) delete n.authSequence; }
      Object.assign(i, {authType: want.authType, authKey: want.authKey, md5Keys: want.md5Keys, txKeyId: want.txKeyId});
      const hello = want.hello !== i.hello;
      if (want.priority !== i.priority && i.type === "broadcast" && i.state !== "Waiting") elect.push(i);
      Object.assign(i, {priority: want.priority, cost: want.cost, hello: want.hello, dead: want.dead, rxmt: want.rxmt});
      if (hello && !i.passive) { this._off(i.tHello); this._helloTick(i); }   // a neighbor with other timers now stops hearing us, and times out
    }
    // the database of an area that is gone or changed type goes with it, and external routes when no normal area is left
    const areas = new Set(this.areas()), external = [...areas].some(a => typeOf(this.areaConfig, a) === "normal");
    for (const [k, l] of this.lsdb) if (l.area === null ? !external : !areas.has(l.area) || retyped.has(l.area)) { this._off(l.tRefresh); this.lsdb.delete(k); }
    for (const ifname of Object.keys(this.node.ifaces).sort()) if (!this.ifs.has(ifname) && this.enabled(ifname) && this._linkUp(ifname)) this._ifUp(ifname);
    for (const i of elect) this._elect(i);
    this.tRedist = this._off(this.tRedist);
    this._lsas(); this._spf();
    return true;
  }

  // ----- hello -----
  _helloTick(i) {
    if (!i.running) return;
    this._sendHello(i);
    i.tHello = this._after(i.hello, () => this._helloTick(i));
  }
  _sendHello(i) {
    const seen = [...i.nbrs.values()].filter(n => ST[n.state] >= ST.Init);
    const nb = seen.map(n => n.rid).sort(cmpIp);
    // Let waiting peers start their election when a neighbor reports us in both roles (ospfd ospf_make_hello).
    const bdr = seen.some(n => n.dr === i.ip && n.bdr === i.ip) ? "0.0.0.0" : i.bdr;
    this._send(i, OSPF_ALL_SPF, {type: "hello", mask: i.mask, helloInterval: i.hello, options: areaOptions(i.areaType), priority: i.priority, deadInterval: i.dead,
      dr: i.dr, bdr, neighbors: nb}, 24 + 20 + 4 * nb.length);
  }
  _send(i, dst, body, size) {
    // MD5 key rollover: while a neighbor has not used the newest key yet, the packet goes out once with each configured key
    const ids = i.authType === "md5" ? Object.keys(i.md5Keys).map(Number) : [];
    if (ids.length > 1 && [...i.nbrs.values()].some(n => !n.hasNewest)) for (const id of ids) this._sendOne(i, dst, body, size, id);
    else this._sendOne(i, dst, body, size, i.txKeyId);
  }
  _sendOne(i, dst, body, size, keyId) {
    const a = this.node.ifaces[i.name], ospf = {version: 2, routerId: this.routerId(), area: i.area, ...body, size};
    const failure = signOspf(ospf, i, this.net.time, keyId);
    if (failure) { this.mismatch(`${body.type} on ${i.name}: ${failure}`); return; }
    const ip = {src: i.ip, dst, ttl: 1, proto: "ospf", ospf};
    if (dst === OSPF_ALL_SPF || dst === OSPF_ALL_DR)
      return this.node.send(i.name, {src: a.mac, dst: dst === OSPF_ALL_SPF ? OSPF_ALL_SPF_MAC : OSPF_ALL_DR_MAC, type: "ipv4", ip});
    this.node.out({iface: i.name, nextHop: dst}, ip, false);
  }
  /** Where an OSPF packet to neighbor n goes: its own address on a broadcast network, 224.0.0.5 on point-to-point. */
  /** Where flooding, delayed acknowledgments and answers to requests go: all routers, or the DR and BDR (RFC 2328 8.1). */
  _group(i) { return i.type === "point-to-point" || i.state === "DR" || i.state === "Backup" ? OSPF_ALL_SPF : OSPF_ALL_DR; }
  _to(i, n) { return i.type === "point-to-point" ? OSPF_ALL_SPF : n.ip; }

  /** Bytes left for the body of one packet on interface i: its MTU less the IP and OSPF headers and, with MD5, the digest. */
  _room(i) { return ifaceMtu(this.node.ifaces[i.name]) - 20 - 24 - (i.authType === "md5" ? 16 : 0); }

  // ----- receiving -----
  /** An OSPF packet addressed to this router (unicast, 224.0.0.5, or 224.0.0.6 when DR/BDR). */
  receive(ifname, p) {
    const o = p.ospf, i = this.ifs.get(ifname);
    if (!o || !i || !i.running) return;
    if (this.node.owns(p.src)) return;
    if (i.passive) { this.log("ospf-drop", `${o.type} from ${p.src}: ${ifname} is passive`); return; }
    if (o.area !== i.area) { this.mismatch(`${o.type} from ${p.src}: area ${o.area}, ${ifname} is in area ${i.area}`); return; }
    if (i.type === "broadcast" && !inSubnet(p.src, i.net, ipToInt(i.mask))) { this.log("ospf-drop", `${o.type} from ${p.src}: not on ${ifname}'s subnet`); return; }
    if (o.routerId === this.routerId()) { this.log("ospf-drop", `${o.type} from ${p.src}: same router ID ${o.routerId} as mine`); return; }
    const n = i.nbrs.get(p.src);
    const failure = verifyOspf(o, i, n?.authSequence);
    if (failure) {
      // a neighbor we authenticate, also sending a copy signed with a key we don't have (its key rollover), is not worth a message
      if (n && i.authType === "md5" && o.auth?.type === "md5" && !i.md5Keys[o.auth.keyId]) return this.log("ospf-drop", `${o.type} from ${p.src} on ${ifname}: signed with key ${o.auth.keyId}, which is not configured here`);
      return this.mismatch(`${o.type} from ${p.src} on ${ifname}: ${failure}`);
    }
    if (n && i.authType === "md5") { n.authSequence = o.auth.sequence; if (o.auth.keyId === i.txKeyId) n.hasNewest = true; }
    if (o.type === "hello") return this._onHello(i, p, o);
    if (!n) { this.log("ospf-drop", `${o.type} from ${p.src}: not a known neighbor`); return; }
    if (o.type === "dd") this._onDD(i, n, o);
    else if (o.type === "lsr") this._onLsr(i, n, o);
    else if (o.type === "lsu") this._onLsu(i, n, o);
    else if (o.type === "ack") this._onAck(i, n, o);
    this._settle(i);
  }
  _onHello(i, p, h) {
    if ((h.options & (E_BIT | N_BIT)) !== areaOptions(i.areaType)) {
      this.mismatch(`hello from ${p.src} on ${i.name}: neighbor settings do not match this ${i.areaType} area ${i.area}`);
      return;
    }
    if (i.type === "broadcast" && h.mask !== i.mask) { this.log("ospf-drop", `hello from ${p.src}: mask ${h.mask} ≠ ${i.mask}`); return; }
    if (h.helloInterval !== i.hello || h.deadInterval !== i.dead) { this.log("ospf-drop", `hello from ${p.src}: timers ${h.helloInterval}/${h.deadInterval} ≠ ${i.hello}/${i.dead}`); return; }
    let n = i.nbrs.get(p.src);
    if (!n) {
      n = {ip: p.src, rid: h.routerId, prio: h.priority, dr: h.dr, bdr: h.bdr, state: "Down", i, tInact: null, tRxmt: null, tDD: null, tReq: null,
        reqList: new Map(), reqLast: null, rxmt: new Map(), summary: [], iAmMaster: false, ddSeq: 0, lastDD: null, lastRecv: null};
      if (i.authType === "md5") { n.authSequence = h.auth.sequence; if (h.auth.keyId === i.txKeyId) n.hasNewest = true; }
      i.nbrs.set(p.src, n);
    }
    const old = {prio: n.prio, isDr: n.dr === n.ip, isBdr: n.bdr === n.ip};
    n.rid = h.routerId; n.prio = h.priority; n.dr = h.dr; n.bdr = h.bdr;
    n.tInact = this._off(n.tInact);
    n.tInact = this._after(i.dead, () => { n.tInact = null; this.log("ospf-dead", `${n.rid} (${n.ip}) on ${i.name}: no hello for ${i.dead} s, neighbor is down`); this._killNbr(i, n, true, `no hello for ${i.dead} s (dead timer expired)`); this._settle(i); });
    if (n.state === "Down") this._setState(n, "Init");
    if (h.neighbors.includes(this.routerId())) {
      if (n.state === "Init") { this._setState(n, "2-Way"); this._adjOk(i, n); }
    } else if (ST[n.state] >= ST["2-Way"]) { this.log("ospf", `${n.rid} no longer lists us: back to Init`); this._resetAdj(n); this._setState(n, "Init"); }
    if (i.type === "broadcast") {
      const isDr = n.dr === n.ip, isBdr = n.bdr === n.ip;
      if (i.state === "Waiting" && ((isDr && n.bdr === "0.0.0.0") || isBdr)) { this.log("ospf", `${n.rid} names a ${isBdr ? "BDR" : "DR"} on ${i.name}: the wait is over`); i.tWait = this._off(i.tWait); this._elect(i); }
      else if (n.prio !== old.prio || isDr !== old.isDr || isBdr !== old.isBdr) i.changed = true;
    }
    this._settle(i);
  }
  /** Events queued while a packet was processed: a neighbor change makes a new DR election. */
  _settle(i) { if (i.changed && i.running) { i.changed = false; if (i.state !== "Waiting" && i.state !== "Down") this._elect(i); } }

  // ----- neighbor state -----
  _setState(n, s) {
    const old = n.state; if (old === s) return;
    n.state = s;
    if (s === "Exchange") this._armRxmt(n.i, n);
    this.log("ospf-nbr", `${n.rid} (${n.ip}) on ${n.i.name}: ${old} → ${s}`);
    if (this.node.net.logbus) this.node.net.logbus.ospfNeighbor(this.node, n, old, s, s === "Full" ? "databases are in sync" : "");
    if (n.i.type === "broadcast" && (ST[old] >= 2) !== (ST[s] >= 2)) n.i.changed = true;
    if ((old === "Full") !== (s === "Full")) this._lsas(n.i);
  }
  _killNbr(i, n, notify, why = "the interface or the neighbor went away") {
    this._resetAdj(n); n.tInact = this._off(n.tInact);
    const was = n.state;
    n.state = "Down";
    if (was !== "Down" && this.node.net.logbus) this.node.net.logbus.ospfNeighbor(this.node, n, was, "Down", why); i.nbrs.delete(n.ip);
    if (notify) { if (i.type === "broadcast") i.changed = true; this._lsas(i); }
  }
  _resetAdj(n) { n.reqList.clear(); n.rxmt.clear(); n.summary = []; n.tRxmt = this._off(n.tRxmt); n.tDD = this._off(n.tDD); n.tReq = this._off(n.tReq); n.reqLast = null; n.lastDD = null; n.lastRecv = null; }
  _needAdj(i, n) { return i.type === "point-to-point" || i.state === "DR" || i.state === "Backup" || n.ip === i.dr || n.ip === i.bdr; }
  _adjOk(i, n) {
    if (n.state === "2-Way") { if (this._needAdj(i, n)) this._exStart(i, n); }
    else if (ST[n.state] >= ST.ExStart && !this._needAdj(i, n)) { this.log("ospf", `${n.rid}: no adjacency needed any more`); this._resetAdj(n); this._setState(n, "2-Way"); }
  }

  // ----- DR / BDR election (9.4) -----
  _elect(i) {
    if (!i.running || i.type !== "broadcast") return;
    i.tWait = this._off(i.tWait);
    const oldDr = i.dr, oldBdr = i.bdr, oldState = i.state;
    let dr = i.dr, bdr = i.bdr;
    const run = () => {
      const cands = [];
      if (i.priority > 0) cands.push({ip: i.ip, rid: this.routerId(), prio: i.priority, dr, bdr});
      for (const n of i.nbrs.values()) if (ST[n.state] >= ST["2-Way"] && n.prio > 0) cands.push({ip: n.ip, rid: n.rid, prio: n.prio, dr: n.dr, bdr: n.bdr});
      const best = list => list.reduce((a, b) => !a || b.prio > a.prio || (b.prio === a.prio && ipLt(a.rid, b.rid)) ? b : a, null);
      const notDr = cands.filter(c => c.dr !== c.ip);
      const claimB = notDr.filter(c => c.bdr === c.ip);
      const nb = best(claimB.length ? claimB : notDr);
      const claimD = cands.filter(c => c.dr === c.ip);
      const nd = best(claimD);
      bdr = nb ? nb.ip : "0.0.0.0";
      dr = nd ? nd.ip : bdr;                      // nobody claims DR: the BDR is promoted
    };
    run();
    const was = {dr: oldDr === i.ip, bdr: oldBdr === i.ip}, now = {dr: dr === i.ip, bdr: bdr === i.ip};
    if (was.dr !== now.dr || was.bdr !== now.bdr) { i.dr = dr; i.bdr = bdr; run(); }   // our own claim changed: elect again with it (step 4)
    i.dr = dr; i.bdr = bdr;
    if (i.state === "Waiting") i.ackBase = this.net.time;
    i.state = dr === i.ip ? "DR" : bdr === i.ip ? "Backup" : "DROther";
    if (i.state !== oldState || i.dr !== oldDr || i.bdr !== oldBdr) {
      this.log("ospf-dr", `${i.name}: DR ${i.dr}, BDR ${i.bdr}; this router is ${i.state}`);
      for (const n of [...i.nbrs.values()]) if (ST[n.state] >= ST["2-Way"]) this._adjOk(i, n);
      this._lsas(i);
    }
  }

  // ----- database exchange (10.6 - 10.9) -----
  _exStart(i, n) {
    this._resetAdj(n); this._setState(n, "ExStart");
    n.iAmMaster = true; n.ddSeq = 1 + (this.ddCounter++);
    this._sendInitDD(i, n);
  }
  _sendInitDD(i, n) {
    n.lastDD = {flags: {i: true, m: true, ms: true}, seq: n.ddSeq, headers: []};
    this._emitDD(i, n); this._armDD(i, n);
  }
  _emitDD(i, n) {
    const d = n.lastDD;
    this._send(i, this._to(i, n), {type: "dd", mtu: 1500, options: areaOptions(i.areaType), flags: {...d.flags}, seq: d.seq, headers: d.headers.map(copyHeader)}, 24 + 8 + 20 * d.headers.length);
  }
  /** Until the neighbor answers, the initial DD (ExStart) and, on the master, every DD (Exchange) is resent each retransmit interval. */
  _armDD(i, n) {
    n.tDD = this._off(n.tDD);
    n.tDD = this._after(i.rxmt, () => {
      n.tDD = null;
      if (n.state === "ExStart" || (n.state === "Exchange" && n.iAmMaster)) { this._emitDD(i, n); this._armDD(i, n); }
    });
  }
  _hdr(l) {
    const h = lsaHeader(2, l, l.age ?? this._age(l));
    if (this.authConfigured && l.body) h.options = this._lsaOptions(l);   // a signed packet covers them
    return h;
  }   // a received LSA carries its age; a database entry computes it
  _nextDD(i, n, ms) {
    const chunk = n.summary.splice(0, Math.max(1, Math.floor((this._room(i) - 8) / 20)));
    n.lastDD = {flags: {i: false, m: n.summary.length > 0, ms}, seq: n.ddSeq, headers: chunk};
    this._emitDD(i, n);
    if (ms) this._armDD(i, n);
  }
  _seqMismatch(i, n, why) { this.log("ospf-nbr", `${n.rid}: ${why}: back to ExStart`); this._exStart(i, n); }
  _onDD(i, n, d) {
    if (n.state === "Init") { this._setState(n, "2-Way"); this._adjOk(i, n); }
    if (ST[n.state] < ST.ExStart) return;
    if (n.state === "ExStart") {
      const f = d.flags;
      if (f.i && f.m && f.ms && d.headers.length === 0 && ipLt(this.routerId(), n.rid)) { n.iAmMaster = false; n.ddSeq = d.seq; }
      else if (!f.i && !f.ms && d.seq === n.ddSeq && ipLt(n.rid, this.routerId())) n.iAmMaster = true;
      else return;
      n.tDD = this._off(n.tDD);
      n.summary = [...this.lsdb.values()].filter(l => !this._isMaxAge(l) && this._inScope(l, i)).sort((a, b) => a.type - b.type || cmpIp(a.id, b.id) || cmpIp(a.adv, b.adv)).map(l => this._hdr(l));
      for (const [k, l] of this.lsdb) if (this._isMaxAge(l) && this._inScope(l, i)) { n.rxmt.set(k, l); }   // 10.3: MaxAge LSAs go on the retransmission list, not into the summary
      this.log("ospf-nbr", `${n.rid}: ${n.iAmMaster ? "we are the master" : "the neighbor is the master"}, exchanging ${n.summary.length} LSA header(s)`);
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
    const covered = new Set();
    for (const h of d.headers) {
      if (!this._allowsLsa(h.type, i)) return this._seqMismatch(i, n, "LSA type is not allowed in this area");
      const k = key(i.area, h.type, h.id, h.adv), mine = this.lsdb.get(k);
      const order = mine ? this._cmp(h, this._hdr(mine)) : 1;
      if (order > 0) n.reqList.set(k, h);
      if (mine && order >= 0) covered.add(k);
    }
    // Like ospfd, skip unsent descriptions when the peer has this copy or a newer one.
    if (covered.size) n.summary = n.summary.filter(h => !covered.has(key(i.area, h.type, h.id, h.adv)));
    let done;
    if (n.iAmMaster) {
      done = !n.lastDD.flags.m && !f.m;
      if (!done) { n.ddSeq++; this._nextDD(i, n, true); }
    } else {
      n.ddSeq = d.seq; this._nextDD(i, n, false);
      done = !f.m && !n.lastDD.flags.m;
    }
    if (!n.tReq) this._sendLsr(i, n);   // requests run alongside the exchange (10.9)
    if (done) this._exchangeDone(i, n);
  }
  _exchangeDone(i, n) {
    n.tDD = this._off(n.tDD);
    if (n.reqList.size === 0) { this.log("ospf-nbr", `${n.rid}: databases are in sync`); return this._setState(n, "Full"); }
    this._setState(n, "Loading");
  }
  /**
   * One request packet is outstanding at a time, holding as many of the wanted headers as the MTU allows. The next leaves when the
   * last one in it arrives while Loading; otherwise on the retransmit timer, which starts with the first request. As ospfd does.
   */
  _sendLsr(i, n) {
    const max = Math.max(1, Math.floor(this._room(i) / 12));   // each request is 12 bytes
    const part = [];
    for (const [k, h] of n.reqList) { part.push({type: h.type, id: h.id, adv: h.adv}); n.reqLast = k; if (part.length === max) break; }
    if (!part.length) return;
    this._send(i, this._to(i, n), {type: "lsr", requests: part}, 24 + 12 * part.length);
    if (!n.tReq) this._armLsr(i, n);
  }
  _armLsr(i, n) {
    n.tReq = this._after(i.rxmt, () => {
      n.tReq = null;
      if (n.state !== "Exchange" && n.state !== "Loading") return;
      this._sendLsr(i, n);
      if (!n.tReq) this._armLsr(i, n);
    });
  }
  /** A wanted LSA has arrived, from this neighbor or another. What that means while Loading is looked at once the packet is dealt with. */
  _unrequest(n, k) {
    n.reqList.delete(k);
    if (n.reqLast === k) n.reqLast = null;
    if (n.state === "Loading" && !n.loadingCheck) {
      n.loadingCheck = this._after(0, () => { n.loadingCheck = null; this._checkLoading(n); });
    }
  }
  _checkLoading(n) {
    if (n.state !== "Loading" || n.i.nbrs.get(n.ip) !== n) return;
    if (!n.reqList.size) {
      n.tReq = this._off(n.tReq); this.log("ospf-nbr", `${n.rid}: everything requested has arrived`); this._setState(n, "Full");
    } else if (n.reqLast === null) { n.tReq = this._off(n.tReq); this._sendLsr(n.i, n); }
  }
  _onLsr(i, n, r) {
    if (ST[n.state] < ST.Exchange) return;
    const out = [];
    for (const q of r.requests) {
      const l = this.lsdb.get(key(i.area, q.type, q.id, q.adv));
      if (!l || !this._inScope(l, i)) { this.log("ospf-nbr", `${n.rid} asks for an LSA we don't have`); return this._seqMismatch(i, n, "bad LS request"); }
      out.push(l);
    }
    this._sendLsu(i, this._group(i), out);   // others on the LAN hear it too; only retransmissions go straight to the neighbor
  }
  /** As many Link State Updates as the LSAs need, each filled as far as the MTU allows. */
  _sendLsu(i, dst, lsas) {
    let part = [], size = 4;
    for (const l of lsas) {
      const len = lsaLength(l);
      if (part.length && size + len > this._room(i)) { this._lsuPacket(i, dst, part); part = []; size = 4; }
      part.push(l); size += len;
    }
    if (part.length) this._lsuPacket(i, dst, part);
  }
  _lsuPacket(i, dst, lsas) {
    this._send(i, dst, {type: "lsu", lsas: lsas.map(l => ({type: l.type, id: l.id, adv: l.adv, seq: l.seq, age: Math.min(MAX_AGE, this._age(l) + 1), body: l.body,
      ...(i.authType !== "null" ? {options: this._lsaOptions(l)} : {})}))},
      24 + 4 + lsas.reduce((s, l) => s + lsaLength(l), 0));
  }

  // ----- flooding (13) -----
  _onLsu(i, n, u) {
    if (ST[n.state] < ST.Exchange) return;
    for (const rl of u.lsas) {
      if (!this._allowsLsa(rl.type, i)) continue;
      const k = key(i.area, rl.type, rl.id, rl.adv), mine = this.lsdb.get(k);
      const rMax = rl.age >= MAX_AGE;
      if (rMax && !mine && ![...this.ifs.values()].some(x => [...x.nbrs.values()].some(m => m.state === "Exchange" || m.state === "Loading"))) { this._ack(i, n, rl); continue; }
      const c = mine ? this._cmp(rl, this._hdr(mine)) : 1;
      if (c > 0) {
        if (mine && !mine.self && this.net.time - mine.t0 < MIN_LS_ARRIVAL) continue;    // MinLSArrival: too soon after the last copy, flushed or not (13, 5a)
        for (const x of this.ifs.values()) for (const m of x.nbrs.values()) m.rxmt.delete(k);       // the old instance needs no more retransmitting
        const req = n.reqList.get(k); if (req && this._cmp(rl, req) >= 0) this._unrequest(n, k);
        const self = this._isSelf(rl);
        const inst = this._install({...rl, area: i.area}, false);
        const back = this._flood(inst, n);
        this.log("ospf-lsa", `${this._name(rl)} from ${n.rid}: ${mine ? "newer, seq " + rl.seq.toString(16) : "new"}`);
        if (!back && !(i.state === "Backup" && n.ip !== i.dr)) this._delayAck(i, rl);
        if (self) this._fightBack(inst);
      } else if (c === 0) {
        if (n.rxmt.has(k)) { n.rxmt.delete(k); if (i.state === "Backup" && n.ip === i.dr) this._delayAck(i, rl); }
        else this._ack(i, n, rl);
        const req = n.reqList.get(k); if (req && this._cmp(rl, req) >= 0) this._unrequest(n, k);
      } else {
        const req = n.reqList.get(k);
        if (req) { this._seqMismatch(i, n, "bad LS request (older LSA than asked for)"); return; }
        if (!(mine.maxAge && mine.seq === 0xffffffff)) this._sendLsu(i, this._to(i, n), [mine]);
      }
    }
    this._gcMaxAge();
  }
  /** Flood lsa out of the interfaces (13.3). Returns true when it went back out the interface it arrived on. */
  _flood(lsa, from) {
    const k = key(lsa.area, lsa.type, lsa.id, lsa.adv); let back = false;
    for (const i of this.ifs.values()) {
      if (!this._inScope(lsa, i)) continue;
      let added = false;
      for (const n of i.nbrs.values()) {
        if (ST[n.state] < ST.Exchange) continue;
        if (n.state === "Exchange" || n.state === "Loading") {
          const req = n.reqList.get(k);
          if (req) { const c = this._cmp(lsa, req); if (c < 0) continue; this._unrequest(n, k); if (c === 0) continue; }
        }
        if (from && n === from) continue;
        n.rxmt.set(k, lsa); added = true;
      }
      if (!added) continue;
      const here = from && from.i === i;
      if (here && (i.dr === from.ip || i.bdr === from.ip)) continue;
      if (here && i.state === "Backup") continue;
      if (this.summaryFloods) {
        if (!this.summaryFloods.has(i)) this.summaryFloods.set(i, []);
        this.summaryFloods.get(i).push(lsa);
      } else this._sendLsu(i, this._group(i), [lsa]);
      if (here) back = true;
    }
    return back;
  }
  /** ospfd's retransmission timer: one per neighbor, started when the adjacency enters Exchange and running every retransmit interval. A
   *  tick resends only the LSAs that were received (or originated, or flushed) at least one interval ago, so one that is younger
   *  than that at a tick waits for the next one, almost two intervals in all. */
  _armRxmt(i, n) {
    if (n.tRxmt) return;
    n.tRxmt = this._after(i.rxmt, () => {
      n.tRxmt = null;
      if (ST[n.state] < ST.Exchange) return;
      this._sendLsu(i, this._to(i, n), [...n.rxmt.values()].filter(l => this.net.time >= l.rcvd + i.rxmt));
      this._armRxmt(i, n);
    });
  }
  _ack(i, n, l) { this._send(i, this._to(i, n), {type: "ack", headers: [this._hdr(l)]}, 24 + 20); }
  _delayAck(i, l) {
    i.acks.push(this._hdr(l));
    // as ospfd: on a one second tick from when the interface came up or left Waiting (ackBase), so within a second, not after exactly one
    if (!i.tAck) i.tAck = this._after(1 - ((this.net.time - (i.ackBase ?? this.net.time)) % 1), () => {
      i.tAck = null; const hs = i.acks; i.acks = [];
      if (!i.running || !hs.length) return;
      const dst = this._group(i);
      const max = Math.max(1, Math.floor(this._room(i) / 20));
      for (let k = 0; k < hs.length; k += max) { const part = hs.slice(k, k + max); this._send(i, dst, {type: "ack", headers: part}, 24 + 20 * part.length); }
    });
  }
  _onAck(i, n, a) {
    if (ST[n.state] < ST.Exchange) return;
    for (const h of a.headers) { const k = key(n.i.area, h.type, h.id, h.adv), l = n.rxmt.get(k); if (l && this._cmp(h, this._hdr(l)) === 0) { n.rxmt.delete(k); } }
    this._gcMaxAge();
  }
  /** A MaxAge LSA waits for the router's remover timer (14): when the first one enters an empty list the router arms one timer of
   *  MAXAGE_KEEP seconds; MaxAge LSAs that arrive while it runs share it. When it fires, every MaxAge LSA that no neighbor still has to
   *  acknowledge leaves the database, unless a neighbor is in Exchange or Loading; if any is left, the timer is armed again. So how long
   *  a flushed LSA stays depends on when the router's first MaxAge LSA of that round arrived (ospfd's maxage-delay works like this). */
  _gcMaxAge() {
    if (this.removerHold || this.tMaxAge || ![...this.lsdb].some(([k, l]) => this._isMaxAge(l) && !(this.removerIgnore && this.removerIgnore.has(k)))) return;
    this._armRemover();
  }
  _armRemover() {
    this.tMaxAge = this._after(MAXAGE_KEEP, () => { this.tMaxAge = null; this.removerPasses.push(this.net.time); this._sweepMaxAge(); this._gcMaxAge(); });
  }
  /** The remover's pass: every MaxAge LSA that no neighbor still has to acknowledge leaves the database, unless a neighbor is in Exchange or Loading. */
  _sweepMaxAge() {
    const busy = [...this.ifs.values()].some(x => [...x.nbrs.values()].some(m => m.state === "Exchange" || m.state === "Loading"));
    if (busy) return;
    for (const [k, l] of this.lsdb) {
      if (!this._isMaxAge(l)) continue;
      if (![...this.ifs.values()].some(x => [...x.nbrs.values()].some(m => m.rxmt.has(k)))) { this.lsdb.delete(k); this._spf(); }
    }
  }
  /** Validation only. Whether ospfd's remover timer was armed during start-up (a MaxAge LSA flushed within the first seconds) is a race of ospfd's own, so the
   *  validator reads it from ospfd's debug log and says it here: `removerStartup(t)` arms the timer t seconds after the start, `removerStartup(null)` keeps the
   *  router from arming it on MaxAge LSAs that exist before `removerRelease()` (the first cable event); after that the rule above decides every pass. */
  removerStartup(t) {
    this.removerHold = true;
    if (t != null) this._after(t, () => { this.removerHold = false; if (!this.tMaxAge) this._armRemover(); });
  }
  removerRelease() {
    if (!this.removerHold) return;
    this.removerHold = false; this.removerIgnore = new Set([...this.lsdb].filter(([, l]) => this._isMaxAge(l)).map(([k]) => k)); this._gcMaxAge();
  }

  // ----- the database -----
  _age(l) { return l.maxAge ? MAX_AGE : Math.min(MAX_AGE, Math.floor(l.age0 + (this.net.time - l.t0))); }
  _isMaxAge(l) { return l.maxAge || this._age(l) >= MAX_AGE; }
  _name(l) { return l.type === 1 ? `router LSA of ${l.adv}` : l.type === 2 ? `network LSA ${l.id} (DR ${l.adv})` : l.type === 3 ? `summary LSA ${l.id} of ${l.adv}` : l.type === 4 ? `ASBR summary LSA for ${l.id} of ${l.adv}` : `external LSA ${l.id} of ${l.adv}`; }
  /** Does an LSA belong in the database exchange with a neighbor on interface i? */
  _inScope(l, i) { return this._allowsLsa(l.type, i) && (l.type === 5 || l.area === i.area); }
  _allowsLsa(type, i) {
    if (type === 4 || type === 5) return i.areaType === "normal";
    if (type === 7) return i.areaType === "nssa";
    return type >= 1 && type <= 3;
  }
  _lsaOptions(l) {
    if (l.type === 7) return l.body.propagate ? N_BIT : 0;    // the same bit is P in a Type-7 LSA
    return areaOptions(this.areaConfig.get(l.area)?.type) & E_BIT;
  }
  /** >0 if a is the more recent instance (13.1). Both need seq and age. */
  _cmp(a, b) {
    if (a.seq !== b.seq) return a.seq > b.seq ? 1 : -1;
    const sum = newerChecksum(2, a, b); if (sum) return sum;
    const aa = a.age ?? this._age(a), ba = b.age ?? this._age(b);      // headers and LSUs carry an age; database entries compute it
    const am = aa >= MAX_AGE, bm = ba >= MAX_AGE;
    if (am !== bm) return am ? 1 : -1;
    if (Math.abs(aa - ba) > MAX_AGE_DIFF) return aa < ba ? 1 : -1;
    return 0;
  }
  _install(r, self) {
    const k = key(r.area, r.type, r.id, r.adv), old = this.lsdb.get(k);
    const l = {type: r.type, area: r.type === 5 ? null : r.area, id: r.id, adv: r.adv, seq: r.seq, age0: r.age, t0: this.net.time, rcvd: this.net.time, body: r.body, maxAge: r.age >= MAX_AGE, self};
    if (old && old.tRefresh) old.tRefresh = this._off(old.tRefresh);
    this.lsdb.set(k, l);
    if (self && !l.maxAge) l.tRefresh = this._after(REFRESH, () => { l.tRefresh = null; this._reoriginate(l, true); });
    // The ABR task owns our summaries, including returned copies (ospf_lsa.c:2691,2713).
    const ownSummary = (l.type === 3 || l.type === 4) && this._isSelf(l);
    if (!ownSummary && (!old || JSON.stringify(old.body) !== JSON.stringify(l.body) || old.maxAge !== l.maxAge)) this._spf();
    if (l.maxAge) this._gcMaxAge();
    return l;
  }
  _isSelf(l) {
    if (l.adv === this.routerId()) return true;
    return l.type === 2 && [...this.ifs.values()].some(i => i.ip === l.id);
  }
  /** We received a copy of an LSA we originated that is newer than ours (13.4): supersede or flush it. */
  _fightBack(r) {
    const k = key(r.area, r.type, r.id, r.adv), got = this.lsdb.get(k);
    if (got.type === 3 || got.type === 4) {   // ours again: it is refreshed like the rest, also when the ABR task finds nothing to change
      got.self = true; this._abrLater();
      if (!got.maxAge) got.tRefresh = this._after(Math.max(0, REFRESH - got.age0), () => { got.tRefresh = null; this._reoriginate(got, true); });
      return;
    }
    const want = this._wantBody(got);
    if (!want) { this.log("ospf-lsa", `${this._name(r)}: a stale copy of one of ours came back, flushing it`); this._flush(got); return; }
    got.self = true; this._reoriginate(got, true, Math.max(got.seq + 1, r.seq + 1));
  }
  /** ospfd does not answer a returned copy of one of its summary LSAs at once: it runs its ABR task ABR_TASK_DELAY seconds later (one pending
   *  timer), which originates the summaries it still wants and flushes the rest. */
  _abrLater() {
    if (this.tAbr) return;
    this.tAbr = this._after(ABR_TASK_DELAY, () => { this.tAbr = null; this._originateSummaries(); this._gcMaxAge(); });
  }
  _flush(l) { l.maxAge = true; l.rcvd = this.net.time; this._flood(l, null); }
  /** What we'd put in our own LSA `l` now, or null if we would not originate it. */
  _wantBody(l) {
    if (l.type === 1) return this._routerBody(l.area);
    if (l.type === 2) return this._networkBody(l.id);
    if (l.type === 3) return this.summaries?.get(`${l.area}|${l.id}`) || null;
    if (l.type === 4) return this.asbrSummaries?.get(`${l.area}|${l.id}`) || null;
    if (l.type === 5) return this.externals.get(l.id) || null;
    return null;
  }

  // ----- originating our LSAs (12.4) -----
  /** Something happened that makes a router originate its LSAs (an interface or neighbor changed state, a DR was
   *  elected): coalesced into one pass. Like FRRouting, and unlike RFC 2328's "when the contents change", the router
   *  LSA (and the network LSA, as DR) gets a new instance even if its contents are the same. Only the area of interface `i`
   *  gets one (ospf_router_lsa_update_area), and only its network LSA; without `i`, all of them. */
  _lsas(i) {
    if (!this.started) return;
    (this.lsaTrigger ||= new Set()).add(i ?? "all"); if (this.lsaPass) return;
    this.lsaPass = this._after(0, () => { this.lsaPass = null; const t = this.lsaTrigger; this.lsaTrigger = null; this._originateAll(t); });
  }
  _originateAll(changed) {
    const all = changed.has("all"), areas = new Set([...changed].map(i => i.area));
    for (const a of this.areas()) this._originate(1, this.routerId(), this._routerBody(a), all || areas.has(a), a);
    const seen = new Set();
    for (const i of this.ifs.values()) if (i.type === "broadcast") { const b = this._networkBody(i.ip); if (b) { seen.add(i.ip); this._originate(2, i.ip, b, all || changed.has(i), i.area); } }
    for (const l of [...this.lsdb.values()]) if (l.type === 2 && l.adv === this.routerId() && !seen.has(l.id) && !l.maxAge) {
      this.log("ospf-lsa", `${this._name(l)}: no longer the DR with neighbors: flushing it`);
      if (l.tRefresh) l.tRefresh = this._off(l.tRefresh); this._flush(l); this._spf();
    }

    if (this.defaultOriginate || this.redist.length || this.externals.size) this._originateExternals();
    this._gcMaxAge();
  }
  /** As an ABR, one summary LSA (type 3) per prefix the table reaches outside the area, and one type 4 per ASBR, in every area (12.4.3). */
  _originateSummaries() {
    this.discards = [];
    // ospfd's ABR flag (ospf_check_abr_status, default type "cisco") asks for a backbone port that is up, not for a neighbor. Without the port nothing is originated or flushed.
    if (this.isAbr() && ![...this.ifs.values()].some(i => i.area === AREA0)) return;
    const connected = this._backboneActive();
    const want = new Map(), wantAsbr = new Map();
    // may route r (reached by `kind`/`area`, out of `hops`) be advertised into area t?
    const ok = (t, r) => (r.kind === "intra" ? r.area !== t : t !== AREA0 && r.kind === "inter") && !(r.hops?.length && !r.direct && r.hops.every(h => this.ifs.get(h.iface)?.area === t));
    if (this.isAbr()) for (const t of this.areas()) {
      const settings = this.areaConfig.get(t);
      if (settings?.type === "stub") want.set(t+"|0.0.0.0", {mask:"0.0.0.0", metric:1});
      if (!settings?.noSummary) for (const r of this.table || []) {
        if (settings?.type === "stub" && r.mask === "0.0.0.0") continue;
        if (r.cost >= LS_INFINITY || !ok(t, r) || (!connected && r.kind !== "intra")) continue;
        const rng = r.kind === "intra" && this.ranges.find(g => g.area === r.area && (ipToInt(r.net) & g.mask) >>> 0 === g.net >>> 0 && ipToInt(r.mask) >>> 0 >= g.mask >>> 0);
        if (rng) {   // covered by a range: only the range is advertised, at the largest cost of the routes inside it; notAdvertise hides them all
          if (rng.notAdvertise) continue;
          if (!this.discards.includes(rng)) this.discards.push(rng);   // an active range also gets a discard (blackhole) route on the ABR, so traffic for unused addresses inside it is not sent back out
          const k = `${t}|${intToIp(rng.net)}`, cur = want.get(k);
          if (!cur || r.cost > cur.metric) want.set(k, {mask: intToIp(rng.mask), metric: r.cost});
          continue;
        }
        const k = `${t}|${r.net}`, cur = want.get(k);
        if (!cur || r.cost < cur.metric) { want.set(k, {mask: r.mask, metric: r.cost}) }
      }
      if (settings?.type !== "stub") for (const [rid, r] of this.asbrs) {
        if (r.cost >= LS_INFINITY || !ok(t, r) || (!connected && r.kind !== "intra")) continue;
        wantAsbr.set(`${t}|${rid}`, {mask: "0.0.0.0", metric: r.cost});
      }
    }
    this.summaries = want; this.asbrSummaries = wantAsbr;
    // ospfd runs its ABR task at the end of every SPF run (ospf_spf.c: ospf_abr_task) and originates or refreshes the summary LSAs right then (ospf_abr.c:
    // ospf_abr_announce_network_to_area), with no delay of its own: the 5 s spacing seen between the summaries of learned routes is the retransmission
    // interval of the router LSAs that carry the route. (ospfd's separate 7 s ABR timer, OSPF_ABR_TASK_DELAY, is also armed by area-range, virtual-link and NSSA events, not
    // modelled, and by a returned copy of one of its own summary LSAs: _abrLater.)
    // Queue each interface's floods together for this ABR pass. _sendLsu splits at the MTU.
    const floods = this.summaryFloods = new Map();
    try {
      for (const [k, body] of want) { const [area, id] = k.split("|"); this._originate(3, id, body, false, area); }
      for (const [k, body] of wantAsbr) { const [area, id] = k.split("|"); this._originate(4, id, body, false, area); }
      for (const l of [...this.lsdb.values()]) if ((l.type === 3 || l.type === 4) && l.adv === this.routerId() && !(l.type === 3 ? want : wantAsbr).has(`${l.area}|${l.id}`)) {
        if (l.maxAge) { this._flush(l); continue; }
        this.log("ospf-lsa", `${this._name(l)}: no longer reachable outside area ${l.area}: flushing it`);
        if (l.tRefresh) l.tRefresh = this._off(l.tRefresh); this._flush(l);
      }
    } finally {
      this.summaryFloods = null;
    }
    for (const [i, lsas] of floods) this._sendLsu(i, this._group(i), lsas);
  }
  /** As an ASBR, one type 5 LSA per redistributed prefix: connected subnets of interfaces that do not run OSPF, static routes
   *  (other than the default route), and another protocol's routes with the subnets it runs on. The forwarding address is always 0.0.0.0: traffic comes to this router. */
  _originateExternals() {
    const want = new Map(), areas = this.areas();
    const onlyStub = areas.length && areas.every(a => this.areaConfig.get(a)?.type === "stub");   // a router inside stub areas only has nowhere to send external routes
    if (!onlyStub && (this.defaultOriginate === "always" || (this.defaultOriginate && this.node.routingTable().some(route => route.prefix === 0 && route.protocol !== "ospf"))))
      want.set("0.0.0.0", {mask: "0.0.0.0", eType: 2, metric: 1, fwd: "0.0.0.0", tag: 0});
    for (const r of onlyStub ? [] : this.redist) {
      if (r.source === "connected") {
        for (const [name, i] of Object.entries(this.node.ifaces)) if (i.ip && this._linkUp(name)) for (const a of addressList(i)) {
          if (this.enabled(name) && (a === i || this.covers(name, a))) continue;
          const id = intToIp(a.net); if (!want.has(id)) want.set(id, {mask: intToIp(a.mask), eType: r.eType, metric: r.metric, fwd: "0.0.0.0", tag: 0});
        }
      } else if (r.source === "static" || r.source === "eigrp" || r.source === "rip" || r.source === "bgp") {
        for (const x of this.node.routingTable()) if (x.prefix > 0 && x.protocol === r.source && this._linkUp(x.iface)) { const id = intToIp(x.net); if (!want.has(id)) want.set(id, {mask: intToIp(x.mask), eType: r.eType, metric: r.metric, fwd: "0.0.0.0", tag: 0}); }
        for (const x of this.node.subnetsOf(r.source)) { const id = intToIp(x.net); if (!(this.enabled(x.name) && (!x.ip || x.ip === this.node.ifaces[x.name].ip || this.covers(x.name, x))) && !want.has(id)) want.set(id, {mask: intToIp(x.mask), eType: r.eType, metric: r.metric, fwd: "0.0.0.0", tag: 0}); }
      }
    }
    this.externals = want;
    if (this.redist.some(r => ["eigrp", "rip", "bgp"].includes(r.source))) {   // another protocol's routes come and go on their own: look again every second
      this.tRedist = this._off(this.tRedist);
      this.tRedist = this._after(1, () => { this._originateExternals(); this._gcMaxAge(); });
    }
    for (const [id, body] of want) this._originate(5, id, body, false, null);
    for (const l of [...this.lsdb.values()]) if (l.type === 5 && l.adv === this.routerId() && !l.maxAge && !want.has(l.id)) {
      this.log("ospf-lsa", `${this._name(l)}: no longer redistributed: flushing it`);
      if (l.tRefresh) l.tRefresh = this._off(l.tRefresh); this._flush(l); this._spf();
    }
  }
  _routerBody(area) {
    const links = [];
    for (const name of [...this.ifs.keys()].sort()) {
      const i = this.ifs.get(name);
      if (i.state === "Down" || i.area !== area) continue;
      for (const a of this.node.ifaces[name]?.secondaries || []) if (this.covers(name, a)) links.push({type: "stub", id: intToIp(a.net), data: intToIp(a.mask), metric: i.cost});
      if (i.type === "point-to-point") {
        const n = [...i.nbrs.values()].find(m => m.state === "Full");
        if (n) links.push({type: "p2p", id: n.rid, data: i.ip, metric: i.cost});
        links.push({type: "stub", id: intToIp(i.net), data: i.mask, metric: i.cost});
        continue;
      }
      if (i.type === "loopback") { links.push({type: "stub", id: i.ip, data: "255.255.255.255", metric: i.cost}); continue; }   // a host route
      const dn = i.dr === i.ip ? null : i.nbrs.get(i.dr);
      const transit = i.state === "DR" ? [...i.nbrs.values()].some(m => m.state === "Full") : (i.state === "Backup" || i.state === "DROther") && dn && dn.state === "Full";
      if (transit) links.push({type: "transit", id: i.dr, data: i.ip, metric: i.cost});
      else links.push({type: "stub", id: intToIp(i.net), data: i.mask, metric: i.cost});
    }
    return {abr: this.isAbr() && this._backboneActive(),
      asbr: this.areaConfig.get(area)?.type !== "stub" && (!!this.defaultOriginate || this.redist.length > 0), links};
  }
  /** Body of the network LSA we'd originate for interface address `id`, or null (not the DR, or alone). */
  _networkBody(id) {
    const i = [...this.ifs.values()].find(x => x.ip === id);
    if (!i || i.state !== "DR") return null;
    const full = [...i.nbrs.values()].filter(m => m.state === "Full").map(m => m.rid);
    if (!full.length) return null;
    return {mask: i.mask, attached: [this.routerId(), ...full].sort(cmpIp)};
  }
  _originate(type, id, body, trigger, area) {
    const cur = this.lsdb.get(key(area, type, id, this.routerId()));
    const differs = !cur || cur.maxAge || JSON.stringify(cur.body) !== JSON.stringify(body);
    const overdue = cur?.self && !cur.tRefresh && this._age(cur) >= REFRESH;   // it came due while we had nothing to say about it
    if (trigger || differs || overdue) this._emit(type, id, body, cur ? cur.seq + 1 : INITIAL_SEQ, area);
  }
  _emit(type, id, body, seq, area) {
    const l = this._install({type, area, id, adv: this.routerId(), seq, age: 0, body}, true);
    this.log("ospf-lsa", `originate ${this._name(l)} ${area == null ? "AS-wide" : `in area ${area}`}, seq ${seq.toString(16)}: ${type === 1 ? l.body.links.map(x => `${x.type} ${x.id}${x.type === "stub" ? "/" + x.data : ""} cost ${x.metric}`).join(", ") : type === 2 ? "attached " + l.body.attached.join(", ") : `${l.body.mask} metric ${l.body.metric}${l.type === 5 ? " E" + l.body.eType : ""}`}`);
    this._flood(l, null);
  }
  _reoriginate(l, force, seq) {
    const body = this._wantBody(l);
    if (!body) return;
    this._emit(l.type, l.id, body, seq ?? l.seq + 1, l.area);
  }

  // ----- SPF (16) -----
  /** Idle SPF runs immediately. Each busy hold grows by one initial interval (ospf_spf.c:1999-2012). */
  _spf() {
    if (this.spfTimer || !this.started) return;
    const now = this.net.time, hold = this.spfHold ?? SPF_HOLD_INIT;
    const wait = this.spfLast != null && now - this.spfLast < hold;
    if (!wait) this.spfHold = SPF_HOLD_INIT;
    const run = () => {
      // Drain same-time adjacency and LSA work before the timer, including a
      // router LSA queued by a neighbor finishing Loading.
      if (this.lsaPass || [...this.ifs.values()].some(i => [...i.nbrs.values()].some(n => n.loadingCheck))) {
        this.spfTimer = this._after(0, run);
        return;
      }
      this.spfTimer = null;
      if (wait) this.spfHold = Math.min(hold + SPF_HOLD_INIT, SPF_HOLD_MAX);
      this.spfLast = this.net.time; this._runSpf();
    };
    this.spfTimer = this._after(wait ? this.spfLast + hold - now : 0, run);
  }
  /** Dijkstra over one area's router and network LSAs. Returns {routes: Map "net/mask" -> route, routers: Map routerId -> {dist, hops}}. */
  _spfArea(area) {
    const me = this.routerId(), rl = new Map(), nl = new Map();
    const routes = new Map(), routers = new Map();
    for (const l of this.lsdb.values()) { if (l.area !== area || this._isMaxAge(l)) continue; if (l.type === 1) rl.set(l.adv, l); else if (l.type === 2) nl.set(l.id, l); }
    const root = rl.get(me);
    if (!root) return {routes, routers};
    const done = new Set(), cand = new Map();
    const vkey = (t, id) => `${t}:${id}`;
    const ifOf = ip => [...this.ifs.values()].find(x => x.ip === ip && x.area === area);
    const nhFor = (V, W, link) => {
      if (V.root) {
        if (W.type === "net") { const i = ifOf(link.data); return {direct: true, hops: i ? [{iface: i.name, gw: null}] : []}; }
        const back = rl.get(W.id).body.links.find(x => x.type === "p2p" && x.id === me), i = ifOf(link.data);
        return {direct: false, hops: i && back ? [{iface: i.name, gw: back.data}] : []};
      }
      if (V.type === "net" && V.direct) {
        const l2 = rl.get(W.id).body.links.find(x => x.type === "transit" && x.id === V.id);
        return {direct: false, hops: V.hops.map(h => ({iface: h.iface, gw: l2 ? l2.data : null}))};
      }
      return {direct: false, hops: V.hops};
    };
    const addRoute = (net, mask, cost, hops, direct) => {
      const k = `${net}/${mask}`, cur = routes.get(k);
      if (!cur || cost < cur.cost) routes.set(k, {net, mask, cost, hops: [...hops], direct, kind: "intra", area});
      else if (cost === cur.cost) { for (const h of hops) if (!cur.hops.some(x => x.iface === h.iface && x.gw === h.gw)) cur.hops.push(h); cur.direct = cur.direct || direct; }
    };
    const start = {type: "rtr", id: me, dist: 0, root: true, hops: [], direct: false};
    cand.set(vkey("r", me), start);
    while (cand.size) {
      let V = null;
      for (const c of cand.values()) if (!V || c.dist < V.dist || (c.dist === V.dist && c.type === "net" && V.type !== "net")) V = c;
      cand.delete(vkey(V.type === "net" ? "n" : "r", V.id)); done.add(vkey(V.type === "net" ? "n" : "r", V.id));
      if (V.type === "rtr") routers.set(V.id, {dist: V.dist, hops: V.hops});
      const consider = (W, cost, link) => {
        const wk = vkey(W.type === "net" ? "n" : "r", W.id);
        if (done.has(wk)) return;
        const nh = nhFor(V, W, link), d = V.dist + cost, cur = cand.get(wk);
        if (cur && cur.dist < d) return;
        if (cur && cur.dist === d) { for (const h of nh.hops) if (!cur.hops.some(x => x.iface === h.iface && x.gw === h.gw)) cur.hops.push(h); return; }
        cand.set(wk, {type: W.type, id: W.id, dist: d, root: false, hops: [...nh.hops], direct: nh.direct});
      };
      if (V.type === "rtr") {
        for (const link of rl.get(V.id).body.links) {
          if (link.type === "stub") { const nh = V.root ? {hops: [], direct: true} : {hops: V.hops, direct: false}; addRoute(link.id, link.data, V.dist + link.metric, nh.hops, nh.direct); continue; }
          if (link.type === "p2p") { const w = rl.get(link.id); if (w && w.body.links.some(x => x.type === "p2p" && x.id === V.id)) consider({type: "rtr", id: link.id}, link.metric, link); continue; }
          const n = nl.get(link.id); if (n && n.body.attached.includes(V.id)) consider({type: "net", id: link.id}, link.metric, link);
        }
      } else {
        const n = nl.get(V.id);
        addRoute(intToIp(ipToInt(V.id) & ipToInt(n.body.mask)), n.body.mask, V.dist, V.hops, V.direct);
        for (const rid of n.body.attached) { const w = rl.get(rid); if (w && w.body.links.some(x => x.type === "transit" && x.id === V.id)) consider({type: "rtr", id: rid}, 0, null); }
      }
    }
    return {routes, routers};
  }
  _runSpf() {
    const me = this.routerId(), table = new Map(), perArea = new Map();
    const RANK = {intra: 0, inter: 1, e1: 2, e2: 3};
    const order = r => [RANK[r.kind], r.cost, r.kind === "e2" ? r.dist : 0];       // lower is better: path type, cost, (E2) distance to the ASBR
    const cmpR = (a, b) => { const x = order(a), y = order(b); for (let k = 0; k < 3; k++) if (x[k] !== y[k]) return x[k] - y[k]; return 0; };
    const same = (cur, r) => { for (const h of r.hops) if (!cur.hops.some(x => x.iface === h.iface && x.gw === h.gw)) cur.hops.push(h); cur.direct = cur.direct || r.direct; };
    const merge = (k, r) => {
      const cur = table.get(k), c = cur ? cmpR(r, cur) : -1;
      if (c < 0) table.set(k, {...r, hops: [...r.hops]}); else if (c === 0) same(cur, r);
    };
    for (const a of this.areas()) { const r = this._spfArea(a); perArea.set(a, r); for (const [k, v] of r.routes) merge(k, v); }
    const abr = this.isAbr();
    // paths to ASBRs (16.3): router LSAs with the E bit, then the type 4 summaries of the backbone (ABR) or of our one area
    const asbrs = new Map(), putAsbr = (rid, r) => { const cur = asbrs.get(rid), c = cur ? cmpR(r, cur) : -1; if (c < 0) asbrs.set(rid, {...r, hops: [...r.hops]}); else if (c === 0) same(cur, r); };
    for (const [a, pa] of perArea) for (const [rid, v] of pa.routers) { const l = this.lsdb.get(key(a, 1, rid, rid)); if (rid !== me && l && l.body.asbr && v.hops.length) putAsbr(rid, {kind: "intra", area: a, cost: v.dist, hops: v.hops, direct: false}); }
    // inter-area routes (16.2): from the summary LSAs of the backbone only, when we are an ABR
    for (const l of this.lsdb.values()) {
      if ((l.type !== 3 && l.type !== 4) || this._isMaxAge(l) || l.adv === me || !perArea.has(l.area) || (abr && l.area !== AREA0)) continue;
      const via = perArea.get(l.area).routers.get(l.adv); if (!via || !via.hops.length) continue;
      if (!this.lsdb.get(key(l.area, 1, l.adv, l.adv))?.body.abr) continue;    // only an ABR (B bit) may summarize
      if (l.body.metric >= LS_INFINITY) continue;
      const cost = via.dist + l.body.metric;
      if (l.type === 4) { if (l.id !== me) putAsbr(l.id, {kind: "inter", area: l.area, cost, hops: via.hops, direct: false}); continue; }
      const net = intToIp(ipToInt(l.id) & ipToInt(l.body.mask));
      merge(`${net}/${l.body.mask}`, {net, mask: l.body.mask, cost, hops: via.hops, direct: false, kind: "inter", area: l.area});
    }
    this.asbrs = asbrs;
    // AS external routes (16.4): E1 costs the path to the ASBR plus the external metric, E2 only the external metric (the path to the ASBR breaks ties)
    for (const l of this.lsdb.values()) {
      if (l.type !== 5 || this._isMaxAge(l) || l.adv === me || l.body.metric >= LS_INFINITY) continue;
      const a = asbrs.get(l.adv); if (!a) continue;
      const net = intToIp(ipToInt(l.id) & ipToInt(l.body.mask)), e1 = l.body.eType === 1;
      merge(`${net}/${l.body.mask}`, {net, mask: l.body.mask, cost: e1 ? a.cost + l.body.metric : l.body.metric, dist: a.cost, hops: a.hops, direct: false, kind: e1 ? "e1" : "e2", area: a.area});
    }
    const all = [...table.values()];
    // a static or connected route to the very same prefix has the better administrative distance: OSPF's route is not installed
    const local = new Set([...this.node.activeStatic().map(({route}) => route).filter(x => (x.distance ?? 1) <= 110).map(x => `${x.net}/${x.prefix}`), ...Object.entries(this.node.ifaces).filter(([n, i]) => i.ip && this._linkUp(n)).flatMap(([, i]) => addressList(i).map(a => `${a.net}/${a.prefix}`))]);
    const maskLen = m => [...m.split(".")].reduce((n, o) => n + (+o).toString(2).replace(/0/g, "").length, 0);
    // ospfd also installs the host route of its own loopback when the interface's subnet is wider than it; IOS does not (net.frrLoopback)
    const own = r => this.net.frrLoopback && r.direct && r.mask === "255.255.255.255" && [...this.ifs.values()].find(i => i.type === "loopback" && i.ip === r.net && i.prefix < 32);
    for (const r of all) { const i = own(r); if (i) r.hops = [{iface: i.name, gw: null}]; }
    const out = all.filter(r => (!r.direct || own(r)) && r.hops.length && !local.has(`${ipToInt(r.net)}/${maskLen(r.mask)}`)).map(r => {
      r.hops.sort((a, b) => cmpIp(a.gw || "0.0.0.0", b.gw || "0.0.0.0") || a.iface.localeCompare(b.iface));
      const len = [...r.mask.split(".")].reduce((n, o) => n + (+o).toString(2).replace(/0/g, "").length, 0);
      return {cidr: `${r.net}/${len}`, net: ipToInt(r.net), len, mask: ipToInt(r.mask), cost: r.cost, hops: r.hops, kind: r.kind, area: r.area, dist: r.dist};
    }).sort((a, b) => a.net - b.net || a.len - b.len);

    this.table = all;
    const before = JSON.stringify(this.routes.map(r => [r.cidr, r.cost, r.hops]));
    this.routes = out;
    if (before !== JSON.stringify(out.map(r => [r.cidr, r.cost, r.hops]))) this.log("ospf-spf", `SPF: ${out.length} route(s): ${out.map(r => `${r.cidr} ${{inter: "IA ", e1: "E1 ", e2: "E2 "}[r.kind] || ""}via ${r.hops.map(h => h.gw).join("/")} cost ${r.cost}`).join(", ") || "none"}`);
    if (this.isAbr() || this.summaries?.size || this.asbrSummaries.size) this._originateSummaries();
  }

  // ----- views -----
  /** The active area ranges, as discard routes: [{cidr, net, len, mask}] */
  discardRoutes() { return (this.discards || []).map(g => { const len = [...intToIp(g.mask).split(".")].reduce((n, o) => n + (+o).toString(2).replace(/0/g, "").length, 0); return {cidr: `${intToIp(g.net)}/${len}`, net: g.net, len, mask: g.mask}; }); }
  /** Keep the first hop for single-path callers and all installed choices for forwarding. */
  fib() { return this.routes.map(r => ({cidr: r.cidr, net: r.net, len: r.len, mask: r.mask, metric: r.cost, paths:r.hops.slice(0,this.maximumPaths), iface: r.hops[0].iface, gw: r.hops[0].gw})); }
  /** The neighbors as `show ip ospf neighbor` lists them: [{routerId, address, iface, state, role}] */
  neighbors() {
    const out = [];
    for (const i of [...this.ifs.values()].sort((a, b) => a.name.localeCompare(b.name))) for (const n of [...i.nbrs.values()].sort((a, b) => cmpIp(a.rid, b.rid)))
      out.push({routerId: n.rid, address: n.ip, iface: i.name, state: n.state, role: i.type === "point-to-point" ? "-" : n.ip === i.dr ? "DR" : n.ip === i.bdr ? "Backup" : "DROther"});
    return out;
  }
  /** [{iface, area, state, type, cost, priority, dr, bdr, passive}]  (dr, bdr: addresses, "0.0.0.0" when none) */
  interfaces() {
    return [...this.ifs.values()].sort((a, b) => a.name.localeCompare(b.name)).map(i => ({iface: i.name, area: i.area, areaType: i.areaType, state: i.state, type: i.type, cost: i.cost, bandwidth: i.bandwidth,
      authentication: i.authType, ...(i.authType === "md5" ? {keyIds: Object.keys(i.md5Keys).map(Number)} : {}), priority: i.priority, dr: i.dr, bdr: i.bdr,
      passive: this.net.frrLoopback && i.type === "loopback" ? this.passive.has(i.name) : i.passive}));   // ospfd calls a loopback passive only when told so
  }
  /** [{network, cost, via: [{gw, iface}], type: "intra" | "inter" | "e1" | "e2"}]; an E2 route's cost is its external metric */
  describe() {
    const out = this.routes.map(r => ({network: r.cidr, cost: r.cost, type: r.kind, via: r.hops.slice(0, this.maximumPaths).map(h => ({gw: h.gw, iface: h.iface}))}));
    for (const d of this.discardRoutes()) out.push({network: d.cidr, cost: 0, type: "discard", via: [{gw: null, iface: null}]});
    return out.sort((a, b) => cmpIp(a.network.split("/")[0], b.network.split("/")[0]) || a.network.localeCompare(b.network));
  }
  /** The link state database: [{type, area, id, adv, seq, links | attached | mask+metric}] sorted by area, type, ID, advertising router. */
  database() {
    const T = {1: "router", 2: "network", 3: "summary", 4: "asbr-summary", 5: "external"};
    return [...this.lsdb.values()].filter(l => !this._isMaxAge(l)).sort((a, b) => cmpIp(a.area || AREA0, b.area || AREA0) || a.type - b.type || cmpIp(a.id, b.id) || cmpIp(a.adv, b.adv))
      .map(l => ({type: T[l.type], area: l.area, id: l.id, adv: l.adv, seq: l.seq,
        ...(l.type === 1 ? {abr: !!l.body.abr, asbr: !!l.body.asbr, links: l.body.links.map(x => ({...x}))} : l.type === 2 ? {mask: l.body.mask, attached: [...l.body.attached]} : l.type === 5 ? {mask: l.body.mask, metric: l.body.metric, eType: l.body.eType, fwd: l.body.fwd} : {mask: l.body.mask, metric: l.body.metric})}));
  }
}
