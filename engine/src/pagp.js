// Port Aggregation Protocol (PAgP), the EtherChannel protocol of Cisco switches. A teaching model: Linux has no PAgP, so nothing
// here is compared with a real kernel or switch. It follows the documented behaviour:
//   - a desirable port sends packets; an auto port says nothing until a desirable neighbor has been heard, so auto/auto never bundles;
//   - packets go every second while the channel is forming and every 30 s once the port is bundled; a neighbor not heard for
//     3.5 of its own intervals is forgotten;
//   - a port bundles once each end has named the other in a packet and both have waited 2 s.
// Silent and non-silent ports behave the same here: a port always waits to hear its neighbor before it joins.
import {Channel} from "./lacp.js";

export const PAGP_MAC = "01:00:0c:cc:cc:cc";
export const PAGP_MODES = ["desirable", "auto"];
export const SLOW_HELLO = 1, AUTO = 2, CONSISTENT = 4;
const TICK = 0.1, FAST = 1, SLOW = 30, HOLD = 3.5, WAIT = 2, GAP = 0.3, NOBODY = "00:00:00:00:00:00";
const PRIORITY = 128, LEARN = 2, GROUP_CAP = 0x00010001;

export class Pagp extends Channel {
  constructor(sw, name, ports, {mode = "desirable", nonSilent = false} = {}) {
    super(sw, name, ports, {mode});
    this.nonSilent = !!nonSilent;
    for (const m of this.members) this._reset(m);
  }
  _reset(m) {
    Object.assign(m, {actor: 0, mux: "detached", partner: null, heardAt: undefined, selected: false, standby: false, readyAt: undefined, sent: null, sentAt: undefined, upAt: this.net.time, warned: false});
  }
  _up(m) { m.up = true; this._reset(m); }
  _down(m) {
    m.up = false; this._reset(m);
    if (this.agg && !this.members.some(x => x.selected)) this.agg = null;
  }
  _tick() {
    const g = ++this.gen;
    this.net._after(TICK, () => { if (this.gen === g) this._tick(); }, true);
    const now = this.net.time;
    for (const m of this.members) {
      if (!m.up) continue;
      if (m.partner && now - m.heardAt >= HOLD * (m.partner.flags & SLOW_HELLO ? SLOW : FAST)) { m.partner = null; m.sent = null; }
      this._state(m, now);
      this._tx(m, now);
      if (!m.warned && m.heardAt === undefined && now - m.upAt >= 6) { m.warned = true; this.sw._warn("EC", 5, "L3DONTBNDL2", `${m.name} suspended: ${this._bothAuto(m) ? "both ends are in auto mode, so neither starts PAgP; set one end to desirable" : "PAgP currently not enabled on the remote port"}`); }
    }
    this._notifyTree();
  }
  /** Is the port at the other end of the cable in an auto channel too? (An auto port hears nothing from it, so only the simulator can say.) */
  _bothAuto(m) {
    const far = this.sw.ifaces[m.name].peer;
    return this.mode === "auto" && far?.node.memberOf?.get(far.name)?.mode === "auto";
  }
  _state(m, now) {
    const p = m.partner, mine = !!p && p.partnerId === this.mac && p.partnerPort === m.no;
    if (this.agg && !this.members.some(x => x.selected && !x.standby && x.partner?.deviceId === this.agg.sys)) this.agg = null;
    m.selected = mine && !m.suspended;
    if (m.selected && !this.agg) this.agg = {sys: p.deviceId};
    m.standby = m.selected && this.agg.sys !== p.deviceId;
    if (!m.selected || m.standby) { m.readyAt = undefined; m.actor = 0; m.mux = "detached"; return; }
    m.readyAt ??= now + WAIT;
    if (now < m.readyAt - 1e-9) { m.actor = 0; m.mux = "waiting"; return; }
    const both = !!(p.flags & CONSISTENT);
    m.actor = both ? 0x10 | 0x20 : 0x10;   // collecting, and distributing once the neighbor is ready too (the bits Channel reads)
    m.mux = both ? "collecting" : "attached";
  }
  _packet(m) {
    const p = m.partner, ready = m.mux === "attached" || m.mux === "collecting";
    return {
      flags: (m.mux === "collecting" ? SLOW_HELLO : 0) | (this.mode === "auto" ? AUTO : 0) | (ready ? CONSISTENT : 0),
      deviceId: this.mac, learn: LEARN, priority: PRIORITY, port: m.no, groupCap: GROUP_CAP, groupIndex: ready ? this._group() : 0,
      partnerId: p?.deviceId ?? NOBODY, partnerLearn: p?.learn ?? 0, partnerPriority: p?.priority ?? 0, partnerPort: p?.port ?? 0,
      partnerGroupCap: p?.groupCap ?? 0, partnerGroupIndex: p?.groupIndex ?? 0, partnerCount: p ? 1 : 0,
      deviceName: this.sw.hostname ?? this.sw.name, portName: m.name,
    };
  }
  _group() { return Number(this.name.replace(/\D/g, "")) || 1; }
  _tx(m, now) {
    if (this.mode === "auto" && (!m.partner || m.partner.flags & AUTO)) return;
    const pagp = this._packet(m), sig = JSON.stringify(pagp), every = pagp.flags & SLOW_HELLO ? SLOW : FAST;
    const since = m.sentAt === undefined ? Infinity : now - m.sentAt;
    if (since < GAP - 1e-9 || (sig === m.sent && since < every - 1e-9)) return;
    m.sent = sig; m.sentAt = now;
    this.sw.send(m.name, {src: this.sw.ifaces[m.name].ownMac, dst: PAGP_MAC, type: "pagp", pagp});
  }
  receivePdu(port, f) {
    const m = this.byName.get(port);
    if (!m || !m.up || f.type !== "pagp") return;
    const before = m.partner;
    m.partner = {...f.pagp}; m.heardAt = this.net.time;
    // a neighbor that does not name us yet (it has only just started) is answered without waiting for the next interval
    if (!before || f.pagp.partnerId !== this.mac) m.sent = null;
  }
  describe() {
    return {name: this.name, protocol: "pagp", mode: this.mode, nonSilent: this.nonSilent, mac: this.mac, groupIndex: this._group(), members: this.members.map(m => ({
      port: m.name, number: m.no, up: m.up, mux: m.mux, aggregated: !!(m.actor & 0x20), standby: !!m.standby, ...(m.suspended ? {suspended: true} : {}),
      flags: m.up && m.sent ? JSON.parse(m.sent).flags : null, partner: m.partner ? {...m.partner} : null,
      heardAgo: m.partner ? Math.round((this.net.time - m.heardAt) * 10) / 10 : null}))};
  }
}
