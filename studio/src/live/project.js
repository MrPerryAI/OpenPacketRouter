// One live engine network per Studio project (no DOM, so Node tests can import it).
//
// The old Studio replayed a recording: every change rebuilt a network, flushed caches between actions and re-ran the whole action list.
// This module keeps ONE running Network instead:
//   - it starts when the project loads, COLD: t = 0, every device just powered on, so the learner watches spanning tree (listening, learning),
//     OSPF/RIP adjacencies, LLDP and DHCP come up, in real time or by stepping. (`warm: true` is the old behaviour, kept for tests and callers
//     that want a settled network at once: it fast-forwards the startup and runs the scripted actions straight away);
//   - a Clock (engine/src/clock.js) moves it forward in scaled real time, or it is paused (Simulation mode) and moved by hand, one event
//     at a time (stepToNextFrame) or in jumps (advance);
//   - configuration changes are applied to the running devices (engine/src/live.js applySpec keeps independent settings,
//     protocols and learned tables live during routine edits); a change in the SHAPE of the network is applied live as well, as on real
//     gear (engine/src/liveshape.js): a cable added comes up, a cable removed goes down as a pull does, a device added boots fresh, a device
//     removed is powered off; the clock does not move, the scripted actions already run do not run again, the frames recorded so far keep
//     their cable (their cable numbers follow the renumbering). Only what cannot be done without guessing (a device changed kind, a rename
//     together with cable changes) still rebuilds the network cold;
//   - a lab's scripted actions are SCHEDULED on that live network: the first starts once the network has had its usual time to settle
//     (convergeTime: spanning tree timers, routing adjacencies), the next one after the previous has finished. An action with `at` (seconds of
//     network time) starts at that time instead, whatever the others are doing; the one after it (without `at`) follows when it ends.
//     A ping, udp or tcp action is a paused PDU (engine/src/pdu.js): it is on the network, not run to completion, and its result is recorded when it ends;
//   - every frame put on a cable is recorded into a bounded ring buffer (the same step shape the old recording had), and when older
//     frames are dropped the count says so (`sim.dropped`).
// The deterministic path stays: `advance(seconds)` and a manual clock never read wall time, and sim.js `simulate()` is untouched.

import {loadSpec, validateActions, ACTIONS, applySpec} from "../../../engine/src/spec.js";
import {Clock} from "../../../engine/src/clock.js";
import {LogBus} from "../../../engine/src/logbus.js";
import {liveStormAnalysis} from "../../../engine/src/storm.js";
import {describeResult} from "../../../engine/src/report.js";
import {dhcpWarmup} from "../../../engine/src/dhcp.js";
import {isHalf} from "../../../engine/src/duplex.js";
import {namesPortOf} from "../editor.js";
import {actionId} from "./identity.js";
import {startPdu, canPause} from "../../../engine/src/pdu.js";
import {frameAddresses} from "../capture.js";
import {describeFrame, tcpRecovery, httpAware, cloneFrame, attributor, snapshotDevices, shareTables, routingTable, portStates, countAclHits, convergeTime, markCollided} from "../sim.js";

export const RING = 10000;        // frames kept
const TRIM = 1000;                // dropped in one go when the ring is full
const BURST = 150;                // frames per simulated 10 ms that still keep full details
const KEEP_STATE = 1500;          // only the newest frames keep their device tables and a full copy of the frame
const clone = o => JSON.parse(JSON.stringify(o));

/** One line for an action that has not ended yet. */
const describePending = a => a.do === "aaa" ? `sign-in check on ${a.src}: in progress` : a.do === "wait" ? `wait ${a.seconds} s (in progress)` : `${a.do} ${a.src} → ${a.dst}${a.port ? ":" + a.port : ""}: in flight`;

