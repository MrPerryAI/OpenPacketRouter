// hasLoop: can a frame go round for ever? Checked against what one broadcast per VLAN really does on the same network.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {loadSpec, validateSpec} from "../src/spec.js";
import {hasLoop} from "../src/storm.js";

const acc = v => ({access: v}), trunk = (vlans, native = 1) => ({mode: "trunk", trunk: vlans, native});
const host = (name, i) => ({name, kind: "host", ifaces: {e: `10.0.0.${i}/24`}});
const two = (one, other, links = [["S1:x", "S2:x"], ["S1:y", "S2:y"]]) => ({version: 1, nodes: [{name: "S1", kind: "switch", ...one}, {name: "S2", kind: "switch", ...other}, host("A", 1), host("B", 2)],
  links: [["A:e", "S1:a"], ["B:e", "S2:b"], ...links]});
const both = x => two(x, x);
const vlans = (x, y) => ({vlans: {a: acc(10), b: acc(10), x, y}});
const ring = (extra, names = ["S1", "S2", "S3"]) => ({version: 1, nodes: names.map((name, i) => ({name, kind: "switch", ...extra(i)})), links: [["S1:p", "S2:q"], ["S2:p", "S3:q"], ["S3:p", "S1:q"]]});
const phones = (names, extra) => ({version: 1, nodes: [{name: "S1", kind: "switch", ...extra}, ...names.map(name => ({name, kind: "host", model: "IP-PHONE", powerAdapter: true}))],
  links: names.flatMap((name, i) => [[`S1:${"ab"[i]}0`, `${name}:FastEthernet0`], [`S1:${"ab"[i]}1`, `${name}:FastEthernet1`]])});
const example = name => JSON.parse(fs.readFileSync(new URL(`../../examples/${name}/spec.json`, import.meta.url)));

