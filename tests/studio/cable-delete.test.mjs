// A cable can always be deleted, and Undo brings back the identical project: every built-in lab, and the settings a port
// that exists only through its cable takes with it.
import test from "node:test";
import assert from "node:assert/strict";
import {isDeepStrictEqual} from "node:util";
import {readFileSync, readdirSync, existsSync} from "node:fs";
import * as ed from "../../studio/src/editor.js";
import {validateSpec} from "../../engine/src/spec.js";

const storage = new Map();
globalThis.localStorage = new Proxy({getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k)}, {
  ownKeys: () => [...storage.keys()], getOwnPropertyDescriptor: () => ({enumerable: true, configurable: true})});
globalThis.window = {addEventListener: () => {}, __oprManualClock: true};
globalThis.location = {hash: "", pathname: "/", search: "", href: "http://x/"};
const store = await import("../../studio/src/store.js");
let saved;
globalThis.window.oprDesktop = {saveProject: contents => { saved = contents; return {canceled: true}; }};
/** The project as Save would write it now. */
const project = async () => { saved = null; await store.saveProject(); assert.ok(saved, "the project was written"); return JSON.parse(saved); };

const root = new URL("../../examples/", import.meta.url);
const read = url => JSON.parse(readFileSync(url, "utf8"));
const labs = readdirSync(root).filter(id => existsSync(new URL(`${id}/spec.json`, root)));
const valid = (spec, what) => { const v = validateSpec(spec); assert.ok(v.ok, `${what}: ${v.errors[0]?.message}`); return spec; };

test("every built-in lab: each cable and each device can be deleted, and Undo restores the identical project", async () => {
  assert.ok(labs.length > 100);
  const failures = [];
  for (const id of labs) {
    const actions = existsSync(new URL(`${id}/actions.json`, root)) ? read(new URL(`${id}/actions.json`, root)) : [];
    assert.ok(store.load(read(new URL(`${id}/spec.json`, root)), actions, id), id);
    const before = await project(), {links, nodes} = store.getState().spec;
    const tries = [...links.map((l, i) => [`cable ${l[0]} to ${l[1]}`, () => store.deleteLink(i), s => s.links.length === links.length - 1]),
      ...nodes.map(n => [`device ${n.name}`, () => store.deleteNode(n.name), s => !s.nodes.some(x => x.name === n.name)])];
    for (const [what, remove, gone] of tries) {
      remove();
      if (!gone(store.getState().spec)) { failures.push(`${id}: ${what} stays: ${JSON.stringify(store.getState().errors).slice(0, 200)}`); continue; }
      if (!store.undoDelete() || !isDeepStrictEqual(await project(), before)) { failures.push(`${id}: Undo after deleting ${what} differs`); break; }
    }
  }
  assert.deepEqual(failures, []);
});

// Two devices without a hardware model, joined by every cable that can join them.
const KINDS = ["switch", "router", "host", "server", "hub", "modem", "cloud"];
const CABLES = ["auto", "straight", "crossover", "fiber", "dac", "serial", "coax", "phone", "catv", "cellular", "rollover"];
function* pairs() {
  for (const a of KINDS) for (const b of KINDS) for (const cable of CABLES) {
    let spec;
    try { spec = ed.addLink(ed.addNode(ed.addNode({version: 1, nodes: [], links: []}, a, "A"), b, "B"), "A", "B", undefined, undefined, {cable}); } catch { continue; }
    if (validateSpec(spec).ok) yield {spec, what: `${a} to ${b}, ${cable}`};
  }
}

test("devices without a model: whatever cable joins them can be deleted, retyped and deleted, or go with a device", () => {
  let n = 0;
  for (const {spec, what} of pairs()) {
    n++;
    valid(ed.removeLink(spec, 0), `${what}: delete`);
    for (const name of ["A", "B"]) valid(ed.removeNode(spec, name).spec, `${what}: delete ${name}`);
    for (const to of CABLES) {
      let next;
      try { next = ed.setCable(spec, 0, to); } catch { continue; }
      if (validateSpec(next).ok) valid(ed.removeLink(next, 0), `${what}, then ${to}: delete`);
    }
  }
  assert.ok(n > 100);
});

