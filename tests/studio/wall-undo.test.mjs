// A wall moved or resized on the map can be put back, with the same Undo as a deletion.
import test from "node:test";
import assert from "node:assert/strict";

const storage = new Map();
globalThis.localStorage = new Proxy({getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k)}, {
  ownKeys: () => [...storage.keys()], getOwnPropertyDescriptor: () => ({enumerable: true, configurable: true})});
globalThis.window = {addEventListener: () => {}, __oprManualClock: true};
globalThis.location = {hash: "", pathname: "/", search: "", href: "http://x/"};
const {getState, load, changeWall, removeWall, undoLast} = await import("../../studio/src/store.js");

const wall = {x: 10, y: 10, w: 20, h: 15}, other = {x: 60, y: 10, w: 5, h: 5};
const start = {version: 1, name: "walls", nodes: [{name: "PC1", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.2/24"}}], links: [], walls: [wall, other]};

test("Ctrl+Z puts a moved wall back where it was, however many arrow keys moved it", () => {
  assert.equal(load(start, [], "walls"), true);
  changeWall(0, {...wall, x: 12});
  changeWall(0, {...wall, x: 14});
  assert.equal(getState().undoDelete?.button, "Undo wall change");
  assert.equal(undoLast(), true);
  assert.deepEqual(getState().spec.walls, [wall, other]);
  assert.equal(getState().undoDelete, null);
});

test("a change to another wall, or a deletion, is its own step; a change that changes nothing offers none", () => {
  assert.equal(load(start, [], "walls"), true);
  changeWall(0, {...wall});
  assert.equal(getState().undoDelete, null);
  changeWall(0, {...wall, w: 30});
  changeWall(1, {...other, y: 30});
  undoLast();
  assert.deepEqual(getState().spec.walls, [{...wall, w: 30}, other]);
  removeWall(1);
  assert.equal(getState().undoDelete.button, undefined);
  undoLast();
  assert.deepEqual(getState().spec.walls, [{...wall, w: 30}, other]);
});
