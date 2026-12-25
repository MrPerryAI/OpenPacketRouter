// The Actions hint is about the script a project came with, not about the tests a student sends.
import test from "node:test";
import assert from "node:assert/strict";

const storage = new Map();
globalThis.localStorage = new Proxy({getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k)}, {
  ownKeys: () => [...storage.keys()], getOwnPropertyDescriptor: () => ({enumerable: true, configurable: true})});
globalThis.window = {addEventListener: () => {}, __oprManualClock: true};
globalThis.location = {hash: "", pathname: "/", search: "", href: "http://x/"};
globalThis.FileReader = class { readAsText(f) { f.text().then(t => { this.result = t; this.onload(); }); } };
const {getState, load, addPdu, addEvent, setActionAt, openActionsFile, showActionsHint, editField, undoLast, redoLast} = await import("../../studio/src/store.js");

const net = {version: 1, nodes: [
  {name: "A", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.1/24"}},
  {name: "B", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.2/24"}},
], links: [["A:FastEthernet0", "B:FastEthernet0"]]};
const test_ = () => assert.ok(addPdu({src: "A", dst: "10.0.0.2", destination: "B", proto: "ping"}));

test("sending a test packet in a lab whose script only waits does not bring the hint up", () => {
  load(net, [{do: "wait", seconds: 1}], "lab");
  assert.equal(showActionsHint(getState()), false);
  test_();
  assert.ok(addEvent({kind: "down", end: "A:FastEthernet0", at: ""}));
  assert.equal(showActionsHint(getState()), false);
});

test("a scripted project keeps the hint, also after a start time is changed", async () => {
  load(net, [{do: "ping", src: "A", dst: "10.0.0.2"}], "demo");
  assert.equal(showActionsHint(getState()), true);
  assert.ok(setActionAt(0, "30"));
  assert.equal(showActionsHint(getState()), true);
  load(net, [], "empty");
  assert.equal(showActionsHint(getState()), false);
  await openActionsFile(new File([JSON.stringify([{do: "ping", src: "B", dst: "10.0.0.1"}])], "a.actions.json"));
  assert.equal(showActionsHint(getState()), true);
});

test("renaming a device keeps the hint of a scripted project, also after undo and redo", () => {
  load(net, [{do: "ping", src: "A", dst: "10.0.0.2"}], "demo");
  const node = name => getState().spec.nodes.find(n => n.name === name);
  for (const [old, name] of [["B", "Printer"], ["A", "Laptop"]]) {
    assert.ok(editField(node(old), "name", name));
    assert.equal(showActionsHint(getState()), true, name);
  }
  assert.equal(getState().actions[0].src, "Laptop");
  undoLast(); assert.equal(showActionsHint(getState()), true, "after undo");
  redoLast(); assert.equal(showActionsHint(getState()), true, "after redo");
  load(net, [], "empty"); test_();
  assert.ok(editField(node("B"), "name", "Printer"));
  assert.equal(showActionsHint(getState()), false, "a student's own test stays without a hint");
});
