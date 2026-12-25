import test from "node:test";
import assert from "node:assert/strict";
import {Network, ping, validateSpec} from "../src/index.js";
import {encodeFrame, wireLength} from "../src/pcap.js";

const spec = (a, b, extra = {}) => ({version: 1, nodes: [
  {name: "S1", kind: "switch", channels: {Po1: {ports: ["p3", "p4"], mode: a, ...extra}}},
  {name: "S2", kind: "switch", channels: {Po1: {ports: ["p3", "p4"], mode: b}}},
  {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}],
  links: [["A:eth0", "S1:p1"], ["B:eth0", "S2:p1"], ["S1:p3", "S2:p3"], ["S1:p4", "S2:p4"]]});
const tap = net => { const seen = []; net.taps.add((n, i, f) => { if (f.type === "pagp" || f.type === "lacpdu") seen.push({t: net.time, from: `${n.name}:${i}`, f}); }); return seen; };
const members = (net, sw = "S1") => net.node(sw).channels.get("Po1").describe().members;
const up = net => [...members(net), ...members(net, "S2")].map(m => m.aggregated);

for (const [a, b, forms] of [["desirable", "desirable", true], ["desirable", "auto", true], ["auto", "desirable", true], ["auto", "auto", false],
  ["desirable", "active", false], ["auto", "active", false], ["desirable", "on", false]]) {
  test(`PAgP ${a} with ${b}: ${forms ? "forms a channel" : "no channel"}`, () => {
    const net = Network.fromSpec(spec(a, b)); const seen = tap(net); net.run(12);
    if (forms) { assert.deepEqual(up(net), [true, true, true, true]); assert.equal(ping(net, "A", "10.0.0.2").ok, true); }
    else assert.deepEqual(members(net).map(m => m.aggregated), [false, false]);
    if (a === "auto" && b === "auto") assert.equal(seen.length, 0);
  });
}

test("packets: every second while forming, every 30 s once bundled", () => {
  const net = Network.fromSpec(spec("desirable", "auto")); const seen = tap(net); net.run(12);
  const mark = seen.length; net.run(102);
  const times = seen.slice(mark).filter(x => x.from === "S1:p3").map(x => x.t);
  assert.equal(times.length, 3);
  assert.ok(Math.abs(times[1] - times[0] - 30) < 0.5);
  assert.deepEqual(up(net), [true, true, true, true]);
  const alone = Network.fromSpec(spec("desirable", "on")); const s = tap(alone); alone.run(10);
  assert.ok(s.filter(x => x.from === "S1:p3").length >= 9);
});

test("a silent neighbour times out; cable pulls and restores behave like an LACP channel", () => {
  const net = Network.fromSpec(spec("desirable", "desirable")); net.run(8);
  net.setLink("S1:p3", false); net.run(net.time + 1);
  assert.deepEqual(members(net).map(m => m.aggregated), [false, true]);
  assert.equal(ping(net, "A", "10.0.0.2").ok, true);
  net.setLink("S1:p4", false); net.run(net.time + 1);
  assert.equal(net.node("S1").ifaces.Po1.link, null);
  net.setLink("S1:p3", true); net.setLink("S1:p4", true); net.run(net.time + 8);
  assert.deepEqual(up(net), [true, true, true, true]);
  net.node("S2").channels.get("Po1").gen++;   // S2 stops running the protocol
  net.run(net.time + 140);
  assert.deepEqual(members(net).map(m => m.aggregated), [false, false]);
});

test("frames are SNAP 00000c/0104 to 01:00:0c:cc:cc:cc", () => {
  const net = Network.fromSpec(spec("desirable", "auto")); const seen = tap(net); net.run(8);
  const {f} = seen.at(-1), b = [...encodeFrame(f)];
  assert.deepEqual(b.slice(0, 6), [1, 0, 0x0c, 0xcc, 0xcc, 0xcc]);
  assert.deepEqual(b.slice(14, 22), [0xaa, 0xaa, 3, 0, 0, 0x0c, 1, 4]);
  assert.equal((b[12] << 8) | b[13], b.length - 14);
  assert.equal(wireLength(f), b.length);
});

test("spec validator accepts the PAgP modes and nonSilent", () => {
  assert.equal(validateSpec(spec("desirable", "auto", {nonSilent: true})).errors.length, 0);
  assert.match(validateSpec(spec("active", "active", {nonSilent: true})).errors.map(e => e.message).join(), /nonSilent/);
});

test("auto at both ends is reported as such, not as a neighbor without PAgP", () => {
  const warnings = (a, b) => { const net = Network.fromSpec(spec(a, b)), seen = []; const sw = net.node("S1"), warn = sw._warn.bind(sw); sw._warn = (...x) => { seen.push(x[3]); warn(...x); }; net.run(12); return seen.join("\n"); };
  assert.match(warnings("auto", "auto"), /both ends are in auto mode.*desirable/);
  assert.doesNotMatch(warnings("auto", "auto"), /not enabled/);
  assert.match(warnings("desirable", "on"), /not enabled on the remote port/);
});
