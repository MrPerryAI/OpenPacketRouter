// Brief 96 (QUEUE 78): the recovery copies after quick automatic changes, and cable faults that are a lab's exercise.
import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

const storage = new Map();
globalThis.localStorage = new Proxy({getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k)}, {
  ownKeys: () => [...storage.keys()], getOwnPropertyDescriptor: () => ({enumerable: true, configurable: true})});
globalThis.window = {addEventListener() {}, __oprManualClock: true};
globalThis.location = {hash: "", pathname: "/", search: "", href: "http://x/"};
globalThis.history = {state: null, replaceState() {}};
globalThis.document = {baseURI: "http://x/", querySelectorAll: () => []};
globalThis.FileReader = class { readAsText(file) { file.text().then(text => { this.result = text; this.onload(); }); } };
const root = new URL("../../", import.meta.url);
globalThis.fetch = async url => {
  const path = new URL(url).pathname.slice(1);
  try {
    const text = await readFile(new URL(path, root), "utf8");
    return {ok: true, status: 200, headers: {get: () => "text/plain"}, json: async () => JSON.parse(text), text: async () => text};
  } catch { return {ok: false, status: 404, headers: {get: () => null}}; }
};
let clock = 1_700_000_000_000;
Date.now = () => clock;
const store = await import("../../studio/src/store.js");
const {getState, load, edit, moveNode, saveLayout, projectToFile, fileToProject, openSpecFile} = store;

// ---- recovery copies (fault 2)

const spec = {version: 1, name: "Burst", nodes: [
  {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}},
  {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}},
], links: [["A:eth0", "B:eth0"]]};
const layout = {A: {x: 100, y: 300}, B: {x: 300, y: 300}};
const entries = () => getState().autosaves;
const parsed = e => JSON.parse(e.contents);
const actionCount = e => parsed(e).actions.length;
const current = () => getState().actions.length;
const ping = () => { const c = store.deviceCli("A"); c.exec("ping 10.0.0.2"); c.close(); };
const move = x => { clock += 1; moveNode("A", {x, y: 300}); saveLayout(); };
function open() {
  storage.clear(); getState().dirty = false; clock += 60_000;
  assert.equal(load(spec, [], "", {layout, keepHash: true}), true);
  move(111);   // an edit of the student's own, before the pings
}

test("one ping takes one slot, holds the newest state and keeps the copy from before", () => {
  open();
  const before = entries()[0].contents;
  clock += 1000; ping();
  assert.equal(current(), 4);   // a PC sends four echo requests
  assert.equal(entries().length, 2);
  assert.equal(actionCount(entries()[0]), 4);
  assert.equal(entries()[1].contents, before);
});

test("five pings in a row leave the state before the first in the list", () => {
  open();
  const before = entries()[0].contents;
  for (let i = 0; i < 5; i++) { clock += 2000; ping(); }
  assert.equal(current(), 20);
  assert.equal(actionCount(entries()[0]), 20);
  assert.ok(entries().some(e => e.contents === before), `${entries().map(actionCount)}`);
});

test("a burst has a fixed length from its first change: a steady run still leaves older copies", () => {
  open();
  for (let i = 0; i < 12; i++) { clock += 3000; ping(); }
  // four pings fit in one burst: the copy from before, then one for every twelve seconds
  assert.deepEqual(entries().map(actionCount), [48, 32, 16, 0]);
});

test("an edit between two pings keeps its own copy", () => {
  open();
  clock += 100; ping();
  move(222);
  const moved = entries()[0].contents;
  clock += 100; ping();
  assert.equal(entries()[1].contents, moved);
});

test("a copy written by another tab is never written over by a burst", () => {
  open();
  clock += 100; ping();
  const key = Object.keys(localStorage).find(k => k.startsWith("studio-recovery:"));
  const history = JSON.parse(storage.get(key));
  const other = {time: clock + 1, contents: history[0].contents.replace("Burst", "Other"), label: "Other tab", devices: 2};
  storage.set(key, JSON.stringify([other, ...history]));
  clock += 100; ping();
  assert.ok(JSON.parse(storage.get(key)).some(e => e.label === "Other tab"));
});

// ---- cable faults (fault 3)

