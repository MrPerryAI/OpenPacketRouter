// CDP, a neighbour discovery protocol of Cisco's kind (teaching model: follows the publicly documented behaviour, not compared frame-for-frame
// with real equipment; Linux has no CDP, so there is nothing in validate/ to check it against, and it is off unless asked for -- see below).
//
//   - Every cabled, up Ethernet interface of a router or a switch sends a CDP frame (own frame type "cdp", to the multicast 01:00:0c:cc:cc:cc,
//     untagged) every `timer` seconds (default 60); the first one goes out 1 s after the interface comes up. The frame says: Device ID (the
//     hostname), the port it left from, the platform, the capabilities (router, switch), the port’s IPv4 address, the software
//     version text, the holdtime (default 180 s), and on a switch the native VLAN and the duplex.
//   - A received frame fills the neighbour table, one entry per (local interface, device, remote port); an entry lives for the holdtime in the
//     last frame. Carrier loss on an interface empties its entries at once. `clear cdp table` empties the table.
//   - `cdp run` / `no cdp run` (the whole device), `cdp enable` / `no cdp enable` (one interface): a disabled interface neither sends nor listens.
//   - Hosts and servers do not take part; an IP phone (phone.js) does. A switch that runs CDP consumes the frames; a switch that does not (`no cdp run`,
//     or one with no CDP at all, such as a plain bridge) forwards them like any other multicast, as a real switch does. (`no cdp enable` on one interface
//     only stops that interface speaking and listening; the frame is still consumed there.)
//   - On a switch access port with a voice VLAN the frame carries it (`voiceVlan`), as a Cisco switch's does: this is how an IP phone learns its VLAN.
//   - Serial interfaces do not carry it here (the engine's serial framing is IPv4 only).
//
// Spec: node key `cdp` on a router or switch: true | {timer, holdtime, disabled: [interface...]} runs it, false stops it. A device with a hardware
// `model` runs CDP when the key is absent (as a real router or Catalyst does); one without a model does not, so every scenario written before
// CDP keeps its frames exactly.

import {duplexOf} from "./duplex.js";
import {SYS_DESCR} from "./lldp.js";

export const CDP_MAC = "01:00:0c:cc:cc:cc";
export const CDP_DEFAULTS = {timer: 60, holdtime: 180};
const FIRST_GAP = 1;

/** The CDP settings a spec node has, or null when CDP is off: {timer, holdtime, disabled: Set}. `modelDefault`: the node has a hardware model. */
export function cdpConfig(node, modelDefault = false) {
  if (node.kind !== "router" && node.kind !== "switch") return null;
  const c = node.cdp;
  if (c === false || (c === undefined && !modelDefault)) return null;
  const o = c && typeof c === "object" ? c : {};
  return {timer: o.timer ?? CDP_DEFAULTS.timer, holdtime: o.holdtime ?? CDP_DEFAULTS.holdtime, disabled: new Set(o.disabled || [])};
}

