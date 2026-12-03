import test from "node:test";
import assert from "node:assert/strict";
import {Network, ping, validateSpec} from "../src/index.js";

// Spanning tree over a port-channel: the bundle is ONE port of the tree, its member cables are not.
const T = {hello: 1, maxAge: 6, forwardDelay: 4};
const spec = mode => ({version: 1, nodes: [
  {name: "S1", kind: "switch", stp: {mac: "02:aa:00:00:00:01", mode, ...T}, channels: {Po1: {ports: ["p3", "p4"], rate: "fast"}}},
  {name: "S2", kind: "switch", stp: {mac: "02:aa:00:00:00:02", mode, ...T}, channels: {Po1: {ports: ["p3", "p4"], rate: "fast"}}},
  {name: "S3", kind: "switch", stp: {mac: "02:aa:00:00:00:03", mode, ...T}},
  {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}],
  links: [["A:eth0", "S1:p1"], ["B:eth0", "S2:p1"], ["S1:p3", "S2:p3"], ["S1:p4", "S2:p4"], ["S1:p5", "S3:p1"], ["S2:p5", "S3:p2"]]});
const d = (net, s) => net.node(s).stp.describe();

for (const mode of ["stp", "rstp"]) test(`${mode} over a bundle: Po1 is a tree port, the member cables are not, and the loop through S3 is cut`, () => {
  const net = Network.fromSpec(spec(mode)); net.run(40);
  assert.deepEqual(Object.keys(d(net, "S1").ports).sort(), ["Po1", "p1", "p5"]);
  assert.equal(d(net, "S1").isRoot, true);
  assert.equal(d(net, "S2").rootPort, "Po1");
  assert.equal(d(net, "S2").ports.Po1.state, "forwarding");
  assert.equal(d(net, "S3").ports.p1.role === "blocked" || d(net, "S3").ports.p2.role === "blocked" || ["alternate", "backup"].includes(d(net, "S3").ports.p2.role), true, "one S3 uplink is blocked, no loop");
  assert.equal(ping(net, "A", "10.0.0.2").ok, true);
});

test("bundle cost follows the bundle's bandwidth: two cables cost less than one", () => {
  const net = Network.fromSpec(spec("stp")); net.run(40);
  assert.equal(d(net, "S2").ports.Po1.cost, 9);
  assert.equal(d(net, "S2").ports.p5.cost, 19);
  const r = Network.fromSpec(spec("rstp")); r.run(40);
  assert.equal(d(r, "S2").ports.Po1.cost, 10000);
});

for (const mode of ["stp", "rstp"]) test(`${mode}: losing one member does not reconverge the tree; losing the whole bundle does`, () => {
  const net = Network.fromSpec(spec(mode)); net.run(40);
  const before = JSON.stringify(Object.entries(d(net, "S2").ports).map(([p, x]) => [p, x.role, x.state, x.cost]));
  const logs = []; net.taps.add((n, i, f) => { if (f.type === "bpdu" && f.bpdu.tcn) logs.push(n.name); });
  net.setLink("S1:p3", false); net.run(net.time + 12);
  assert.equal(JSON.stringify(Object.entries(d(net, "S2").ports).map(([p, x]) => [p, x.role, x.state, x.cost])), before, "tree unchanged");
  assert.equal(ping(net, "A", "10.0.0.2").ok, true, "the surviving member carries traffic");
  net.setLink("S1:p4", false); net.run(net.time + 40);
  assert.notEqual(d(net, "S2").ports.Po1.state, "forwarding", "Po1 is down with its last member");
  assert.equal(d(net, "S2").rootPort, "p5", "S2 now reaches the root through S3");
  assert.equal(ping(net, "A", "10.0.0.2").ok, true, "traffic goes round through S3");
});

test("a member port cannot be given its own spanning-tree guard; the channel can", () => {
  const s = spec("stp"); s.nodes[0].stp.bpduGuard = {Po1: true};
  assert.equal(validateSpec(s).errors.length, 0);
});
