// Text still being typed in a note is never lost, a note change does not cost an "undo delete", and the map's other pieces around notes.
import test from "node:test";
import assert from "node:assert/strict";

const storage = new Map(), handlers = {};
globalThis.localStorage = new Proxy({getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k)}, {
  ownKeys: () => [...storage.keys()], getOwnPropertyDescriptor: () => ({enumerable: true, configurable: true})});
globalThis.window = {addEventListener: (type, fn) => (handlers[type] ||= []).push(fn), __oprManualClock: true};
globalThis.location = {hash: "", pathname: "/", search: "", href: "http://x/"};
const store = await import("../../studio/src/store.js");
const {addAnnotation, addAnnotationInView, changeAnnotation, commitAnnotations, deleteLink, deleteNode, fileToProject, getState, load, newBlankProject, answerReplacement, projectToFile, saveProject, setMode, shareHash, loadShareHash, undoAnnotations, undoLast} = store;
setMode("sim");

const spec = {version: 1, name: "Guard", nodes: [
  {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}},
  {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}},
], links: [["A:eth0", "B:eth0"]]};
const layout = {A: {x: 100, y: 300}, B: {x: 300, y: 300}};
const open = () => { commitAnnotations(); storage.clear(); getState().dirty && (getState().dirty = false); assert.equal(load(spec, [], "", {keepHash: true, layout}), true); };
const texts = () => getState().annotations.map(a => a.text);
const fire = type => { const e = {prevented: false, preventDefault() { this.prevented = true; }}; for (const fn of handlers[type] || []) fn(e); return e.prevented; };
const autosaved = () => [...storage].filter(([k]) => k.startsWith("studio-recovery:")).flatMap(([, v]) => JSON.parse(v))
  .sort((a, b) => b.time - a.time || Number(!!b.draft) - Number(!!a.draft));
const savedNote = () => { const id = addAnnotation("note", {x: 10, y: 10}); changeAnnotation(id, {text: "first"}); commitAnnotations(); return id; };

async function save() {
  let written = null;
  globalThis.window.oprDesktop = {saveProject: async text => { written = text; return true; }};
  await saveProject();
  delete globalThis.window.oprDesktop;
  return written;
}

test("text typed and not yet left marks the project, warns on closing and is in the recovery copy", async () => {
  open();
  const id = savedNote();
  await save();
  assert.equal(getState().dirty, false);
  changeAnnotation(id, {text: "typed, field not left"});
  assert.equal(getState().dirty, true);
  assert.equal(fire("beforeunload"), true);
  fire("pagehide");
  assert.match(autosaved()[0].contents, /typed, field not left/);
});

test("the recovery copy is written shortly after typing stops, without filling the history", async () => {
  open();
  const id = savedNote(), before = autosaved().length;
  for (const text of ["a", "ab", "abc"]) changeAnnotation(id, {text});
  await new Promise(r => setTimeout(r, 900));
  changeAnnotation(id, {text: "abcd"});
  await new Promise(r => setTimeout(r, 900));
  assert.match(autosaved()[0].contents, /abcd/);
  assert.equal(autosaved().length, before + 1);
  commitAnnotations();
  assert.equal(autosaved().length, before + 1);
  undoAnnotations();
  assert.deepEqual(texts(), ["first"], "one edit is one undo step");
});

test("saving and sharing include text still being typed, and the edit stays one undo step", async () => {
  open();
  const id = savedNote();
  changeAnnotation(id, {text: "half"});
  assert.deepEqual(fileToProject(await save()).annotations.map(a => a.text), ["half"]);
  changeAnnotation(id, {text: "half done"});
  assert.equal(getState().dirty, true);
  const hash = await shareHash();
  commitAnnotations();
  undoAnnotations();
  assert.deepEqual(texts(), ["first"]);
  open();
  assert.equal(await loadShareHash(hash), true);
  assert.deepEqual(texts(), ["half done"]);
});

test("switching projects while typing asks first and keeps the text in the recovery copy", () => {
  open();
  changeAnnotation(savedNote(), {text: "before switching"});
  newBlankProject();
  assert.ok(getState().replacement, "asks before replacing");
  answerReplacement(true);
  assert.equal(getState().spec.nodes.length, 0);
  assert.ok(autosaved().some(e => e.contents.includes("before switching")));
});

test("typing back to the saved text leaves nothing to save", async () => {
  open();
  const id = savedNote();
  await save();
  changeAnnotation(id, {text: "firstx"});
  changeAnnotation(id, {text: "first"});
  commitAnnotations();
  assert.equal(getState().dirty, false);
});

for (const [what, remove, count] of [["cable", () => deleteLink(0), () => getState().spec.links.length], ["device", () => deleteNode("B"), () => getState().spec.nodes.length]]) {
  test(`a deleted ${what} can still be brought back after notes change, newest change undone first`, () => {
    open();
    savedNote();
    const before = count();
    remove();
    assert.equal(count(), before - 1);
    const id = addAnnotation("note", {x: 500, y: 10});
    changeAnnotation(id, {text: "x"});
    commitAnnotations();
    assert.ok(getState().undoDelete, "Undo delete is still offered");
    assert.equal(undoLast(), true);   // the typing
    assert.equal(undoLast(), true);   // the new note
    assert.equal(count(), before - 1);
    assert.equal(undoLast(), true);   // the delete
    assert.equal(count(), before);
    assert.deepEqual(texts(), ["first"]);
    assert.equal(undoLast(), true);   // the note made before the delete
    assert.deepEqual(texts(), [""].slice(0, texts().length));
  });
  test(`Undo delete for a ${what} keeps the notes as they are now`, () => {
    open();
    const id = savedNote(), before = count();
    remove();
    changeAnnotation(id, {text: "changed after"});
    commitAnnotations();
    assert.equal(store.undoDelete(), true);
    assert.equal(count(), before);
    assert.deepEqual(texts(), ["changed after"]);
  });
}

