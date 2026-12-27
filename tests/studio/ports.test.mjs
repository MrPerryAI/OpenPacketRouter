// studio/src/ports.js (the port list behind the front panel and the cable port picker) and the model-aware editor.
//   node --test tests/studio/ports.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {portsOf, linkAt, cableFault, reasonText} from "../../studio/src/ports.js";
import * as ed from "../../studio/src/editor.js";
import {loadSpec, validateSpec} from "../../engine/src/spec.js";

const spec = () => ({version: 1, nodes: [
  {name: "SW1", kind: "switch", model: "S24", autoMdix: false, blocked: ["FastEthernet0/7"]},
  {name: "PC1", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.1/24"}}, {name: "PC2", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.2/24"}},
  {name: "R1", kind: "router", model: "R2", ifaces: {"GigabitEthernet0/1": "10.0.0.254/24", "Serial0/1/0": "10.9.0.1/30"}, clockRate: {"Serial0/1/0": 64000}},
  {name: "R3", kind: "router", model: "R2", ifaces: {"Serial0/1/0": "10.9.0.2/30"}}],
  links: [["PC1:FastEthernet0", "SW1:FastEthernet0/1"], ["PC2:FastEthernet0", "SW1:FastEthernet0/5", 1, {cable: "crossover"}], ["R1:GigabitEthernet0/1", "SW1:FastEthernet0/24"],
    ["R1:Serial0/1/0", "R3:Serial0/1/0", 1, {cable: "serial", dce: "R1:Serial0/1/0"}]]});
const by = rows => Object.fromEntries(rows.map(r => [r.name, r]));

test("portsOf lists every port of a model, cabled or not, in the model's order", () => {
  const s = spec(), rows = portsOf(s.nodes[0], s);
  assert.equal(rows.length, 26);
  assert.deepEqual(rows.slice(0, 2).map(r => [r.name, r.short]), [["FastEthernet0/1", "Fa0/1"], ["FastEthernet0/2", "Fa0/2"]]);
  const p = by(rows);
  assert.deepEqual([p["FastEthernet0/1"].media, p["GigabitEthernet0/1"].media], ["copper", "fiber"]);
  assert.equal(p["FastEthernet0/1"].linkedTo, "PC1:FastEthernet0");
  assert.equal(p["FastEthernet0/2"].linkedTo, null);
});

test("status and link light: connected green, notconnect off, disabled off, wrong cable red, blocked amber, err-disabled red", () => {
  const s = spec(), p = by(portsOf(s.nodes[0], s, {portState: n => n === "FastEthernet0/24" ? "blocking" : "forwarding", errDisabled: new Set(["FastEthernet0/9"])}));
  assert.deepEqual([p["FastEthernet0/1"].status, p["FastEthernet0/1"].led], ["connected", "green"]);
  assert.deepEqual([p["FastEthernet0/2"].status, p["FastEthernet0/2"].led], ["notconnect", "off"]);
  assert.deepEqual([p["FastEthernet0/7"].status, p["FastEthernet0/7"].led], ["disabled", "off"]);
  assert.deepEqual([p["FastEthernet0/5"].status, p["FastEthernet0/5"].led, p["FastEthernet0/5"].fault], ["notconnect", "red", true]);
  assert.match(p["FastEthernet0/5"].reason, /wrong cable.*needs straight-through/);
  assert.deepEqual([p["FastEthernet0/24"].status, p["FastEthernet0/24"].led], ["blocked", "amber"]);
  assert.deepEqual([p["FastEthernet0/9"].status, p["FastEthernet0/9"].led], ["err-disabled", "red"]);
});

test("a cut cable is notconnect with no light, and speed is the slower end", () => {
  const s = spec(), p = by(portsOf(s.nodes[0], s, {cut: new Set([0])}));
  assert.equal(p["FastEthernet0/1"].status, "notconnect"); assert.equal(p["FastEthernet0/1"].cut, true); assert.equal(p["FastEthernet0/1"].led, "off");
  assert.equal(by(portsOf(s.nodes[0], s))["FastEthernet0/24"].speed, 100, "Fa0/24 to a Gigabit router port");
  assert.equal(by(portsOf(s.nodes[3], s))["GigabitEthernet0/1"].speed, 100, "and the router sees the same link");
});

