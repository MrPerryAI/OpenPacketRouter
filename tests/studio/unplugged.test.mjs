// Settings put aside for a port without a cable go wherever the project goes: Undo and Redo, a share link, a new name, a copy.
import test from "node:test";
import assert from "node:assert/strict";
import * as ed from "../../studio/src/editor.js";

const storage = new Map();
globalThis.localStorage = new Proxy({getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k)}, {
  ownKeys: () => [...storage.keys()], getOwnPropertyDescriptor: () => ({enumerable: true, configurable: true})});
globalThis.window = {addEventListener: () => {}, __oprManualClock: true};
globalThis.location = {hash: "", pathname: "/", search: "", href: "http://x/"};
const store = await import("../../studio/src/store.js");

const SET = {descriptions: "lab bench", portSecurity: {max: 2}};
const spec = () => ({version: 1, nodes: [{name: "SW1", kind: "switch", descriptions: {p2: SET.descriptions}, portSecurity: {p2: SET.portSecurity}, vlans: {p2: {access: 1}}},
  {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}], links: [["B:eth0", "SW1:p2"]]});
const sw = (name = "SW1") => store.getState().spec.nodes.find(n => n.name === name);
const has = (name = "SW1") => { assert.equal(sw(name).descriptions?.p2, SET.descriptions); assert.equal(sw(name).portSecurity?.p2?.max, 2); };
const aside = (name = "SW1") => { assert.ok(sw(name).unplugged?.p2, "put aside"); assert.equal(sw(name).descriptions, undefined); };
const cable = (name = "SW1") => assert.ok(store.edit(ed.addLink(store.getState().spec, "B", name, "eth0", "p2"), store.getState().actions, true));
const open = () => { assert.ok(store.load(spec(), [], "t"), JSON.stringify(store.getState().errors)); store.deleteLink(0); aside(); };

test("Undo and Redo", () => {
  open();
  assert.ok(store.undoLast()); has(); assert.equal(sw().unplugged, undefined);
  assert.ok(store.redoLast()); aside();
  cable(); has();
});

test("a share link", async () => {
  open();
  const hash = await store.shareHash();
  assert.ok(store.load(spec(), [], "other"));
  await store.loadShareHash(hash);
  aside(); cable(); has();
});

test("a new name", () => {
  open();
  assert.ok(store.editField(sw(), "name", "CORE"));
  aside("CORE"); cable("CORE"); has("CORE");
});

test("duplicate, and cut and paste", () => {
  open();
  store.select("SW1");
  assert.ok(store.duplicateDevice());
  const copy = store.getState().spec.nodes.find(n => n.kind === "switch" && n.name !== "SW1").name;
  aside(copy); cable(copy); has(copy); aside();
  open();
  store.select("SW1");
  assert.ok(store.cutDevice());
  assert.ok(store.pasteDevice());
  aside(); cable(); has();
});