const index = JSON.parse(await readFile(new URL("examples/index.json", root), "utf8"));
async function openLab(i) {
  getState().dirty = false;
  const revision = getState().project;
  store.chooseLab(i);
  for (let n = 0; n < 1000 && getState().project === revision; n++) await new Promise(r => setTimeout(r, 1));
  assert.notEqual(getState().project, revision, `${index.labs[i].id} did not open`);
}
const at = id => index.labs.findIndex(l => l.id === id);
const FAULTY = ["ensa-09-wan-serial-and-ospf", "cables-lab"];

test("every entry of the Lab list opens without a warning", async () => {
  await store.init();
  const said = [];
  for (let i = 0; i < getState().examples.length; i++) {
    if (getState().labValue !== String(i)) await openLab(i);
    for (const e of getState().errors) said.push(`${getState().examples[i].id}: ${e}`);
  }
  assert.equal(getState().examples.length, index.labs.length);
  assert.deepEqual(said, []);
});

test("an edit in a lab with a faulty cable does not give the fault away, even after a rename", async () => {
  for (const id of FAULTY) {
    await openLab(at(id));
    assert.ok(edit(getState().spec, getState().actions, true));
    assert.deepEqual(getState().errors, [], id);
    const renamed = store.liveNetwork() && JSON.parse(store.specJson());
    const name = renamed.links[1][0].split(":")[0];
    assert.ok(edit(JSON.parse(JSON.stringify(renamed).replace(new RegExp(`"${name}(?=["|:])`, "g"), `"Renamed`)), [], true), getState().errors.join());
    assert.deepEqual(getState().errors, [], id);
  }
});

test("a person's own file with such a cable is warned about in plain words", async () => {
  const said = {
    "ensa-09-wan-serial-and-ospf": "Warning: The cable from DISPATCH Serial0/1/0 to ",
    "cables-lab": "Warning: The cable from ",
  };
  for (const id of FAULTY) {
    const lab = JSON.parse(await readFile(new URL(`examples/${id}/spec.json`, root), "utf8"));
    getState().dirty = false;
    await openSpecFile({name: "mine.json", text: async () => JSON.stringify(lab)});
    const errors = getState().errors;
    assert.equal(errors.length, 1, errors.join("\n"));
    assert.ok(errors[0].startsWith(said[id]), errors[0]);
    for (const end of lab.links[1].slice(0, 2)) assert.ok(errors[0].includes(end.replace(":", " ")), errors[0]);
    assert.doesNotMatch(errors[0], /\$|network file|has a problem|loads and stays|line protocol|"dce"/);
    // the same words for a saved project reopened
    const text = projectToFile({spec: lab, actions: [], layout: Object.fromEntries(lab.nodes.map((n, i) => [n.name, {x: 100 * i, y: 100}]))});
    getState().dirty = false;
    assert.equal(load(fileToProject(text).spec, [], "mine"), true);
    assert.deepEqual(getState().errors, errors);
  }
});

test("the plain warnings for the other ways a serial line stays down", () => {
  const lab = (extra, opts) => ({nodes: [
    {name: "R1", kind: "router", model: "R4321", ...extra}, {name: "R2", kind: "router", model: "R4321"}],
    links: [["R1:Serial0/1/0", "R2:Serial0/1/0", 1, {cable: "serial", ...opts}]]});
  const warned = spec => { getState().dirty = false; assert.equal(load(spec, []), true); return getState().errors; };
  const start = "Warning: The cable from R1 Serial0/1/0 to R2 Serial0/1/0 stays down: ";
  assert.deepEqual(warned(lab({}, {})), [start + "neither end is set as the DCE, the end that sets the clock."]);
  assert.deepEqual(warned(lab({}, {dce: "R1:Serial0/1/0"})), [start + "no clock rate on the DCE end R1 Serial0/1/0."]);
  assert.deepEqual(warned(lab({clockRate: {"Serial0/1/0": 64000}, encapsulation: {"Serial0/1/0": "ppp"}}, {dce: "R1:Serial0/1/0"})),
    [start + "encapsulation mismatch (R1 Serial0/1/0 ppp, R2 Serial0/1/0 hdlc)."]);
});
