// A running switch with a port-channel: configuration changes, a restart and new cables; suspended members.
import test from "node:test";
import assert from "node:assert/strict";
import {loadSpec, validateSpec, applySpec} from "../src/spec.js";
import {ping} from "../src/index.js";

const spec = (extra = {}) => ({version: 1, nodes: ["A", "B"].map(name => ({name, kind: "switch", channels: {Po1: {ports: ["p1", "p2"]}}, ...extra[name]})),
  links: [["A:p1", "B:p1"], ["A:p2", "B:p2"]]});
const up = net => net.node("A").channels.get("Po1").distributing().map(m => m.name);
const boot = s => { const net = loadSpec(s); net._start(); net.run(10); return net; };

test("a structural change and a restart keep a switch with a port-channel running", () => {
  const net = boot(spec()), next = spec({A: {channels: {Po1: {ports: ["p1", "p2"], rate: "fast"}}}});
  assert.equal(applySpec(net, next).ok, true);
  net.run(net.time + 40);
  assert.deepEqual(up(net), ["p1", "p2"]);
  net.reload("A", {node: next.nodes[0]}, validateSpec);
  net.run(net.time + 40);
  assert.deepEqual(up(net), ["p1", "p2"]);
});
test("cables and devices can be added and removed while a port-channel runs", () => {
  const net = boot(spec()), more = spec();
  more.nodes.push({name: "C", kind: "switch", channels: {Po2: {ports: ["p1"]}}});
  more.links.push(["A:p3", "C:p1"]);
  assert.equal(applySpec(net, more).ok, true);
  net.run(net.time + 10);
  assert.deepEqual(up(net), ["p1", "p2"]);
  assert.equal(applySpec(net, spec()).ok, true);
  net.run(net.time + 10);
  assert.deepEqual(up(net), ["p1", "p2"]);
});
test("a member whose settings differ from the port-channel is suspended at both ends; one with none follows it", () => {
  const s = spec({A: {vlans: {Po1: {trunk: "all"}, p2: {access: 1}}}});
  assert.equal(validateSpec(s).ok, true);
  const net = boot(s);
  assert.deepEqual(up(net), ["p1"]);
  assert.deepEqual(net.node("B").channels.get("Po1").distributing().map(m => m.name), ["p1"]);
  assert.equal(applySpec(net, spec({A: {vlans: {Po1: {trunk: "all"}, p2: {trunk: "all"}}}})).ok, true);
  net.run(net.time + 10);
  assert.deepEqual(up(net), ["p1", "p2"]);
});
test("a port-channel with no members yet is valid and runs nothing", () => {
  const s = spec({A: {channels: {Po1: {ports: ["p1", "p2"]}, Po2: {ports: []}}, shutdown: ["Po2"], descriptions: {Po2: "later"}}});
  assert.deepEqual(validateSpec(s).errors, []);
  assert.deepEqual([...boot(s).node("A").channels.keys()], ["Po1"]);
});
test("ports moved to a second port-channel take their own addresses with them, live and through a restart", () => {
  const four = channels => ({version: 1, nodes: [
    {name: "A", kind: "switch", channels}, {name: "B", kind: "switch", channels: {Po1: {ports: ["p1", "p2", "p3", "p4"]}}},
    {name: "H1", kind: "host", ifaces: {e: "10.0.0.1/24"}}, {name: "H2", kind: "host", ifaces: {e: "10.0.0.2/24"}}],
    links: [...["p1", "p2", "p3", "p4"].map(p => [`A:${p}`, `B:${p}`]), ["H1:e", "A:h"], ["H2:e", "B:h"]]});
  const mac = (net, p) => net.node("A").ifaces[p].mac;
  const split = {Po1: {ports: ["p1", "p2"]}, Po2: {ports: ["p3", "p4"]}};
  const check = (net, what) => {
    assert.notEqual(mac(net, "Po1"), mac(net, "Po2"), `${what}: each bundle has its own address`);
    assert.equal(net.node("B").channels.get("Po1").distributing().length, 2, `${what}: the neighbor keeps one bundle of two`);
    assert.ok(ping(net, "H2", "10.0.0.1").ok, `${what}: hosts reach each other`);
  };
  const net = boot(four({Po1: {ports: ["p1", "p2", "p3", "p4"]}})), own = mac(net, "p1");
  assert.equal(mac(net, "p3"), own);
  assert.equal(applySpec(net, four(split)).ok, true);
  net.run(net.time + 200);
  check(net, "moved");
  net.reload("A", {node: four(split).nodes[0]}, validateSpec);
  net.run(net.time + 200);
  check(net, "restarted");
  check((() => { const f = boot(four(split)); f.run(f.time + 200); return f; })(), "fresh");
});
test("a port joining or leaving a running port-channel goes down and up at both ends, so no address stays on the wrong port", () => {
  const two = A => ({version: 1, nodes: [{name: "A", kind: "switch", channels: A}, {name: "B", kind: "switch", channels: {Po1: {ports: ["p1", "p2"]}}},
    {name: "H1", kind: "host", ifaces: {e: "10.0.0.1/24"}}, {name: "H2", kind: "host", ifaces: {e: "10.0.0.2/24"}}],
    links: [["A:p1", "B:p1"], ["A:p2", "B:p2"], ["H1:e", "A:h"], ["H2:e", "B:h"]]});
  const both = {Po1: {ports: ["p1", "p2"]}}, one = {Po1: {ports: ["p1"]}};
  for (const [from, to, what] of [[both, one, "leaving"], [one, both, "joining"]]) {
    const net = boot(two(from)), b = () => net.node("B").channels.get("Po1").distributing().map(m => m.name);
    assert.ok(ping(net, "H2", "10.0.0.1").ok);
    const down = [];
    const real = net._setLink.bind(net);
    net._setLink = (ref, on) => { down.push(`${ref} ${on}`); real(ref, on); };
    assert.equal(applySpec(net, two(to)).ok, true);
    assert.deepEqual(down, ["A:p2 false", "A:p2 true"], `${what}: the moved port's link goes down and up`);
    assert.ok(!b().includes("p2"), `${what}: the neighbor stops using the port at once`);
    for (const sw of ["A", "B"]) assert.ok(!net.node(sw).macTable().some(e => e.port === "p2"), `${what}: ${sw} forgot the addresses on it`);
    net.run(net.time + 10);
    assert.ok(ping(net, "H1", "10.0.0.2").ok && ping(net, "H2", "10.0.0.1").ok, `${what}: hosts reach each other`);
    assert.deepEqual(b(), to.Po1.ports, `${what}: the bundle settles`);
  }
});
test("the bundle carries on when its first member leaves, and when a lower port joins one end first", () => {
  const net4 = (a, b) => ({version: 1, nodes: [["A", a], ["B", b]].map(([name, ports]) => ({name, kind: "switch", channels: {Po1: {ports}}})),
    links: ["p1", "p2", "p3", "p4"].map(p => [`A:${p}`, `B:${p}`])});
  const all = ["p1", "p2", "p3", "p4"], rest = all.slice(1);
  const bundled = net => ["A", "B"].map(n => net.node(n).channels.get("Po1").distributing().map(m => m.name));
  const change = (net, a, b) => { assert.equal(applySpec(net, net4(a, b)).ok, true); net.run(net.time + 200); };
  let net = boot(net4(all, all));
  change(net, rest, all);
  assert.deepEqual(bundled(net), [rest, rest], "first member removed at one end");
  net = boot(net4(rest, rest));
  change(net, all, rest);
  assert.deepEqual(bundled(net), [rest, rest], "a lower port added at one end");
  change(net, all, all);
  assert.deepEqual(bundled(net), [all, all], "and at the other");
});