const PROBES = new Set(["ping", "traceroute", "udp", "tcp"]);   // their own code touches the source device only
export const STOPPED = "The simulation stopped because of an error.";
export class Live {
  /** opts: onChange() after anything the page should redraw; manual: never start the wall-clock driver (tests); ring: frames kept. */
  constructor({onChange = () => {}, manual = false, ring = RING, now = () => Date.now(), setTimer, clearTimer} = {}) {
    this.onChange = onChange; this.manual = manual; this.ring = ring; this.now = now;
    this.timerFns = {...(setTimer ? {setTimer} : {}), ...(clearTimer ? {clearTimer} : {})};
    this.bus = new LogBus();   // lives across rebuilds: consoles stay subscribed
    this.net = null; this.clock = null; this.scale = 1; this.spec = null; this.cut = new Set();
    this.steps = []; this.actions = []; this.dropped = 0; this.seq = 0; this.sim = null; this.listeners = new Set();
    this.queue = []; this.items = []; this.tagging = []; this.script = null;
    this.current = -1; this.rebuilt = 0; this.window = -1; this.inWindow = 0; this.lastPublish = 0; this.dirty = false;
    this.failed = null;   // the message of an exception that stopped the simulation; only a rebuild clears it
  }
  /** The simulator hit an error: stop, keep what was recorded and tell the page, instead of leaving a clock that looks like it runs. */
  fail(error) {
    this.failed = String(error?.message || error);
    if (this.clock) this.clock.running = false;
    console.error(error);
    try { this.publish(); } catch { this.onChange(); }
  }
  /** Run a piece of the simulation; an exception stops it (see `fail`) and `otherwise` is returned. */
  _guard(work, otherwise) {
    if (this.failed) return otherwise;
    try { return work(); }
    catch (error) { this.fail(error); return otherwise; }
  }

  // ---------------------------------------------------------------- building and reconciling
  /** (Re)start the project: a new network from `spec`, powered on now, at t = 0. The scripted `actions` are scheduled on it (see `_start`).
   *  `warm: true` is the old behaviour: let spanning tree, routing protocols and DHCP settle first as a fast forward (those frames are on the
   *  timeline like any other) and run the actions at once, one after the other, each to completion. */
  build(spec, actions = [], cut = new Set(), {warm = false, layout = this.layout} = {}) {
    this.stop();
    this.failed = null;
    this.spec = spec; this.cut = new Set(cut);
    const net = loadSpec(spec, {autoDhcp: !actions.some(a => a && a.do === "dhcp")});
    this.layout = layout;
    net.stormBound = true;   // a ping or a connection in a broadcast storm gives up instead of freezing the page
    net.wireless.setLayout(layout);
    net.syncAdmin(new Set(cut));
    countAclHits(net);
    this.net = net; this.rebuilt++;
    this.queue = []; this.items = []; this.tagging = [];
    this.steps = []; this.tables = null; this.streamSeen = new Map(); this.actions = []; this.dropped = 0; this.current = -1; this.tcpState = new Map(); this.httpConns = new Set(); this.lossAt = 0;
    this.bus.attach(net);
    net.taps = new Set([(node, ifname, f, air, tx) => this._tap(node, ifname, f, air, tx)]);
    const cause = this.cause = attributor(net);
    const origLog = net.log.bind(net);
    net.log = (node, event, detail) => {   // the frame a `dropOnce` loses was just recorded: mark it
      if (event === "drop-once" && this.steps.length) this.steps[this.steps.length - 1].lost = true;
      if (event === "netem-loss") this.lossAt++;
      origLog(node, event, detail);
      cause.noted(node, event, detail);
    };
    this.clock = new Clock(net, {scale: this.scale, budgetMs: 12, resumeLag: true, now: this.now, ...this.timerFns, onTick: () => this._ticked(), onError: e => this.fail(e)});
    net.touched = new Set(); this.tablesTime = null;
    net._start();   // powered on: the devices' first frames (DHCP discovers, spanning-tree BPDUs, ARP) are on the timeline from t = 0
    this.settleSeconds = convergeTime(spec);   // how long this network needs to be at rest (spanning tree timers, adjacencies, first updates)
    if (warm) {
      this.startupSeconds = this.settleSeconds;
      if (this.startupSeconds) net.run(this.startupSeconds);
      dhcpWarmup(net, {max: this.startupSeconds ? 70 : 10});   // interfaces in DHCP mode get their leases by themselves: recorded like everything else
      for (const a of actions) { if (a.at !== undefined && a.at > net.time) net.run(a.at); this.run(a); }
    } else {
      this.startupSeconds = 0;
      this.items = actions.map((a, i) => ({a, i, started: false, dropped: false, gen: 0, freeAt: null}));
      this.queue = this.items.slice();
      for (const item of this.items) if (item.a.at !== undefined) this._arm(item, item.a.at);
      if (this.items.length && this.items[0].a.at === undefined) this._arm(this.items[0], this.settleSeconds);
    }
    this.publish();
    return net;
  }
  /** Make the running network match `spec` / `cut`. Returns {rebuilt, swapped, shaped}. A shape change is applied live (see the header); only a change
   *  applySpec refuses rebuilds the network (the scripted actions then run again). */
  reconcile(spec, cut = this.cut, actions = null) {
    this.cut = new Set(cut);
    if (!this.net) return {rebuilt: true, swapped: []};
    if (this.failed) { this.build(spec, actions || this.script || [], this.cut); return {rebuilt: true, swapped: []}; }
    if (spec === this.spec && !actions) { this.net.syncAdmin(this.cut, true); this.publish(); return {rebuilt: false, swapped: []}; }
    const r = applySpec(this.net, clone(spec), {cut: this.cut});
    this.spec = spec;
    if (!r.ok) { this.build(spec, actions || this.script || [], this.cut); return {rebuilt: true, swapped: [], why: r.reason}; }
    const rewritten = this._follow();
    if (r.shaped) this._reshaped(r, spec); else if (rewritten) this._schedule(spec);
    this.publish();
    return {rebuilt: false, swapped: r.swapped, shaped: !!r.shaped};
  }
  setLayout(layout) {
    this.layout = layout;
    if (this.net?.wireless.radios.size) this.net.wireless.setLayout(layout);
  }
  setScript(actions) { this.script = actions; }
  /** A cable or a device was added or removed on the running network: the recorded frames follow the cables' new numbers (a cable that is gone
   *  becomes -1), a scheduled action that names a device that is gone is dropped, and the time the network needs to settle is figured again. */
  _reshaped(r, spec) {
    if (r.linkMap) for (const st of this.steps) if (st.link !== undefined) st.link = r.linkMap.get(st.link) ?? st.link;
    this._schedule(spec);
    this.settleSeconds = Math.max(this.settleSeconds || 0, convergeTime(spec));
    this.dirty = true;
  }

