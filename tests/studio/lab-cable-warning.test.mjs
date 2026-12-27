// A lab's own faulty cable is its exercise and is not announced; a student's cable with the same fault between other devices is.
import test from "node:test";
import assert from "node:assert/strict";
import * as ed from "../../studio/src/editor.js";

const storage = new Map();
globalThis.localStorage = new Proxy({getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k)}, {
  ownKeys: () => [...storage.keys()], getOwnPropertyDescriptor: () => ({enumerable: true, configurable: true})});
globalThis.window = {addEventListener: () => {}, __oprManualClock: true};
globalThis.location = {hash: "", pathname: "/", search: "", href: "http://x/"};
const store = await import("../../studio/src/store.js");

const faulty = (s, a, b) => ed.addLink(ed.addNode(ed.addNode(s, "switch", a), "switch", b), a, b, "p1", "p1", {cable: "straight"});
const warnings = () => store.getState().errors.join(" | ");

test("a student's cable with the lab's own fault on same-named ports is announced; the lab's own stays quiet, also after a rename", () => {
  assert.ok(store.load(faulty({version: 1, nodes: [], links: []}, "A", "B"), [], "lab", {labValue: "0"}));
  assert.doesNotMatch(warnings(), /stays down/);
  assert.ok(store.edit(faulty(store.getState().spec, "C", "D")));
  assert.match(warnings(), /from C p1 to D p1 stays down/);
  assert.doesNotMatch(warnings(), /from A p1/);
  const a = store.getState().spec.nodes.find(n => n.name === "A");
  assert.ok(store.editField(a, "name", "Z"));
  assert.doesNotMatch(warnings(), /from Z p1/);
});
