// A phone placed in Studio gets its own MAC address, written into the project (engine/src/macs.js).
import test from "node:test";
import assert from "node:assert/strict";
import {addNode, renameNode, removeNode} from "../../studio/src/editor.js";
import {validateSpec} from "../../engine/src/spec.js";

test("each placed phone has its own address, which stays through a rename and reuse of the name", () => {
  const blank = {version: 1, nodes: [], links: []};
  let spec = addNode(addNode(blank, "host", "PH1", "IP-PHONE"), "host", "PH2", "IP-PHONE");
  const [a, b] = spec.nodes.map(n => n.mac);
  assert.ok(a && b && a !== b);
  spec = renameNode(spec, "PH1", "Desk").spec;
  spec = addNode(spec, "host", "PH1", "IP-PHONE");
  assert.equal(spec.nodes.find(n => n.name === "Desk").mac, a);
  assert.notEqual(spec.nodes.find(n => n.name === "PH1").mac, a);
  assert.deepEqual(validateSpec(spec).errors, []);
  assert.equal(removeNode(spec, "PH2").spec.nodes.find(n => n.name === "Desk").mac, a);
});

test("a phone placed where a deleted one was is a new phone", async () => {
  const {pinMacs} = await import("../../engine/src/pinmacs.js");
  const first = addNode({version: 1, nodes: [], links: []}, "host", "PH1", "IP-PHONE");
  const gone = pinMacs(removeNode(first, "PH1").spec, first);
  assert.notEqual(addNode(gone, "host", "PH1", "IP-PHONE").nodes[0].mac, first.nodes[0].mac);
});
