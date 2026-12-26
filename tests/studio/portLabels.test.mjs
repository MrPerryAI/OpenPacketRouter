import test from "node:test";
import assert from "node:assert/strict";
import {portLabels} from "../../studio/src/portLabels.js";

test("dragging places only the moving cable's labels, then release places every label again", () => {
  const spec = {nodes: ["A", "B", "C"].map(name => ({name, kind: "switch"}))};
  const pos = {A: {x: 10, y: 50}, B: {x: 310, y: 50}, C: {x: 610, y: 50}};
  const footprint = () => ({hw: 20, hh: 20, lw: 20, labelH: 18});
  let reads = 0;
  function cable(a, b) {
    const A = pos[a], B = pos[b];
    const end = node => ({node, get iface() { reads++; return "eth0"; }});
    return {A, B, info: {a: end(a), b: end(b)}, uA: {x: 1, y: 0}, uB: {x: -1, y: 0},
      exA: 20, exB: 20, at: t => ({x: A.x + t * (B.x - A.x), y: 50})};
  }
  const geometry = [cable("A", "B"), cable("B", "C")];
  const tags = portLabels(spec, pos, geometry, 1, footprint);
  const full = reads;
  assert.ok(full > 0);
  pos.C = {x: 690, y: 50};
  const moved = [geometry[0], cable("B", "C")];
  reads = 0;
  const preview = portLabels(spec, pos, moved, 1, footprint, {geometry, tags});
  assert.equal(reads, full / 2);
  assert.equal(preview[0], tags[0]);
  assert.notEqual(preview[1].b.x, tags[1].b.x);
  reads = 0;
  const released = portLabels(spec, pos, moved, 1, footprint);
  assert.equal(reads, full);
  assert.deepEqual(released, preview);
});

test("in a crowded map a port name sits beside its port or is left off, never at the end of a long line", () => {
  const spec = {nodes: [{name: "HUB", kind: "switch"}, ...Array.from({length: 40}, (_, i) => ({name: `P${i}`, kind: "host"}))]};
  const pos = {HUB: {x: 0, y: 0}};
  for (let i = 0; i < 40; i++) pos[`P${i}`] = {x: (i - 20) * 30, y: 300};
  const footprint = () => ({hw: 20, hh: 20, lw: 20, labelH: 18});
  const geometry = spec.nodes.slice(1).map((n, i) => {
    const A = pos.HUB, B = pos[n.name], d = Math.hypot(B.x, B.y), u = {x: B.x / d, y: B.y / d};
    return {A, B, info: {a: {node: "HUB", iface: `FastEthernet0/${i + 1}`}, b: {node: n.name, iface: "FastEthernet0"}},
      uA: u, uB: {x: -u.x, y: -u.y}, exA: 24, exB: 24, at: t => ({x: B.x * t, y: B.y * t})};
  });
  const far = tags => tags.flatMap(t => [t.a, t.b]).filter(t => t && Math.hypot(t.x - t.x0, t.y - t.y0) > (t.width / 2 + 8) * 1.6);
  assert.ok(far(portLabels(spec, pos, geometry, 1, footprint)).length > 0);
  const near = portLabels(spec, pos, geometry, 1, footprint, null, true);
  assert.equal(far(near).length, 0);
  assert.ok(near.some(t => t.a || t.b));
});
