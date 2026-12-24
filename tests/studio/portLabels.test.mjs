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