  /** An action not yet started is the project's present copy of it (a rename writes each one anew). True when any was replaced. */
  _follow() {
    const now = new Map((this.script || []).map(a => [actionId(a), a]));
    let replaced = false;
    for (const item of this.items) {
      const a = now.get(actionId(item.a));
      if (!item.started && a && a !== item.a) { item.a = a; replaced = true; }
    }
    return replaced;
  }

  /** The actions not yet started follow the devices: one that names a device that is gone waits no longer, and comes back when the
   *  device does (Undo) and the project has the action again. */
  _schedule(spec) {
    const names = new Set(spec.nodes.map(n => n.name)), back = [];
    const fits = a => validateActions([a], spec).ok && !namesPortOf(a, name => !names.has(name));
    for (const item of this.items) {
      if (item.started) continue;
      if (!item.dropped && !fits(item.a)) { item.dropped = true; item.gen++; this._chain(item, 0); }
      else if (item.dropped && this.script?.includes(item.a) && fits(item.a)) {
        item.dropped = item.ended = false; back.push(item);
        const next = this.items[item.i + 1];   // it was told to go ahead without this one: it waits again
        if (next && !next.started && next.a.at === undefined) { next.gen++; next.freeAt = null; }
      }
    }
    this.queue = this.items.filter(x => !x.started && !x.dropped);
    for (const item of back) {
      const before = this.items[item.i - 1];
      if (item.a.at !== undefined) this._arm(item, item.a.at);
      else if (!before) this._arm(item, this.settleSeconds);
      else if (before.ended) this._arm(item, this.net.time);
    }
  }

