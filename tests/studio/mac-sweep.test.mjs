// After every kind of change, the running network has the addresses a saved and reopened project has, and no other port's address moved.
import test from "node:test";
import assert from "node:assert/strict";
import {addNode, addLink, removeNode, renameNode, setAddress, setVlan} from "../../studio/src/editor.js";
import {Network} from "../../engine/src/network.js";

const storage = new Map();
globalThis.localStorage = new Proxy({getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k)}, {
  ownKeys: () => [...storage.keys()], getOwnPropertyDescriptor: () => ({enumerable: true, configurable: true})});
globalThis.window = {addEventListener: () => {}, __oprManualClock: true};
globalThis.location = {hash: "", pathname: "/", search: "", href: "http://x/"};
const store = await import("../../studio/src/store.js");
const {getState, load, edit, projectToFile, fileToProject, liveNetwork, configureDevice, deleteNode, undoDelete, addDevice} = store;

const start = {version: 1, name: "sweep", nodes: [
  {name: "SW1", kind: "switch", model: "L3-24"},
  {name: "R1", kind: "router", model: "R2", ifaces: {"GigabitEthernet0/0": "10.0.0.1/24"}},
  {name: "PC1", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.2/24"}},
  {name: "PC2", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.3/24"}},
], links: [["PC1:FastEthernet0", "SW1:GigabitEthernet1/0/1"], ["R1:GigabitEthernet0/0", "SW1:GigabitEthernet1/0/2"]]};

// every address, by device (its place in the project, so a rename keeps it) and port
const table = (net, spec) => {
  const out = {};
  spec.nodes.forEach(n => {
    const d = net.node(n.name);
    for (const i of Object.values(d.ifaces)) if (i.mac && !i.channel) out[`${n.name} ${i.name}`] = i.mac;
    if (d.stp) out[`${n.name} :stp`] = d.stp.mac;
    if (d.l3) { out[`${n.name} :bridge`] = d.l3mac; for (const i of Object.values(d.l3.ifaces)) out[`${n.name} l3 ${i.name}`] = i.mac; }
  });
  return out;
};
const reopened = () => fileToProject(projectToFile({spec: getState().spec, actions: [], layout: getState().pos, annotations: []})).spec;
const renamed = (t, from, to) => Object.fromEntries(Object.entries(t).map(([k, v]) => [k.startsWith(from + " ") ? to + k.slice(from.length) : k, v]));

test("console, dialogs, editor, rename, delete, undo and import keep the running and saved addresses the same", () => {
  assert.equal(load(start, [], "sweep"), true);
  let before = table(liveNetwork(), getState().spec);
  const step = (label, change, rename) => {
    assert.notEqual(change(), false, label);
    const now = table(liveNetwork(), getState().spec), saved = reopened();
    assert.deepEqual(now, table(Network.fromSpec(saved), saved), `${label}: running and reopened differ`);
    if (rename) before = renamed(before, ...rename);
    for (const [k, v] of Object.entries(before)) if (k in now) assert.equal(now[k], v, `${label}: ${k} moved`);
    assert.equal(new Set(Object.values(saved.nodes.flatMap(n => Object.values(n.macs ?? {})))).size, saved.nodes.flatMap(n => Object.values(n.macs ?? {})).length, label);
    before = {...before, ...now};
  };
  const send = (name, lines) => () => assert.equal(configureDevice(name, lines).error, "", lines.join("; "));
  const change = f => () => edit(f(getState().spec));
  step("VLAN interface from the console", send("SW1", ["interface vlan 1", "ip address 10.0.1.1 255.255.255.0"]));
  step("routed port from the console", send("SW1", ["interface GigabitEthernet1/0/5", "no switchport", "ip address 10.0.5.1 255.255.255.0"]));
  step("rename after them", () => edit(renameNode(getState().spec, "SW1", "CORE").spec), ["SW1", "CORE"]);
  step("pasted block", send("CORE", ["vlan 20", "exit", "interface vlan 20", "ip address 10.0.20.1 255.255.255.0", "exit", "interface GigabitEthernet1/0/6", "no switchport", "ip address 10.0.6.1 255.255.255.0"]));
  step("subinterface", send("R1", ["interface GigabitEthernet0/0.10", "encapsulation dot1Q 10", "ip address 10.0.10.1 255.255.255.0"]));
  step("spanning tree off and on", send("CORE", ["spanning-tree mode rapid-pvst"]));
  step("port VLAN dialog", change(s => setVlan(s, "CORE", "GigabitEthernet1/0/7", "20")));
  step("address dialog", change(s => setAddress(s, "R1", "GigabitEthernet0/1", "10.0.7.1/24")));
  step("add a switch", change(s => addNode(s, "switch", "SW2", "S24")));
  step("cable it", change(s => addLink(s, "SW2", "CORE")));
  step("add from the palette", () => { addDevice("host"); });
  step("change a model", change(s => ({...s, nodes: s.nodes.map(n => n.name === "SW2" ? {...n, model: "L3-24", macs: undefined} : n).map(n => JSON.parse(JSON.stringify(n))), links: s.links.filter(l => !l.some(r => r.startsWith("SW2:")))})));
  step("delete a device", () => deleteNode("PC1"));
  step("undo", () => { undoDelete(); });
  step("delete in the editor", change(s => removeNode(s, "PC2").spec));
  step("a change made on an older copy", change(s => ({...s, nodes: s.nodes.map(n => n.name === "CORE" ? {...n, macs: start.nodes[0].macs ?? {}} : n)})));
  step("import", () => load(reopened(), [], "again"));
});

test("a small device that changes between cable and Wi-Fi: the toolbar's Undo puts the cable and address back, with the same addresses", () => {
  const spec = {version: 1, name: "iot", nodes: [{name: "SW1", kind: "switch"}, {name: "Lamp1", kind: "host", model: "IOT-LAMP", ifaces: {FastEthernet0: "10.0.0.9/24"}}],
    links: [["Lamp1:FastEthernet0", "SW1:p1"]]};
  assert.equal(load(spec, [], "iot"), true);
  const lamp = () => getState().spec.nodes.find(n => n.name === "Lamp1"), wired = table(liveNetwork(), getState().spec)["Lamp1 FastEthernet0"];
  assert.equal(configureDevice("Lamp1", ["wifi ssid Shop psk bright-porch-24"]).error, "");
  assert.deepEqual([lamp().ifaces, getState().spec.links.length], [{Wlan0: "10.0.0.9/24"}, 0]);
  assert.equal(getState().deleteMsg, "Lamp1 now uses Wi-Fi: its cable was removed.");
  const radio = table(liveNetwork(), getState().spec)["Lamp1 Wlan0"];
  assert.ok(radio && radio !== wired);
  assert.equal(table(Network.fromSpec(reopened()), reopened())["Lamp1 Wlan0"], radio);
  assert.equal(undoDelete(), true);
  assert.deepEqual([lamp().ifaces, lamp().wifi, getState().spec.links.length], [{FastEthernet0: "10.0.0.9/24"}, undefined, 1]);
  assert.equal(table(liveNetwork(), getState().spec)["Lamp1 FastEthernet0"], wired);
  assert.equal(configureDevice("Lamp1", ["wifi ssid Shop psk bright-porch-24"]).error, "");
  assert.equal(table(liveNetwork(), getState().spec)["Lamp1 Wlan0"], radio);
});

test("copy keeps settings, delete and undo restore the same hardware and cable", () => {
  const {select, copyDevice, pasteDevice, undoLast, redoLast, moveNode, deleteLink} = store;
  load(start, [], "copy");
  select("PC1");
  assert.ok(copyDevice());
  assert.ok(pasteDevice());
  const {spec, selected} = getState();
  const original = spec.nodes.find(n => n.name === "PC1"), copy = spec.nodes.at(-1);
  assert.notEqual(selected, original.name);
  assert.deepEqual(copy.ifaces, original.ifaces);
  assert.notDeepEqual(copy.macs, original.macs);
  const old = getState().pos[selected];
  moveNode(selected, {x: 140, y: 160});
  deleteLink(0);
  deleteNode("PC1");
  assert.ok(undoLast());
  assert.deepEqual(getState().spec.nodes.find(n => n.name === "PC1"), original);
  assert.ok(undoLast());
  assert.deepEqual(getState().spec.links, spec.links);
  assert.ok(undoLast());
  assert.deepEqual(getState().pos[selected], old);
  assert.ok(redoLast());
  assert.deepEqual(getState().pos[selected], {x: 140, y: 160});
  assert.ok(redoLast());
  assert.ok(redoLast());
  assert.ok(!getState().spec.nodes.some(n => n.name === "PC1"));
});