test("a new box does not put its label under a device or another box", () => {
  open();
  store.setViewCorner(() => ({x: 80, y: 270}));   // the label would fall on device A
  addAnnotationInView("box");
  addAnnotationInView("box");
  const boxes = getState().annotations;
  const covered = b => Object.values(layout).some(p => p.x + 40 > b.x + 8 && p.x - 40 < b.x + 90 && p.y + 30 > b.y && p.y - 30 < b.y + 22);
  assert.equal(boxes.some(covered), false, JSON.stringify(boxes));
  assert.ok(Math.abs(boxes[0].x - boxes[1].x) >= 200 || Math.abs(boxes[0].y - boxes[1].y) >= 36);
});

test("the desktop's Web Browser never loads another server's page for a name", async () => {
  const {resolveForBrowser} = await import("../../studio/src/web-address.js");
  assert.equal(load({version: 1, nodes: [
    {name: "PC", kind: "host", ifaces: {eth0: "10.0.0.10/24"}, nameServer: "10.0.0.53"},
    {name: "DNS", kind: "server", ifaces: {eth0: "10.0.0.53/24"}, services: {dns: {"six.lan": "2001:db8:1::80", "four.lan": "10.0.0.53"}, tcp: {"80": "http"}}},
  ], links: [["PC:eth0", "DNS:eth0"]]}, [], "", {keepHash: true}), true);
  assert.deepEqual(resolveForBrowser("PC", "four.lan"), {ip: "10.0.0.53"});
  assert.deepEqual(resolveForBrowser("PC", "six.lan"), {error: "six.lan has an IPv6 address; web pages over IPv6 are not simulated."});
  assert.match(resolveForBrowser("PC", "none.lan").error, /none\.lan/);
});

test("another tab's draft survives edits and history rotation", async () => {
  open();
  const id = savedNote();
  changeAnnotation(id, {text: "unfinished in first tab"});
  fire("pagehide");
  const other = await import("../../studio/src/store.js?second");
  other.setMode("sim");
  other.load(spec, [], "", {layout, keepHash: true, id: getState().autosaves[0].id});
  const note = other.addAnnotation("note", {x: 20, y: 20});
  for (let i = 0; i < 8; i++) {
    other.changeAnnotation(note, {text: "second " + i});
    other.commitAnnotations();
  }
  assert.ok(autosaved().some(a => a.contents.includes("unfinished in first tab")));
});

function recoverNote() {
  open();
  changeAnnotation(savedNote(), {text: "in progress"});
  handlers.pagehide[0]();
  const entry = getState().autosaves.find(a => a.draft);
  // Simulate reopening with no active editor.
  const snapshot = new Map(storage);
  commitAnnotations();
  for (const [k,v] of snapshot) storage.set(k,v);
  getState().dirty = false;
  store.restoreAutosave(entry);
  return getState().annotations[0].id;
}

test("restoring a note retires its copy only after a successful write", () => {
  const id = recoverNote();
  changeAnnotation(id, {text: "in progress now"});
  const original = globalThis.localStorage;
  try {
    globalThis.localStorage = new Proxy(original, {get: (o,k) => k === "setItem" ? () => { throw Error("full"); } : o[k]});
    commitAnnotations();
    assert.ok(autosaved().some(a => a.draft));
    assert.ok(autosaved().some(a => !a.draft && a.contents.includes("first")));
    assert.match(getState().projectMsg, /save/i);
  } finally { globalThis.localStorage = original; }
  changeAnnotation(id, {text: "in progress done"});
  commitAnnotations();
  assert.ok(autosaved().some(a => !a.draft && a.contents.includes("in progress done")));
  assert.ok(!autosaved().some(a => a.draft));
});

test("a full draft list protects existing copies", () => {
  open();
  const id = savedNote(), entry = autosaved()[0];
  for (let i = 0; i < 10; i++) storage.set("studio-recovery:draft:" + i, JSON.stringify([{...entry, draft: true, time: i}]));
  const before = new Map(storage);
  changeAnnotation(id, {text: "more"});
  handlers.pagehide[0]();
  assert.deepEqual(storage, before);
  assert.match(getState().projectMsg, /save/i);
});

test("finishing unchanged restored text stores a normal copy", () => {
  recoverNote();
  store.finishNote();
  assert.equal(autosaved().filter(a => a.draft).length, 0);
  assert.ok(autosaved().some(a => a.contents.includes("in progress")));
});

test("discard only removes the selected version of an unfinished note", () => {
  open();
  const id = savedNote();
  changeAnnotation(id, {text: "old"});
  handlers.pagehide[0]();
  const old = getState().autosaves.find(a => a.draft);
  changeAnnotation(id, {text: "new"});
  handlers.pagehide[0]();
  store.discardDraft(old);
  const latest = getState().autosaves.find(a => a.draft);
  assert.equal(latest.preview, "new");
  store.discardDraft(latest);
  assert.ok(!autosaved().some(a => a.draft));
  assert.ok(autosaved().some(a => a.contents.includes("first")));
});