  // ---------------------------------------------------------------- recording
  _tap(node, ifname, f, air, tx) {
    // A steady test stream is the same packet over and over: the list (and a saved capture) keeps one a second on each cable, so that it does
    // not push everything else out. The counters count every one.
    if (f.ip?.udp?.payload?.traffic) {
      const key = `${node.name}/${ifname}`, second = Math.floor(this.net.time);
      if ((this.streamSeen ||= new Map()).get(key) === second) return;
      this.streamSeen.set(key, second);
    }
    const net = this.net, i = node.ifaces[ifname], peer = air ? air.peer : i.peer;
    net.trace.length = 0;   // each decision is already on its frame (sim.js attributor)
    // A burst (a broadcast storm puts thousands of frames on cables in one simulated millisecond) keeps each frame's line but not a copy of every
    // device's tables and of the frame: the window is simulated time, so the choice is deterministic.
    const win = Math.floor(net.time * 100);
    if (win !== this.window) { this.window = win; this.inWindow = 0; }
    const busy = ++this.inWindow > BURST;
    let action = this.current;
    if (action < 0) for (const rec of this.tagging) if (rec.pdu && rec.pdu.matches(f.payload ?? f) && (rec.pending || net.time <= rec.tagUntil)) { action = rec.k; break; }   // a frame of a PDU in flight
    const step = {i: this.steps.length, n: ++this.seq, action, t: net.time, arrive: net.time + (air?.delay ?? i.link.delay), link: i.link?.id,
      from: node.name, fromIf: ifname, to: peer?.node.name ?? `Channel ${f.wifi.channel}`, toIf: peer?.name ?? "", desc: (node.mirrorDest?.has(ifname) ? "Monitor copy · " : "") + describeFrame(f) + tcpRecovery(this.tcpState, f, `${node.name}/${ifname}`),
      kind: httpAware(f, this.httpConns), vlan: f.vlan, addrs: frameAddresses(f), notes: [], state: busy ? null : this._tables(node), frame: busy ? null : cloneFrame(f)};
    step.wire = step.frame ?? cloneFrame(f);   // the bytes of a saved capture (kept when the tables and the inspector's copy are dropped)
    if (busy) step.thin = true;
    this.steps.push(step); this.dirty = true;
    if (!busy) this.cause.sent(step, f);
    if (tx) markCollided(net, step, tx);
    if (action >= 0 && this.actions[action]) {
      const r = this.actions[action];
      if (!r.count) r.first = step.i;
      r.count = (r.count || 0) + 1; r.lastStep = step.i; if (r.pending) r.last = step.i;
    }
    const old = this.steps.length - KEEP_STATE - 1;
    if (old >= 0 && this.steps[old].state) { this.steps[old].state = null; this.steps[old].frame = null; this.steps[old].thin = true; }   // older frames keep their line, not their tables
    if (this.steps.length > this.ring) this._trim(Math.min(TRIM, Math.ceil(this.ring / 2)));
  }
  /** The devices' tables as a frame leaves `sender`. Many frames leave at one instant, and only the devices whose code has run since
   *  the frame before (net.touched) can have changed: the rest keep the copy already made. Everything is read when the time has moved
   *  on (ages count), after anything outside the clock (`tablesTime` is cleared by every tick and publish), while an action runs that
   *  does more than send from its source (a ping or a traceroute does not), after code that belongs to no one device, and on a shared
   *  (half duplex) cable, where one station counts another's collisions. */
  _tables(sender) {
    const net = this.net, touched = net.touched;
    const action = this.current < 0 ? null : this.actions[this.current].action;
    const again = this.tables && this.tablesTime === net.time && (!action || PROBES.has(action.do)) && !touched.has(undefined) && !net.links.some(isHalf)
      ? {prev: this.tables, names: [sender.name, ...touched, ...(action ? [action.src] : [])]} : null;
    this.tablesTime = net.time;
    touched.clear(); touched.add(sender.name); if (net.timerOwner) touched.add(net.timerOwner.name);   // they may change again after this frame
    return this.tables = shareTables(this.tables, snapshotDevices(net, again));
  }
  /** Run something that may change a device without the clock (a console command, a click in a device's window): the next frame reads
   *  every table anew, also when it leaves at this same instant. */
  outside(fn) { try { return fn(); } finally { this.tablesTime = null; } }
  _trim(k) {
    this.steps.splice(0, k); this.dropped += k;
    this.steps.forEach((s, j) => { s.i = j; });
    for (const a of this.actions) { a.first = Math.max(0, a.first - k); a.last = a.last - k; if (a.last < a.first) a.last = a.first - 1; if (a.lastStep !== undefined) a.lastStep -= k; }
    for (const fn of this.listeners) fn({trimmed: k});
  }
  /** Run one scripted or injected action on the live network and record it. Returns the engine's result (and the action's record is `this.actions.at(-1)`). */
  run(a) {
    const net = this.net, k = this.actions.length, v = validateActions([a], this.spec);
    if (!v.ok) throw new Error(v.errors[0].message);
    net.trace.length = 0; this.current = k;
    const first = this.steps.length, before = net.snapshot(), loss0 = this.lossAt;
    const rec = {k, action: a, ...(this.starting ? {scripted: true} : {}), start: net.time, result: null, summary: "", end: 0, first, last: first - 1, count: 0, frames: {}, lost: 0};
    this.actions.push(rec);
    try {
      rec.result = ACTIONS[a.do].run(net, a);
      net.settle(a.settle ?? 1);
    } catch (e) {
      if (e.code === "EVENT_LIMIT") throw e;   // a storm that never settles: the caller says so and the network keeps running
      this.actions.pop(); this.fail(e); throw new Error(STOPPED);
    } finally { this.current = -1; }
    rec.summary = describeResult(a, rec.result); rec.end = net.time; rec.last = this.steps.length - 1;
    rec.frames = net.diff(before); net.trace.length = 0; rec.lost = this.lossAt - loss0;
    this.publish();
    return rec.result;
  }


