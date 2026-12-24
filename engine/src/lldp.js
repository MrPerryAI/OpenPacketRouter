// LLDP (IEEE 802.1AB) on switches, routers, hosts and servers, modeled on what lldpd sends and keeps (validate/lldp/ runs
// lldpd in Linux namespaces to check it).
//
//   - Every cabled interface with carrier sends an LLDPDU to the nearest-bridge address 01:80:c2:00:00:0e every
//     `txInterval` seconds (default 30). The first one goes out 1 s after carrier comes up (lldpd's minimum
//     gap between two LLDPDUs); after that the timer restarts from it. A router that is started with the
//     network sends its first one 1 s after start.
//   - An LLDPDU carries: Chassis ID (the MAC of the node's first interface, subtype 4), Port ID (the interface's
//     MAC, subtype 3), TTL (`txInterval` × `holdMultiplier`, default 30 × 4 = 120 s), Port Description (the
//     interface name), System Name (the node name), System Description and System Capabilities (router,
//     or station for hosts and servers). Not modeled: Management Address and organizationally specific TLVs
//     (IEEE 802.3 and LLDP-MED), which lldpd also sends.
//   - Received LLDPDUs fill a neighbor table, one entry per sender and local interface (an IP phone and the PC
//     behind it are two neighbors on one switch port). An entry lives for the TTL in the
//     last frame; TTL 0 deletes it. A new neighbor does not make the receiver send early.
//   - Carrier loss on an interface empties its entry at once and stops its timer.
//
// LLDP is link-local: a bridge never forwards it (Linux drops 01:80:c2:00:00:0e unless the bridge's
// group_fwd_mask has bit 14, the `forwardLldp` switch key).

export const LLDP_MAC = "01:80:c2:00:00:0e";
export const LLDP_DEFAULTS = {txInterval: 30, holdMultiplier: 4};
export const SYS_DESCR = "OpenPacketRouter";
const FIRST_GAP = 1;

export class Lldp {
  /** cfg: {txInterval?: seconds, holdMultiplier?: n, description?: text} */
  constructor(node, cfg = {}) {
    this.node = node; this.net = node.net;
    this.txInterval = cfg.txInterval ?? LLDP_DEFAULTS.txInterval;
    this.holdMultiplier = cfg.holdMultiplier ?? LLDP_DEFAULTS.holdMultiplier;
    this.description = cfg.description ?? `${SYS_DESCR} ${node.kind}`;
    this.ports = new Map();            // ifname -> {timer, nbrs: Map chassis|port -> {..., token}}
    this.disabled = cfg.disabled || {}; this.started = false;
  }
  log(ev, d) { this.node.log(ev, d); }
  _after(dt, fn) { const tok = {}; this.net._after(dt, () => { if (!this.retired && !tok.off) fn(); }, true); return tok; }
  _off(tok) { if (tok) tok.off = true; return null; }
  _physical() { return Object.values(this.node.ifaces).filter(i => !i.parent && i.link && !i.link.serial && !this.node.channels?.has(i.name)); }
  _up(i) { return !!(i && i.link && i.link.up); }
  chassisId() { return Object.values(this.node.ifaces).find(i => !i.parent && i.mac)?.mac ?? null; }
  ttl() { return Math.min(65535, this.txInterval * this.holdMultiplier); }