const cases = {   // name: [network, seconds to settle, loop?]
  "two cables, no spanning tree": [both({}), 1, true],
  "two cables, spanning tree": [both({stp: {mode: "rstp"}}), 40, false],
  "two cables in different access VLANs": [both(vlans(acc(10), acc(20))), 1, false],
  "two cables in the same access VLAN": [both(vlans(acc(10), acc(10))), 1, true],
  "two trunks with no VLAN in common": [both(vlans(trunk([10], 10), trunk([20], 20))), 1, false],
  "two trunks that share VLAN 30": [both(vlans(trunk([10, 30], 10), trunk([20, 30], 20))), 1, true],
  "access VLANs crossed: 10 to 20 and 20 to 10": [two(vlans(acc(10), acc(20)), vlans(acc(20), acc(10))), 1, false],
  "crossed on one cable only": [two(vlans(acc(10), acc(20)), vlans(acc(20), acc(20))), 1, false],
  "access VLANs crossed on a ring, so that a frame comes back in another VLAN": [ring(i => ({vlans: {p: acc(i ? 1 : 2), q: acc(1)}})), 1, false],
  "a port-channel": [both({channels: {Po1: {ports: ["x", "y"]}}}), 10, false],
  "per-VLAN tree with the load shared": [example("pvst-load-sharing"), 90, false],
  "ring of routed ports": [ring(i => ({ifaces: {p: `10.${i + 1}.0.1/24`, q: `10.${i || 3}.0.2/24`}})), 5, false],
  "ring of routed ports, per-VLAN tree": [ring(i => ({stp: {mode: "rapid-pvst"}, ifaces: {p: `10.${i + 1}.0.1/24`, q: `10.${i || 3}.0.2/24`}})), 30, false],
  "ring with one routed port": [ring(i => i ? {} : {ifaces: {p: "10.1.0.1/24"}}), 5, false],
  "ring with a blocked port": [ring(i => i ? {} : {blocked: ["p"]}), 1, false],
  "ring through a hub": [{version: 1, nodes: [{name: "S1", kind: "switch"}, {name: "S2", kind: "switch"}, {name: "H", kind: "hub", model: "HUB-100"}], links: [["S1:p", "S2:p"], ["S1:q", "H:FastEthernet0/1"], ["S2:q", "H:FastEthernet0/2"]]}, 1, true],
  "two phones with both ports on one switch": [phones(["P1", "P2"], {}), 10, true],
  "one phone with both ports on one switch": [phones(["P1"], {}), 10, true],
  "two such phones, one port in another VLAN": [phones(["P1", "P2"], {vlans: {a0: acc(10), a1: acc(20), b0: acc(30), b1: acc(40)}}), 10, false],
  "two such phones, spanning tree": [phones(["P1", "P2"], {stp: {mode: "rstp"}}), 40, false],
  "a tag stops at a phone: two phones between ports of different access VLANs": [{version: 1, nodes: [{name: "S", kind: "switch", vlans: {a: {access: 10, voice: 30}, b: {access: 20, voice: 30}}},
    ...["P", "Q"].map(name => ({name, kind: "host", model: "IP-PHONE", powerAdapter: true}))], links: [["S:a", "P:FastEthernet0"], ["P:FastEthernet1", "Q:FastEthernet1"], ["S:b", "Q:FastEthernet0"]]}, 10, false],
  "one switch cabled to itself": [{version: 1, nodes: [{name: "S1", kind: "switch"}, host("A", 1)], links: [["A:e", "S1:a"], ["S1:x", "S1:y"]]}, 1, true],
  "loop-no-stp": [example("loop-no-stp"), 1, true],
  "loop-with-stp": [example("loop-with-stp"), 60, false],
};
/** What the network does: a broadcast put on every switch cable in every VLAN of the tests; is it still going round a second later? */
function goesRound(net) {
  const quiet = net.links.length * 100;
  for (const l of net.links) for (const [from, to] of [[l.a, l.b], [l.b, l.a]]) if (to.node.kind === "switch" && (from.node.kind === "switch" || from.node.isPhone)) for (const vlan of [undefined, 1, 10, 20, 30]) {
    const before = net.events;
    to.node.receive(to.name, {src: "02:00:00:00:99:99", dst: "ff:ff:ff:ff:ff:ff", type: "arp", size: 60, arp: {op: 1, sha: "02:00:00:00:99:99", spa: "10.0.0.99", tha: "00:00:00:00:00:00", tpa: "10.0.0.98"}, ...(vlan ? {vlan} : {})});
    net.run(net.time + 2, () => net.events - before > quiet, Infinity, false);
    if (net.events - before > quiet) return true;
  }
  return false;
}
for (const [name, [spec, settle, want]] of Object.entries(cases)) test(`${name}: ${want ? "a loop" : "no loop"}`, () => {
  const v = validateSpec(spec);
  assert.ok(v.ok, v.errors[0]?.message);
  const net = loadSpec(spec); net._start(); net.run(settle, () => net.events > (want ? 20000 : 1e6));   // (a loop storms from the first frame on)
  assert.equal(hasLoop(net), want);
  assert.equal(goesRound(net), want, "a broadcast agrees");
});

for (const mode of ["rstp", "rapid-pvst"]) test(`a large ring of trunks with ${mode === "rstp" ? "every VLAN" : "30 VLANs"} and ${mode} is judged quickly`, () => {
  const nodes = [], links = [];
  for (let i = 0; i < 12; i++) nodes.push({name: `S${i}`, kind: "switch", stp: {mode}, defaultMode: "trunk"});
  for (let i = 0; i < 12; i++) for (const step of [1, 2]) links.push([`S${i}:o${step}`, `S${(i + step) % 12}:i${step}`]);
  for (const n of nodes) n.vlans = Object.fromEntries(["o1", "o2", "i1", "i2"].map(p => [p, {mode: "trunk", ...(mode === "rstp" ? {} : {trunk: Array.from({length: 30}, (_, i) => i + 1)})}])), delete n.defaultMode;
  const net = loadSpec({version: 1, nodes, links}); net._start(); net.run(20);
  const at = performance.now(), loop = hasLoop(net), took = performance.now() - at;
  assert.equal(loop, false);
  assert.ok(took < 500, `${took} ms`);
});
