// Per-VLAN spanning tree: PVST+ (`spanning-tree mode pvst`) and Rapid PVST+ (`spanning-tree mode rapid-pvst`).
//
// Teaching model: follows the published standard / documented behaviour, not compared frame-for-frame with real equipment.
// (The single-instance modes `stp` and `rstp`, stp.js and rstp.js, are the Linux-validated ones and are untouched: this file only
// wraps them.)
//
// One spanning-tree instance runs per VLAN, each an ordinary classic (Stp) or rapid (Rstp) state machine:
//   - bridge id: priority + VLAN id in the 12-bit extended system id (so VLAN 10 at priority 4096 is 4106 on the wire); the priority itself is a
//     multiple of 4096 (default 32768; `spanning-tree vlan N priority P`, `root primary` = 24576, `root secondary` = 28672);
//   - port cost and port priority can differ per VLAN (`spanning-tree vlan N cost`, `... port-priority`), which is what makes load sharing work:
//     VLAN 10 uses one trunk, VLAN 20 the other;
//   - an instance only has the ports that carry its VLAN (access in it, or a trunk that allows it), so a VLAN's tree never blocks a port the VLAN
//     does not use, and each port forwards or blocks per VLAN (Switch._fwd takes the VLAN);
//   - BPDUs: a VLAN that is untagged on a port (access VLAN, trunk native VLAN) sends an ordinary IEEE BPDU (01:80:c2:00:00:00), which a
//     single-instance bridge understands: that is how a PVST+ switch meets a classic one (the classic tree is the native-VLAN tree). Every other
//     VLAN on a trunk sends a PVST BPDU to the Cisco multicast 01:00:0c:cc:cc:cd, tagged with the VLAN. A bridge not running per-VLAN spanning tree
//     floods those like any multicast, so the VLAN's tree crosses it transparently. An IEEE BPDU arriving on a port belongs to the instance of that
//     port's untagged (native) VLAN. (Simplification: real PVST+ also sends a second, SSTP, copy for VLAN 1; not modeled.)
//   - PortFast (`edge`): the port goes straight to forwarding. BPDU guard puts a port that hears any BPDU into err-disable (cause bpduguard).
//     `bpduGuardDefault` guards every PortFast port (`spanning-tree portfast bpduguard default`); root guard is per port.

import {Stp, STP_MAC, FORWARDING, BLOCKING, unchanged} from "./stp.js";
import {Rstp} from "./rstp.js";

export const PVST_MAC = "01:00:0c:cc:cc:cd";
export const PVST_MODES = ["pvst", "rapid-pvst"];

/** The switch as one VLAN's spanning-tree instance sees it: only the ports that carry the VLAN, BPDUs tagged per the rules above, flushes per VLAN. */
class VlanView {
  constructor(sw, vid, owner) { this.sw = sw; this.vid = vid; this.owner = owner; this.agingOverride = null; }
  get net() { return this.sw.net; }
  get ifaces() { return this.sw.ifaces; }
  carries(p) { return this.sw.vlans ? this.sw.vcfg(p).member.has(this.vid) : this.vid === 1; }   // a trunk that does not carry a VLAN, VLAN 1 included, has no tree for it
  bridgePorts() { return this.sw.bridgePorts().filter(p => this.carries(p)); }
  portNumber(name) { return this.sw.bridgePorts().indexOf(name) + 1; }
  portCostFor(name, def) { return this.sw.portCostFor(name, def); }
  log(event, detail) { this.sw.log(event, `VLAN ${this.vid}: ${detail}`); }
  flushPort(name) { this.sw.flushPort(name, this.sw.vlans ? this.vid : undefined); }   // a switch with no VLAN settings files its addresses under no VLAN
  syncSvis() { this.sw.syncSvis(); }
  errdisable(port, cause) { this.sw.errdisable(port, cause); }
  send(name, frame) {
    const untagged = !this.sw.vlans || this.sw.vcfg(name).untagged.has(this.vid);
    this.sw.send(name, untagged ? frame : {...frame, dst: PVST_MAC, vlan: this.vid});
  }
}

