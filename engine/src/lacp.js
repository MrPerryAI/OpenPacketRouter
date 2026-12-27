// Link aggregation (IEEE 802.3ad / 802.1AX LACP): several parallel cables between two switches act as one logical
// port (an EtherChannel / port-channel). Modeled on the Linux bonding driver in mode 802.3ad (drivers/net/bonding/
// bond_3ad.c), which the validators (validate/lacp) compare it with, cable by cable:
//   - a state machine per member cable, run every 100 ms like the kernel's: receive (expired / defaulted / current),
//     periodic transmit (fast = 1 s, slow = 30 s, as the *partner* asks), selection into an aggregator, mux
//     (detached -> waiting 2 s -> attached -> collecting/distributing) and a transmit machine that sends at most
//     3 LACPDUs a second;
//   - frames the switch sends out the channel go out ONE member chosen by the transmit hash (layer2: the last
//     bytes of the source and destination MAC and the EtherType, like bond xmit_hash_policy layer2);
//   - frames arriving on a member that is collecting are handled as arriving on the channel.
// Passive mode (teaching model: follows the published standard / documented behaviour, not compared with the kernel): a passive channel's actor state
// has LACP_Activity clear, its default partner state is passive too, and it never sends a LACPDU until a partner that is active has been heard
// (802.1AX transmit machine: no transmission when neither side is active). So passive/passive never bundles and active/passive does.
// Not modeled: partners other than a single peer switch (several aggregators compete only in the simplest way:
// the first partner heard wins, the rest wait in standby), min_links and layer2+3/layer3+4 hashing.

export const LACP_MAC = "01:80:c2:00:00:02";
export const ACT = 1, TIMEOUT = 2, AGG = 4, SYNC = 8, COLL = 16, DIST = 32, DEFAULTED = 64, EXPIRED = 128;
const TICK = 0.1, FAST = 10, SLOW = 300, SHORT_TO = 30, LONG_TO = 900, WAIT = 20, TX_GAP = 3;   // in ticks
const SYS_PRIO = 0xffff, PORT_PRIO = 0xff, KEY = 15;   // key 15 = full duplex at 10 Gb/s, what the kernel derives from a veth

const bytes = m => m.split(":").map(x => parseInt(x, 16));
/** Kernel bond xmit_hash_policy layer2 (bond_eth_hash): last byte of the destination MAC xor last byte of the source MAC
 *  xor the EtherType, modulo the number of distributing members. Checked against the kernel for unicast, broadcast,
 *  IPv4 and ARP frames (validate/lacp). */
export function hashLayer2(f, n, mode) {
  if (mode) {
    const ip = mode.endsWith("-ip") && (f.ip || f.ip6);
    const value = key => ip ? parseInt(ip[key].split(/[.:]/).at(-1) || "0", f.ip6 ? 16 : 10) : bytes(f[key])[5];
    return ((mode.includes("src") ? value("src") : 0) ^ (mode.includes("dst") ? value("dst") : 0)) % n;
  }
  const proto = {ipv4: 0x0800, arp: 0x0806, lacpdu: 0x8809}[f.type] ?? 0;
  return (bytes(f.dst)[5] ^ bytes(f.src)[5] ^ proto) % n;
}

const info = (sysPrio, sys, key, portPrio, port, state) => ({sysPrio, sys, key, portPrio, port, state});
const defaultPartner = (passive = false) => info(SYS_PRIO, "00:00:00:00:00:00", 1, PORT_PRIO, 1, passive ? TIMEOUT : ACT | TIMEOUT);   // (the default partner is assumed active, unless we are passive)

