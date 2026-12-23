// Studio runs a network until it has settled before the first scripted action: by then OSPF's routes are in the tables.
import test from "node:test";
import assert from "node:assert/strict";
import {convergeTime} from "../../studio/src/sim.js";
import {Network} from "../../engine/src/index.js";

test("routes of two OSPF routers on Ethernet are there when the scripted actions start", () => {
  const router = (name, id) => ({name, kind: "router", ifaces: {eth0: `10.0.0.${id}/24`, eth1: `10.${id}.0.1/24`}, ospf: {networks: ["eth0", "eth1"]}});
  const spec = {version: 1, nodes: [router("R1", 1), router("R2", 2), {name: "PC1", kind: "host", ifaces: {eth0: "10.1.0.2/24"}, gw: "10.1.0.1"}, {name: "PC2", kind: "host", ifaces: {eth0: "10.2.0.2/24"}, gw: "10.2.0.1"}],
    links: [["R1:eth0", "R2:eth0"], ["PC1:eth0", "R1:eth1"], ["PC2:eth0", "R2:eth1"]]};
  const net = Network.fromSpec(spec);
  net._start(); net.run(convergeTime(spec));
  assert.ok(net.node("R1").routingTable().some(r => r.cidr === "10.2.0.0/24"), `R1 has no route to 10.2.0.0/24 after ${convergeTime(spec)} s`);
});
