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
//     port's untagged (native) VLAN. Each PVST (SSTP) BPDU says which VLAN sent it (`sstp`).
//   - That is the short form used between per-VLAN switches. A trunk to a switch that does not run per-VLAN spanning tree speaks as real PVST+
//     does, because there the difference shows: the IEEE BPDU is VLAN 1's tree whatever the native VLAN, and every VLAN, the native one and VLAN 1
//     included, also sends an SSTP BPDU (untagged in the native VLAN). VLAN 1's SSTP BPDU is only checked, never fed to a tree. What comes back
//     through such a switch is checked as a Catalyst checks it: an SSTP BPDU on an access port makes the port type-inconsistent, and one whose
//     VLAN is not the VLAN it arrived in (native VLANs that differ) PVID-inconsistent. The port is blocked in those VLANs until such BPDUs stop for
//     max age.
//   - The same checks between two per-VLAN switches cabled to each other: a trunk's BPDUs say which native VLAN the sending port has (`native`,
//     standing for the SSTP BPDU a real port sends untagged in that VLAN; no extra frame and no extra bytes). An access port that hears one is
//     type-inconsistent. A trunk with another native VLAN is PVID-inconsistent in both native VLANs. No tree uses a
//     port in a VLAN where it is inconsistent: what it held from there ages out and the port sends its own again, which the other end checks.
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
  portForwarding(name, edge) { this.sw.portForwarding(name, edge); }
  flushPort(name) { this.sw.flushPort(name, this.sw.vlans ? this.vid : undefined); }   // a switch with no VLAN settings files its addresses under no VLAN
  syncSvis() { this.sw.syncSvis(); }
  errdisable(port, cause) { this.sw.errdisable(port, cause); }
  send(name, frame) {
    const c = this.sw.vlans && this.sw.vcfg(name), tagged = !!c && !c.untagged.has(this.vid);
    if (c && !c.access && this.owner.relayed(name)) {
      if (this.vid === 1) this.sw.send(name, frame);
      return this.sw.send(name, {...frame, dst: PVST_MAC, sstp: this.vid, ...(tagged ? {vlan: this.vid} : {})});
    }
    // An access port blocked because a trunk is at the other end sends nothing: the trunk would take it for its native VLAN's tree.
    if (this.owner.bad.get(name + "|" + this.vid)?.kind === "type" && !this.owner.relayed(name)) return;
    // `native`: a trunk's BPDU says which native VLAN its port has, for the check in receive(). A real switch tells it with the SSTP BPDU
    // it sends untagged in that VLAN. It is not part of the frame's bytes.
    const out = tagged ? {...frame, dst: PVST_MAC, vlan: this.vid} : frame;
    this.sw.send(name, c && !c.access ? {...out, native: c.pvid} : out);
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
    this.bad = new Map();   // "port|vid" -> {kind: "type"|"pvid"}: ports blocked because a flooded SSTP BPDU showed the cabling is wrong
    this.bpduGuard = opts.bpduGuard || {}; this.loopGuard = opts.loopGuard || {}; this.rootGuard = opts.rootGuard || {}; this.loopGuardDefault = !!opts.loopGuardDefault; this.edgeOf = {...(opts.edge || {})};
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
      bpduGuard: {}, loopGuard:this.loopGuard, loopGuardDefault: this.loopGuardDefault, rootGuard: this.rootGuard, edge: this.edgeOf};   // (BPDU guard acts in receive() below, before any instance sees the frame)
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
  linkChange(name, up) {
    if (!up) for (const [key, x] of this.bad) if (x.port === name) this.bad.delete(key);
    for (const i of this.inst.values()) i.linkChange(name, up);
  }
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
    for (const [key, x] of this.bad) {
      const c = this.sw.vcfg(x.port);
      if (!this.inst.get(x.vid)?.ports.has(x.port) || !c.member.has(x.vid) || c.pvid !== x.native || !!c.access !== (x.kind === "type")) this._consistent(key, x, "changed settings, so its mismatch block is lifted");
    }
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
  stateOf(name, vid) { if (this.bad.has(name + "|" + (vid || 1))) return BLOCKING; const p = this.inst.get(vid || 1)?.ports.get(name); return p ? p.state : FORWARDING; }
  /** The instance whose tree decides a port in the single-state views (Studio's link colours): the port's untagged VLAN, else the first VLAN it carries. */
  _primary(name) {
    const pvid = this.sw.vlans ? this.sw.vcfg(name).pvid : 1;
    const own = this.inst.get(pvid); if (own?.ports.has(name)) return own;
    return [...this.inst.values()].find(i => i.ports.has(name));
  }
  get ports() {
    return new Map(this.sw.bridgePorts().map(n => { const i = this._primary(n), p = i?.ports.get(n); return [n, p && this.bad.has(n + "|" + i.vid) ? {...p, state: BLOCKING} : p]; }).filter(([, p]) => p));
  }
  get tc() { return [...this.inst.values()].some(i => i.tc); }
  get curFwd() { return Math.max(0, ...[...this.inst.values()].filter(i => i.tc).map(i => i.curFwd)); }
  isRoot() { return [...this.inst.values()].every(i => i.isRoot()); }
  /** Is a BPDU on `port` to be treated as an attack? (bpduguard on the port, or the global default and the port is PortFast) */
  guarded(port) { return !!this.bpduGuard[port] || (!!this.opts.bpduGuardDefault && !!this.edgeOf[port]); }
  /** Is the switch at the other end of `port`'s cable one that does not run per-VLAN spanning tree (and so floods SSTP BPDUs)? */
  relayed(port) {
    // Follow live cables through repeaters. A neighbour can change mode without losing carrier.
    const seen = new Set([this.sw]);
    const reaches = iface => {
      const far = iface?.link?.up && iface.peer?.node;
      if (!far || seen.has(far)) return false;
      if (far.kind === "switch") return !far.stp?.perVlan;
      if (far.kind !== "hub") return false;
      seen.add(far);
      return Object.values(far.ifaces).some(reaches);
    };
    return this.sw._cables(port).some(n => reaches(this.sw.ifaces[n]));
  }
  /** A BPDU from the trunk of a per-VLAN switch on the same cable: marks the port if it shows a fault. False: no tree may act on it. */
  _directlyConsistent(port, f) {
    const c = this.sw.vcfg(port);
    if (c.access) {
      if (this.sw.dtp?.settling(port)) return true;   // (real ports negotiate before they send or read BPDUs)
      this._inconsistent(port, "type", [...c.member]); return false;
    }
    if (f.native === null || c.pvid === null || f.native === c.pvid) return true;
    this._inconsistent(port, "pvid", [c.pvid, f.native]);
    return f.vlan !== undefined;   // untagged, it is the other switch's native VLAN: not this one's
  }
  /** The VLAN whose tree acts on a BPDU from such a switch's link, or null if none does (and mark the port if the BPDU shows a fault). */
  _relayedVlan(port, f) {
    const c = this.sw.vcfg(port), got = f.vlan ?? c.pvid;
    if (f.sstp === undefined) {
      // A voice port sends short PVST frames. A relay can strip the tag on native egress.
      if (f.dst === PVST_MAC) return got;
      // A switch without spanning tree may have tagged an IEEE BPDU when flooding it onto a trunk. The sender's priority carries its
      // VLAN: an access port's BPDU of another VLAN says nothing about VLAN 1, but VLAN 1's own is still VLAN 1's.
      if (f.vlan !== undefined && (f.bpdu.bridge?.[0] & 0xfff) > 1) return null;
      return c.access ? c.pvid : 1;
    }
    if (c.access) { this._inconsistent(port, "type", [...c.member]); return null; }
    if (got === f.sstp) return f.sstp === 1 ? null : f.sstp;
    if (f.vlan === undefined || c.member.has(f.vlan)) this._inconsistent(port, "pvid", [got, f.sstp]);
    return null;
  }
  /** The mismatch is gone. The VLAN's tree starts the port afresh, as one that has just come up: while it was blocked it may have heard
   *  nothing of a better switch at the other end, and forwarding at once could close a loop.
   *  Beside a switch without per-VLAN trees only the first time: it floods our own trunk's message back into the port, which marks it
   *  again after each fresh start, for ever. */
  _consistent(key, {port, vid, kind}, why = `is no longer ${kind}-inconsistent`) {
    this.bad.delete(key);
    const inst = this.inst.get(vid);
    const last = (this.lifted ||= new Map()).get(key), again = last !== undefined && this.net.time - last < 3 * (this.opts.maxAge ?? 20);
    this.lifted.set(key, this.net.time);
    if (inst?.ports.has(port) && !(again && this.relayed(port)) && this.sw._cables(port).some(n => this.sw.ifaces[n]?.link?.up)) { inst.linkChange(port, false); inst.linkChange(port, true); }
    this.sw.log("stp", `VLAN ${vid}: port ${port} ${why}`);
    this.net.logbus?.emit(this.sw.name, {facility: "SPANTREE", severity: 2, mnemonic: "UNBLOCK_CONSIST_PORT", text: `Unblocking ${port} in VLAN ${vid}: the mismatch is no longer seen`});
  }
  _inconsistent(port, kind, vids) {
    for (const vid of vids) {
      if (!this.inst.get(vid)?.ports.has(port)) continue;
      const key = port + "|" + vid, known = this.bad.get(key);
      // One timer per blocked VLAN. A fresh BPDU extends its deadline.
      const age = this.opts.maxAge ?? 20, expires = this.net.time + age;
      if (known) { known.expires = expires; continue; }
      const x = {port, vid, kind, native: this.sw.vcfg(port).pvid, expires};
      const expire = () => {
        if (this.retired || this.sw.retired || this.bad.get(key) !== x) return;
        if (x.expires > this.net.time) return this.net._after(x.expires - this.net.time, expire, true);
        this._consistent(key, x);
        this.sw.syncSvis();
      };
      this.net._after(age, expire, true);
      this.bad.set(key, x); this.sw.flushPort(port, vid);
      const why = kind === "type" ? "this is an access port, but a trunk's spanning tree message arrived. Make both ends of the link the same." : "a spanning tree BPDU from another VLAN arrived (do the native VLANs match?)";
      const text = `Blocking ${port} in VLAN ${vid}: ${why}`;
      this.sw.log("stp", text);
      this.net.logbus?.emit(this.sw.name, {facility: "SPANTREE", severity: 2, mnemonic: kind === "type" ? "TYPE_BLOCK" : "PVID_BLOCK", text});
      this.sw.syncSvis();
    }
  }
  receive(ifname, f) {
    if (!this.started) return;
    if (this.guarded(ifname) && this.sw.ifaces[ifname]?.link) {
      this.sw.log("stp", `BPDU received on guarded port ${ifname}: port err-disabled (bpduguard)`);
      this.sw.errdisable(ifname, "bpduguard"); return;
    }
    const relayed = this.sw.vlans && this.relayed(ifname);
    if (this.sw.vlans && !relayed && f.native !== undefined && !this._directlyConsistent(ifname, f)) return;
    const vid = relayed ? this._relayedVlan(ifname, f)
      : f.dst === PVST_MAC && f.vlan !== undefined ? f.vlan : this.sw.vlans ? this.sw.vcfg(ifname).pvid : 1;
    if (vid === null || vid === undefined) return;
    // Between per-VLAN switches, a tree does not use a port that is inconsistent in its VLAN: what it held from there ages out.
    if (!relayed && this.bad.has(ifname + "|" + vid)) return;
    const inst = this.inst.get(vid); if (inst && inst.ports.has(ifname)) inst.receive(ifname, f);
  }
  /** Port roles and states per VLAN, like `show spanning-tree`: the first VLAN's fields at the top (what single-tree consumers read), every VLAN under `vlans`. */
  describe() {
    const trees = [...this.inst].map(([v, i]) => [v, i.describe(), i.priority - v]), names = this.sw.bridgePorts(), primary = names.map(n => this._primary(n)?.vid);
    return unchanged(this, [this.mode, ...trees.flat(), ...names, ...primary, ...this.bad.values()], () => this._describe(trees, names, primary));
  }
  _describe(trees, names, primary) {
    const marked = (v, ports) => Object.fromEntries(Object.entries(ports).map(([n, x]) => { const bad = this.bad.get(n + "|" + v); return [n, bad ? {...x, state: this.rapid ? "discarding" : BLOCKING, inconsistent: bad.kind} : x]; }));
    const vlans = Object.fromEntries(trees.map(([v, told, priority]) => [v, {...told, mode: this.mode, vlan: v, priority, ports: marked(v, told.ports)}]));
    const first = vlans[Math.min(...this.inst.keys())] || {};
    const ports = Object.fromEntries(names.map((n, i) => [n, vlans[primary[i]]?.ports[n]]).filter(([, x]) => x));
    return {...first, mode: this.mode, perVlan: true, vlans, ports};
  }
}

export {STP_MAC};
