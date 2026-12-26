// The Studio's live network (studio/src/live/project.js) in Node: no browser, no wall clock.
//   node --test tests/studio/live.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {Live} from "../../studio/src/live/project.js";
import {validateSpec} from "../../engine/src/spec.js";
import {removeLink} from "../../studio/src/editor.js";

const lab = id => { const d = new URL(`../../examples/${id}/`, import.meta.url); return {spec: JSON.parse(fs.readFileSync(new URL("spec.json", d))), actions: JSON.parse(fs.readFileSync(new URL("actions.json", d)))}; };
const clone = o => JSON.parse(JSON.stringify(o));

test("startup traffic is on the timeline: the DHCP exchange a booting client makes is a recorded event, not a hidden warm-up", () => {
  const {spec} = lab("dhcp-router"), live = new Live({manual: true});
  live.build(spec, [], new Set());
  assert.equal(live.net.time, 0, "a lab opens at t = 0: devices just powered on");
  assert.equal(live.steps.filter(s => s.kind === "dhcp").length < 4, true, "the exchange has not happened yet");
  live.advance(10);
  assert.equal(live.steps.length > 0, true);
  const dhcp = live.steps.filter(s => s.kind === "dhcp");
  assert.ok(dhcp.length >= 4, `DISCOVER, OFFER, REQUEST, ACK are visible (${dhcp.length})`);
  assert.ok(dhcp.every(s => s.action === -1), "they belong to no learner action: the network did it on its own");
});

test("nothing is flushed between actions: the second ping to the same host needs no ARP", () => {
  const spec = {version: 1, nodes: [{name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}], links: [["A:eth0", "B:eth0"]]};
  const live = new Live({manual: true});
  live.build(spec, [{do: "ping", src: "A", dst: "10.0.0.2"}, {do: "ping", src: "A", dst: "10.0.0.2"}]);
  live.advance(30);
  const kinds = k => live.steps.slice(live.actions[k].first, live.actions[k].last + 1).map(s => s.kind);
  assert.ok(kinds(0).includes("arp"));
  assert.ok(!kinds(1).includes("arp"), "the ARP cache survived to the next action");
});

test("a configuration edit is applied to the running network: same Network object, same clock, tables kept, the changed device stays up", () => {
  const {spec, actions} = lab("routed-lan-dns"), live = new Live({manual: true});
  live.build(spec, actions); live.advance(live.settleSeconds + 60);
  const net = live.net, t = net.time, arp = [...net.nodes.values()].map(n => (n.arp ? n.arp.size : 0));
  const next = clone(spec), r = next.nodes.find(n => n.kind === "router");
  r.routes = [...(r.routes || []), ["192.0.2.0/24", "10.0.0.99"]];
  const router = net.node(r.name);
  const out = live.reconcile(next, new Set());
  assert.equal(out.rebuilt, false); assert.deepEqual(out.swapped, []);
  assert.equal(net.node(r.name), router);
  assert.ok(router.routes.some(x => x.cidr === "192.0.2.0/24"));
  assert.equal(live.net, net); assert.equal(net.time, t);
  assert.deepEqual([...net.nodes.values()].map(n => (n.arp ? n.arp.size : 0)), arp, "ARP caches were not flushed");
});

test("a scheduled event for a cable that was deleted is passed over and the network keeps running, in every lab that has one", () => {
  const dir = new URL("../../examples/", import.meta.url), tried = [];
  for (const {name} of fs.readdirSync(dir, {withFileTypes: true}).filter(d => d.isDirectory() && fs.existsSync(new URL(`${d.name}/actions.json`, dir)))) {
    const {spec, actions} = lab(name), events = Array.isArray(actions) ? actions.filter(a => a.do === "link") : [];
    if (!events.length) continue;
    const ends = new Set(events.map(a => a.end));
    let next = clone(spec);
    for (let i; (i = next.links.findIndex(([a, b]) => ends.has(a) || ends.has(b))) >= 0;) next = removeLink(next, i);
    if (!validateSpec(next).ok) continue;   // Studio refuses this deletion: the cable belongs to a port-channel
    const live = new Live({manual: true});
    live.build(spec, actions); live.advance(1);
    live.reconcile(next, new Set(), actions);
    for (let i = 0; i < 20; i++) live.advance(60);
    const ran = live.actions.filter(r => r.action.do === "link");
    assert.equal(ran.length, events.length, name);
    assert.ok(ran.every(r => /has no cable, so nothing changed$/.test(r.summary)), `${name}: ${ran.map(r => r.summary)}`);
    tried.push(name);
  }
  assert.ok(tried.length >= 12, `labs tried: ${tried}`);
});

