import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {Network, ping, validateSpec} from "../src/index.js";

function ospfSpec(origin) {
  const p2p = {type: "point-to-point", hello: 1, dead: 4};
  return {nodes: [
    {name: "R1", kind: "router", ifaces: {lan: "10.0.12.1/24", wan: "192.0.2.1/24"}, gw: "192.0.2.2",
      ethernet: {lan: {speed: 100}}, ospf: {routerId: "1.1.1.1", networks: ["10.0.12.1/32"],
        referenceBandwidth: 1050, defaultOriginate: origin, interfaces: {lan: p2p}}},
    {name: "R2", kind: "router", ifaces: {lan: "10.0.12.2/24", spare: "198.51.100.1/24"},
      ospf: {routerId: "2.2.2.2", networks: ["10.0.12.0/24"], referenceBandwidth: 1050, interfaces: {lan: {...p2p, cost: 30}}},
      routes: [["0.0.0.0/0", "198.51.100.2", 200]]},
    {name: "U", kind: "host", ifaces: {eth0: "192.0.2.2/24"}},
    {name: "V", kind: "host", ifaces: {eth0: "198.51.100.2/24"}},
  ], links: [["R1:lan", "R2:lan"], ["R1:wan", "U:eth0"], ["R2:spare", "V:eth0"]]};
}

test("OSPF bandwidth uses FRR-style rounding and per-interface cost overrides", () => {
  const spec = ospfSpec("conditional");
  assert.ok(validateSpec(spec).ok);
  const net = Network.fromSpec(spec);
  net.run(20);
  assert.equal(net.node("R1").ospf.interfaces()[0].cost, 11);
  assert.equal(net.node("R2").ospf.interfaces()[0].cost, 30);
});

test("OSPF conditional default withdraws on carrier loss and a floating static takes over", () => {
  const net = Network.fromSpec(ospfSpec("conditional"));
  const r2 = net.node("R2"), installed = () => r2.routingTable().find(r => r.prefix === 0);
  net.run(20);
  assert.equal(installed().protocol, "ospf");
  assert.equal(installed().metric, 1);
  assert.equal(r2.route("203.0.113.1").nextHop, "10.0.12.1");

  net.setLink("R1:wan", false);
  net.run(40);
  assert.equal(installed().protocol, "static");
  assert.equal(installed().distance, 200);
  assert.equal(r2.route("203.0.113.1").nextHop, "198.51.100.2");

  net.setLink("R1:wan", true);
  net.run(60);
  assert.equal(installed().protocol, "ospf");
});

test("OSPF always advertises without an installed default", () => {
  const spec = ospfSpec("always");
  delete spec.nodes[0].gw;
  const net = Network.fromSpec(spec);
  net.run(20);
  assert.equal(net.node("R1").route("203.0.113.1"), null);
  assert.equal(net.node("R2").route("203.0.113.1").nextHop, "10.0.12.1");
});

test("RIPv1 sends broadcasts and learns a classful summary across a major network boundary", () => {
  const spec = {nodes: [
    {name: "R1", kind: "router", ifaces: {peer: "10.1.2.1/24", inside: "172.16.2.1/24"},
      rip: {version: 1, networks: ["10.0.0.0/8", "172.16.0.0/16"]}},
    {name: "R2", kind: "router", ifaces: {peer: "10.1.2.2/24", spare: "10.3.4.1/24"},
      rip: {version: 1, networks: ["10.0.0.0/8"]}},
    {name: "H", kind: "host", ifaces: {eth0: "172.16.2.2/24"}},
    {name: "I", kind: "host", ifaces: {eth0: "10.3.4.2/24"}},
  ], links: [["R1:peer", "R2:peer"], ["R1:inside", "H:eth0"], ["R2:spare", "I:eth0"]]};
  const net = Network.fromSpec(spec), packets = [];
  net.taps.add((_node, _port, frame) => {
    if (frame.ip?.udp?.payload?.rip) packets.push(frame.ip);
  });
  net.run(10);
  assert.ok(packets.some(p => p.dst === "255.255.255.255" && p.udp.payload.rip.entries
    .some(e => e.net === "172.16.0.0" && e.mask === "0.0.0.0")));
  assert.ok(packets.every(p => p.udp.payload.rip.version === 1));
  assert.equal(net.node("R2").route("172.16.2.2")?.prefix, 16);
  assert.equal(net.node("R1").route("10.3.4.2")?.prefix, 24);

  delete spec.nodes[1].rip.version;
  const mixed = Network.fromSpec(spec);
  mixed.run(10);
  assert.equal(mixed.node("R2").route("172.16.2.2"), null);
});

test("interface static and floating static change the actual path after a link cut", () => {
  const spec = ospfSpec("always");
  delete spec.nodes[0].ospf;
  delete spec.nodes[1].ospf;
  spec.nodes[1].routes = [["203.0.113.0/24", "lan"], ["203.0.113.0/24", "198.51.100.2", 150]];
  const net = Network.fromSpec(spec), router = net.node("R2"), destination = "203.0.113.9";
  assert.deepEqual(router.route(destination), {prefix: 24, iface: "lan", nextHop: destination, why: "route 203.0.113.0/24 out lan"});
  net.setLink("R2:lan", false);
  assert.equal(router.route(destination).nextHop, "198.51.100.2");
  net.setLink("R2:lan", true);
  assert.equal(router.route(destination).nextHop, destination);
});

test("disabling L3 switch forwarding keeps access to its SVIs and local VLAN traffic", () => {
  const spec = JSON.parse(fs.readFileSync(new URL("../../examples/l3-switch/spec.json", import.meta.url), "utf8"));
  spec.nodes.find(n => n.name === "SW1").ipRouting = false;
  const net = Network.fromSpec(spec);
  assert.equal(ping(net, "A", "10.0.10.1").ok, true);
  assert.equal(ping(net, "A", "10.0.10.21").ok, true);
  assert.equal(ping(net, "A", "10.0.20.12").ok, false);
});

test("an empty strict trunk drops its native VLAN as well as all tagged traffic", () => {
  const spec = JSON.parse(fs.readFileSync(new URL("../../examples/l3-switch/spec.json", import.meta.url), "utf8"));
  const sw = spec.nodes.find(n => n.name === "SW1");
  sw.vlans.tr0 = {trunk: [], native: 10, strictAllowed: true};
  const net = Network.fromSpec(spec);
  assert.equal(net.node("SW1").vcfg("tr0").pvid, 10);
  assert.equal(net.node("SW1").vcfg("tr0").member.size, 0);
  assert.equal(ping(net, "A", "10.0.10.21").ok, false);
});

test("Ethernet settings track link speed and report mismatch without altering delivery", () => {
  const spec = {nodes: [
    {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}, ethernet: {eth0: {speed: 100, duplex: "half"}}},
    {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}, ethernet: {eth0: {speed: 1000}}},
  ], links: [["A:eth0", "B:eth0"]]};
  assert.ok(validateSpec(spec).ok);
  const net = Network.fromSpec(spec), link = net.node("A").ifaces.eth0.link;
  assert.equal(link.ethernetSpeed, 100);
  assert.equal(link.duplexMismatch, true);
  assert.deepEqual(ping(net, "A", "10.0.0.2"), {ok: true, from: "10.0.0.2", rtt_ms: 4});
});