// Every setting of one port of a switch without a model that the network file accepts only while the port has a cable.
const SETTINGS = {
  media: {media: {p1: "fiber"}},
  "speed and duplex": {ethernet: {p1: {speed: 100, duplex: "full"}}},
  description: {descriptions: {p1: "uplink"}},
  "storm control": {stormControl: {p1: {broadcast: {pps: 100}}}},
  "port security": {portSecurity: {p1: {max: 2}}},
  "port options": {portOptions: {p1: {protected: true}}},
  guards: {stp: {bpduGuard: {p1: true}, rootGuard: {p1: true}, loopGuard: {p1: true}}},
  "fixed MAC address": {staticMacs: [{mac: "02:00:00:00:00:01", vlan: 1, port: "p1"}]},
  "DHCP snooping": {dhcpSnooping: {trusted: ["p1"], rateLimit: {p1: 10}}},
  "ARP inspection": {dhcpSnooping: {ipSourceGuard: ["p1"], arpInspection: {vlans: [1], trusted: ["p1"], limit: {p1: 10}}}},
  "802.1X": {dot1x: {system: true, ports: {p1: {pae: "authenticator", control: "auto"}}}},
  "LLDP direction": {lldp: {}, lldpPorts: {p1: ["transmit"]}},
  "port-channel": {channels: {Po1: {ports: ["p1"]}}},
  "mirroring source": {monitor: {1: {sources: {p1: "both"}}}},
  "mirroring destination": {monitor: {1: {sources: {p2: "both"}, destination: "p1"}}},
  "routed port": {ifaces: {p1: "10.0.0.1/24"}},
  "routed port with routing": {ifaces: {p1: "10.0.0.1/24"}, bandwidth: {p1: 1000}, arpTimeout: {p1: 60}, ospf: {networks: ["p1"], interfaces: {p1: {cost: 5}}}},
};
const twoSwitches = extra => ({version: 1, nodes: [{name: "A", kind: "switch", ...structuredClone(extra)}, {name: "B", kind: "switch", ...(extra.media ? structuredClone({media: extra.media}) : {})}],
  links: [["A:p1", "B:p1"], ["A:p2", "B:p2"]]});

for (const [what, settings] of Object.entries(SETTINGS)) test(`${what} on a port goes with its cable, and Undo brings it back`, async () => {
  const spec = valid(twoSwitches(settings), "the start"), text = JSON.stringify(spec);
  valid(ed.removeLink(spec, 0), "delete the cable");
  valid(ed.removeNode(spec, "B").spec, "delete the other switch");
  assert.equal(JSON.stringify(spec), text, "editing left its argument alone");
  assert.ok(store.load(spec, [], what), JSON.stringify(store.getState().errors));
  const before = await project();
  store.deleteLink(0);
  assert.equal(store.getState().spec.links.length, 1, JSON.stringify(store.getState().errors));
  assert.ok(store.undoDelete());
  assert.deepStrictEqual(await project(), before);
});

// A real switch keeps a port's settings when its cable is pulled.
const KEPT = Object.keys(SETTINGS).filter(what => !["media", "speed and duplex", "routed port", "routed port with routing"].includes(what));
const byName = spec => ({nodes: spec.nodes, links: spec.links.map(l => JSON.stringify(l)).sort()});
for (const what of KEPT) test(`${what} comes back when the same port is cabled again`, () => {
  const spec = valid(twoSwitches(SETTINGS[what]), "the start");
  const again = valid(ed.addLink(ed.removeLink(spec, 0), "A", "B", "p1", "p1"), "cabled again");
  assert.deepStrictEqual(byName(again), byName(spec));
});

test("BPDU guard comes back with the cable in the stp-guards lab, and a setting that no longer fits is left out", () => {
  const lab = read(new URL("stp-guards/spec.json", root));
  const i = lab.links.findIndex(l => l[0] === "SW1:p2" || l[1] === "SW1:p2"), [a, b] = lab.links[i].map(r => r.split(":"));
  const again = valid(ed.addLink(ed.removeLink(lab, i), a[0], b[0], a[1], b[1]), "cabled again");
  assert.equal(again.nodes.find(n => n.name === "SW1").stp.bpduGuard.p2, true);
  // mirroring set up on another port meanwhile: the old role of p1 must not stop the cable
  const spec = twoSwitches(SETTINGS["mirroring destination"]), cut = ed.removeLink(spec, 0);
  cut.nodes[0].monitor = {2: {sources: {p2: "both"}, destination: "p3"}};
  cut.links.push(["A:p3", "B:p3"]);
  valid(cut, "meanwhile");
  valid(ed.addLink(cut, "A", "B", "p1", "p1"), "cabled again");
});
