// DTP, the Dynamic Trunking Protocol (teaching model: follows documented behaviour, not compared frame-for-frame with real equipment;
// Linux has no DTP, so validate/ has nothing to check it against, and a port with no `mode` never starts a conversation).
//
// Per-port settings of a VLAN-aware switch (spec `vlans[port]`):
//   mode: "access" | "trunk" | "dynamic-auto" | "dynamic-desirable"   the administrative mode
//   nonegotiate: true   a static port (trunk, or access) that sends and reads no DTP
//   access, trunk, native, voice   what the port does as an access port / as a trunk / voice VLAN. A trunk carries the native VLAN's data only
//   when `trunk` lists it; `strictAllowed` in an older file says the same thing and changes nothing
// An entry without `mode` is the older, static form ({access: 10} or {trunk: [..]}): it never sends DTP, but answers one it hears (so a
// dynamic neighbour can still negotiate with it) -- scenarios written before DTP keep their frames exactly.
//
// What a port with DTP does:
//   - sends a DTP frame (own frame type "dtp", to the Cisco multicast 01:00:0c:cc:cc:cc, untagged) carrying its status:
//     access, trunk, desirable or auto, the trunk type (802.1Q only here), and the VLAN domain (empty: there is no VTP);
//     four frames one second apart when the link comes up (or the network starts), then one every 30 s; a frame that tells it something
//     new is answered at once;
//   - keeps what it heard from the neighbour for 90 s (three intervals);
//   - decides its operational mode from the administrative mode and the neighbour's status:
//        trunk, access            -> as configured, whatever the neighbour says (trunk/access is a mismatch: no trunk forms)
//        dynamic desirable        -> trunk if the neighbour is trunk, desirable or auto, otherwise access
//        dynamic auto             -> trunk if the neighbour is trunk or desirable, otherwise access (auto/auto stays access)
//     A neighbour that says nothing (a host, a router, a switch port with nonegotiate) leaves a dynamic port an access port.
// DTP frames are link-local: a switch consumes them and never forwards them.

export const DTP_MAC = "01:00:0c:cc:cc:cc";
export const DTP_MODES = ["access", "trunk", "dynamic-auto", "dynamic-desirable"];
export const DTP_FAST = {frames: 4, gap: 1};
export const DTP_INTERVAL = 30;
export const DTP_HOLD = 90;
export const ALL_VLANS = Array.from({length: 4094}, (_, i) => i + 1);
/** A spec trunk list: the compact form "all" (every VLAN, 1-4094) or an explicit array. */
export const trunkList = t => t === "all" ? ALL_VLANS : t;
export const STATUS = {access: "access", trunk: "trunk", "dynamic-auto": "auto", "dynamic-desirable": "desirable"};

/** The settings of one port, normalised: {admin, access, trunk, native, nonegotiate, voice, dtp: "active"|"passive"|"off", legacy}.
 *  entry: the spec's vlans[port] (or undefined); def: the switch's default mode for ports with no entry (a hardware model's, or null). */
export function portConfig(entry, def = null) {
  const e = entry || {};
  if (!entry && def) return {admin: def, access: 1, trunk: ALL_VLANS, native: 1, nonegotiate: false, voice: null, dtp: "active", legacy: false};
  if (!e.mode) {
    const list = trunkList(e.trunk), trunk = Array.isArray(list);
    return {admin: trunk ? "trunk" : "access", access: e.access ?? 1, trunk: trunk ? list : null, native: trunk ? e.native ?? 1 : null,
      nonegotiate: false, voice: e.voice ?? null, dtp: "passive", legacy: true};
  }
  return {admin: e.mode, access: e.access ?? 1, trunk: trunkList(e.trunk) ?? ALL_VLANS, native: e.native ?? 1, nonegotiate: !!e.nonegotiate, voice: e.voice ?? null, dtp: e.nonegotiate ? "off" : "active", legacy: false};
}

/** Do two port settings agree enough to share a port-channel: the same mode and the same VLANs that mode uses (access and voice, or native and allowed list). */
export function bundleCompatible(a, b, def = null) {
  const used = entry => {
    const c = portConfig(entry, def), access = [c.access, c.voice], trunk = [c.native, [...(c.trunk ?? [])].sort((x, y) => x - y)];
    return JSON.stringify([c.admin, ...(c.admin === "access" ? [access] : c.admin === "trunk" ? [trunk] : [access, trunk])]);
  };
  return used(a) === used(b);
}

/** The operational mode a port ends up with, from its administrative mode and what the neighbour said (null: nothing heard). */
export function negotiate(admin, peer) {
  if (admin === "trunk") return "trunk";
  if (admin === "access") return "access";
  if (admin === "dynamic-desirable") return peer === "trunk" || peer === "desirable" || peer === "auto" ? "trunk" : "access";
  return peer === "trunk" || peer === "desirable" ? "trunk" : "access";   // dynamic-auto
}

