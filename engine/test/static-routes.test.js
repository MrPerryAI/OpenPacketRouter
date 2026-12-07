import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {Network, ping, validateSpec} from "../src/index.js";

const spec = () => JSON.parse(fs.readFileSync(new URL("../../validate/frr-static/static-floating.json", import.meta.url)));
const table = (net, r) => [...net.node(r).routingTable().values()].filter(x => x.cidr === "10.2.0.0/24").map(x => `${x.nextHop} ${x.iface} d${x.distance}`);

test("a route with a next hop and an exit interface is installed through that interface, and the floating one waits", () => {
  const net = Network.fromSpec(spec()); net.run(2);
  assert.deepEqual(table(net, "R1"), ["10.12.0.2 eth1 d1"]);
  assert.ok(ping(net, "H1", "10.2.0.10").ok);
});

test("when the exit interface loses its link the floating route takes over, and the primary returns with the cable", () => {
  const net = Network.fromSpec(spec()); net.run(2);
  net.setLink("R1:eth1", false); net.run(net.time + 1);
  assert.deepEqual(table(net, "R1"), ["10.13.0.3 eth2 d150"]);
  assert.ok(ping(net, "H1", "10.2.0.10").ok);
  net.setLink("R1:eth1", true); net.run(net.time + 1);
  assert.deepEqual(table(net, "R1"), ["10.12.0.2 eth1 d1"]);
});

test("the spec check accepts null for the default distance and catches a bad exit interface or a next hop off that subnet", () => {
  assert.ok(validateSpec(spec()).ok);
  const bad = spec(); bad.nodes[2].routes = [["10.2.0.0/24", "10.12.0.2", null, "eth9"], ["10.3.0.0/24", "10.13.0.3", 5, "eth1"], ["10.4.0.0/24", "eth1", 5, "eth1"]];
  const paths = validateSpec(bad).errors.map(e => e.path);
  for (let i = 0; i < 3; i++) assert.ok(paths.includes(`$.nodes[2].routes[${i}]`), String(i));
});