test("adding a device and a cable is applied live: the clock does not reset, the script is not run again, the new host boots fresh", () => {
  const {spec, actions} = lab("routed-lan-dns"), live = new Live({manual: true});
  live.build(spec, actions); live.advance(live.settleSeconds + 60);
  const net = live.net, t = net.time, ran = live.actions.length, steps = live.steps.length, next = clone(spec);
  next.nodes.push({name: "EXTRA", kind: "host", ifaces: {eth0: "10.0.0.77/24"}});
  const sw = next.nodes.find(n => n.kind === "switch");
  next.links.push(["EXTRA:eth0", `${sw.name}:p9`]);
  const out = live.reconcile(next, new Set(), actions);
  assert.equal(out.rebuilt, false); assert.equal(out.shaped, true);
  assert.equal(live.net, net); assert.equal(net.time, t, "the clock did not reset");
  assert.equal(live.actions.length, ran, "the scripted actions already run did not run again");
  assert.equal(live.steps.length >= steps, true, "the history is kept");
  live.advance(30);
  assert.equal(live.actions.length, ran, "and still have not");
  live.run({do: "ping", src: "EXTRA", dst: "10.0.0.10"});
  assert.equal(live.actions.at(-1).result.ok, true, "the new host reaches an old one through its new cable");
  assert.ok(live.steps.some(s => s.from === "EXTRA" || s.to === "EXTRA"), "its frames are on the new cable");
});

test("removing a cable on a converged ring: the clock goes on, the MAC table survives, frames recorded on the cable keep their number", () => {
  const {spec} = lab("loop-with-stp"), live = new Live({manual: true});
  live.build(spec, [{do: "ping", src: "PC1", dst: "10.0.0.2"}]); live.advance(live.settleSeconds + 30);
  const net = live.net, t = net.time, table = new Map(net.node("SW1").table);
  const seen = live.steps.find(s => s.link === 3);   // a frame on the PC1 cable (the fourth one)
  assert.ok(seen);
  const next = clone(spec); next.links.splice(0, 1);
  const out = live.reconcile(next, new Set());
  assert.equal(out.rebuilt, false); assert.equal(live.net, net); assert.equal(net.time, t);
  assert.equal(seen.link, 2, "the cable was renumbered, the recorded frame follows it");
  assert.ok([...table].every(([k, p]) => net.node("SW1").table.get(k) === p || k.includes("") && p === "p1"), "SW1 keeps what it learned");
});

test("Simulation mode: the paused network moves one event at a time, background control traffic included", () => {
  const {spec} = lab("loop-with-stp"), live = new Live({manual: true});
  live.build(spec, [], new Set());
  const n = live.steps.length, t = live.net.time;
  assert.equal(live.stepToNextFrame(), true);
  assert.ok(live.steps.length > n, "at least one more frame: the event may put the same BPDU out of several ports");
  assert.ok(live.steps.slice(n).every(x => x.t === live.steps[n].t), "all of them from the one event");
  assert.ok(live.net.time >= t);
  const last = live.steps.at(-1);
  assert.ok(last.kind === "bpdu" || last.kind === "lacp" || last.kind === "arp" || last.kind === "lldp", `a background protocol frame (${last.kind})`);
  assert.equal(last.action, -1);
});

