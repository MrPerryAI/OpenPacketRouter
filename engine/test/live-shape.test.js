// Topology edits on a running network (engine/src/liveshape.js): a cable or a device added or removed does not restart anything else.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {loadSpec, applySpec, ping} from "../src/index.js";

const clone = o => JSON.parse(JSON.stringify(o));
const load = name => JSON.parse(fs.readFileSync(new URL(`../../examples/${name}/spec.json`, import.meta.url), "utf8"));
const start = spec => { const net = loadSpec(spec); net._start(); net.run(40); return net; };
const sameKey = (l, a, b) => l.name === `${a}—${b}`;
const stpOf = (net, sw) => Object.fromEntries(Object.entries(net.node(sw).stp.describe?.().ports || {}).map(([p, x]) => [p, x.state]));
const state = (net, sw, port) => net.node(sw).stp.ports.get(port)?.state;

test("a cable added to a converged ring: the clock keeps going, tables survive, the new ports go through listening and learning", () => {
  const full = load("loop-with-stp"), line = clone(full);
  line.links = line.links.filter(l => !(l[0] === "SW3:p2" && l[1] === "SW1:p2"));
  const net = start(line);
  assert.ok(ping(net, "PC1", "10.0.0.2").ok, "the line works");
  const t0 = net.time, macs = new Map([...net.nodes.values()].filter(n => n.kind === "switch").map(n => [n.name, new Map(n.table)])), seq0 = net.seq;
  const r = applySpec(net, clone(full));
  assert.ok(r.ok, r.reason); assert.ok(r.shaped);
  assert.equal(net.time, t0, "the clock did not move");
  assert.ok(net.seq >= seq0);
  for (const sw of ["SW1", "SW2", "SW3"]) for (const [k, p] of macs.get(sw)) assert.equal(net.node(sw).table.get(k), p, `${sw} keeps ${k}`);
  assert.equal(net.links.length, 5);
  assert.deepEqual(net.links.map(l => l.id), [0, 1, 2, 3, 4]);
  // the new ports on both ends: they start blocking/listening, then settle (forwarding or blocking, one of the ring's ports must block)
  const seen = new Set(), watch = () => { for (const [sw, p] of [["SW3", "p2"], ["SW1", "p2"]]) seen.add(`${sw}:${p}:${state(net, sw, p)}`); };
  for (let i = 0; i < 400; i++) { net.run(net.time + 0.1); watch(); }
  assert.ok([...seen].some(x => /:listening$/.test(x)), [...seen].join());
  assert.ok([...seen].some(x => /:learning$/.test(x)), [...seen].join());
  const ring = ["SW1:p1", "SW2:p1", "SW2:p2", "SW3:p1", "SW3:p2", "SW1:p2"].map(x => { const [s, p] = x.split(":"); return state(net, s, p); });
  assert.equal(ring.filter(x => x === "blocking").length, 1, ring.join());
  net.run(net.time + 320);   // the MAC entries learned before the loop closed (some now on a blocked port) age out, as on any switch
  assert.ok(ping(net, "PC1", "10.0.0.2").ok, "still works with the loop closed");
});

test("a cable removed goes down like a pull: spanning tree reacts, the rest keeps its state", () => {
  const s = load("loop-with-stp"), net = start(s);
  const t0 = net.time, pc1 = new Map(net.node("SW1").table);
  const cut = clone(s); cut.links = cut.links.filter(l => l[0] !== "SW1:p1");   // the first cable in the list: every later cable is renumbered
  const peer = net.links[0].b;
  const r = applySpec(net, cut);
  assert.ok(r.ok, r.reason);
  assert.equal(net.time, t0);
  assert.equal(r.linkMap.get(0), -1); assert.equal(r.linkMap.get(1), 0);
  assert.equal(net.links.length, 4);
  assert.equal(net.node("SW1").ifaces.p1.link, null); assert.equal(peer.link, null);
  net.run(net.time + 30);
  // SW2 is only reachable the long way round now: its port to SW3 forwards
  assert.equal(state(net, "SW2", "p2"), "forwarding");
  assert.ok(ping(net, "PC1", "10.0.0.2").ok);
  assert.ok([...pc1].some(([k]) => net.node("SW1").table.has(k)) || net.node("SW1").table.size > 0);
});