/** A port-channel on a Switch: the logical port `name`, made of the cabled interfaces `ports`. */
export class Channel {
  constructor(sw, name, ports, {rate = "slow", mode = "active"} = {}) {
    this.sw = sw; this.net = sw.net; this.name = name; this.rate = rate; this.mode = mode; this.passive = mode === "passive"; this.started = false;
    this.members = ports.map((p, i) => ({
      name: p, no: i + 1, up: false, enabled: false, begin: true, rx: "initialize", periodic: "none", mux: "detached",
      ntt: false, selected: false, matched: false, ready: false, readyN: false, standby: false,
      actor: (this.passive ? 0 : ACT) | AGG | (rate === "fast" ? TIMEOUT : 0), partner: defaultPartner(this.passive),
      rxTimer: 0, perTimer: 0, muxTimer: 0, txTimer: 0, txLast: 0,
    }));
    this.byName = new Map(this.members.map(m => [m.name, m]));
    this.agg = null;           // the active aggregator's partner {sys, key}; null until a port is selected
    this.gen = 0;
    this.iface = {name, node: sw, mac: null, channel: this, peer: null};
    this.adoptMac();
    Object.defineProperty(this.iface, "link", {get: () => this.distributing().length ? {up: true, delay: 0} : null, enumerable: true});
    sw.ifaces[name] = this.iface;
  }
  /** Like a bond, every member uses the first member's MAC (again after a restart has handed out the ports' addresses).
   *  `ownMac` keeps the port's address for when it leaves: two bundles with one address look like one to the neighbor. */
  adoptMac() {
    this.mac = this.sw.ifaces[this.members[0].name].mac;
    for (const m of this.members) { const i = this.sw.ifaces[m.name]; i.ownMac = i.mac; i.mac = this.mac; }
    this.iface.mac = this.mac;
  }
  /** Members that are collecting and distributing, in port order. */
  distributing() { return this.members.filter(m => (m.actor & DIST) && m.up); }
  start() {
    this.started = true;
    for (const m of this.members) { const i = this.sw.ifaces[m.name]; if (i.link && i.link.up) this._up(m); }
    if (this.mode === "on") this.refreshStatic();
    else this._tick();
  }
  refreshStatic() {
    if (this.mode !== "on" || !this.started) return;
    for (const m of this.members) {
      m.selected = m.up && !m.suspended;
      m.actor = m.selected ? COLL | DIST : 0;
      m.mux = m.selected ? "collecting" : "detached";
      m.rx = "disabled";
      m.ntt = false;
    }
    this._notifyTree();
  }
  linkChange(p, up) {
    const m = this.byName.get(p); if (!m) return;
    // the kernel notices carrier within a miimon poll (100 ms); the next tick edge is a fair stand-in
    if (up) this._up(m); else this._down(m);
    this.refreshStatic();
  }
  _up(m) {
    m.up = true; m.enabled = true; m.begin = true; m.rx = "initialize"; m.mux = "detached"; m.selected = false; m.matched = false;
    m.actor = (this.passive ? 0 : ACT) | AGG | (this.rate === "fast" ? TIMEOUT : 0); m.partner = defaultPartner(this.passive); m.ntt = false; m.txTimer = 0;
    m.perTimer = 0; m.muxTimer = 0; m.readyN = false; m.ready = false; m.standby = false; m.periodic = "none";
    m.ntt = true;   // the mux machine's first state (detached) asks for a LACPDU
  }
  _down(m) {
    m.up = false; m.enabled = false; m.selected = false; m.matched = false; m.actor &= ~(SYNC | COLL | DIST); m.rx = "port_disabled"; m.mux = "detached";
    m.periodic = "none"; m.perTimer = 0; m.muxTimer = 0; m.readyN = false; m.ready = false; m.ntt = false; m.partner = defaultPartner(this.passive);
    if (this.agg && !this.members.some(x => x.selected)) this.agg = null;
  }