test("serial ports carry the clock rate and which end is the DCE", () => {
  const s = spec(), a = by(portsOf(s.nodes[3], s))["Serial0/1/0"], b = by(portsOf(s.nodes[4], s))["Serial0/1/0"];
  assert.deepEqual([a.media, a.dce, a.bitrate, a.status], ["serial", true, 64000, "connected"]);
  assert.deepEqual([b.dce, b.bitrate], [false, 64000]);
});

test("a node without a model lists its cabled and addressed ports, as before", () => {
  const s = {nodes: [{name: "SW1", kind: "switch"}, {name: "PC1", kind: "host", ifaces: {eth0: "10.0.0.1/24", "eth0.10": "10.1.0.1/24"}}], links: [["PC1:eth0", "SW1:p1"]]};
  assert.deepEqual(portsOf(s.nodes[0], s).map(r => r.name), ["p1"]);
  assert.deepEqual(portsOf(s.nodes[1], s).map(r => [r.name, r.status]), [["eth0", "connected"]]);
  assert.equal(linkAt(s, "SW1:p1").other, "PC1:eth0"); assert.equal(cableFault(s, s.links[0]), null);
});

test("editor: addNode with a model, the next free port of a model, and a port pair of one media", () => {
  let s = ed.addNode({version: 1, nodes: [], links: []}, "switch", undefined, "S24");
  s = ed.addNode(s, "router", undefined, "R2"); s = ed.addNode(s, "host", undefined, "LAPTOP"); s = ed.addNode(s, "host"); s = ed.addNode(s, "host", undefined, "PC");
  assert.deepEqual(s.nodes.map(n => [n.name, n.model ?? null]), [["SW1", "S24"], ["R1", "R2"], ["LT1", "LAPTOP"], ["PC1", null], ["PC2", "PC"]]);
  assert.throws(() => ed.addNode(s, "router", undefined, "S24"), /not a router model/);
  s = ed.addLink(s, "PC2", "SW1"); s = ed.addLink(s, "LT1", "SW1"); s = ed.addLink(s, "R1", "SW1");
  assert.deepEqual(s.links, [["PC2:FastEthernet0", "SW1:FastEthernet0/1"], ["LT1:FastEthernet0", "SW1:FastEthernet0/2"], ["R1:GigabitEthernet0/0", "SW1:FastEthernet0/3"]]);
  assert.equal(s.nodes[1].ifaces["GigabitEthernet0/0"], null);
  assert.equal(loadSpec(s).linkStatus()[2].up, false);
  assert.equal(validateSpec(s).ok, true, JSON.stringify(validateSpec(s).errors));
  assert.equal(ed.freePort(s, "SW1", "fiber"), "GigabitEthernet0/1");
  assert.equal(ed.freePort(s, "R1", "serial"), "Serial0/1/0");
  s = ed.addLink(s, "R1", "SW1");   // R1 again to SW1: the next copper port of each
  assert.equal(s.links.at(-1)[0], "R1:GigabitEthernet0/1");
});

test("palette device defaults exist before any cable is attached", () => {
  let s = {version: 1, nodes: [], links: []};
  for (const [kind, model] of [["router", "R2"], ["switch", "S24"], ["host", "LAPTOP"], ["server", "SERVER"], ["host"]]) {
    s = ed.addNode(s, kind, undefined, model);
  }
  const [router, sw, laptop, server, pc] = s.nodes;
  const ports = ["GigabitEthernet0/0", "GigabitEthernet0/1", "Serial0/1/0", "Serial0/1/1"];
  assert.deepEqual(router, {name: "R1", kind: "router", model: "R2", shutdown: ports,
    ifaces: Object.fromEntries(ports.map(port => [port, null]))});
  assert.deepEqual(sw, {name: "SW1", kind: "switch", model: "S24"});
  assert.deepEqual(laptop.ifaces, {FastEthernet0: "dhcp"});
  assert.deepEqual(server.ifaces, {GigabitEthernet0: "dhcp"});
  assert.deepEqual(pc.ifaces, {eth0: "dhcp"});
  const cabled = ed.addLink(ed.addLink(s, "R1", "SW1"), "PC1", "SW1");
  assert.deepEqual(cabled.nodes, s.nodes);
  assert.equal(loadSpec(cabled).linkStatus()[1].up, true);
});

