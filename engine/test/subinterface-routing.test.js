// Routing protocols and backup gateways on 802.1Q subinterfaces: they run there, form neighbors through the tagged cable, and follow it down and up.
import test from "node:test";
import assert from "node:assert/strict";
import {Network} from "../src/network.js";

// A and B meet on VLAN 10 and VLAN 20 of one cable through a switch; B has a LAN behind it.
const spec = settings => ({version: 1, nodes: [
  {name: "A", kind: "router", ifaces: {"g0.10": "10.0.10.1/24", "g0.20": "10.0.20.1/24"}, ...settings("A")},
  {name: "B", kind: "router", ifaces: {"g0.10": "10.0.10.2/24", "g0.20": "10.0.20.2/24", lan: "10.9.0.1/24"}, ...settings("B")},
  {name: "SW", kind: "switch", vlans: {p1: {trunk: "all"}, p2: {trunk: "all"}}},
  {name: "PC", kind: "host", ifaces: {eth0: "10.9.0.10/24"}, gw: "10.9.0.1"},
], links: [["A:g0", "SW:p1"], ["B:g0", "SW:p2"], ["B:lan", "PC:eth0"]]});
const cut = (net, up) => { net.setLink("A:g0", up); };
const learned = net => net.node("A").routingTable().some(r => r.net === (10 * 2 ** 24 + 9 * 2 ** 16));

const PROTOCOLS = {
  ospf: () => ({ospf: {networks: ["10.0.0.0/8"]}}),
  rip: () => ({rip: {networks: ["10.0.0.0/8"]}}),
  eigrp: () => ({eigrp: {as: 1, networks: ["10.0.0.0/8"]}}),
};
for (const [name, settings] of Object.entries(PROTOCOLS)) test(`${name} runs on subinterfaces and follows the cable`, () => {
  const net = Network.fromSpec(spec(settings));
  net.run(net.time + 90); assert.ok(learned(net), "learned over the subinterfaces");
  assert.ok(net.node("A")[name].ifs.has("g0.10") && net.node("A")[name].ifs.has("g0.20"));
  cut(net, false); net.run(net.time + 5); assert.ok(!learned(net), "gone with the cable");
  cut(net, true); net.run(net.time + 90); assert.ok(learned(net), "back with the cable");
});

test("vrrp and hsrp on a subinterface give up when the cable goes and come back with it", () => {
  for (const [name, settings] of Object.entries({
    vrrp: n => ({vrrp: [{iface: "g0.10", vrid: 1, vip: "10.0.10.254", priority: n === "A" ? 200 : 100}]}),
    hsrp: n => ({hsrp: [{iface: "g0.10", group: 1, vip: "10.0.10.254", priority: n === "A" ? 200 : 100, preempt: true}]}),
  })) {
    const net = Network.fromSpec(spec(settings)), state = n => net.node(n)[name].groups[0].state;
    net.run(net.time + 40); const lead = state("A"); assert.match(lead, /master|active/, name); assert.notEqual(state("B"), lead);
    cut(net, false); net.run(net.time + 40); assert.equal(state("B"), lead, name); assert.notEqual(state("A"), lead);
    cut(net, true); net.run(net.time + 60); assert.equal(state("A"), lead, name); assert.notEqual(state("B"), lead);
  }
});

test("ospfv3 and ripng run on subinterfaces and follow the cable", () => {
  const settings = {
    ospf6: n => ({routerId: n === "A" ? "1.1.1.1" : "2.2.2.2", interfaces: {"g0.10": {}, "g0.20": {}, ...(n === "B" ? {lan: {}} : {})}}),
    ripng: () => ({networks: ["2001:db8::/32"]}),
  };
  for (const [name, cfg] of Object.entries(settings)) {
    const s = spec(n => ({[name]: cfg(n)}));
    for (const [n, last] of [[s.nodes[0], 1], [s.nodes[1], 2]])
      n.ifaces6 = {"g0.10": `2001:db8:10::${last}/64`, "g0.20": `2001:db8:20::${last}/64`, ...(last === 2 ? {lan: "2001:db8:9::1/64"} : {})};
    const net = Network.fromSpec(s), far = () => !!net.node("A").v6.route("2001:db8:9::10");
    net.run(net.time + 90); assert.ok(far(), `${name}: learned over the subinterfaces`);
    cut(net, false); net.run(net.time + 5); assert.ok(!far(), `${name}: gone with the cable`);
    cut(net, true); net.run(net.time + 90); assert.ok(far(), `${name}: back with the cable`);
  }
});
