// Text notes and boxes on the map: stored in the project file and share links, never part of the network.
import test from "node:test";
import assert from "node:assert/strict";
import {addAnnotation, changeAnnotation, commitAnnotations, fileToProject, getState, load, projectToFile, redoAnnotations, removeAnnotation, specJson, undoAnnotations, loadShareHash, shareHash, setMode} from "../../studio/src/store.js";
import {cleanAnnotations, MAX_ITEMS, MAX_TEXT, MAX_LABEL} from "../../studio/src/annotations.js";

globalThis.location ??= {hash: "", pathname: "/", search: "", href: "http://x/"};
setMode("sim");   // no running clock: the test process can end
const spec = {version: 1, name: "Two hosts", nodes: [
  {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}},
  {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}
], links: [["A:eth0", "B:eth0"]]};
const layout = {A: {x: 100, y: 100}, B: {x: 300, y: 100}};
const open = (extra = {}) => assert.equal(load(spec, [], "", {keepHash: true, layout, ...extra}), true);
const items = () => getState().annotations.map(({id, ...a}) => a);

test("a note and a box are added, edited, removed, undone and redone", () => {
  open();
  const before = specJson();
  const note = addAnnotation("note", {x: 50, y: 60});
  const box = addAnnotation("box", {x: 80, y: 70});
  changeAnnotation(note, {text: "Core switch\nRack 2"}); commitAnnotations();
  changeAnnotation(box, {label: "Office", color: "blue", w: 300, h: 150}); commitAnnotations();
  assert.deepEqual(items(), [{type: "note", x: 50, y: 60, text: "Core switch\nRack 2"}, {type: "box", x: 80, y: 70, w: 300, h: 150, label: "Office", color: "blue"}]);
  removeAnnotation(note);
  assert.equal(items().length, 1);
  assert.equal(undoAnnotations(), true);
  assert.equal(items().length, 2);
  undoAnnotations();
  assert.equal(items()[1].label, "");
  assert.equal(redoAnnotations(), true);
  assert.equal(items()[1].label, "Office");
  assert.equal(specJson(), before, "the network is unchanged");
  assert.equal(getState().dirty, true);
});

test("several changes before a commit are one undo step", () => {
  open();
  const id = addAnnotation("note", {x: 0, y: 0});
  for (const text of ["a", "ab", "abc"]) changeAnnotation(id, {text});
  commitAnnotations();
  undoAnnotations();
  assert.equal(items()[0].text, "");
  redoAnnotations();
  assert.equal(items()[0].text, "abc");
});

test("the project file keeps notes beside the layout, and older files are unchanged", () => {
  const plain = JSON.parse(projectToFile({spec, actions: [], layout}));
  assert.equal("annotations" in plain, false);
  const annotations = [{type: "note", x: 5, y: 6, text: "<img src=x onerror=alert(1)>"}];
  const file = projectToFile({spec, actions: [], layout, annotations});
  assert.deepEqual(JSON.parse(file).layout, layout, "the layout holds device positions only, so older versions still open the file");
  assert.deepEqual(fileToProject(file).annotations, annotations);
  open({annotations: fileToProject(file).annotations});
  assert.deepEqual(items(), annotations);
  assert.equal(getState().dirty, false);
  open();
  assert.deepEqual(items(), []);
});

test("notes from an unknown file are bounded and bad items are dropped", () => {
  const many = Array.from({length: MAX_ITEMS + 20}, (_, i) => ({type: "note", x: i, y: 0, text: "n"}));
  assert.equal(cleanAnnotations(many).length, MAX_ITEMS);
  const [note, box] = cleanAnnotations([
    null, 7, {type: "script", x: 1, y: 1}, {type: "note", x: "1", y: 2}, {type: "note", x: Infinity, y: 2},
    {type: "note", x: 1, y: 2, text: "z".repeat(MAX_TEXT + 50), color: "url(evil)", extra: 1},
    {type: "box", x: 1e9, y: -1e9, w: 1, h: 1e9, label: {toString: null}},
  ]);
  assert.equal(note.text.length, MAX_TEXT);
  assert.equal("color" in note || "extra" in note, false);
  assert.deepEqual(box, {type: "box", x: 4000, y: -4000, w: 40, h: 2000, label: ""});
  assert.equal(cleanAnnotations([{type: "box", x: 0, y: 0, w: 50, h: 50, label: "y".repeat(200)}])[0].label.length, MAX_LABEL);
  assert.deepEqual(cleanAnnotations("notes"), []);
  open();
  for (let i = 0; i < MAX_ITEMS; i++) addAnnotation("note", {x: 1, y: 1});
  assert.equal(addAnnotation("note", {x: 1, y: 1}), null);
  assert.equal(getState().annotations.length, MAX_ITEMS);
});

test("a share link carries notes", async () => {
  open();
  addAnnotation("box", {x: 10, y: 20});
  const hash = await shareHash();
  open();
  assert.equal(await loadShareHash(hash), true);
  assert.deepEqual(items(), [{type: "box", x: 10, y: 20, w: 260, h: 160, label: ""}]);
});
