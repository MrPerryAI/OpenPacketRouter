import test from "node:test";
import assert from "node:assert/strict";
import {validateSpec, applySpec} from "../src/spec.js";
import {lab, start, after} from "./monitor-helpers.js";

test("a steady generator sends until it is removed and keeps the run fast", () => {
  const spec = lab();
  spec.nodes[3].services = {traffic: [{to: "10.0.1.20", rate: 80000, size: 1000}]};
  const net = start(spec); after(net, 10);
  const sent = net.node("PC").trafficSent["10.0.1.20"].packets;
  assert.ok(sent >= 90 && sent <= 110, String(sent));
  const next = structuredClone(net.spec); delete next.nodes[3].services;
  assert.equal(applySpec(net, next).ok, true);
  const stopped = net.node("PC").trafficSent["10.0.1.20"].packets; after(net, 5);
  assert.equal(net.node("PC").trafficSent["10.0.1.20"].packets, stopped);
  const t0 = Date.now(); after(net, 1); assert.ok(Date.now() - t0 < 2000);
});

test("generator settings are limited", () => {
  const bad = rate => { const s = lab(); s.nodes[3].services = {traffic: [{to: "10.0.1.20", rate, size: 100}]}; return validateSpec(s).errors.length; };
  assert.ok(bad(10_000_000));
  assert.equal(bad(8000), 0);
});