test("new generic ports are unaddressed and preserve existing configuration", () => {
  let s = {version: 1, nodes: [{name: "PC1", kind: "host", ifaces: {eth0: "192.0.2.2/24"}}], links: []};
  s = ed.addNode(s, "router");
  const cabled = ed.addLink(s, "R1", "PC1");
  assert.deepEqual(cabled.nodes[0], s.nodes[0]);
  assert.deepEqual(cabled.nodes[1], {name: "R1", kind: "router", ifaces: {eth0: null}, shutdown: ["eth0"]});
  const addressed = ed.setAddress(cabled, "R1", "eth0", "192.0.2.1/24");
  const cleared = ed.setAddress(addressed, "R1", "eth0", "");
  assert.deepEqual(cleared, cabled);
  assert.equal(loadSpec(cleared).linkStatus()[0].up, false);
  const withNewPcPort = ed.addLink(ed.addNode(cabled, "switch"), "PC1", "SW1");
  assert.deepEqual(withNewPcPort.nodes[0].ifaces, {eth0: "192.0.2.2/24", eth1: null});
  assert.equal(validateSpec(withNewPcPort).ok, true);
});

test("serial needs a DCE clock even after both router ports are enabled", () => {
  let s = {version: 1, nodes: [], links: []};
  s = ed.addNode(ed.addNode(s, "router"), "router");
  const options = {cable: "serial", dce: "R2:s0/0/0"};
  const plugged = ed.addLink(s, "R1", "R2", undefined, undefined, options);
  for (const n of plugged.nodes) {
    assert.deepEqual(n.ifaces, {"s0/0/0": null});
    assert.deepEqual(n.shutdown, ["s0/0/0"]);
    assert.equal(n.clockRate, undefined);
    delete n.shutdown;
  }
  const state = loadSpec(plugged).linkStatus()[0];
  assert.equal(state.up, false);
  assert.match(state.reason, /no clock rate.*R2:s0\/0\/0/);
  const clocked = ed.addLink(s, "R1", "R2", undefined, undefined, {...options, clockRate: 128000});
  assert.equal(clocked.nodes[0].clockRate, undefined);
  assert.deepEqual(clocked.nodes[1].clockRate, {"s0/0/0": 128000});
  assert.deepEqual(clocked.nodes.map(n => n.ifaces), plugged.nodes.map(n => n.ifaces));
  assert.equal(loadSpec(clocked).linkStatus()[0].up, false);
  for (const n of clocked.nodes) delete n.shutdown;
  assert.equal(loadSpec(clocked).linkStatus()[0].up, true);
});

test("a shut-down cable (router, host, server) is admin down, not unplugged", () => {
  const s = spec(), idx = s.links.findIndex(l => l[0].startsWith("PC1:")), pc = s.nodes[1];
  const shut = portsOf(pc, s, {cut: new Set([idx]), shut: new Set([idx])})[0], plug = portsOf(pc, s, {cut: new Set([idx])})[0];
  assert.equal(shut.admin, true); assert.equal(shut.cut, false); assert.equal(shut.status, "disabled");
  assert.equal(plug.admin, false); assert.equal(plug.cut, true); assert.equal(plug.status, "notconnect");
});

