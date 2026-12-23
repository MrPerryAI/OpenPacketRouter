// A project that routes on a layer 2 switch opens with a plain warning and is saved with everything it held.
import test from "node:test";
import assert from "node:assert/strict";

const storage = new Map();
globalThis.localStorage = new Proxy({getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k)}, {
  ownKeys: () => [...storage.keys()], getOwnPropertyDescriptor: () => ({enumerable: true, configurable: true})});
globalThis.window = {addEventListener: () => {}, __oprManualClock: true};
globalThis.location = {hash: "", pathname: "/", search: "", href: "http://x/"};
const {fileToProject, getState, load, projectToFile} = await import("../../studio/src/store.js");

const spec = {version: 1, nodes: [
  {name: "SW", kind: "switch", model: "S24", ifaces: {vlan10: "10.0.10.1/24", vlan20: "10.0.20.1/24"}, routes: [["10.9.0.0/24", "10.0.10.2"]]},
  {name: "A", kind: "host", ifaces: {FastEthernet0: "10.0.10.2/24"}, gw: "10.0.10.1"},
], links: [["A:FastEthernet0", "SW:FastEthernet0/1"]]};

test("opening it says what no longer works and keeps it all", () => {
  assert.equal(load(spec, [], "old"), true);
  assert.deepEqual(getState().errors, ["Warning: SW: an S24 works at layer 2 only and does not route between VLANs or ports. Use an L3-24 switch or a router."]);
  const saved = fileToProject(projectToFile({spec: getState().spec, actions: [], layout: getState().pos, annotations: []})).spec;
  // everything it held, and the hardware's addresses, which a saved project keeps
  assert.deepEqual(saved.nodes[0], {...spec.nodes[0], macs: {":bridge": "02:00:00:00:00:01", "FastEthernet0/1..24": "02:00:00:00:00:02", "GigabitEthernet0/1..2": "02:00:00:00:00:1a"}});
});
