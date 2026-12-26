import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {Network, ping, validateSpec} from "../src/index.js";

const chain = () => JSON.parse(fs.readFileSync(new URL("../../validate/ospf6/ospf6-chain.net", import.meta.url)));
const FAR = "2001:db8:3::/64";

test("the OSPFv3 chain passes the spec check; bad ospf6 keys are caught", () => {
  const v = validateSpec(chain()); assert.ok(v.ok, JSON.stringify(v.errors));
  const s = chain(); s.nodes[1].ospf6 = {routerId: "nope", interfaces: {eth9: {}, eth0: {cost: 0, hello: 5, dead: 3}}};
  const paths = validateSpec(s).errors.map(e => e.path);
  for (const p of ["$.nodes[1].ospf6.routerId", "$.nodes[1].ospf6.interfaces.eth9", "$.nodes[1].ospf6.interfaces.eth0.cost", "$.nodes[1].ospf6.interfaces.eth0.dead"]) assert.ok(paths.includes(p), p);
});

test("adjacencies reach Full, each cable elects one DR and one BDR, and routes and pings work", () => {
  const net = Network.fromSpec(chain());
  net.run(14);
  const nb = r => net.node(r).ospf6.neighbors();
  assert.deepEqual(nb("R1").map(n => [n.routerId, n.state]), [["2.2.2.2", "Full"]]);
  assert.deepEqual(nb("R2").map(n => [n.routerId, n.state]).sort(), [["1.1.1.1", "Full"], ["3.3.3.3", "Full"]]);
  const roles = [...nb("R1"), ...nb("R2").filter(n => n.routerId === "1.1.1.1")].map(n => n.role);
  assert.deepEqual(roles.sort(), ["BDR", "DR"]);   // R1 sees R2's role, R2 sees R1's: one DR, one BDR
  const far = net.node("R1").ospf6.describe().find(r => r.network === FAR);
  assert.equal(far.cost, 30); assert.ok(far.via[0].gw.startsWith("fe80::"), far.via[0].gw);
  assert.ok(net.node("R1").ospf6.database().some(l => l.type === "router" && l.adv === "3.3.3.3"));
  assert.ok(ping(net, "H1", "2001:db8:3::10", {timeout: 2}).ok);
});

test("a cut cable drops the neighbor and withdraws the route; restoring it brings both back", () => {
  const net = Network.fromSpec(chain());
  net.run(14);
  net.setLink("R2:eth1", false); net.run(net.time + 12);
  assert.ok(!net.node("R1").ospf6.describe().some(r => r.network === FAR), "route still there");
  assert.deepEqual(net.node("R2").ospf6.neighbors().map(n => n.routerId), ["1.1.1.1"]);
  assert.equal(ping(net, "H1", "2001:db8:3::10", {timeout: 2}).ok, false);
  net.setLink("R2:eth1", true); net.run(net.time + 14);
  assert.ok(net.node("R1").ospf6.describe().some(r => r.network === FAR), "route not back");
  net.flushCaches();
  assert.ok(ping(net, "H1", "2001:db8:3::10", {timeout: 2}).ok);
});

test("OSPFv3 default depends on a local route unless always is set", () => {
  for (const [mode, gateway, expected] of [["always", false, true], ["conditional", false, false], ["conditional", true, true]]) {
    const s = chain(), edge = s.nodes.find(n => n.name === "R1");
    edge.ospf6.defaultOriginate = mode;
    if (gateway) edge.gw6 = "2001:db8:1::a";
    const net = Network.fromSpec(s);
    net.run(16);
    assert.equal(net.node("R3").ospf6.fib().some(r => r.cidr === "::/0"), expected);
  }
});

test("OSPFv3 default metric is 10 when it follows a local route and 1 with always, and the lower one is used", () => {
  for (const [mode, metric] of [["conditional", 10], ["always", 1]]) {
    const s = chain(), edge = s.nodes.find(n => n.name === "R1");
    edge.ospf6.defaultOriginate = mode; edge.gw6 = "2001:db8:1::a";
    const net = Network.fromSpec(s);
    net.run(16);
    assert.equal(net.node("R3").ospf6.fib().find(r => r.cidr === "::/0").metric, metric, mode);
    assert.equal(net.node("R3").ospf6.database().find(l => l.type === "as-external").metric, metric, mode);
  }
  const s = chain(), [r1, r3] = ["R1", "R3"].map(name => s.nodes.find(n => n.name === name));
  r1.ospf6.defaultOriginate = "conditional"; r1.gw6 = "2001:db8:1::a"; r3.ospf6.defaultOriginate = "always";
  const net = Network.fromSpec(s);
  net.run(20);
  const chosen = net.node("R2").ospf6.fib().find(r => r.cidr === "::/0");
  assert.equal(chosen.metric, 1);
  assert.equal(chosen.iface, "eth1");
});
