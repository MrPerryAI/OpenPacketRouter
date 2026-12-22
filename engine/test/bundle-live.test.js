// A running switch with a port-channel: configuration changes, a restart and new cables; suspended members.
import test from "node:test";
import assert from "node:assert/strict";
import {loadSpec, validateSpec, applySpec} from "../src/spec.js";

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
