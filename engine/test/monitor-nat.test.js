// SNMP and traps across a NAT router: polls and replies through overload and through a port forward, and traps from inside.
import test from "node:test";
import assert from "node:assert/strict";
import {start, after} from "./monitor-helpers.js";

const snmp = hosts => ({snmp: {communities: [{name: "netops", access: "ro"}], ...(hosts ? {hosts: [{address: hosts, community: "netops"}], traps: ["link", "config"]} : {})}});
const spec = () => ({
  nodes: [
    {name: "IN", kind: "router", ifaces: {eth0: "10.1.0.2/24", eth1: "10.2.0.1/24"}, gw: "10.1.0.1", management: snmp("203.0.113.50")},
    {name: "PC", kind: "server", ifaces: {eth0: "10.1.0.10/24"}, gw: "10.1.0.1", services: {monitor: {interval: 5, devices: [{address: "203.0.113.2", community: "netops"}]}}},
    {name: "SW", kind: "switch"},
    {name: "R", kind: "router", ifaces: {eth0: "10.1.0.1/24", eth1: "203.0.113.1/24"},
      nat: {inside: ["eth0"], outside: ["eth1"], overload: {src: "10.1.0.0/24"}, static: [{proto: "udp", inside: "10.1.0.2", insidePort: 161, outside: "203.0.113.1", outsidePort: 161}]}},
    {name: "OSW", kind: "switch"},
    {name: "OUT", kind: "router", ifaces: {eth0: "203.0.113.2/24"}, management: snmp()},
    {name: "NMS", kind: "server", ifaces: {eth0: "203.0.113.50/24"}, services: {monitor: {interval: 5, devices: [{address: "203.0.113.1", community: "netops"}]}}},
    {name: "END", kind: "host", ifaces: {eth0: "10.2.0.10/24"}, gw: "10.2.0.1"},
  ],
  links: [["PC:eth0", "SW:p1"], ["IN:eth0", "SW:p2"], ["R:eth0", "SW:p3"], ["R:eth1", "OSW:p1"], ["OUT:eth0", "OSW:p2"], ["NMS:eth0", "OSW:p3"], ["IN:eth1", "END:eth0"]],
});

test("a monitor behind NAT polls a router outside", () => {
  const net = start(spec());
  after(net, 20);
  const data = net.node("PC").monitorData.devices["203.0.113.2"];
  assert.equal(data.reachable, true);
  assert.equal(data.sysName, "OUT");
});

test("a monitor outside reads an inside router through a port forward, and gets its traps", () => {
  const net = start(spec());
  after(net, 20);
  const data = net.node("NMS").monitorData;
  assert.equal(data.devices["203.0.113.1"].sysName, "IN");
  net.setLink("IN:eth1", false);
  after(net, 10);
  assert.ok(data.traps.some(t => t.trap === "linkDown" && t.sysName === "IN"), JSON.stringify(data.traps));
});