  start() {
    this.started = true;
    for (const i of this._physical()) if (this._up(i)) this._arm(i.name, FIRST_GAP);
  }
  linkChange(ifname, up) {
    if (!this.started) return;
    const i = this.node.ifaces[ifname]; if (!i || i.parent || !i.link) return;
    const p = this.ports.get(ifname);
    if (p) { p.timer = this._off(p.timer); for (const k of [...p.nbrs.keys()]) this._drop(ifname, k, "carrier lost"); }
    if (up) this._arm(ifname, FIRST_GAP);
  }
  _port(ifname) { const p = this.ports.get(ifname) || {timer: null, nbrs: new Map()}; this.ports.set(ifname, p); return p; }
  _arm(ifname, dt) {
    if (this.disabled[ifname]?.includes("transmit")) return;
    const p = this._port(ifname);
    p.timer = this._off(p.timer);
    p.timer = this._after(dt, () => { this._send(ifname); this._arm(ifname, this.txInterval); });
  }
  /** New settings into the running process: only the ports they touch lose neighbors or send early. */
  reconfigure(next) {
    const was = this.disabled, off = (set, port, dir) => !!set[port]?.includes(dir);
    const resend = ["txInterval", "holdMultiplier", "description"].some(k => next[k] !== this[k]);
    for (const k of ["txInterval", "holdMultiplier", "description", "disabled"]) this[k] = next[k];
    if (!this.started) return true;
    for (const {name} of this._physical()) {
      if (off(this.disabled, name, "receive") && !off(was, name, "receive"))
        for (const key of [...this._port(name).nbrs.keys()]) this._drop(name, key, "turned off on this port");
      if (off(this.disabled, name, "transmit")) {
        if (off(was, name, "transmit")) continue;
        const p = this._port(name); p.timer = this._off(p.timer); this._send(name, 0);
      } else if ((off(was, name, "transmit") || resend) && this._up(this.node.ifaces[name])) this._arm(name, FIRST_GAP);
    }
    return true;
  }
  /** The table of the process this one replaces when the device takes new settings: neighbors on ports that are still up stay. */
  adopt(old) {
    if (!old) return;
    for (const [ifname, p] of old.ports) {
      if (!this._up(this.node.ifaces[ifname]) || this.disabled[ifname]?.includes("receive")) continue;
      for (const [key, nbr] of p.nbrs) {
        const token = this._after(Math.max(0, nbr.since + nbr.ttl - this.net.time), () => this._drop(ifname, key, "TTL expired"));
        this._port(ifname).nbrs.set(key, {...nbr, token});
      }
    }
  }
  shutdown() {
    for (const i of this._physical()) if (!this.disabled[i.name]?.includes("transmit")) this._send(i.name,0);
  }
  _send(ifname, ttl = this.ttl()) {
    const i = this.node.ifaces[ifname]; if (!this._up(i)) return;
    this.node.send(ifname, {type: "lldp", src: i.mac, dst: LLDP_MAC, lldp: {
      chassisId: this.chassisId(), portId: i.mac, portDescr: ifname, ttl, sysName: this.node.name,
      sysDescr: this.description, caps: "voice" in this.node ? ["telephone"] : this.node.kind === "router" ? ["router"] : this.node.kind === "switch" ? ["bridge"] : ["station"]}});
  }

  receive(ifname, f) {
    if (this.disabled[ifname]?.includes("receive")) return;
    const l = f.lldp;
    if (!l || l.chassisId === this.chassisId()) return;   // our own frame looped back
    const p = this._port(ifname), key = `${l.chassisId}|${l.portId}`, old = p.nbrs.get(key);
    if (old) old.token.off = true;
    if (l.ttl === 0) { if (old) this._drop(ifname, key, "TTL 0"); return; }
    const token = this._after(l.ttl, () => this._drop(ifname, key, "TTL expired"));
    p.nbrs.set(key, {chassisId: l.chassisId, portId: l.portId, portDescr: l.portDescr, sysName: l.sysName, sysDescr: l.sysDescr, caps: [...(l.caps || [])], ttl: l.ttl, token, since: this.net.time});
    if (!old) this.log("lldp", `${ifname}: new neighbor ${l.sysName} (${l.portDescr})`);
  }
  _drop(ifname, key, why) {
    const p = this.ports.get(ifname), nbr = p?.nbrs.get(key); if (!nbr) return;
    nbr.token.off = true; this.log("lldp", `${ifname}: neighbor ${nbr.sysName} gone (${why})`); p.nbrs.delete(key);
  }

  /** The neighbor table, sorted by interface: [{iface, chassisId, portId, portDescr, sysName, sysDescr, caps, ttl}]. */
  neighbors() {
    return [...this.ports].flatMap(([iface, p]) => [...p.nbrs.values()].map(nbr => ({iface, ...Object.fromEntries(Object.entries(nbr).filter(([k]) => !["token", "since"].includes(k)))})))
      .sort((a, b) => a.iface < b.iface ? -1 : a.iface > b.iface ? 1 : 0);
  }
}