/** Classic instance with PortFast (the port forwards at once and keeps doing so; a BPDU on it cancels PortFast unless BPDU guard acts first). */
class VStp extends Stp {
  constructor(sw, opts) { super(sw, opts); this.edgeOf = opts.edge || {}; }
  _enable(p, quiet) {
    super._enable(p, quiet);
    if (this.edgeOf[p.name] && p.state === BLOCKING) { p.edgeOn = true; p.state = FORWARDING; this.sw.log("stp", `port ${p.name}: blocking → forwarding (PortFast)`); }
  }
  _setTc(v) { this.tc = v; }   // one instance's topology-change flag must not touch the bridge-wide aging override (the owner reads `tc`)
  receive(ifname, f) {
    const p = this.ports.get(ifname);
    if (p?.edgeOn) { p.edgeOn = false; this.sw.log("stp", `port ${ifname}: a BPDU arrived, PortFast is no longer in effect`); }
    super.receive(ifname, f);
  }
}
class VRstp extends Rstp {}

export class Pvst {
  /** sw: the Switch. opts: {mode: "pvst"|"rapid-pvst", priority (base, multiple of 4096), mac, hello, maxAge, forwardDelay, cost, portPriority, edge, bpduGuard,
   *  bpduGuardDefault, rootGuard, autoEdge, vlans: {vid: {priority, cost: {port: n}, portPriority: {port: n}}}} */
  constructor(sw, opts = {}) {
    this.sw = sw; this.net = sw.net; this.opts = opts; this.mac = opts.mac; this.mode = opts.mode; this.rapid = opts.mode === "rapid-pvst";
    this.perVlan = true; this.started = false; this.inst = new Map();
    this.bpduGuard = opts.bpduGuard || {}; this.loopGuard = opts.loopGuard || {}; this.rootGuard = opts.rootGuard || {}; this.edgeOf = {...(opts.edge || {})};
  }
  /** The VLANs that get an instance: every VLAN some port carries (a switch without VLAN configuration has only VLAN 1). */
  vlanIds() {
    if (!this.sw.vlans) return [1];
    const ids = new Set();
    for (const p of this.sw.bridgePorts()) for (const v of this.sw.vcfg(p).member) ids.add(v);
    if (!ids.size) ids.add(1);
    return [...ids].sort((a, b) => a - b);
  }
  _vopts(vid) {
    const o = this.opts, v = o.vlans?.[vid] || {};
    return {...o, priority: (v.priority ?? o.priority ?? 0x8000) + vid, cost: {...(o.cost || {}), ...(v.cost || {})}, portPriority: {...(o.portPriority || {}), ...(v.portPriority || {})}, mac: this.mac,
      bpduGuard: {}, loopGuard:this.loopGuard, rootGuard: this.rootGuard, edge: this.edgeOf};   // (BPDU guard acts in receive() below, before any instance sees the frame)
  }
  start() {
    if (this.started) return; this.started = true;
    if (this.opts.portfastDefault) for (const p of this.sw.bridgePorts()) if (this.sw.vlans?.[p]?.trunk === undefined && this.edgeOf[p] === undefined) this.edgeOf[p] = true;   // `spanning-tree portfast default`: every access port, unless it says otherwise
    for (const vid of this.vlanIds()) {
      const view = new VlanView(this.sw, vid, this), o = this._vopts(vid);
      const inst = this.rapid ? new VRstp(view, o) : new VStp(view, o);
      inst.vid = vid; this.inst.set(vid, inst); inst.start();
    }
  }
  linkChange(name, up) { for (const i of this.inst.values()) i.linkChange(name, up); }
  /** A port that appeared on a running switch (see Stp.addPort): every VLAN instance that carries it gets it, and a VLAN it carries that had no instance gets one. */
  addPort(name) {
    if (!this.started) return;
    for (const inst of this.inst.values()) if (inst.sw.carries(name)) inst.addPort(name);
    this._addMissingTrees();
  }
  _addMissingTrees() {
    for (const vid of this.vlanIds()) if (!this.inst.has(vid)) {
      const view = new VlanView(this.sw, vid, this), o = this._vopts(vid);
      const inst = this.rapid ? new VRstp(view, o) : new VStp(view, o);
      inst.vid = vid; this.inst.set(vid, inst); inst.start();
    }
  }
  /** A live VLAN edit can move a port between trees without any carrier change.
   * Leave its existing memberships alone, including their timers and roles. */
  syncMembership() {
    if (!this.started) return;
    for (const name of this.sw.bridgePorts()) for (const inst of this.inst.values()) {
      if (inst.ports.has(name) && !inst.sw.carries(name)) {
        inst.linkChange(name, false);
        inst.ports.delete(name);
      } else if (!inst.ports.has(name) && inst.sw.carries(name)) {
        inst.addPort(name);
        if (this.sw.ifaces[name].link?.up) inst.linkChange(name, true);
      }
    }
    this._addMissingTrees();
    const carried = new Set(this.vlanIds());   // a VLAN no port carries any more has no tree, as at boot
    for (const [vid, inst] of this.inst) if (!carried.has(vid) && !inst.ports.size) { inst.retired = true; this.inst.delete(vid); }
  }
  /** State of port `name` in VLAN `vid`: blocking, listening, learning, forwarding, disabled. A port the VLAN's tree does not include forwards (the VLAN check drops it). */
  stateOf(name, vid) { const p = this.inst.get(vid || 1)?.ports.get(name); return p ? p.state : FORWARDING; }
  /** The instance whose tree decides a port in the single-state views (Studio's link colours): the port's untagged VLAN, else the first VLAN it carries. */
  _primary(name) {
    const pvid = this.sw.vlans ? this.sw.vcfg(name).pvid : 1;
    const own = this.inst.get(pvid); if (own?.ports.has(name)) return own;
    return [...this.inst.values()].find(i => i.ports.has(name));
  }
  get ports() { return new Map(this.sw.bridgePorts().map(n => [n, this._primary(n)?.ports.get(n)]).filter(([, p]) => p)); }
  get tc() { return [...this.inst.values()].some(i => i.tc); }
  get curFwd() { return Math.max(0, ...[...this.inst.values()].filter(i => i.tc).map(i => i.curFwd)); }
  isRoot() { return [...this.inst.values()].every(i => i.isRoot()); }
  /** Is a BPDU on `port` to be treated as an attack? (bpduguard on the port, or the global default and the port is PortFast) */
  guarded(port) { return !!this.bpduGuard[port] || (!!this.opts.bpduGuardDefault && !!this.edgeOf[port]); }
  receive(ifname, f) {
    if (!this.started) return;
    if (this.guarded(ifname) && this.sw.ifaces[ifname]?.link) {
      this.sw.log("stp", `BPDU received on guarded port ${ifname}: port err-disabled (bpduguard)`);
      this.sw.errdisable(ifname, "bpduguard"); return;
    }
    const vid = f.dst === PVST_MAC && f.vlan !== undefined ? f.vlan : this.sw.vlans ? this.sw.vcfg(ifname).pvid : 1;
    if (vid === null || vid === undefined) return;
    const inst = this.inst.get(vid); if (inst && inst.ports.has(ifname)) inst.receive(ifname, f);
  }
  /** Port roles and states per VLAN, like `show spanning-tree`: the first VLAN's fields at the top (what single-tree consumers read), every VLAN under `vlans`. */
  describe() {
    const trees = [...this.inst].map(([v, i]) => [v, i.describe(), i.priority - v]), names = this.sw.bridgePorts(), primary = names.map(n => this._primary(n)?.vid);
    return unchanged(this, [this.mode, ...trees.flat(), ...names, ...primary], () => this._describe(trees, names, primary));
  }
  _describe(trees, names, primary) {
    const vlans = Object.fromEntries(trees.map(([v, told, priority]) => [v, {...told, mode: this.mode, vlan: v, priority}]));
    const first = vlans[Math.min(...this.inst.keys())] || {};
    const ports = Object.fromEntries(names.map((n, i) => [n, vlans[primary[i]]?.ports[n]]).filter(([, x]) => x));
    return {...first, mode: this.mode, perVlan: true, vlans, ports};
  }
}

export {STP_MAC};