  // ---- the 100 ms state machines -------------------------------------------------------------------------------
  _tick() {
    const g = ++this.gen;
    this.net._after(TICK, () => { if (this.gen === g) this._tick(); }, true);
    for (const m of this.members) {
      if (!m.up) continue;
      this._rxMachine(m, null); this._periodic(m); this._select(m); this._mux(m); this._tx(m);
    }
    this._prioritize();
    this._notifyTree();
  }
  // At most eight members carry traffic; the rest are hot standby. Both ends rank by the port priorities and numbers
  // of the end with the lower system ID, so they choose the same cables even when these cross.
  _prioritize() {
    if (this.members.length <= 8) return;
    const selected = this.members.filter(m => m.selected && m.up && !m.suspended &&
      m.partner.sys === this.agg?.sys && m.partner.key === this.agg.key);
    const rank = m => {
      const a = this._actorInfo(m), b = m.partner;
      return a.sysPrio < b.sysPrio || a.sysPrio === b.sysPrio && a.sys < b.sys ? a : b;
    };
    selected.sort((a,b) => rank(a).portPrio - rank(b).portPrio || rank(a).port - rank(b).port);
    selected.forEach((m,i) => { m.standby = i >= 8; });
  }
  /** The channel is one port to spanning tree: it comes up when its first member starts distributing and goes down when the last stops (a member failing while others carry on changes nothing). */
  _notifyTree() {
    const up = this.distributing().length > 0;
    if (up !== !!this._treeUp) { this._treeUp = up; this.sw.dtp?.linkChange(this.name, up); this.sw.stp?.linkChange(this.name, up); this.sw.igmp?.linkChange(this.name, up); this.sw.vtp?.sync(); }
  }
  _record(m, a) {   // the actor information of a received LACPDU becomes the partner information (record_pdu)
    m.partner = info(a.sysPrio, a.sys, a.key, a.portPrio, a.port, a.state); m.heardAt = this.net.time;
  }
  _rxMachine(m, pdu) {
    if (m.begin) { m.begin = false; m.rx = "initialize"; }
    if (m.rx === "initialize") {   // record_default: no partner known yet
      m.partner = defaultPartner(this.passive); m.actor |= DEFAULTED; m.actor &= ~EXPIRED; m.selected = false; m.matched = false;
      m.rx = "port_disabled";
    }
    if (m.rx === "port_disabled") {
      if (m.enabled) { m.rx = "expired"; m.matched = false; m.partner.state &= ~SYNC; m.partner.state |= TIMEOUT; m.rxTimer = SHORT_TO; m.actor |= EXPIRED; }
      else return;
    }
    if (pdu) {
      const a = pdu.actor, p = pdu.partner;
      const same = m.partner.sys === a.sys && m.partner.key === a.key && m.partner.port === a.port && m.partner.sysPrio === a.sysPrio && m.partner.portPrio === a.portPrio && (m.partner.state & AGG) === (a.state & AGG);
      if (!same) m.selected = false;                                                                                       // update_selected
      const mine = this._actorInfo(m), keep = ACT | TIMEOUT | SYNC | AGG;
      if (!(p.sys === mine.sys && p.key === mine.key && p.port === mine.port && p.sysPrio === mine.sysPrio && p.portPrio === mine.portPrio && (p.state & keep) === (mine.state & keep))) m.ntt = true;   // update_ntt
      m.matched = (p.sys === mine.sys && p.key === mine.key && p.port === mine.port && p.sysPrio === mine.sysPrio && p.portPrio === mine.portPrio && (p.state & AGG) === (mine.state & AGG)) || !(a.state & AGG);
      this._record(m, a);
      m.actor &= ~DEFAULTED;
      if (m.matched && (a.state & SYNC)) m.partner.state |= SYNC; else m.partner.state &= ~SYNC;
      m.rx = "current"; m.rxTimer = (m.actor & TIMEOUT) ? SHORT_TO : LONG_TO; m.actor &= ~EXPIRED;
      return;
    }
    if (m.rxTimer && !--m.rxTimer) {
      if (m.rx === "current") { m.rx = "expired"; m.matched = false; m.partner.state &= ~SYNC; m.partner.state |= TIMEOUT; m.rxTimer = SHORT_TO; m.actor |= EXPIRED; }
      else if (m.rx === "expired") {   // defaulted: forget the partner
        if (m.heardAt === undefined) this.sw._warn("EC", 5, "L3DONTBNDL2", `${m.name} suspended: LACP currently not enabled on the remote port`);
        m.rx = "defaulted"; m.partner = defaultPartner(this.passive); m.actor |= DEFAULTED; m.actor &= ~EXPIRED; m.selected = false; m.matched = false;
      }
    }
  }
  _periodic(m) {   // bond_3ad's ad_periodic_machine, tick for tick
    const last = m.periodic, pt = !!(m.partner.state & TIMEOUT);
    if (!m.enabled || !((m.actor & ACT) || (m.partner.state & ACT))) m.periodic = "none";
    else if (m.perTimer) {
      if (!--m.perTimer) m.periodic = "tx";
      else if (m.periodic === "fast" && !pt) m.periodic = "slow";
      else if (m.periodic === "slow" && pt) { m.perTimer = 0; m.periodic = "tx"; }
    } else if (m.periodic === "none") m.periodic = "fast";
    else if (m.periodic === "tx") m.periodic = pt ? "fast" : "slow";
    if (m.periodic !== last) {
      if (m.periodic === "none") m.perTimer = 0;
      else if (m.periodic === "fast") m.perTimer = FAST - 1;
      else if (m.periodic === "slow") m.perTimer = SLOW - 1;
      else if (m.periodic === "tx") m.ntt = true;
    }
  }
  _select(m) {   // simplified ad_port_selection_logic: ports whose partner is known and equal share the aggregator
    if (m.suspended) { m.selected = false; return; }   // its settings differ from the port-channel's (Switch.checkBundles): LACP runs, but the port is not in the bundle
    // the last port of the active aggregator is gone: the ports standing by choose again, or a neighbor that changed its system ID never comes back
    if (this.agg && !this._aggPorts().length) { this.agg = null; for (const x of this.members) if (x.standby) { x.selected = false; x.standby = false; } }
    if (m.selected || !m.up) return;
    const real = m.partner.sys !== "00:00:00:00:00:00";
    if (!real) { if (m.partner.state & DEFAULTED) { /* individual until a partner is heard */ } return; }
    if (!this.agg) this.agg = {sys: m.partner.sys, key: m.partner.key};
    if (this.agg.sys === m.partner.sys && this.agg.key === m.partner.key) { m.selected = true; m.standby = false; }
    else { m.selected = true; m.standby = true; }
  }
  _aggPorts() { return this.members.filter(x => x.selected && !x.standby && this.agg && x.partner.sys === this.agg.sys && x.partner.key === this.agg.key); }
  _mux(m) {
    const isSel = m.selected;
    const ports = this._aggPorts();
    const readyAll = ports.length > 0 && ports.every(x => x.readyN);
    switch (m.mux) {
      case "detached": if (isSel) { m.mux = "waiting"; m.muxTimer = WAIT; m.readyN = false; } break;
      case "waiting":
        if (!isSel) { m.mux = "detached"; m.actor &= ~(SYNC | COLL | DIST); m.ntt = true; break; }
        if (m.muxTimer && !--m.muxTimer) m.readyN = true;
        if (m.readyN && readyAll && !m.standby) { m.mux = "attached"; m.actor |= SYNC; m.actor &= ~(COLL | DIST); m.ntt = true; }
        break;
      case "attached":
        if (!isSel || m.standby) { m.mux = "detached"; m.actor &= ~(SYNC | COLL | DIST); m.ntt = true; }
        else if (m.partner.state & SYNC) { m.mux = "collecting"; m.actor |= COLL | DIST | SYNC; m.ntt = true; }
        break;
      case "collecting":
        if (!isSel || m.standby) { m.mux = "detached"; m.actor &= ~(SYNC | COLL | DIST); m.ntt = true; }
        else if (!(m.partner.state & SYNC)) { m.mux = "attached"; m.actor &= ~(COLL | DIST); m.ntt = true; }
        break;
    }
  }
  _actorInfo(m) { return info(this.sw.lacpPriority ?? SYS_PRIO, this.mac, KEY, this.sw.portOptions?.[m.name]?.portPriority ?? PORT_PRIO, m.no, m.actor); }
  _tx(m) {
    if (!(m.actor & ACT) && !(m.partner.state & ACT)) return;   // passive and the partner is not active either (or not heard yet): nothing to send
    if (m.txTimer && !--m.txTimer) {
      if (m.ntt) { this._send(m); m.ntt = false; }
      m.txTimer = TX_GAP;
    } else if (!m.txTimer && m.ntt) { this._send(m); m.ntt = false; m.txTimer = TX_GAP; }   // idle: a PDU leaves at once, then the 3-per-second gate closes
  }
  _send(m) {
    const f = {src: this.mac, dst: LACP_MAC, type: "lacpdu", lacpdu: {actor: this._actorInfo(m), partner: {...m.partner}}};
    this.sw.send(m.name, f);
  }
  /** A LACPDU came in on member `p`. */
  receivePdu(p, f) { const m = this.byName.get(p); if (this.mode !== "on" && f.type === "lacpdu" && m && m.up) this._rxMachine(m, f.lacpdu); }
  /** Send a frame out the channel: one member, by the transmit hash over the distributing members. */
  transmit(f) {
    const up = this.distributing(); if (!up.length) return false;
    this.sw.send(up[hashLayer2(f, up.length, this.balance)].name, f); return true;
  }
  /** Can a data frame arriving on member `p` be accepted? Only collecting members deliver. */
  collecting(p) { const m = this.byName.get(p); return !!(m && m.up && (m.actor & COLL)); }
  /** A member that could be bundled but is the ninth or later. */
  _hot(m) { return m.up && m.standby && !m.suspended && m.partner.sys === this.agg?.sys && m.partner.key === this.agg.key; }
  describe() {
    return {name: this.name, rate: this.rate, mode: this.mode, mac: this.mac, members: this.members.map(m => ({port: m.name, number: m.no, up: m.up, state: m.actor, partner: {...m.partner}, mux: m.mux, rx: m.rx, aggregated: !!(m.actor & DIST), standby: !!m.standby, ...(this._hot(m) ? {hotStandby: true} : {}), ...(m.suspended ? {suspended: true} : {}), heardAgo: m.heardAt === undefined ? null : Math.round((this.net.time - m.heardAt) * 10) / 10}))};
  }
}