test("protocolOn: a network statement by interface or by prefix both count", () => {
  const n = {name: "R", kind: "router", ifaces: {eth0: "10.12.0.1/24", eth1: "192.168.1.1/24"}, ospf: {networks: [{network: "10.0.0.0/8", area: "0.0.0.1"}, "eth1"]}, rip: {networks: ["10.0.0.0/8"]}};
  assert.deepEqual(ed.protocolOn(n, "ospf", "eth0"), {on: true, how: "prefix", entry: "10.0.0.0/8", area: "0.0.0.1"});
  assert.deepEqual(ed.protocolOn(n, "ospf", "eth1"), {on: true, how: "interface", entry: "eth1", area: null});
  assert.equal(ed.protocolOn(n, "rip", "eth1").on, false);
  assert.equal(ed.protocolOn({ifaces: {}}, "ospf", "eth0").on, false);
});

test("setLinkDelay changes only the delay and keeps the cable's other settings", () => {
  const s = spec(), i = s.links.findIndex(l => l[3] && l[3].cable === "serial"), out = ed.setLinkDelay(s, i, 12);
  assert.equal(out.links[i][2], 12); assert.equal(out.links[i][3].cable, "serial"); assert.equal(s.links[i][2], 1);
  assert.throws(() => ed.setLinkDelay(s, 0, -3), /Delay/);
});

test("a port in a port-channel says which one", () => {
  const s = spec(); s.nodes[0].channels = {Po1: {ports: ["FastEthernet0/1"]}};
  const p = by(portsOf(s.nodes[0], s));
  assert.equal(p["FastEthernet0/1"].channel, "Po1");
  assert.equal(p["FastEthernet0/2"].channel, undefined);
});

test("the map names a device by its own name until it is given a hostname", async () => {
  const {deviceLabel} = await import("../../studio/src/layout.js");
  assert.equal(deviceLabel({name: "D1", hostname: "Switch"}), "D1");
  assert.equal(deviceLabel({name: "E1", hostname: "Router"}), "E1");
  assert.equal(deviceLabel({name: "D1"}), "D1");
  assert.equal(deviceLabel({name: "D1", hostname: "CORE"}), "CORE");
});

test("the older course routers: every port in the picker, Auto picks gigabit to a course switch, and a serial cable gets a DCE end", async () => {
  const {portChoices} = await import("../../studio/src/cables.js");
  for (const [model, copper] of [["R1941", 2], ["R2911", 3]]) {
    let s = ed.addNode({version: 1, nodes: [], links: []}, "router", null, model);
    s = ed.addNode(s, "router", null, model);
    s = ed.addNode(s, "switch", null, "S2960");
    const [a, b, sw] = s.nodes.map(n => n.name);
    assert.deepEqual(portsOf(s.nodes[0], s).map(r => r.short), [...Array.from({length: copper}, (_, i) => "Gi0/" + i), "Se0/0/0", "Se0/0/1"]);
    assert.deepEqual(portChoices(s, a, "serial").rows.filter(r => !r.disabled).map(r => r.name), ["Serial0/0/0", "Serial0/0/1"]);
    assert.equal(portChoices(s, a, "auto").add, null);
    assert.deepEqual(ed.freePortPair(s, a, sw), ["GigabitEthernet0/0", "GigabitEthernet0/1"]);
    assert.deepEqual(ed.freePortPair(s, a, b, "serial"), ["Serial0/0/0", "Serial0/0/0"]);
    s = ed.addLink(s, a, b, null, null, {cable: "serial"});
    assert.deepEqual(validateSpec(s).errors, []);
    assert.equal(s.links.at(-1)[3].dce, `${a}:Serial0/0/0`);
  }
});

test("the cable card's reason starts with a capital, but a device keeps its own name", () => {
  const net = {nodes: [{name: "sw1"}, {name: "sw"}]};
  assert.equal(reasonText(net, "sw1:p1–sw:p1: single-mode fiber is plugged into the SX transceiver"), "Single-mode fiber is plugged into the SX transceiver");
  assert.equal(reasonText(net, "no signal"), "No signal");
  assert.equal(reasonText(net, "sw1:Gi0/1 has an SX transceiver"), "sw1:Gi0/1 has an SX transceiver");
  assert.equal(reasonText(net, "sw has no power"), "sw has no power");
});