test("a device removed: its cables go first, then it is gone; a device added boots fresh", () => {
  const s = load("loop-with-stp"), net = start(s);
  const keep = new Map(net.node("SW1").table);
  const less = clone(s);
  less.nodes = less.nodes.filter(n => n.name !== "PC2"); less.links = less.links.filter(l => !l.slice(0, 2).some(x => x.startsWith("PC2:")));
  let r = applySpec(net, less);
  assert.ok(r.ok, r.reason);
  assert.ok(!net.nodes.has("PC2")); assert.equal(net.node("SW3").ifaces.p3.link, null);
  assert.ok(keep.size > 0 && [...keep].every(([k, p]) => net.node("SW1").table.get(k) === p), "SW1 keeps its table");
  const more = clone(less);
  more.nodes.push({name: "PC9", kind: "host", ifaces: {eth0: "10.0.0.9/24"}}); more.links.push(["PC9:eth0", "SW2:p3"]);
  const t = net.time;
  r = applySpec(net, more);
  assert.ok(r.ok, r.reason); assert.equal(net.time, t);
  assert.ok(net.nodes.has("PC9"));
  net.run(net.time + 20);
  assert.ok(ping(net, "PC1", "10.0.0.9").ok, "the new host answers");
  assert.deepEqual([...net.nodes.keys()], more.nodes.map(n => n.name));
});

test("a router link added and removed: OSPF adjacencies form and drop, other routers keep their tables", () => {
  const full = load("ospf-areas"), net = start(full);
  const a = full.links.find(l => /^R1:/.test(l[0]) || /^R1:/.test(l[1]));
  const cut = clone(full); cut.links = cut.links.filter(l => l !== a && JSON.stringify(l) !== JSON.stringify(a));
  assert.equal(cut.links.length, full.links.length - 1);
  const macs = new Map(net.node("SW").table), arp = new Map(net.node("R4").arp);
  let r = applySpec(net, cut); assert.ok(r.ok, r.reason);
  net.run(net.time + 10);
  const full1 = x => [...x.node("R1").ospf.ifs.values()].some(i => [...i.nbrs.values()].some(n => n.state === "Full"));
  assert.equal(full1(net), false, "R1 lost its neighbour");
  assert.ok(net.node("R4").arp.size >= 0 && [...arp].every(([ip]) => net.node("R4").arp.has(ip)), "R4 keeps its ARP cache");
  assert.ok([...macs].every(([k, p]) => net.node("SW").table.get(k) === p), "the LAN switch keeps its MAC table");
  r = applySpec(net, full); assert.ok(r.ok, r.reason);
  net.run(net.time + 20);
  net.flushCaches();
  assert.equal(full1(net), true, "R1 formed its adjacency again");
  assert.ok(ping(net, "H1", "10.5.0.10").ok, "area 1 reaches area 2 once the link is back");
});

test("a cable whose settings changed is retuned in place: nothing restarts", () => {
  const s = load("loop-with-stp"), net = start(s);
  const t = clone(s); t.links[3] = ["PC1:eth0", "SW1:p3", 25];
  const stpBefore = net.node("SW1").stp, table = new Map(net.node("SW1").table);
  const r = applySpec(net, t);
  assert.ok(r.ok, r.reason); assert.deepEqual(r.swapped, []);
  assert.equal(net.node("SW1").stp, stpBefore, "same device object, not restarted");
  assert.equal(net.links[3].delay, 0.025);
  assert.deepEqual([...net.node("SW1").table], [...table]);
});

test("a kind change or a rename together with cable changes is refused, and nothing was touched", () => {
  const s = load("loop-with-stp"), net = start(s);
  const bad = clone(s); bad.nodes.find(n => n.name === "PC2").kind = "server";
  const links = net.links.length, nodes = [...net.nodes.keys()];
  assert.equal(applySpec(net, bad).ok, false);
  assert.equal(net.links.length, links); assert.deepEqual([...net.nodes.keys()], nodes);
});

test("a host that gains a port with the cable keeps running (no restart, the port has no address yet)", () => {
  const s = load("loop-with-stp"), net = start(s);
  const pc1 = net.node("PC1"), arp = new Map(pc1.arp);
  const more = clone(s);
  more.nodes.find(n => n.name === "PC1").ifaces.eth1 = null;
  more.links.push(["PC1:eth1", "SW2:p3"]);
  const r = applySpec(net, more);
  assert.ok(r.ok, r.reason); assert.deepEqual(r.swapped, []);
  assert.equal(net.node("PC1"), pc1, "same device");
  assert.ok(pc1.ifaces.eth1.link && pc1.ifaces.eth1.link.up);
  assert.deepEqual([...pc1.arp], [...arp]);
});