  // ---------------------------------------------------------------- paused PDUs and the scripted actions
  /** Put a PDU (ping, udp or tcp to an address) on the live network WITHOUT running it to completion: its first frame is on the wire, the
   *  network stays where it is, and the PDU moves as the network is stepped (stepToNextFrame) or runs. The action's record has
   *  `pending: true` and no `result` until the exchange ends; then `result`, `summary` and `end` are filled in. `onEnd` runs at that moment. */
  inject(a, onEnd = null) {
    const net = this.net, k = this.actions.length, v = validateActions([a], this.spec);
    if (!v.ok) throw new Error(v.errors[0].message);
    const rec = {k, action: a, ...(this.starting ? {scripted: true} : {}), start: net.time, result: null, summary: describePending(a), pending: true, end: 0, first: this.steps.length, last: this.steps.length - 1, count: 0, frames: {}, lost: 0, pdu: null, tagUntil: 0};
    const before = net.snapshot();
    this.actions.push(rec); this.tagging.push(rec); this.current = k;
    try {
      rec.pdu = startPdu(net, a, result => {
        rec.result = result; rec.summary = describeResult(a, result); rec.end = net.time; rec.pending = false; rec.tagUntil = net.time + (a.settle ?? 1);
        rec.last = Math.max(rec.first - 1, rec.lastStep ?? -1); rec.frames = net.diff(before);
        this.tagging = this.tagging.filter(r => r.pending || r.tagUntil > net.time);
        this.publish();
        if (onEnd) onEnd(rec);
      });
    } catch (e) { this.actions.pop(); this.tagging.pop(); this.fail(e); throw new Error(STOPPED); }
    finally { this.current = -1; }
    if (rec.pdu.error) { this.actions.pop(); this.tagging.pop(); throw new Error(rec.pdu.error); }
    this.publish();
    return rec;
  }
  /** Take a pending PDU back (the console aborted its ping or traceroute): it is removed from the action list, its answer is never reported, and the frames it already put on the wire
   *  (and any it still causes) belong to no action. The actions after it move up one place. False when it is not pending any more. */
  cancel(rec) {
    const k = this.actions.indexOf(rec); if (k < 0 || !rec.pending) return false;
    rec.pdu?.cancel();
    this.actions.splice(k, 1); this.tagging = this.tagging.filter(r => r !== rec);
    for (const s of this.steps) { if (s.action === k) s.action = -1; else if (s.action > k) s.action--; }
    this.actions.forEach((r, i) => { r.k = i; });
    this.publish(); return true;
  }
  /** Start scripted action `item` at simulated time `at` (a daemon event: it never keeps `run()` alive by itself). A new call for the same item replaces the old one. */
  _arm(item, at) {
    const net = this.net, g = ++item.gen;
    net._after(Math.max(0, at - net.time), () => { if (this.net === net && item.gen === g && !item.started && !item.dropped) this._start(item); }, true);
  }
  /** `item` ended (or was dropped) and `delay` s later the action after it may start, unless that one has a start time of its own. */
  _chain(item, delay) {
    item.ended = true;
    const next = this.items[item.i + 1];
    if (!next || next.started || next.dropped) return;
    next.freeAt = this.net.time + delay;
    if (next.a.at === undefined) this._arm(next, next.freeAt);
  }
  /** Start a scripted action on the live network. A PDU is injected (the next one starts a settle time after it ends), a `wait` is a timer,
   *  anything else runs to completion where it stands (a cable event, a read of a table, a reload ...). */
  _start(item) {
    const net = this.net, a = item.a;
    item.started = true; this.queue = this.queue.filter(x => x !== item);
    const after = delay => this._chain(item, delay);
    this.starting = true;   // its record is marked `scripted`, to tell it from what is typed or clicked
    try {
      if (canPause(a)) this.inject(a, () => after(a.settle ?? 1));
      else if (a.do === "wait") {
        const k = this.actions.length, rec = {k, action: a, scripted: true, start: net.time, result: null, summary: describePending(a), pending: true, end: 0, first: this.steps.length, last: this.steps.length - 1, count: 0, frames: {}, lost: 0};
        this.actions.push(rec);
        net._after(a.seconds, () => {
          if (this.net !== net) return;
          rec.result = {waited: a.seconds, time: net.time}; rec.summary = describeResult(a, rec.result); rec.end = net.time; rec.pending = false; rec.last = this.steps.length - 1;
          this.publish(); after(0);
        }, true);
      } else { this.run(a); after(0); }
    } catch (e) { this.scriptError = String(e.message || e); after(0); }
    finally { this.starting = false; }
    this.publish();
  }
  /** The learner edited a scripted action (its start time, say): a copy that has not started yet follows the edit; one that has run keeps what it did
   *  (the edit is in the project's actions and applies the next time the lab opens). Returns true when the running network took the edit. */
  updateScript(was, action) {
    const item = this.items.find(x => actionId(x.a) === actionId(was));
    if (!item || item.started || item.dropped || !this.net) return false;
    item.a = action;
    if (action.at !== undefined) this._arm(item, action.at);
    else if (item.i === 0) this._arm(item, this.settleSeconds);
    else if (item.freeAt !== null) this._arm(item, item.freeAt);
    else item.gen++;   // it waits for the action before it to end
    this.publish();
    return true;
  }

