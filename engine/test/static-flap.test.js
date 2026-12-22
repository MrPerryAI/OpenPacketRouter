// A configured static route leaves the table while its next hop is unreachable and returns afterwards, also on a router
// that runs OSPF. The network after a cable comes back must route like one built from the same configuration.
import test from "node:test";
import assert from "node:assert/strict";
import {Network, ping} from "../src/index.js";

const table = (net, name) => net.node(name).routingTable().map(r => `${r.cidr} ${r.protocol} ${r.nextHop ?? r.iface}`).sort();
const boot = spec => { const net = Network.fromSpec(spec); net._start(); net.run(net.time + 60); return net; };
const flap = (net, port) => { net.setLink(port, false); net.run(net.time + 60); const down = net.time; net.setLink(port, true); net.run(net.time + 90); return down; };
const likeFresh = (net, spec, routers) => { const fresh = boot(spec); for (const r of routers) assert.deepEqual(table(net, r), table(fresh, r), r); };

const two = () => ({version: 1, nodes: [
  {name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/30", eth1: "10.1.0.1/24"}, routes: [["0.0.0.0/0", "10.0.0.2"]], ospf: {networks: ["10.1.0.0/24"]}},
  {name: "R2", kind: "router", ifaces: {eth0: "10.0.0.2/30"}},
], links: [["R1:eth0", "R2:eth0"]]});

test("a static default route returns after the cable to its next hop is replaced", () => {
  const net = boot(two());
  net.setLink("R1:eth0", false); net.run(net.time + 60);
  assert.ok(!table(net, "R1").some(r => r.startsWith("0.0.0.0/0")), "gone while the next hop is unreachable");
  net.setLink("R1:eth0", true); net.run(net.time + 90);
  assert.ok(table(net, "R1").includes("0.0.0.0/0 static 10.0.0.2"));
  assert.equal(ping(net, "R1", "10.0.0.2").ok, true);
  likeFresh(net, two(), ["R1", "R2"]);
});

const floating = () => ({version: 1, nodes: [
  {name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/30", eth1: "10.0.1.1/30", eth2: "10.1.0.1/24"},
    routes: [["0.0.0.0/0", "10.0.0.2"], ["0.0.0.0/0", "10.0.1.2", {distance: 5}]], ospf: {networks: ["10.1.0.0/24"]}},
  {name: "R2", kind: "router", ifaces: {eth0: "10.0.0.2/30", eth1: "10.0.1.2/30"}},
], links: [["R1:eth0", "R2:eth0"], ["R1:eth1", "R2:eth1"]]});

test("a floating static route takes over and gives way again", () => {
  const net = boot(floating());
  net.setLink("R1:eth0", false); net.run(net.time + 60);
  assert.ok(table(net, "R1").includes("0.0.0.0/0 static 10.0.1.2"));
  net.setLink("R1:eth0", true); net.run(net.time + 90);
  assert.ok(table(net, "R1").includes("0.0.0.0/0 static 10.0.0.2"));
  likeFresh(net, floating(), ["R1", "R2"]);
});

const redist = () => ({version: 1, nodes: [
  {name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/30"}, ospf: {networks: ["10.0.0.0/30"]}},
  {name: "R2", kind: "router", ifaces: {eth0: "10.0.0.2/30", eth1: "10.0.1.1/30"}, routes: [["10.9.0.0/24", "10.0.1.2"]],
    ospf: {networks: ["10.0.0.0/30"], redistribute: [{source: "static"}]}},
  {name: "R3", kind: "router", ifaces: {eth0: "10.0.1.2/30", eth1: "10.9.0.1/24"}, routes: [["10.0.0.0/30", "10.0.1.1"]]},
], links: [["R1:eth0", "R2:eth0"], ["R2:eth1", "R3:eth0"]]});

test("a redistributed static route is withdrawn and advertised again", () => {
  const net = boot(redist());
  assert.equal(ping(net, "R1", "10.9.0.1").ok, true);
  net.setLink("R2:eth1", false); net.run(net.time + 60);
  assert.ok(!table(net, "R1").some(r => r.startsWith("10.9.0.0/24")));
  net.setLink("R2:eth1", true); net.run(net.time + 90);
  assert.ok(table(net, "R1").includes("10.9.0.0/24 ospf 10.0.0.2"));
  assert.equal(ping(net, "R1", "10.9.0.1").ok, true);
  likeFresh(net, redist(), ["R1", "R2", "R3"]);
});

const tunnel = () => ({version: 1, nodes: [
  {name: "R1", kind: "router", ifaces: {eth0: "10.1.0.1/24", eth1: "203.0.113.1/30", Tunnel0: "172.16.0.1/30"}, routes: [["0.0.0.0/0", "203.0.113.2"]],
    tunnels: {Tunnel0: {source: "eth1", destination: "198.51.100.1"}}, ospf: {networks: ["10.1.0.0/24", "172.16.0.0/30"]}},
  {name: "ISP", kind: "router", ifaces: {eth0: "203.0.113.2/30", eth1: "198.51.100.2/30"}},
  {name: "R2", kind: "router", ifaces: {eth0: "198.51.100.1/30", eth1: "10.2.0.1/24", Tunnel0: "172.16.0.2/30"}, routes: [["0.0.0.0/0", "198.51.100.2"]],
    tunnels: {Tunnel0: {source: "eth0", destination: "203.0.113.1"}}, ospf: {networks: ["10.2.0.0/24", "172.16.0.0/30"]}},
], links: [["R1:eth1", "ISP:eth0"], ["ISP:eth1", "R2:eth0"]]});

test("a tunnel that rides a static default route comes back after the provider link does, from either end", () => {
  for (const port of ["R1:eth1", "ISP:eth1"]) {
    const net = boot(tunnel());
    flap(net, port);
    likeFresh(net, tunnel(), ["R1", "ISP", "R2"]);
  }
});

// The static route wins while its link is up; OSPF's route to the same network takes over when it is not.
const backup = () => ({version: 1, nodes: [
  {name: "R1", kind: "router", ifaces: {eth0: "10.0.12.1/30", eth1: "10.0.13.1/30"}, routes: [["10.9.0.0/24", "10.0.13.2"]], ospf: {networks: ["10.0.12.0/30"]}},
  {name: "R2", kind: "router", ifaces: {eth0: "10.0.12.2/30", eth1: "10.9.0.1/24"}, ospf: {networks: ["10.0.12.0/30", "10.9.0.0/24"]}},
  {name: "R3", kind: "router", ifaces: {eth0: "10.0.13.2/30"}},
  {name: "H", kind: "host", ifaces: {eth0: "10.9.0.10/24"}},
], links: [["R1:eth0", "R2:eth0"], ["R1:eth1", "R3:eth0"], ["R2:eth1", "H:eth0"]]});

test("when a static route goes out, the OSPF route to the same network is installed", () => {
  const net = boot(backup());
  assert.ok(table(net, "R1").includes("10.9.0.0/24 static 10.0.13.2"));
  net.setLink("R1:eth1", false); net.run(net.time + 10);
  assert.ok(table(net, "R1").includes("10.9.0.0/24 ospf 10.0.12.2"), table(net, "R1").join("\n"));
  net.setLink("R1:eth1", true); net.run(net.time + 10);
  likeFresh(net, backup(), ["R1", "R2", "R3"]);
});