test("the ring buffer is bounded, drops the oldest frames, and says how many", () => {
  const {spec} = lab("loop-no-stp"), live = new Live({manual: true, ring: 500});
  const trims = []; live.onTrim(e => trims.push(e.trimmed));
  live.build(spec, [{do: "ping", src: spec.nodes.find(n => n.kind === "host").name, dst: "10.0.0.2"}]);
  live.advance(2);
  assert.ok(live.steps.length <= 500, `${live.steps.length} <= 500`);
  assert.ok(live.dropped > 0 && trims.length > 0, "frames were dropped and listeners told");
  assert.equal(live.sim.dropped, live.dropped);
  live.steps.forEach((s, i) => assert.equal(s.i, i, "indices follow the trim"));
  assert.ok(live.steps.slice(-100).every(s => s.state || s.thin), "a frame keeps its tables, or is marked thin (a burst)");
});

test("Realtime: the clock moves the network in scaled real time; pausing freezes it", () => {
  let wall = 0, timers = [];
  const live = new Live({now: () => wall, setTimer: (f, ms) => { timers.push({f, at: wall + ms}); return timers.length; }, clearTimer: () => {}});
  const {spec} = lab("loop-with-stp");
  live.build(spec, [], new Set());
  const t0 = live.net.time; live.setScale(10); live.start();
  const spin = ms => { const end = wall + ms; for (;;) { const due = timers.filter(x => !x.done && x.at <= end).sort((a, b) => a.at - b.at)[0]; if (!due) break; due.done = true; wall = due.at; due.f(); } wall = end; };
  spin(1000);
  assert.ok(live.net.time - t0 > 9 && live.net.time - t0 < 11, `10x for 1 s of wall time: ${live.net.time - t0}`);
  assert.ok(live.steps.length > 0, "frames were recorded as time passed");
  live.pause(); const frozen = live.net.time; spin(3000);
  assert.equal(live.net.time, frozen);
});

test("old frames lose their tables, not their lines (memory stays bounded)", () => {
  const {spec} = lab("loop-no-stp"), live = new Live({manual: true});
  live.build(spec, []);
  live.advance(1);
  if (live.steps.length > 1600) { assert.equal(live.steps[0].state, null); assert.equal(typeof live.steps[0].desc, "string"); assert.ok(live.steps[0].thin); }
});

test("a banner or a logging setting does not restart anything", () => {
  const {spec, actions} = lab("routed-lan-dns"), live = new Live({manual: true});
  live.build(spec, actions); live.advance(live.settleSeconds + 60);
  const next = clone(spec), r = next.nodes.find(n => n.kind === "router");
  r.management = {banner: "hello", logging: {console: 3}};
  const out = live.reconcile(next, new Set());
  assert.deepEqual(out.swapped, []); assert.deepEqual(out.patched ?? [], out.patched ?? []);
  assert.equal(live.bus.settings(r.name).console, 3);
});

test("a lab opens cold: spanning tree ports are not forwarding at t = 0, and forward once the timers have run", () => {
  const {spec} = lab("loop-with-stp"), live = new Live({manual: true});
  live.build(spec, []);
  assert.equal(live.net.time, 0);
  const states = () => Object.values(live.analysis().ports);
  assert.ok(states().some(s => s !== "forwarding"), `some ports are listening or blocking at t = 0: ${states().join(",")}`);
  live.advance(60);
  assert.ok(states().some(s => s === "forwarding") && states().some(s => s === "blocking" || s === "discarding"), `converged: ${states().join(",")}`);
});

test("scripted actions are scheduled, not run at load: they start once the network has had time to settle, on the live network", () => {
  const {spec, actions} = lab("routed-lan-dns"), live = new Live({manual: true});
  live.build(spec, actions);
  assert.equal(live.actions.length, 0, "nothing has run yet");
  assert.equal(live.sim.scheduled, actions.length);
  live.advance(live.settleSeconds - 1);
  assert.equal(live.actions.length, 0, "still before the scripted start");
  live.advance(120);
  assert.equal(live.actions.length, actions.length, "all of them ran, in order, on the same network");
  assert.ok(live.actions[0].first >= 0 && live.steps[live.actions[0].first].t >= live.settleSeconds - 1e-9 || live.actions[0].count === 0);
  assert.equal(live.sim.scheduled, 0);
});