export class Dtp {
  constructor(sw, def = null) { this.sw = sw; this.net = sw.net; this.def = def; this.ports = new Map(); this.started = false; }
  cfg(port) { return portConfig(this.sw.vlans?.[port], this.def); }
  _p(port) { let p = this.ports.get(port); if (!p) { p = {oper: null, peer: null, timer: null, token: null, sent: 0, received: 0, sentAt: null, receivedAt: null, burst: 0, lastReply: -Infinity}; this.ports.set(port, p); } return p; }
  _after(dt, fn) { const tok = {}; this.net._after(dt, () => { if (!tok.off) fn(); }, true); return tok; }
  _off(tok) { if (tok) tok.off = true; return null; }
  _up(port) { const i = this.sw.ifaces[port]; return !!(i && i.link && i.link.up && !this.sw.blocked.has(port)); }
  _eligible(port) { return this.sw.bridgePorts().includes(port); }
  /** Operational mode of a port: "trunk" or "access". */
  oper(port) {
    const c = this.cfg(port);
    if (c.admin === "trunk" || c.admin === "access") return c.admin;
    return this._p(port).oper ?? "access";
  }
  /** May this access port and its neighbour's trunk be only a moment apart? A dynamic port that has a DTP neighbour (or is still sending
   *  its first frames) may be about to become a trunk; a dynamic neighbour is about to follow this port into access. */
  settling(port) {
    const p = this._p(port), peer = p.peer?.status;
    return peer === "auto" || peer === "desirable" || this.cfg(port).admin.startsWith("dynamic") && (!!peer || p.burst < DTP_FAST.frames);
  }
  _recompute(port) {
    const c = this.cfg(port), p = this._p(port), before = this.oper(port);
    if (c.admin === "dynamic-auto" || c.admin === "dynamic-desirable") p.oper = negotiate(c.admin, this._up(port) ? p.peer?.status ?? null : null);
    const after = this.oper(port);
    if (before !== after) {
      this.sw._vc.delete(port); this.sw.flushPort(port); this.sw.igmp?.portUp(port); this.sw.vtp?.sync();
      this.sw.log("dtp", `${port}: operational mode is now ${after === "trunk" ? "trunk (802.1Q)" : "access"}${p.peer ? ` (neighbour says ${p.peer.status})` : ""}`);
    }
  }
  start() {
    this.started = true;
    for (const port of this.sw.bridgePorts()) { if (this._up(port)) this._begin(port); }
  }
  linkChange(port, up) {
    if (!this.started || !this._eligible(port)) return;
    const p = this._p(port); p.timer = this._off(p.timer); p.token = this._off(p.token);
    if (!up) { p.peer = null; this._recompute(port); return; }
    this._begin(port);
  }
  _begin(port) {
    const c = this.cfg(port), p = this._p(port);
    this._recompute(port);
    if (c.dtp !== "active") return;
    p.burst = 0; this._arm(port, DTP_FAST.gap);
  }
  _arm(port, dt) {
    const p = this._p(port); p.timer = this._off(p.timer);
    p.timer = this._after(dt, () => {
      this._send(port); p.burst++;
      this._arm(port, p.burst < DTP_FAST.frames ? DTP_FAST.gap : DTP_INTERVAL);
    });
  }
  _send(port) {
    if (!this._up(port)) return;
    const c = this.cfg(port), i = this.sw.ifaces[port]; if (c.dtp === "off") return;
    const p = this._p(port); p.sent++; p.sentAt = this.net.time;
    Device_send(this.sw, port, {type: "dtp", src: i.mac, dst: DTP_MAC, dtp: {status: STATUS[c.admin], type: "dot1q", domain: "", sender: this.chassis()}});
  }
  chassis() { return this.sw.ifaces[Object.keys(this.sw.ifaces)[0]]?.mac ?? null; }
  receive(port, f) {
    const c = this.cfg(port), d = f.dtp; if (!d || c.dtp === "off" || !this._eligible(port) || d.sender === this.chassis()) return;
    const p = this._p(port); p.received++; p.receivedAt = this.net.time;
    const changed = p.peer?.status !== d.status;
    p.token = this._off(p.token);
    p.peer = {status: d.status, type: d.type, domain: d.domain, sender: d.sender};
    p.token = this._after(DTP_HOLD, () => { p.peer = null; this._recompute(port); });
    this._recompute(port);
    if (changed && (c.dtp === "passive" || p.burst >= DTP_FAST.frames) && this.net.time - p.lastReply >= 1) { p.lastReply = this.net.time; this._send(port); }   // a passive (static) port answers; an active one tells the neighbour at once when it learns something new
  }
  /** [{port, admin, oper, nonegotiate, neighbour: status|null, sent, received, lastSent, lastReceived}] for every bridge port. */
  describe() {
    return this.sw.bridgePorts().map(port => { const c = this.cfg(port), p = this._p(port);
      return {port, admin: c.admin, oper: this.oper(port), nonegotiate: c.nonegotiate, dtp: c.dtp, neighbour: p.peer?.status ?? null, sent: p.sent, received: p.received, lastSent: p.sentAt, lastReceived: p.receivedAt}; });
  }
}
// a frame straight out a port, untagged (Switch.send handles mirroring and port-channels)
function Device_send(sw, port, f) { sw.send(port, f); }
