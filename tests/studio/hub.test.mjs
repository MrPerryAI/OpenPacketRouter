// Hubs in Studio: adding one, cabling it, what a recording shows of a collision, and the counters beside a device.
import test from "node:test";
import assert from "node:assert/strict";
import {addNode, addLink, freeName} from "../../studio/src/editor.js";
import {portChoices} from "../../studio/src/cables.js";
import {Live} from "../../studio/src/live/project.js";
import {lostText} from "../../studio/src/pdu.js";
import {processing} from "../../engine/src/layers.js";
import {validateSpec} from "../../engine/src/spec.js";

const host = (name, n) => ({name, kind: "host", model: "PC", ifaces: {FastEthernet0: `192.0.2.${n}/24`}});
const spec = () => ({version: 1, nodes: [{name: "HUB1", kind: "hub", model: "HUB"}, host("PC1", 1), host("PC2", 2), host("PC3", 3)],
  links: [1, 2, 3].map(i => [`PC${i}:FastEthernet0`, `HUB1:Ethernet0/${i}`])});

test("a hub is added with no settings and offers its fixed ports", () => {
  let s = {version: 1, nodes: [], links: []};
  assert.equal(freeName(s, "hub", "HUB"), "HUB1");
  s = addNode(s, "hub", undefined, "HUB");
  assert.deepEqual(s.nodes[0], {name: "HUB1", kind: "hub", model: "HUB"});
  s = addNode(s, "host", undefined, "PC");
  s = addLink(s, "PC1", "HUB1");
  assert.equal(validateSpec(s).ok, true);
  const choices = portChoices(s, "HUB1", "auto");
  assert.equal(choices.rows.length, 8);
  assert.equal(choices.add, null);
});

test("two pings sent at once collide: the frames are marked and counted", () => {
  const live = new Live({manual: true});
  live.build(spec(), []);
  live.advance(1);
  for (const src of ["PC1", "PC2"]) live.inject({do: "ping", src, dst: "192.0.2.3"});
  live.advance(5);
  const collided = live.steps.filter(s => s.collided);
  assert.ok(collided.length >= 2);
  assert.ok(collided.every(s => s.lost));
  assert.equal(lostText(collided[0]), "Lost in a collision");
  const state = live.steps.at(-1).state;
  assert.equal(state.PC1.counters.FastEthernet0.duplex, "half");
  assert.ok(state.PC1.counters.FastEthernet0.collisions >= 1);
  assert.deepEqual(state.HUB1, {});
  assert.deepEqual(live.actions.map(a => a.result?.ok), [true, true]);
});

test("the inspector says why a hub sends a frame everywhere", () => {
  const frame = {src: "02:00:00:00:00:01", dst: "02:00:00:00:00:02", type: "arp", arp: {op: 1, spa: "192.0.2.1", sha: "02:00:00:00:00:01", tpa: "192.0.2.2", tha: "00:00:00:00:00:00"}};
  const text = x => x.flatMap(l => l.lines ?? l.text ?? []).join(" ");
  const out = processing(frame, {from: "HUB1", to: "PC3", fromKind: "hub", toKind: "host", toMac: "02:00:00:00:00:03"});
  assert.match(JSON.stringify(out.out), /repeats the signal out of every other port/);
  assert.match(JSON.stringify(out.in), /not this card's address/);
  assert.match(JSON.stringify(processing(frame, {from: "PC1", to: "HUB1", fromKind: "host", toKind: "hub"}).in), /reads nothing/);
});

test("swapping the hub for a switch on a running network ends the sharing", () => {
  const live = new Live({manual: true});
  live.build(spec(), []);
  live.advance(1);
  const next = spec();
  next.nodes[0] = {name: "SW1", kind: "switch", model: "S8"};
  next.links = [1, 2, 3].map(i => [`PC${i}:FastEthernet0`, `SW1:FastEthernet0/${i}`]);
  assert.equal(live.reconcile(next, new Set()).rebuilt, true);   // different devices: the network starts again
  live.advance(60);
  const from = live.steps.length;
  for (const src of ["PC1", "PC2"]) live.inject({do: "ping", src, dst: "192.0.2.3"});
  live.advance(5);
  assert.equal(live.steps.slice(from).some(s => s.collided), false);
  assert.equal(live.steps.at(-1).state.PC1.counters, undefined);
});
