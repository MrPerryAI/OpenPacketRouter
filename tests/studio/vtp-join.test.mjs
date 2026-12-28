// VTP as a student sets it up in the Studio: a client set last gets the VLANs without waiting for the next periodic summary.
import test from "node:test";
import assert from "node:assert/strict";

const storage = new Map();
globalThis.localStorage = new Proxy({getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k)}, {
  ownKeys: () => [...storage.keys()], getOwnPropertyDescriptor: () => ({enumerable: true, configurable: true})});
globalThis.window = {addEventListener: () => {}, __oprManualClock: true};
globalThis.location = {hash: "", pathname: "/", search: "", href: "http://x/"};
const store = await import("../../studio/src/store.js");
const {getState, load, deviceCli, rerun} = store;

const type = (name, ...lines) => {
  const cli = deviceCli(name);
  for (const line of ["enable", "configure terminal", ...lines, "end"]) { const r = cli.exec(line); assert.doesNotMatch(r.output || "", /^%/m, line); if (r.changed) rerun(false); }
  cli.close();
};

test("two switches set up in the order of the guide: the client has VLAN 10 within seconds", () => {
  const sw = name => ({name, kind: "switch", model: "S2960", vlanDb: {}});
  load({version: 1, name: "vtp", nodes: [sw("SW1"), sw("SW2")], links: [["SW1:FastEthernet0/1", "SW2:FastEthernet0/1"]]}, [], "vtp");
  store.api.advance(60);
  type("SW1", "interface fa0/1", "switchport mode trunk", "exit", "vtp mode server", "vtp domain lab", "vlan 10", "name sales");
  store.api.advance(60);
  type("SW2", "interface fa0/1", "switchport mode trunk", "exit", "vtp mode client");
  store.api.advance(10);
  const two = getState().spec.nodes.find(n => n.name === "SW2");
  assert.equal(two.vtp.domain, "lab");
  assert.equal(two.vlanDb[10]?.name, "sales");
});
