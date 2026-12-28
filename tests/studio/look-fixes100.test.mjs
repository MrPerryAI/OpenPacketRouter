// Faults 1, 2 and 3 of the quality of service look (28 Dec).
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
const store = await import("../../studio/src/store.js");
const {getState, load} = store;

test("a discarding port is drawn and named as a blocked one", async () => {
  const {PORT_GLYPH, portWords} = await import("../../studio/src/portLook.js");
  assert.equal(PORT_GLYPH.discarding, PORT_GLYPH.blocking);
  assert.equal(portWords("discarding"), "blocked");
  assert.equal(portWords("forwarding"), "forwarding");
  const css = await readFile(new URL("../../studio/src/style.css", import.meta.url), "utf8");
  const rules = css.split("\n").filter(line => line.startsWith(".port-dot") && line.includes(".port-dot.blocking"));
  assert.ok(rules.length && rules.every(line => line.includes(".port-dot.discarding")), rules.join("\n"));
});

const spec = {version: 1, name: "Old frame", nodes: [
  {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}},
  {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}},
  {name: "PH1", kind: "host", model: "IP-PHONE"},
], links: [["A:eth0", "B:eth0"]]};

test("a frame that newer ones have followed is known as an old one", () => {
  assert.equal(load(spec, []), true);
  assert.equal(store.frameIsOld(getState()), false);
  const c = store.deviceCli("A"); c.exec("ping 10.0.0.2"); c.close();
  assert.equal(getState().follow, false);
  assert.ok(getState().step >= 0 && getState().step < getState().sim.steps.length - 1, "the view stands at the ping's first frame");
  assert.equal(store.frameIsOld(getState()), true);
  store.followLive();
  assert.equal(store.frameIsOld(getState()), false);
});

test("an IP phone's window opens on the Phone tab, unless one was chosen", () => {
  const tab = () => getState().deviceWindows.at(-1).tab;
  assert.equal(load(spec, []), true);
  store.openDeviceDefault("PH1");
  assert.equal(store.startTab(store.getState().spec.nodes[2], tab(), ["Physical", "Phone", "Desktop"]), "Phone");
  store.openDeviceWindow("PH1", "CLI");
  store.openDeviceDefault("PH1");
  assert.equal(tab(), "CLI", "the tab already chosen stays");
  store.openDeviceDefault("A");
  assert.equal(tab(), "Desktop");
});

test("a phone's IP configuration tells its address, not that it has no cable", async () => {
  const {phoneAddressText} = await import("../../studio/src/portLook.js");
  assert.equal(phoneAddressText({ip: "10.35.1.2", prefix: 24}), "This phone gets its address by DHCP. It has 10.35.1.2/24.");
  assert.equal(phoneAddressText({ip: null}), "This phone gets its address by DHCP. It has none yet.");
  assert.equal(phoneAddressText(undefined), "This phone gets its address by DHCP. It has none yet.");
});