  /** Estimate when a physical path held up by starting ports could carry a test. */
  testReadyAt(src, dst) {
    if (!dst) return null;
    const now = this.net.time, ports = portStates(this.net), edges = new Map();
    for (const link of this.net.links) {
      const ends = [link.a, link.b], refs = ends.map(e => `${e.node.name}:${e.name}`);
      if (link.reason || link.held || ends.some(e => e.adminDown)) continue;
      let delay = 0;
      if (link.up === false) {
        const upAt = Math.min(...this.queue.filter(({a}) => a.do === "link" && a.up && a.at >= now && refs.includes(a.end)).map(({a}) => a.at));
        if (!Number.isFinite(upAt)) continue;
        delay = upAt - now + Math.max(...ends.map(e => 2 * (e.node.stp?.curFwd ?? 0)));
      } else {
        const stages = refs.map(ref => ports[ref]);
        if (stages.some(s => s === "blocked" || s === "blocking" || s === "disabled")) continue;
        delay = Math.max(...ends.map((e, i) => (stages[i] === "listening" ? 2 : stages[i] === "learning" ? 1 : 0) * (e.node.stp?.curFwd ?? 0)));
      }
      for (const [a, b] of [[link.a, link.b], [link.b, link.a]]) {
        if (!edges.has(a.node.name)) edges.set(a.node.name, []);
        edges.get(a.node.name).push({name: b.node.name, delay});
      }
    }
    const reachable = limit => {
      const seen = new Set([src]);
      for (const name of seen) {
        if (name === dst) return true;
        for (const edge of edges.get(name) || []) if (edge.delay <= limit) seen.add(edge.name);
      }
      return false;
    };
    const delays = [...new Set([0, ...[...edges.values()].flatMap(es => es.map(e => e.delay))])].sort((a, b) => a - b);
    const delay = delays.find(reachable);
    return delay > 0 ? now + delay : null;
  }

