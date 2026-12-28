// The view stands at an old frame although every newer one is filtered out (28 Dec).
import test from "node:test";
import assert from "node:assert/strict";

const storage = new Map();
globalThis.localStorage = new Proxy({getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k)}, {
  ownKeys: () => [...storage.keys()], getOwnPropertyDescriptor: () => ({enumerable: true, configurable: true})});
globalThis.window = {addEventListener() {}, __oprManualClock: true};
globalThis.location = {hash: "", pathname: "/", search: "", href: "http://x/"};
globalThis.history = {state: null, replaceState() {}};
globalThis.document = {baseURI: "http://x/", querySelectorAll: () => []};
const store = await import("../../studio/src/store.js");
const {getState, load} = store;

const spec = {version: 1, name: "Old frame", nodes: [
  {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}},
  {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}},
], links: [["A:eth0", "B:eth0"]]};
const ping = () => { const c = store.deviceCli("A"); c.exec("ping 10.0.0.2"); c.close(); };
const HIDDEN = "Newer frames are hidden by the filters.";

test("an old frame is still called old when the filters hide every newer one", () => {
  assert.equal(load(spec, []), true);
  ping();
  assert.equal(store.oldFrameNote(getState()), "Press Follow newest to see the network now.");
  store.browse(getState().sim.steps.findIndex(st => st.kind === "icmp") - 1);   // the last ARP frame: only ICMP came later
  store.setFilter("icmp", false);
  assert.ok(getState().step >= 0 && getState().step < getState().sim.steps.length - 1);
  assert.equal(store.frameIsOld(getState()), true);
  assert.equal(store.oldFrameNote(getState()), HIDDEN);
});

test("following the newest shown frame says so when hidden ones came later", () => {
  assert.equal(load(spec, []), true);
  ping();
  for (const kind of [...getState().hidden]) store.setFilter(kind, true);
  store.setFilter("icmp", false);
  store.followLive();
  const S = getState();
  assert.ok(S.follow && S.step >= 0 && S.step < S.sim.steps.length - 1, "the newest frame shown is not the newest sent");
  assert.equal(store.frameIsOld(S), true);
  assert.equal(store.oldFrameNote(S), HIDDEN);
  store.setFilter("icmp", true);
  store.followLive();
  assert.equal(store.frameIsOld(getState()), false);
  assert.equal(store.oldFrameNote(getState()), "");
});
