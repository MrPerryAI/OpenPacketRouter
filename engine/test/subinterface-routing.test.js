// Routing protocols and backup gateways on 802.1Q subinterfaces: they run there, form neighbors through the tagged cable, and follow it down and up.
import test from "node:test";
import assert from "node:assert/strict";
import {Network} from "../src/network.js";
import {applySpec} from "../src/live.js";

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
    vrrp: n => ({vrrp: [{iface: "g0.10", vrid: 1, ip: "10.0.10.254", priority: n === "A" ? 200 : 100}]}),
    hsrp: n => ({hsrp: [{iface: "g0.10", group: 1, ip: "10.0.10.254", priority: n === "A" ? 200 : 100, preempt: true}]}),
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

const live = (net, next, seconds = 90) => { const r = applySpec(net, structuredClone(next), {cut: net.cut}); assert.ok(r.ok, r.reason); net.run(net.time + seconds); };

test("shutdown and no shutdown of one subinterface on a running network reach the protocols", () => {
  const gateway = n => ({vrrp: [{iface: "g0.10", vrid: 1, ip: "10.0.10.254", priority: n === "A" ? 200 : 100}]});
  for (const [name, settings] of Object.entries({...PROTOCOLS, vrrp: gateway})) {
    const up = spec(settings), down = structuredClone(up); down.nodes[0].shutdown = ["g0.10"];
    const net = Network.fromSpec(down), sent = [];   // what A sends for the protocol on VLAN 10
    const on = net => { const from = net.time; net.run(from + 40); return sent.some(f => f.at > from); };
    // shut from the start
    (net.taps ||= new Set()).add((node, port, f) => { if (node.name === "A" && f.vlan === 10 && f.type === "ipv4" && (f.ip.proto === name || f.ip.udp?.[name] || f.ip.udp?.dport === 520)) sent.push({at: net.time}); });
    net.run(net.time + 40); assert.ok(!on(net), `${name}: shut`);
    live(net, up); assert.ok(on(net), `${name}: starts with no shutdown`);
    live(net, down); assert.ok(!on(net), `${name}: stops with shutdown`);
    if (name === "vrrp") assert.equal(net.node("B").vrrp.groups[0].state, "master");
  }
});

test("a BGP session across a switch comes back after one end's cable was out", () => {
  const bgp = n => ({bgp: {asn: n === "A" ? 65001 : 65002, routerId: n === "A" ? "1.1.1.1" : "2.2.2.2", timers: {keepalive: 1, hold: 3, connect: 5},
    neighbors: [{ip: n === "A" ? "10.0.10.2" : "10.0.10.1", remoteAs: n === "A" ? 65002 : 65001}]}});
  const plain = spec(bgp); for (const n of plain.nodes.slice(0, 2)) n.ifaces = {g0: n.ifaces["g0.10"], ...(n.ifaces.lan ? {lan: n.ifaces.lan} : {})};
  plain.nodes[2] = {name: "SW", kind: "switch"};
  for (const s of [spec(bgp), plain]) for (const port of ["A:g0", "B:g0"]) {
    const net = Network.fromSpec(s), states = () => ["A", "B"].map(n => net.node(n).bgp.neighbors()[0].state);
    net.run(net.time + 60); assert.deepEqual(states(), ["Established", "Established"]);
    net.setLink(port, false); net.run(net.time + 10); net.setLink(port, true); net.run(net.time + 60);
    assert.deepEqual(states(), ["Established", "Established"], port);
  }
});

test("OSPFv3 goes on after an address is changed on a running router", () => {
  const s = spec(n => ({ospf6: {routerId: n === "A" ? "1.1.1.1" : "2.2.2.2", interfaces: {"g0.10": {}, ...(n === "B" ? {lan: {}} : {})}}}));
  s.nodes[0].ifaces6 = {"g0.10": "2001:db8:10::1/64"}; s.nodes[1].ifaces6 = {"g0.10": "2001:db8:10::2/64", lan: "2001:db8:9::1/64"};
  const net = Network.fromSpec(s), next = structuredClone(s); next.nodes[0].ifaces["g0.20"] = "10.0.20.9/24";
  net.run(net.time + 90); live(net, next, 200);
  assert.ok(net.node("A").v6.route("2001:db8:9::10"));
});

test("OSPFv3 runs once on each interface after a reload", () => {
  const s = spec(n => ({ospf6: {routerId: n === "A" ? "1.1.1.1" : "2.2.2.2", interfaces: {"g0.10": {}, ...(n === "B" ? {lan: {}} : {})}}}));
  s.nodes[0].ifaces6 = {"g0.10": "2001:db8:10::1/64"}; s.nodes[1].ifaces6 = {"g0.10": "2001:db8:10::2/64", lan: "2001:db8:9::1/64"};
  const net = Network.fromSpec(s); let hellos = 0;
  net.run(net.time + 90);
  for (let n = 0; n < 3; n++) { net.reload("A"); net.run(net.time + 90); }
  (net.taps ||= new Set()).add((node, port, f) => { if (node.name === "A" && f.ip6?.ospf6?.type === "hello") hellos++; });
  net.run(net.time + 100);
  assert.ok(hellos >= 9 && hellos <= 11, `one hello every 10 s, not ${hellos} in 100 s`);
  assert.ok(net.node("A").v6.route("2001:db8:9::10"));
});

test("a BGP session comes back after two short cable pulls", () => {
  const bgp = n => ({bgp: {asn: n === "A" ? 65001 : 65002, routerId: n === "A" ? "1.1.1.1" : "2.2.2.2", timers: {keepalive: 1, hold: 3, connect: 5},
    neighbors: [{ip: n === "A" ? "10.0.10.2" : "10.0.10.1", remoteAs: n === "A" ? 65002 : 65001}]}});
  const net = Network.fromSpec(spec(bgp)), states = () => ["A", "B"].map(n => net.node(n).bgp.neighbors()[0].state);
  net.run(net.time + 60);
  for (const [up, wait] of [[false, 1], [true, 0.3], [false, 0.3], [true, 300]]) { net.setLink("A:g0", up); net.run(net.time + wait); }
  assert.deepEqual(states(), ["Established", "Established"]);
});