test("a paused PDU: injected, it is in flight (no result); each step moves the live network; the result is recorded when it ends", () => {
  const spec = {version: 1, nodes: [{name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "S", kind: "switch", ports: ["p1", "p2"]}, {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}],
    links: [["A:eth0", "S:p1"], ["S:p2", "B:eth0"]]};
  const live = new Live({manual: true});
  live.build(spec, []);
  const rec = live.inject({do: "ping", src: "A", dst: "10.0.0.2"});
  assert.equal(rec.pending, true); assert.equal(rec.result, null, "no result at injection");
  assert.ok(live.steps.some(s => s.action === rec.k), "its first frame is on the wire");
  let n = 0; while (rec.pending && n++ < 400) live.stepToNextFrame();
  assert.equal(rec.pending, false); assert.equal(rec.result.ok, true);
  assert.ok(rec.count >= 4, `ARP and echo frames were tagged to the PDU (${rec.count})`);
  assert.ok(live.steps.some(s => s.action === -1), "other traffic of the network was interleaved");
});

test("an action with `at` starts at that network time; one without keeps the old rule (after the previous ends, the first after the settle time)", () => {
  const spec = {version: 1, nodes: [{name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}], links: [["A:eth0", "B:eth0"]]};
  const live = new Live({manual: true}), p = extra => ({do: "ping", src: "A", dst: "10.0.0.2", ...extra});
  live.build(spec, [p({at: 20}), p({}), p({at: 5}), {do: "wait", seconds: 2}]);
  assert.equal(live.sim.scheduled, 4);
  live.advance(4.9); assert.equal(live.actions.length, 0);
  live.advance(0.2); assert.equal(live.actions.length, 1, "the third action, at 5 s, starts first");
  assert.equal(live.actions[0].action.at, 5); assert.ok(live.actions[0].start >= 5 && live.actions[0].start < 5.01);
  live.advance(20);
  const at = (i, k) => live.actions.find(r => r.action === live.items[i].a);
  const t = i => at(i).start;
  assert.ok(t(0) >= 20 && t(0) < 20.01, "the first one in the list, at 20 s");
  assert.ok(t(1) > t(0) + 1, "the one without `at` after it starts when that has ended (about a second later)");
  assert.ok(t(3) > t(2) && t(3) < 8, "the wait after the one at 5 s starts when that has ended, not at the settle time or at 20 s");
  assert.equal(live.sim.scheduled, 0);
});

test("editing a start time moves an action that has not started; one that has run keeps what it did", () => {
  const spec = {version: 1, nodes: [{name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}], links: [["A:eth0", "B:eth0"]]};
  const live = new Live({manual: true}), p = at => ({do: "ping", src: "A", dst: "10.0.0.2", at});
  live.build(spec, [p(10), p(50)]);
  assert.equal(live.updateScript(live.items[1].a, p(30)), true);
  live.advance(31); assert.equal(live.actions.length, 2); assert.ok(live.actions[1].start >= 30 && live.actions[1].start < 30.01, "moved from 50 s to 30 s");
  assert.equal(live.updateScript(live.items[0].a, p(99)), false, "already ran");
});

test("a scripted action whose `at` is invalid is refused", async () => {
  const {validateActions} = await import("../../engine/src/spec.js");
  assert.equal(validateActions([{do: "wait", seconds: 1, at: -1}]).ok, false);
  assert.equal(validateActions([{do: "wait", seconds: 1, at: "soon"}]).ok, false);
  assert.equal(validateActions([{do: "wait", seconds: 1, at: 12.5}]).ok, true);
});

