import test from "node:test";
import assert from "node:assert/strict";
import {analyse, convergeTime, countAclHits, routingTable, snapshotDevices} from "../../studio/src/sim.js";
import {loadSpec} from "../../engine/src/spec.js";
import {ping} from "../../engine/src/index.js";

const spec = {version: 1, name: "l3", nodes: [
  {name: "PC", kind: "host", ifaces: {eth0: "dhcp"}},
  {name: "SW", kind: "switch", model: "L3-24", stp: {mode: "rapid-pvst"}, vlans: {"GigabitEthernet1/0/1": {access: 10}},
    ifaces: {vlan10: "10.0.10.2/24", "GigabitEthernet1/0/24": "10.1.1.1/30"}, ospf: {networks: ["10.0.0.0/8"]},
    hsrp: [{iface: "vlan10", group: 10, ip: "10.0.10.1"}], acl: {lists: {IN: [{action: "permit"}]}, bind: {vlan10: {in: "IN"}}},
    services: {dhcp: {range: ["10.0.10.20", "10.0.10.30"], router: "10.0.10.1"}}},
  {name: "R", kind: "router", ifaces: {eth0: "10.1.1.2/30", eth1: "10.9.0.1/24"}, ospf: {networks: ["10.0.0.0/8"]}},
  {name: "SRV", kind: "server", ifaces: {eth0: "10.9.0.10/24"}, gw: "10.9.0.1"},
], links: [["PC:eth0", "SW:GigabitEthernet1/0/1"], ["SW:GigabitEthernet1/0/24", "R:eth0"], ["SRV:eth0", "R:eth1"]]};

test("the device panel gets a layer 3 switch's routing tables, gateways and leases", () => {
  const d = analyse(structuredClone(spec)).devices.SW;
  assert.ok(d.mac.length, "still a switch: its MAC table");
  assert.ok(d.ifaces.some(i => i.name === "vlan10" && i.ip === "10.0.10.2/24"));
  assert.ok(d.ospf.neighbors.some(n => n.state === "Full"));
  assert.equal(d.hsrp[0].state, "active");
  assert.ok(d.arp.length);
  assert.ok(d.leases.length);
  const net = loadSpec(structuredClone(spec)); countAclHits(net); net._start(); net.run(70);
  assert.ok(ping(net, "PC", "10.9.0.10").ok);
  assert.ok(Object.keys(snapshotDevices(net).SW.aclHits).some(k => k.startsWith("IN:")));
});

test("the routing table of a layer 3 switch lists connected and static routes", () => {
  const s = structuredClone(spec); s.nodes[1].routes = [["192.168.0.0/24", "10.1.1.2"]];
  const net = loadSpec(s); net._start(); net.run(40);
  const rows = routingTable(net.node("SW"));
  assert.ok(rows.some(r => r.iface === "vlan10" && r.via === "connected"));
  assert.ok(rows.some(r => r.dst === "192.168.0.0/24" && r.iface === "GigabitEthernet1/0/24"));
});

test("routing on a switch waits for spanning tree before the protocols settle", () => {
  const s = structuredClone(spec); s.nodes[1].stp = {mode: "stp"};
  assert.ok(convergeTime(s) >= 30 + 50);
});
