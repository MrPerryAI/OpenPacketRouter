// One live engine network per Studio project (no DOM, so Node tests can import it).
//
// The old Studio replayed a recording: every change rebuilt a network, flushed caches between actions and re-ran the whole action list.
// This module keeps ONE running Network instead:
//   - it starts when the project loads (DHCP, spanning tree, routing protocols and ARP all happen on the recorded timeline);
//   - a Clock (engine/src/clock.js) moves it forward in scaled real time, or it is paused (Simulation mode) and moved by hand, one event
//     at a time (stepToNextFrame) or in jumps (advance);
//   - configuration changes are applied to the running devices (engine/src/live.js applySpec: the changed device restarts its protocols,
//     everything else keeps running, MAC and ARP tables are not flushed); only a change in the SHAPE of the network (a device or cable
//     added, removed or moved) rebuilds it, and the scripted actions then run again on the new network;
//   - every frame put on a cable is recorded into a bounded ring buffer (the same step shape the old recording had), and when older
//     frames are dropped the count says so (`sim.dropped`).
// The deterministic path stays: `advance(seconds)` and a manual clock never read wall time, and sim.js `simulate()` is untouched.

import {loadSpec, validateActions, ACTIONS, applySpec} from "../../../engine/src/spec.js";
import {Clock} from "../../../engine/src/clock.js";
import {LogBus} from "../../../engine/src/logbus.js";
import {stormAnalysis} from "../../../engine/src/storm.js";
import {describeResult} from "../../../engine/src/report.js";
import {dhcpWarmup} from "../../../engine/src/dhcp.js";
import {describeFrame, tcpRecovery, httpAware, cloneFrame, snapshotDevices, routingTable, portStates, countAclHits, convergeTime} from "../sim.js";

export const RING = 10000;        // frames kept
const TRIM = 1000;                // dropped in one go when the ring is full
const BURST = 150;                // frames per simulated 10 ms that still keep full details
const KEEP_STATE = 1500;          // only the newest frames keep their device tables and a full copy of the frame
const clone = o => JSON.parse(JSON.stringify(o));

export class Live {
  /** opts: onChange() after anything the page should redraw; manual: never start the wall-clock driver (tests); ring: frames kept. */
  constructor({onChange = () => {}, manual = false, ring = RING, now = () => Date.now(), setTimer, clearTimer} = {}) {
    this.onChange = onChange; this.manual = manual; this.ring = ring; this.now = now;
    this.timerFns = {...(setTimer ? {setTimer} : {}), ...(clearTimer ? {clearTimer} : {})};
    this.bus = new LogBus();   // lives across rebuilds: consoles stay subscribed
    this.net = null; this.clock = null; this.scale = 1; this.spec = null; this.cut = new Set();
    this.steps = []; this.actions = []; this.dropped = 0; this.seq = 0; this.sim = null; this.listeners = new Set();
    this.current = -1; this.rebuilt = 0; this.window = -1; this.inWindow = 0; this.lastPublish = 0; this.dirty = false;
  }

  // ---------------------------------------------------------------- building and reconciling
  /** (Re)start the project: a new network from `spec`, powered on now. `warm` (a lab opening) lets spanning tree, routing protocols and DHCP settle
   *  first, as a fast forward: those frames are on the timeline like any other, not hidden. Then the scripted `actions` run on it. */
  build(spec, actions = [], cut = new Set(), {warm = true} = {}) {
    this.stop();
    this.spec = spec; this.cut = new Set(cut);
    const net = loadSpec(spec, {autoDhcp: !actions.some(a => a && a.do === "dhcp")});
    net.syncAdmin(new Set(cut));
    countAclHits(net);
    this.net = net; this.rebuilt++;
    this.steps = []; this.actions = []; this.dropped = 0; this.current = -1; this.tcpState = new Map(); this.httpConns = new Set(); this.lossAt = 0;
    this.bus.attach(net);
    net.taps = new Set([(node, ifname, f) => this._tap(node, ifname, f)]);
    const origLog = net.log.bind(net);
    net.log = (node, event, detail) => {   // the frame a `dropOnce` loses was just recorded: mark it
      if (event === "drop-once" && this.steps.length) this.steps[this.steps.length - 1].lost = true;
      if (event === "netem-loss") this.lossAt++;
      origLog(node, event, detail);
    };
    this.clock = new Clock(net, {scale: this.scale, now: this.now, ...this.timerFns, onTick: () => this._ticked()});
    net._start();   // powered on: the devices' first frames (DHCP discovers, spanning-tree BPDUs, ARP) are on the timeline from t = 0
    this.startupSeconds = warm ? convergeTime(spec) : 0;
    if (this.startupSeconds) net.run(this.startupSeconds);
    dhcpWarmup(net, {max: this.startupSeconds ? 70 : 10});   // interfaces in DHCP mode get their leases by themselves: recorded like everything else
    for (const a of actions) this.run(a);
    this.publish();
    return net;
  }
  /** Make the running network match `spec` / `cut`. Returns {rebuilt, swapped}. A shape change rebuilds (the scripted actions run again). */
  reconcile(spec, cut = this.cut, actions = null) {
    this.cut = new Set(cut);
    if (!this.net) return {rebuilt: true, swapped: []};
    if (spec === this.spec && !actions) { this.net.syncAdmin(this.cut, true); this.publish(); return {rebuilt: false, swapped: []}; }
    const r = applySpec(this.net, clone(spec), {cut: this.cut});
    this.spec = spec;
    if (!r.ok) { this.build(spec, actions || this.script || [], this.cut); return {rebuilt: true, swapped: [], why: r.reason}; }
    this.publish();
    return {rebuilt: false, swapped: r.swapped};
  }
  setScript(actions) { this.script = actions; }

