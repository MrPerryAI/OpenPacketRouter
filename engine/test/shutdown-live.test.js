// `shutdown` in the spec (SVIs, port-channels, router/host interfaces, subinterfaces) and applying a changed spec to a running network (live.js).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {loadSpec, validateSpec, applySpec, ping} from "../src/index.js";

const clone = o => JSON.parse(JSON.stringify(o));
const load = name => JSON.parse(fs.readFileSync(new URL(`../../examples/${name}/spec.json`, import.meta.url), "utf8"));
const up = (net, a, b) => { net.flushCaches(); return ping(net, a, b).ok; };
const start = spec => { const net = loadSpec(spec); net._start(); net.run(40); return net; };

test("shutdown validates: unknown names and switch ports are refused", () => {
  const s = load("l3-switch");
  const bad = clone(s); bad.nodes.find(n => n.name === "SW1").shutdown = ["nope"];
  assert.ok(validateSpec(bad).errors.some(e => /not an interface/.test(e.message)));
  const port = clone(s), sw = port.nodes.find(n => n.name === "SW1"); sw.shutdown = [sw.ifaces && Object.keys(sw.ifaces)[0], "p1"];
  assert.ok(validateSpec(port).errors.some(e => /blocked/.test(e.message)));
  const ok = clone(s); ok.nodes.find(n => n.name === "SW1").shutdown = [Object.keys(sw.ifaces)[0]];
  assert.deepEqual(validateSpec(ok).errors, []);
});

test("shutdown on an SVI stops routing through it", () => {
  const s = load("l3-switch"), sw = s.nodes.find(n => n.name === "SW1");
  assert.ok(up(start(s), "A", "10.0.20.12"), "routed before");
  const down = clone(s); down.nodes.find(n => n.name === "SW1").shutdown = ["vlan20"];
  const net = start(down);
  assert.equal(up(net, "A", "10.0.20.12"), false);
  assert.equal(up(net, "SW1", "10.0.20.12"), false);
});

test("shutdown on a router interface takes the cable down for both ends", () => {
  const s = load("nat-lab"), r = s.nodes.find(n => n.name === "R");
  const out = Object.keys(r.ifaces)[1];
  const down = clone(s); down.nodes.find(n => n.name === "R").shutdown = [out];
  const net = start(down);
  const link = net.node("R").ifaces[out].link;
  assert.equal(link.up, false);
  assert.equal(net.node("R").routingTable().some(x => x.iface === out), false);
  assert.equal(up(net, "A", "203.0.113.50"), false);
});

test("a changed spec applies to a running network: state survives, only the changed device restarts", () => {
  const s = load("nat-lab"), net = start(s);
  net.flushCaches();
  assert.ok(ping(net, "B", "203.0.113.50").ok);
  const before = net.node("R").nat.table().length, time = net.time, frames = net.counters.size;
  assert.ok(before > 0);
  const next = clone(s); next.nodes.find(n => n.name === "S").about = "touched"; next.nodes.find(n => n.name === "A").routes = [...(next.nodes.find(n => n.name === "A").routes || []), ["198.51.100.0/24", "10.1.0.1"]];
  const r = applySpec(net, next);
  assert.ok(r.ok);
  assert.deepEqual([...r.swapped].sort(), ["A", "S"]);
  assert.equal(net.node("R").nat.table().length, before, "the router's NAT table is untouched");
  assert.equal(net.time, time, "the clock did not restart");
  assert.ok(net.counters.size >= frames);
  assert.ok(net.node("R").arp.size > 0, "the router kept its ARP cache");
  assert.ok(ping(net, "B", "203.0.113.50").ok, "traffic still works");
});

test("shutdown applied to a running network cuts traffic, and no shutdown brings it back", () => {
  const s = load("l3-switch"), net = start(s);
  assert.ok(up(net, "A", "10.0.20.12"));
  const down = clone(s); down.nodes.find(n => n.name === "SW1").shutdown = ["vlan20"];
  assert.ok(applySpec(net, down).ok);
  net.run(net.time + 5);
  assert.equal(up(net, "A", "10.0.20.12"), false);
  assert.ok(applySpec(net, s).ok);
  net.run(net.time + 5);
  assert.ok(up(net, "A", "10.0.20.12"));
  const r = clone(load("nat-lab")), live = start(r), out = Object.keys(r.nodes.find(n => n.name === "R").ifaces)[1];
  const off = clone(r); off.nodes.find(n => n.name === "R").shutdown = [out];
  assert.ok(applySpec(live, off).ok);
  assert.equal(live.node("R").ifaces[out].link.up, false);
  assert.equal(live.node("B").ifaces[Object.keys(live.node("B").ifaces)[0]].link.up, true);
  assert.ok(applySpec(live, r).ok);
  assert.equal(live.node("R").ifaces[out].link.up, true);
});

test("applySpec refuses a changed shape and a rename is followed", () => {
  const s = load("nat-lab"), net = start(s);
  const fewer = clone(s); fewer.nodes.pop();
  assert.equal(applySpec(net, fewer).ok, false);
  const named = clone(s); named.nodes.find(n => n.name === "A").name = "AA"; named.links = named.links.map(l => l.map(x => typeof x === "string" && x.startsWith("A:") ? "AA" + x.slice(1) : x));
  assert.ok(applySpec(net, named).ok);
  assert.ok(net.node("AA") && net.node("A") === net.node("AA"));
});