export class Cdp {
  /** cfg: {timer, holdtime, disabled: Set, hostname, platform}. `node` is a Switch or an IpNode. */
  constructor(node, cfg) {
    this.node = node; this.net = node.net;
    this.timer = cfg.timer; this.holdtime = cfg.holdtime; this.disabled = cfg.disabled || new Set();
    this.hostname = cfg.hostname ?? node.name; this.platform = cfg.platform ?? `${SYS_DESCR} ${node.kind}`; this.version = cfg.version;
    this.ports = new Map();           // ifname -> {timer, nbrs: Map(key -> entry)}
    this.counters = {out: 0, in: 0, invalid: 0};
    this.started = false;
  }
  log(ev, d) { this.node.log(ev, d); }
  _after(dt, fn) { const tok = {}; this.net._after(dt, () => { if (!this.retired && !tok.off) fn(); }, true); return tok; }
  _off(tok) { if (tok) tok.off = true; return null; }
  _ports() {
    const n = this.node;
    if (n.kind === "switch") return [...n.bridgePorts(), ...(n.routed || [])].filter(p => n.ifaces[p]?.link);
    return Object.values(n.ifaces).filter(i => !i.parent && !i.serial && i.link).map(i => i.name);
  }
  _up(port) { const i = this.node.ifaces[port]; return !!(i && i.link && i.link.up && !i.adminDown && !this.node.blocked?.has(port)); }
  _enabled(port) { return !this.disabled.has(port); }
  _p(port) { let p = this.ports.get(port); if (!p) { p = {timer: null, nbrs: new Map()}; this.ports.set(port, p); } return p; }
  start() { this.started = true; for (const port of this._ports()) if (this._up(port) && this._enabled(port)) this._arm(port, FIRST_GAP); }
  linkChange(port, up) {
    if (!this.started) return;
    const i = this.node.ifaces[port]; if (!i || i.parent || !i.link) return;
    const p = this._p(port); p.timer = this._off(p.timer); if (!up) this._clearPort(port, "carrier lost");
    if (up && this._enabled(port)) this._arm(port, FIRST_GAP);
  }
  /** New settings into the running process: only the ports they touch lose neighbors or send early. */
  reconfigure(next) {
    const was = this.disabled, retimed = next.timer !== this.timer || next.holdtime !== this.holdtime;
    for (const k of ["timer", "holdtime", "disabled", "hostname", "platform", "version"]) this[k] = next[k];
    if (!this.started) return true;
    for (const port of this._ports()) {
      if (!this._enabled(port)) {
        if (!was.has(port)) { const p = this._p(port); p.timer = this._off(p.timer); this._clearPort(port, "turned off on this port"); }
      } else if ((was.has(port) || retimed) && this._up(port)) this._arm(port, FIRST_GAP);
    }
    return true;
  }
  /** The table of the process this one replaces when the device takes new settings: neighbors on ports that are still up stay. */
  adopt(old) {
    if (!old) return;
    this.counters = old.counters;
    for (const [port, p] of old.ports) if (this._up(port) && this._enabled(port)) for (const [key, e] of p.nbrs) this._keep(port, key, e, e.expires - this.net.time);
  }
  _keep(port, key, entry, left) {
    const p = this._p(port);
    const token = this._after(Math.max(0, left), () => { if (p.nbrs.get(key)?.token === token) { p.nbrs.delete(key); this.log("cdp", `${port}: neighbour ${entry.deviceId} gone (holdtime expired)`); } });
    p.nbrs.set(key, {...entry, token});
  }
  _arm(port, dt) { const p = this._p(port); p.timer = this._off(p.timer); p.timer = this._after(dt, () => { this._send(port); this._arm(port, this.timer); }); }
  /** The address advertised out of `port`: that port's own, else the first of its subinterfaces, else a switch's management address. */
  address(port) {
    const n = this.node, ifaces = n.kind === "switch" ? n.l3?.ifaces || {} : n.ifaces;
    const own = [ifaces[port], ...Object.entries(ifaces).filter(([name]) => name.startsWith(port + ".")).map(([, i]) => i)].find(i => i?.ip && !i.adminDown);
    if (own) return own.ip;
    if (n.kind === "router" || n.routed?.has(port)) return null;
    const all = Object.values(ifaces);
    return all.find(i => i.ip && !i.adminDown)?.ip ?? null;
  }
  capabilities() { const n = this.node; return n.kind === "router" ? ["router"] : n.l3 ? ["router", "switch"] : ["switch"]; }
  _send(port) {
    if (!this._up(port) || !this._enabled(port)) return;
    const n = this.node, i = n.ifaces[port], sw = n.kind === "switch", duplex = i.link ? duplexOf(i.link, i) : "full";
    const info = {deviceId: this.hostname, portId: port, platform: this.platform, caps: this.capabilities(), address: this.address(port), holdtime: this.holdtime,
      version: this.version ?? `${SYS_DESCR} ${n.kind}`, ...(sw && n.dtp?.oper(port) === "access" && n.dtp.cfg(port).voice ? {voiceVlan: n.dtp.cfg(port).voice} : {}), ...(sw && n.vlans && !n.routed?.has(port) ? {nativeVlan: n.vcfg(port).pvid, duplex} : sw ? {duplex} : {})};
    this.counters.out++;
    n.send(port, {type: "cdp", src: i.mac, dst: CDP_MAC, cdp: info});
  }
  receive(port, f) {
    const d = f.cdp, i = this.node.ifaces[port];
    if (!d || !i || i.parent || !this._up(port) || !this._enabled(port)) return;
    if (d.deviceId === this.hostname && d.portId === port && f.src === i.mac) return;   // our own frame looped back
    this.counters.in++;
    const p = this._p(port), key = `${d.deviceId}|${d.portId}`, old = p.nbrs.get(key);
    if (old) old.token.off = true;
    if (d.holdtime === 0) { if (old) { p.nbrs.delete(key); this.log("cdp", `${port}: neighbour ${d.deviceId} gone (holdtime 0)`); } return; }
    const local = this.node.vlans && !this.node.routed?.has(port) ? this.node.vcfg(port).pvid : null;
    if (local != null && d.nativeVlan != null && local !== d.nativeVlan) {
      this.net.logbus?.emit(this.node.name, {facility: "CDP", severity: 4, mnemonic: "NATIVE_VLAN_MISMATCH",
        text: `${port} uses native VLAN ${local}, but ${d.portId} on ${d.deviceId} uses VLAN ${d.nativeVlan}`});
    }
    const token = this._after(d.holdtime, () => { if (p.nbrs.get(key)?.token === token) { p.nbrs.delete(key); this.log("cdp", `${port}: neighbour ${d.deviceId} gone (holdtime expired)`); } });
    p.nbrs.set(key, {deviceId: d.deviceId, portId: d.portId, platform: d.platform, caps: [...(d.caps || [])], address: d.address ?? null, version: d.version, holdtime: d.holdtime,
      nativeVlan: d.nativeVlan ?? null, voiceVlan: d.voiceVlan ?? null, duplex: d.duplex ?? null, expires: this.net.time + d.holdtime, token, since: this.net.time});
    if (!old) this.log("cdp", `${port}: new neighbour ${d.deviceId} (${d.portId})`);
    this.onFrame?.(port, d);
  }
  _clearPort(port, why) {
    const p = this.ports.get(port); if (!p) return;
    for (const [k, e] of p.nbrs) { e.token.off = true; this.log("cdp", `${port}: neighbour ${e.deviceId} gone (${why})`); }
    p.nbrs.clear();
  }
  /** `clear cdp table`. */
  clearTable() { for (const port of [...this.ports.keys()]) this._clearPort(port, "table cleared"); }
  clearCounters() { this.counters = {out: 0, in: 0, invalid: 0}; }
  /** [{iface, deviceId, portId, platform, caps, address, version, holdtime, remaining, nativeVlan, duplex}] sorted by interface. */
  neighbors() {
    return [...this.ports].flatMap(([iface, p]) => [...p.nbrs.values()].map(e => ({iface, deviceId: e.deviceId, portId: e.portId, platform: e.platform, caps: e.caps, address: e.address, version: e.version,
      holdtime: e.holdtime, remaining: Math.max(0, Math.round(e.expires - this.net.time)), nativeVlan: e.nativeVlan, voiceVlan: e.voiceVlan ?? null, duplex: e.duplex})))
      .sort((a, b) => a.iface < b.iface ? -1 : a.iface > b.iface ? 1 : a.deviceId < b.deviceId ? -1 : 1);
  }
  /** Interfaces CDP could use: [{iface, up, enabled}] (an interface with a cable). */
  interfaces() { return this._ports().map(iface => ({iface, up: this._up(iface), enabled: this._enabled(iface)})); }
  describe() { return {timer: this.timer, holdtime: this.holdtime, hostname: this.hostname, interfaces: this.interfaces(), neighbors: this.neighbors(), counters: {...this.counters}}; }
}