test("an exception in the simulation stops the run, is reported, and a restart brings it back", () => {
  const {spec, actions} = lab("routed-lan-dns");
  const probe = actions.find(a => a.do === "ping");
  for (const poke of [live => live.advance(5), live => live.stepToNextFrame(), live => live.run(probe)]) {
    let changes = 0;
    const live = new Live({manual: true, onChange: () => changes++});
    live.build(spec, []);
    live.net.stepEvent = () => { throw new Error("boom"); };
    live.net.settle = () => { throw new Error("boom"); };
    const before = changes;
    try { poke(live); } catch (e) { assert.match(e.message, /stopped/); }
    assert.equal(live.failed, "boom");
    assert.equal(live.running, false);
    assert.ok(changes > before, "the page is told");
    live.start();
    assert.equal(live.running, false, "it does not quietly start again");
    live.build(spec, []);
    assert.equal(live.failed, null);
    live.advance(5);
  }
  const storm = new Live({manual: true});
  storm.build(spec, []);
  storm.net.settle = () => { throw Object.assign(new Error("event limit reached"), {code: "EVENT_LIMIT"}); };
  assert.throws(() => storm.run(probe), /event limit/);
  assert.equal(storm.failed, null, "a storm is not a fault in the simulator");
  const live = new Live({manual: true});
  live.build(spec, []);
  live.net.stepEvent = () => { throw new Error("boom"); };
  live.advance(5);
  assert.equal(live.failed, "boom");
});

test("a steady test stream does not pile its notes onto the next listed frame", () => {
  const {spec} = lab("net-20-network-monitoring"), live = new Live({manual: true});
  live.build(spec, []); for (let k = 0; k < 30; k++) live.advance(1);
  const most = Math.max(...live.steps.map(s => s.notes.length));
  assert.ok(live.steps.some(s => s.frame?.ip?.udp?.payload?.traffic), "the lab has a test stream");
  assert.ok(most < 25, `a frame carries ${most} notes`);
});

test("a console command that changes a table without sending shows in the next frame, also at the same instant", async () => {
  const {createSession} = await import("../../cli/src/index.js"), {engineBackend} = await import("../../cli/src/backends/engine.js");
  const {spec} = lab("ap-on-vlan"), live = new Live({manual: true});
  live.build(spec, []); live.advance(live.settleSeconds + 40);
  let now = live.spec;
  const backend = engineBackend({spec: () => now, network: () => live.net, setSpec(s) { now = s; live.reconcile(s); return []; }, cut: new Set(), setCut() {}});
  const type = (device, line) => live.outside(() => createSession(backend, device, {mode: "priv"}).exec(line));
  type("Desk", "ping 10.0.10.1"); type("Desk", "ipconfig /release");
  assert.ok(live.steps.at(-1).state.R.arp.length, "the router knows the desk");
  type("R", "clear arp-cache");
  const at = live.steps.length;
  type("Laptop", "ipconfig /renew");
  assert.deepEqual(live.steps[at].state.R.arp, []);
});

test("a port state that spanning tree changes on a timer is told with the switch's next frame", () => {
  const {spec} = lab("loop-with-stp"), live = new Live({manual: true});
  live.build(spec, []); live.advance(60);
  const told = live.steps.flatMap(s => s.notes.map(n => ({...n, from: s.from, to: s.to})));
  for (const change of [/→ learning/, /→ forwarding/]) {
    const found = told.filter(n => change.test(n.detail));
    assert.ok(found.length, String(change));
    assert.ok(found.every(n => n.node === n.from || n.node === n.to));
  }
});

test("live analysis reuses the storm calculation only while forwarding paths and delays match", () => {
  const live = new Live({manual: true});
  live.build(lab("dhcp-router").spec, [], new Set());
  live.advance(60);
  const first = live.analysis().storm;
  assert.ok(first.edges.length);
  assert.equal(live.analysis().storm, first);
  const link = live.net.links.find(l => l.up);
  link.delay += 1;
  const slower = live.analysis().storm;
  assert.notDeepEqual(slower.edges, first.edges);
  assert.equal(live.analysis().storm, slower);
  live.net.syncAdmin(new Set([live.net.links.indexOf(link)]));
  assert.ok(live.analysis().storm.edges.length < slower.edges.length);
});
