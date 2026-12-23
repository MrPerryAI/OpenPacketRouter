import test from "node:test";
import assert from "node:assert/strict";
import {portStats} from "../src/counters.js";
import {lab, start, after, act} from "./monitor-helpers.js";

test("interface counters come from the frames on the cable", () => {
  const net = start(); after(net, 1);
  const before = portStats(net, "R1", "eth1");
  assert.equal(act(net, {do: "ping", src: "PC", dst: "10.0.1.20", size: 1000}).ok, true);
  const s = portStats(net, "R1", "eth1");
  assert.ok(s.outPackets > before.outPackets && s.inPackets > before.inPackets);
  assert.ok(s.outOctets - before.outOctets >= 1046);   // the echo request, with headers and frame check
  assert.equal(portStats(net, "SRV", "eth0").inOctets, s.outOctets);
  assert.deepEqual([s.crc, s.runts, s.giants, s.collisions, s.inErrors, s.outDrops], [0, 0, 0, 0, 0, 0]);
});

test("the input and output rate follow the last 30 seconds", () => {
  const spec = lab();
  spec.nodes[3].services = {traffic: [{to: "10.0.1.20", rate: 80000, size: 1000}]};
  const net = start(spec); after(net, 40);
  const s = portStats(net, "R1", "eth1");
  assert.ok(s.outRate > 75000 && s.outRate < 95000, String(s.outRate));
  assert.ok(s.outPps >= 9 && s.outPps <= 12, String(s.outPps));
});

test("a duplex mismatch shows CRC errors, runts or late collisions; a shaped link shows drops", () => {
  const spec = lab();
  spec.nodes[0].ethernet = {p1: {duplex: "half"}};
  spec.nodes[1].ethernet = {eth0: {duplex: "full"}};
  spec.nodes[3].services = {traffic: [{to: "10.0.1.20", rate: 800000, size: 1000}]};
  spec.nodes[4].services = {traffic: [{to: "10.0.0.20", rate: 800000, size: 1000}]};
  spec.links[0].push(1, {});
  spec.links[3].push(1, {shape: {rate: "200kbit", burst: 2000, limit: 3000}});
  const net = start(spec); after(net, 30);
  const full = portStats(net, "R1", "eth0"), half = portStats(net, "SW", "p1");
  assert.ok(full.crc + full.runts > 0, JSON.stringify(full));
  assert.ok(half.collisions + half.lateCollisions > 0, JSON.stringify(half));
  assert.equal(full.inErrors, full.crc + full.runts);
  assert.ok(portStats(net, "R1", "eth1").outDrops > 0);
});

test("counters survive a live settings change and reset on reload", async () => {
  const {applySpec} = await import("../src/spec.js");
  const net = start(); after(net, 1);
  act(net, {do: "ping", src: "PC", dst: "10.0.0.1"});
  const had = portStats(net, "R1", "eth0").inPackets;
  const next = structuredClone(net.spec);
  next.nodes[1].ethernet = {eth0: {duplex: "full"}};
  assert.equal(applySpec(net, next).ok, true);
  assert.ok(portStats(net, "R1", "eth0").inPackets >= had);
  act(net, {do: "reload", src: "R1", current: true, settle: 0});
  assert.ok(portStats(net, "R1", "eth0").inPackets < had);
});
