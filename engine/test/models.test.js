// Hardware models (src/models.js): fixed ports that exist from load time, cabled or not. A teaching model like cables: Linux has no
// "port that exists but has no carrier" to compare with beyond what a veth in the down state already shows, so correctness rests on these tests,
// and every node WITHOUT a model must behave exactly as before (the example labs' output is compared byte for byte in the commit that adds this).
import test from "node:test";
import assert from "node:assert/strict";
import {Network, runActions, validateSpec, MODELS, modelNames, modelPorts, shortName, resolvePortName, autoMdixOf, mediaOf} from "../src/index.js";

const lan = (extra = {}) => ({
  nodes: [
    {name: "SW1", kind: "switch", model: "S24", hostname: "SW1", ...extra},
    {name: "PC1", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.1/24"}},
    {name: "PC2", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.2/24"}},
  ],
  links: [["PC1:FastEthernet0", "SW1:FastEthernet0/1"], ["PC2:FastEthernet0", "SW1:FastEthernet0/2"]],
});
const names = (net, n) => Object.keys(net.node(n).ifaces);

test("the model table: every model has ports with standard names, in order", () => {
  assert.deepEqual(modelNames().sort(), ["AP", "CABLE-MODEM", "CELL-MODEM", "DSL-MODEM", "FW", "HUB", "HUB-100", "IOT-CAMERA", "IOT-HMI", "IOT-LAMP", "IOT-LOCK", "IOT-MOTION", "IOT-PLC", "IOT-TEMP", "IP-PHONE", "ISP", "L3-24", "L3-24-PoE", "LAP", "LAPTOP", "ONT", "PC", "R1941", "R2", "R2911", "R4", "R4321", "R4331", "REPEATER", "S24", "S24-PoE", "S2960", "S8", "S8-PoE", "SERVER", "WLAPTOP", "WLC", "WPC"]);
  const s24 = modelPorts("S24");
  assert.equal(s24.length, 26);
  assert.deepEqual(s24.slice(0, 2).map(p => p.name), ["FastEthernet0/1", "FastEthernet0/2"]);
  assert.deepEqual(s24.slice(24).map(p => [p.name, p.media]), [["GigabitEthernet0/1", "fiber"], ["GigabitEthernet0/2", "fiber"]]);
  const s8 = modelPorts("S8"); assert.equal(s8.length, 9); assert.equal(s8[8].media, "copper");
  const l3 = modelPorts("L3-24"); assert.equal(l3.length, 28); assert.equal(l3[0].name, "GigabitEthernet1/0/1"); assert.equal(l3[27].name, "GigabitEthernet1/1/4"); assert.equal(l3[24].media, "fiber");
  assert.deepEqual(modelPorts("R2").map(p => [p.name, p.media]), [["GigabitEthernet0/0", "copper"], ["GigabitEthernet0/1", "copper"], ["Serial0/1/0", "serial"], ["Serial0/1/1", "serial"]]);
  assert.equal(modelPorts("R4").length, 6);
  assert.deepEqual(modelPorts("R4331").map(p => p.media), ["copper", "copper", "fiber", "serial", "serial"]);
  assert.deepEqual(modelPorts("R4321").map(p => p.name), ["GigabitEthernet0/0/0", "GigabitEthernet0/0/1", "Serial0/1/0", "Serial0/1/1"]);
  assert.deepEqual(modelPorts("S2960").slice(24).map(p => p.media), ["copper", "copper"]);
  assert.deepEqual(modelPorts("PC").map(p => p.name), ["FastEthernet0"]);
  assert.deepEqual(modelPorts("SERVER").map(p => p.name), ["GigabitEthernet0"]);
  assert.deepEqual(modelPorts("IP-PHONE").map(p => [p.name, p.role]), [["FastEthernet0", "uplink"], ["FastEthernet1", "pc"]]);
  for (const model of ["WPC", "WLAPTOP"]) {
    assert.deepEqual(modelPorts(model).map(p => [p.name, p.media, p.role]), [["Wlan0", "wireless", "nic"]]);
  }
  assert.deepEqual(modelPorts("AP").map(p => p.name), ["Ethernet0", "Wlan0"]);
  assert.deepEqual(modelPorts("LAP").map(p => [p.name, p.media]), [["Ethernet0", "copper"], ["Wlan0", "wireless"]]);
  assert.deepEqual(modelPorts("WLC").map(p => [p.name, p.media]), [["GigabitEthernet0", "copper"]]);
  for (const m of Object.values(MODELS)) assert.ok(m.title && m.about && m.kind, "every model describes itself");
  assert.deepEqual(modelNames("router"), ["R2", "R4", "FW", "R4321", "R4331", "R1941", "R2911"]);
});

test("short names and abbreviations", () => {
  assert.equal(shortName("FastEthernet0/1"), "Fa0/1");
  assert.equal(shortName("GigabitEthernet1/0/24"), "Gi1/0/24");
  assert.equal(shortName("Serial0/1/0"), "Se0/1/0");
  assert.equal(shortName("eth0"), "eth0");
  const ports = modelPorts("R2").map(p => p.name);
  for (const [w, want] of [["gi0/1", "GigabitEthernet0/1"], ["G0/0", "GigabitEthernet0/0"], ["s0/1/0", "Serial0/1/0"], ["se0/1/1", "Serial0/1/1"], ["Serial0/1/0", "Serial0/1/0"], ["serial0/1/0", "Serial0/1/0"]])
    assert.equal(resolvePortName(ports, w), want, w);
  assert.equal(resolvePortName(ports, "fa0/1"), null, "no FastEthernet on this router");
  assert.equal(resolvePortName(ports, "gi0/9"), null);
  const sw = modelPorts("S24").map(p => p.name);
  assert.equal(resolvePortName(sw, "f0/24"), "FastEthernet0/24");
  assert.equal(resolvePortName(sw, "g0/2"), "GigabitEthernet0/2");
  assert.equal(resolvePortName(sw, "fa0/1"), "FastEthernet0/1", "fa0/1 is not a prefix of FastEthernet0/10 ... and is exact in its number");
});

test("a model node has all its ports at load time, cabled or not", () => {
  const net = Network.fromSpec(lan());
  assert.equal(names(net, "SW1").length, 26);
  assert.equal(names(net, "SW1")[0], "FastEthernet0/1");
  assert.equal(net.node("SW1").ifaces["FastEthernet0/9"].link, null);
  assert.equal(net.node("SW1").ifaces["GigabitEthernet0/1"].media, "fiber");
  assert.deepEqual(names(net, "PC1"), ["FastEthernet0"]);
  const r = Network.fromSpec({nodes: [{name: "R1", kind: "router", model: "R2", ifaces: {"GigabitEthernet0/1": "10.0.0.1/24"}}], links: []});
  assert.deepEqual(names(r, "R1"), ["GigabitEthernet0/0", "GigabitEthernet0/1", "Serial0/1/0", "Serial0/1/1"], "the model's order, not the address's");
  assert.ok(r.node("R1").ifaces["Serial0/1/0"].serial, "a serial port is point-to-point");
  assert.equal(r.node("R1").ifaces["Serial0/1/0"].mac, null);
});

test("frames cross the cabled ports of a model switch, and an uncabled port carries nothing", () => {
  const spec = lan();
  const res = runActions(spec, [{do: "ping", src: "PC1", dst: "10.0.0.2"}])[0];
  assert.equal(res.result.ok, true);
  const used = Object.keys(res.frames);
  assert.ok(used.every(k => /FastEthernet0\/[12]\b|FastEthernet0>/.test(k)), used.join());
  assert.ok(!used.some(k => /FastEthernet0\/(?!1\b|2\b)\d|GigabitEthernet/.test(k)), "nothing leaves an uncabled port: " + used.join());
});

test("spanning tree treats an uncabled model port as disabled, and cabled ones take part", () => {
  const spec = lan({stp: {}});
  spec.actions = [{do: "wait", seconds: 40}];
  const r = runActions(spec, [{do: "wait", seconds: 40}, {do: "stp", switch: "SW1"}])[1].result;
  assert.equal(r.ports["FastEthernet0/1"].state, "forwarding");
  assert.equal(r.ports["FastEthernet0/9"].state, "disabled");
  assert.equal(r.ports["GigabitEthernet0/2"].state, "disabled");
  assert.equal(r.ports["FastEthernet0/1"].role, "designated");
  assert.equal(Object.keys(r.ports).length, 26);
});

test("an uncabled port of a router has no connected route", () => {
  const spec = {nodes: [{name: "R1", kind: "router", model: "R2", ifaces: {"GigabitEthernet0/0": "10.0.0.1/24", "GigabitEthernet0/1": "10.0.1.1/24"}},
    {name: "PC1", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.2/24"}, gw: "10.0.0.1"}], links: [["R1:GigabitEthernet0/0", "PC1:FastEthernet0"]]};
  const net = Network.fromSpec(spec), r = net.node("R1");
  assert.ok(r.route("10.0.0.2"), "the cabled port routes");
  assert.equal(r.route("10.0.1.5"), null, "Gi0/1 is notconnect: its subnet is not reachable");
});

test("autoMdix: switches and routers sense the cable by default, PCs do not; the node's own key wins", () => {
  assert.equal(autoMdixOf({kind: "switch", model: "S24"}), true);
  assert.equal(autoMdixOf({kind: "router", model: "R2"}), true);
  assert.equal(autoMdixOf({kind: "host", model: "PC"}), false);
  assert.equal(autoMdixOf({kind: "host", model: "PC", autoMdix: true}), true);
  assert.equal(autoMdixOf({kind: "switch", model: "S24", autoMdix: false}), false);
  assert.equal(autoMdixOf({kind: "switch"}), false, "no model: as before, off unless the node says so");
  const pcpc = {nodes: [{name: "PC1", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.1/24"}}, {name: "PC2", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.2/24"}}],
    links: [["PC1:FastEthernet0", "PC2:FastEthernet0", 1, {cable: "straight"}]]};
  const v = validateSpec(pcpc); assert.equal(v.ok, true);
  assert.match(v.warnings[0].message, /wrong cable.*needs crossover/, "PC to PC with a straight cable stays down");
  pcpc.links[0][3].cable = "crossover";
  assert.equal(validateSpec(pcpc).warnings.length, 0);
  const pcsw = lan(); pcsw.links[0][3] = {cable: "crossover"};
  assert.equal(validateSpec(pcsw).warnings.length, 0, "the S24 senses the cable, so a crossover cable to a PC works");
  pcsw.nodes[0].autoMdix = false;
  assert.equal(validateSpec(pcsw).warnings.length, 1, "with autoMdix off on the switch the rule applies again");
});

test("media comes from the model: a fiber port needs a fiber cable, and a node's media key can still override", () => {
  const spec = {nodes: [{name: "SW1", kind: "switch", model: "S24"}, {name: "SW2", kind: "switch", model: "S24"}], links: [["SW1:GigabitEthernet0/1", "SW2:GigabitEthernet0/1", 1, {cable: "fiber"}]]};
  assert.equal(validateSpec(spec).ok, true);
  assert.equal(Network.fromSpec(spec).links[0].media, "fiber");
  spec.links[0][3].cable = "straight";
  const v = validateSpec(spec); assert.equal(v.ok, false); assert.match(v.errors[0].message, /needs a copper port/);
  assert.equal(mediaOf(spec.nodes[0], "GigabitEthernet0/1"), "fiber");
  assert.equal(mediaOf(spec.nodes[0], "FastEthernet0/1"), "copper");
  spec.nodes[0].media = {"GigabitEthernet0/1": "copper"}; assert.equal(mediaOf(spec.nodes[0], "GigabitEthernet0/1"), "copper");
});

test("serial ports of a router model take a serial cable, with a clock rate on the DCE end", () => {
  const spec = {nodes: [
    {name: "R1", kind: "router", model: "R2", ifaces: {"Serial0/1/0": "10.9.0.1/30"}, clockRate: {"Serial0/1/0": 64000}},
    {name: "R2", kind: "router", model: "R2", ifaces: {"Serial0/1/0": "10.9.0.2/30"}}],
    links: [["R1:Serial0/1/0", "R2:Serial0/1/0", 1, {cable: "serial", dce: "R1:Serial0/1/0"}]]};
  const v = validateSpec(spec); assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.equal(runActions(spec, [{do: "ping", src: "R1", dst: "10.9.0.2"}])[0].result.ok, true);
});

test("the spec validator checks models: unknown model, wrong kind, a port the model does not have", () => {
  const bad = m => validateSpec({nodes: [{name: "X", kind: "switch", model: m}], links: []});
  assert.match(bad("S99").errors[0].message, /model must be one of/);
  assert.match(validateSpec({nodes: [{name: "X", kind: "router", model: "S24"}], links: []}).errors[0].message, /model S24 is a switch, and this node is a router/);
  const v = validateSpec({nodes: [{name: "SW1", kind: "switch", model: "S8"}, {name: "PC1", kind: "host", model: "PC", ifaces: {eth0: "10.0.0.1/24"}}],
    links: [["PC1:eth0", "SW1:FastEthernet0/9"]]});
  const msgs = v.errors.map(e => e.message).join("\n");
  assert.match(msgs, /"eth0" is not a port of model PC \(its ports: FastEthernet0\)/);
  assert.match(msgs, /SW1 has no port "FastEthernet0\/9": a S8 has 9 ports, FastEthernet0\/1 to GigabitEthernet0\/1/);
  assert.equal(validateSpec({nodes: [{name: "SW1", kind: "switch", model: "S8", portSecurity: {"FastEthernet0/3": {max: 1}}}], links: []}).ok, true, "port settings may name a port that has no cable yet");
});

test("nodes without a model are untouched: ports appear when cables need them", () => {
  const net = Network.fromSpec({nodes: [{name: "SW1", kind: "switch"}, {name: "PC1", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}], links: [["PC1:eth0", "SW1:p1"]]});
  assert.deepEqual(names(net, "SW1"), ["p1"]);
  assert.deepEqual(names(net, "PC1"), ["eth0"]);
  assert.equal(net.node("PC1").ifaces.eth0.fixed, undefined);
});

for (const model of ["S8", "S24", "L3-24"]) test(model + " accepts gateway and management interfaces independently", () => {
  const gw = "10.0.0.1";
  for (const ifaces of [undefined, {vlan1: "10.0.0.2/24"}, {vlan99: "10.0.0.2/24"}])
    for (const gateway of [undefined, gw]) {
      const result = validateSpec({nodes: [{name: "SW", kind: "switch", model, gw: gateway, ifaces}], links: []});
      assert.deepEqual(result.errors, []);
    }
});

// R1941 and R2911: the port names that activities written for older course hardware print.
test("the older course routers have G0/x copper ports and S0/0/x serial ports", () => {
  for (const [model, copper] of [["R1941", 2], ["R2911", 3]]) {
    const ports = modelPorts(model), names = ports.map(p => p.name);
    assert.deepEqual(names, [...Array.from({length: copper}, (_, i) => "GigabitEthernet0/" + i), "Serial0/0/0", "Serial0/0/1"]);
    assert.deepEqual(ports.map(p => p.media), [...Array(copper).fill("copper"), "serial", "serial"]);
    assert.deepEqual(ports.map(p => p.speed), [...Array(copper).fill(1000), null, null]);
    assert.equal(MODELS[model].kind, "router");
    assert.equal(MODELS[model].autoMdix, true);
    assert.equal(MODELS[model].title, model + " course router");
    for (const [word, want] of [["g0/0", "GigabitEthernet0/0"], ["gi0/1", "GigabitEthernet0/1"], ["GigabitEthernet0/1", "GigabitEthernet0/1"], ["s0/0/0", "Serial0/0/0"], ["se0/0/1", "Serial0/0/1"], ["serial0/0/0", "Serial0/0/0"]])
      assert.equal(resolvePortName(names, word), want, model + " " + word);
    for (const word of ["g0/0/0", "s0/1/0", "fa0/0", "g0/1/0", "s0/0"]) assert.equal(resolvePortName(names, word), null, model + " " + word);
    assert.equal(resolvePortName(names, "g0/2"), copper === 3 ? "GigabitEthernet0/2" : null);
  }
  for (const word of ["g0/0", "g0/1", "s0/0/0"]) assert.equal(resolvePortName(modelPorts("R4331").map(p => p.name), word), null, "R4331 " + word);
});
