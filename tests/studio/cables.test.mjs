// Cable type, connector and length in the Studio: editing, the facts the cable card shows, and project files.
import test from "node:test";
import assert from "node:assert/strict";
import {addLink, setCable, setCableDetails} from "../../studio/src/editor.js";
import {linkFacts, cableInfo} from "../../studio/src/cables.js";
import {fileToProject, projectToFile} from "../../studio/src/store.js";

const sw = name => ({name, kind: "switch", model: "S24"});
const up = "GigabitEthernet0/1";
const spec = {version: 1, nodes: [sw("A"), sw("B")], links: [[`A:${up}`, `B:${up}`, 1, {cable: "fiber"}]]};

test("details are written on the link, and a setting can be taken off again", () => {
  const s = setCableDetails(spec, 0, {fiber: "os2", length: 900, transceivers: ["lx", "lx"]});
  assert.deepEqual(s.links[0][3], {cable: "fiber", fiber: "os2", length: 900, transceivers: ["lx", "lx"]});
  assert.deepEqual(setCableDetails(s, 0, {}).links[0][3], {cable: "fiber"});
  assert.throws(() => setCableDetails(spec, 0, {length: -5}), /length must be/);
  assert.throws(() => setCableDetails(spec, 0, {category: "cat6"}), /category/);
});

test("changing the cable type keeps what still applies", () => {
  const s = setCableDetails(spec, 0, {fiber: "om3", length: 3, plenum: true});
  assert.deepEqual(setCable(s, 0, "dac").links[0][3], {cable: "dac", length: 3, plenum: true});
});

test("coax on generic devices turns their ports into coax ports, and back", () => {
  const two = {version: 1, nodes: [{name: "A", kind: "switch"}, {name: "B", kind: "switch"}], links: [["A:p1", "B:p1"]]};
  const coax = setCable(two, 0, "coax");
  assert.deepEqual(coax.nodes.map(n => n.media), [{p1: "coax"}, {p1: "coax"}]);
  assert.deepEqual(setCable(coax, 0, "auto").nodes.map(n => n.media), [undefined, undefined]);
  assert.throws(() => setCable(spec, 0, "coax"), /coax/);
});

test("the facts give type, connector, length and speed", () => {
  const facts = (s, status = {up: true}) => linkFacts(s, s.links[0], status);
  assert.deepEqual(facts(setCableDetails(spec, 0, {fiber: "om3", length: 120})), {type: "Multimode fiber (OM3)", connector: "LC", length: 120, best: 1e10, speed: 1000});
  const copper = addLink({version: 1, nodes: [{name: "P", kind: "host", model: "PC"}, sw("A")], links: []}, "P", "A");
  assert.deepEqual(facts(copper), {type: "Twisted pair, straight-through", connector: "RJ-45", length: null, best: null, speed: 100});
  assert.equal(facts(copper, {up: false}).speed, null);
  assert.equal(cableInfo("dac").label, "Twinax (DAC)");
});

test("a project keeps the cable settings, and odd ones are refused in plain words", () => {
  const good = setCableDetails(spec, 0, {fiber: "om4", connector: "lc", length: 80, transceivers: ["sx", "sx"], plenum: true});
  assert.deepEqual(fileToProject(projectToFile({spec: good, actions: [], layout: {A: {x: 1, y: 1}, B: {x: 9, y: 9}}})).spec.links, good.links);
  const odd = structuredClone(good); odd.links[0][3].length = "far";
  assert.throws(() => fileToProject(JSON.stringify(odd)), /length must be a number of metres/);
});

test("a direct attach cable has an SFP plug", () => {
  const s = setCable(spec, 0, "dac");
  assert.equal(linkFacts(s, s.links[0], {up: true}).connector, "SFP");
});

test("a telephone or TV cable run claims no speed: the modem's plan sets it", async () => {
  const {loadDefs, startSpec} = await import("../../tools/ccna-labs/lib.mjs");
  const spec = startSpec((await loadDefs()).find(d => d.id === "net-26-internet-connections"));
  const runs = spec.links.map(l => linkFacts(spec, l, {up: true})).filter(f => f && ["RJ-11", "F"].includes(f.connector));
  assert.ok(runs.length >= 2);
  for (const f of runs) assert.equal(f.speed, undefined);
});