  // ---------------------------------------------------------------- time
  setScale(scale) { this.scale = scale; this.clock?.setScale(scale); this.publish(); }
  start() { if (this.manual || !this.clock || this.failed) return; this.clock.start(); this.publish(); }
  pause() { if (!this.clock) return; this.clock.pause(); this.publish(); }
  stop() { this.clock?.pause(); }
  get running() { return !!this.clock?.running; }
  /** Move `seconds` of simulated time at once (fast forward; also what tests and the validated path use). */
  advance(seconds, maxEvents = 60000) { return this._guard(() => this._advance(seconds, maxEvents), this.net.time); }
  _advance(seconds, maxEvents) {
    const net = this.net, target = net.time + seconds; net._start();
    let n = 0;
    while (n < maxEvents) { const t = net.nextEventTime(); if (t === null || t > target) break; net.stepEvent(); n++; }
    this.capped = n >= maxEvents;   // a storm: stop after a bounded amount of work instead of hanging the page; time stands where the work stopped
    if (!this.capped && net.time < target) net.time = target;
    this.publish(); return net.time;
  }
  /** Simulation mode's forward at the live edge: process events until one more frame is on a cable. Returns true when there is a new frame. */
  stepToNextFrame(options = {}) { return this._guard(() => this._stepToNextFrame(options), false); }
  _stepToNextFrame({maxSeconds = 60, maxEvents = 50000, action = null, accepts = () => true} = {}) {
    const net = this.net, limit = net.time + maxSeconds;
    let captured = false;
    for (let n = 0; n < maxEvents && !captured && (action === null || action.pending); n++) {
      const t = net.nextEventTime(); if (t === null || t > limit) break;
      const before = this.seq;
      net.stepEvent();
      const added = this.seq - before;
      captured = added > 0 && (action === null ||
        this.steps.slice(-added).some(st => st.action === action.k && accepts(st)));
    }
    this.publish();
    return captured;
  }
  _ticked() {
    this.tablesTime = null;
    if (this.net.trace.length > 600) this.net.trace.splice(0, this.net.trace.length - 300);   // notes nobody attached to a frame
    const t = this.now();
    // Finishing a small batch is not a reason to redraw the entire timeline.
    // While catching up, publish on the normal idle refresh or when caught up.
    if ((this.dirty && !this.clock.lagging) || t - this.lastPublish > 400) this.publish();
  }

  // ---------------------------------------------------------------- what the page reads
  storm = liveStormAnalysis();
  analysis() {
    const net = this.net;
    return {ports: portStates(net), links: net.linkStatus(), storm: this.storm(net), converged: this.startupSeconds || 0, devices: snapshotDevices(net), t: net.time};
  }
  /** A new `sim` object every publish (components memoise on it); the arrays inside are the live ones. */
  publish() {
    if (!this.net) return;
    this.dirty = false; this.lastPublish = this.now(); this.tablesTime = null;   // something outside the clock may follow
    const routes = {}; for (const n of this.net.nodes.values()) routes[n.name] = routingTable(n);
    this.sim = {actions: this.actions, steps: this.steps, truncated: false, dropped: this.dropped, routes, final: {}, t: this.net.time, live: true, scheduled: this.queue.length, waiting: this.queue.map(x => ({i: x.i, action: x.a, at: x.a.at ?? null})), scriptStart: this.settleSeconds || 0,
      background: {action: {do: "background"}, summary: "The network running on its own (timers, protocols, DHCP, spanning tree)", first: 0, last: -1}};
    this.onChange();
  }
  onTrim(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
}