  // ---------------------------------------------------------------- recording
  _tap(node, ifname, f) {
    const net = this.net, i = node.ifaces[ifname], peer = i.peer;
    const notes = net.trace.splice(0, net.trace.length);
    // A burst (a broadcast storm puts thousands of frames on cables in one simulated millisecond) keeps each frame's line but not a copy of every
    // device's tables and of the frame: the window is simulated time, so the choice is deterministic.
    const win = Math.floor(net.time * 100);
    if (win !== this.window) { this.window = win; this.inWindow = 0; }
    const busy = ++this.inWindow > BURST;
    const step = {i: this.steps.length, n: ++this.seq, action: this.current, t: net.time, arrive: net.time + i.link.delay, link: i.link.id,
      from: node.name, fromIf: ifname, to: peer.node.name, toIf: peer.name, desc: describeFrame(f) + tcpRecovery(this.tcpState, f, `${node.name}/${ifname}`),
      kind: httpAware(f, this.httpConns), vlan: f.vlan, notes: busy ? [] : notes, state: busy ? null : snapshotDevices(net), frame: busy ? null : cloneFrame(f)};
    if (busy) step.thin = true;
    this.steps.push(step); this.dirty = true;
    const old = this.steps.length - KEEP_STATE - 1;
    if (old >= 0 && this.steps[old].state) { this.steps[old].state = null; this.steps[old].frame = null; this.steps[old].thin = true; }   // older frames keep their line, not their tables
    if (this.steps.length > this.ring) this._trim(Math.min(TRIM, Math.ceil(this.ring / 2)));
  }
  _trim(k) {
    this.steps.splice(0, k); this.dropped += k;
    this.steps.forEach((s, j) => { s.i = j; });
    for (const a of this.actions) { a.first = Math.max(0, a.first - k); a.last = a.last - k; if (a.last < a.first) a.last = a.first - 1; }
    for (const fn of this.listeners) fn({trimmed: k});
  }
  /** Run one scripted or injected action on the live network and record it. Returns the engine's result (and the action's record is `this.actions.at(-1)`). */
  run(a) {
    const net = this.net, k = this.actions.length, v = validateActions([a], this.spec);
    if (!v.ok) throw new Error(v.errors[0].message);
    net.trace.length = 0; this.current = k;
    const first = this.steps.length, before = net.snapshot(), loss0 = this.lossAt;
    const rec = {action: a, result: null, summary: "", end: 0, first, last: first - 1, frames: {}, tail: [], lost: 0};
    this.actions.push(rec);
    try {
      rec.result = ACTIONS[a.do].run(net, a);
      net.settle(a.settle ?? 1);
    } finally { this.current = -1; }
    rec.summary = describeResult(a, rec.result); rec.end = net.time; rec.last = this.steps.length - 1;
    rec.frames = net.diff(before); rec.tail = net.trace.splice(0, net.trace.length); rec.lost = this.lossAt - loss0;
    this.publish();
    return rec.result;
  }

  // ---------------------------------------------------------------- time
  setScale(scale) { this.scale = scale; this.clock?.setScale(scale); this.publish(); }
  start() { if (this.manual || !this.clock) return; this.clock.start(); this.publish(); }
  pause() { if (!this.clock) return; this.clock.pause(); this.publish(); }
  stop() { this.clock?.pause(); }
  get running() { return !!this.clock?.running; }
  /** Move `seconds` of simulated time at once (fast forward; also what tests and the validated path use). */
  advance(seconds, maxEvents = 60000) {
    const net = this.net, target = net.time + seconds; net._start();
    let n = 0;
    while (n < maxEvents) { const t = net.nextEventTime(); if (t === null || t > target) break; net.stepEvent(); n++; }
    this.capped = n >= maxEvents;   // a storm: stop after a bounded amount of work instead of hanging the page; time stands where the work stopped
    if (!this.capped && net.time < target) net.time = target;
    this.publish(); return net.time;
  }
  /** Simulation mode's forward at the live edge: process events until one more frame is on a cable. Returns true when there is a new frame. */
  stepToNextFrame({maxSeconds = 60, maxEvents = 50000} = {}) {
    const net = this.net, before = this.seq, limit = net.time + maxSeconds;
    for (let n = 0; this.seq === before && n < maxEvents; n++) {
      const t = net.nextEventTime(); if (t === null || t > limit) break;
      net.stepEvent();
    }
    this.publish();
    return this.seq !== before;
  }
  _ticked() {
    if (this.net.trace.length > 600) this.net.trace.splice(0, this.net.trace.length - 300);   // notes nobody attached to a frame
    const t = this.now();
    if (this.dirty || t - this.lastPublish > 400) this.publish();
  }

  // ---------------------------------------------------------------- what the page reads
  analysis() {
    const net = this.net;
    return {ports: portStates(net), links: net.linkStatus(), storm: stormAnalysis(net), converged: this.startupSeconds || 0, devices: snapshotDevices(net), t: net.time};
  }
  /** A new `sim` object every publish (components memoise on it); the arrays inside are the live ones. */
  publish() {
    if (!this.net) return;
    this.dirty = false; this.lastPublish = this.now();
    const routes = {}; for (const n of this.net.nodes.values()) routes[n.name] = routingTable(n);
    this.sim = {actions: this.actions, steps: this.steps, truncated: false, dropped: this.dropped, routes, final: {}, t: this.net.time, live: true,
      background: {action: {do: "background"}, summary: "The network running on its own (timers, protocols, DHCP, spanning tree)", tail: [], first: 0, last: -1}};
    this.onChange();
  }
  onTrim(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
}
