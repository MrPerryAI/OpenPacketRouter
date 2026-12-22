// Small switch and router behaviours that real equipment has: port-channel clean-up, settings typed before what they belong to, link-local-only OSPFv3.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const run = (s, ...cmds) => cmds.map(c => s.exec(c).output).join("\n").trim();
const rig = (nodes, links) => {
  const b = engineBackend({version: 1, nodes, links});
  return {b, on: name => createSession(b, name, {mode: "config"}), node: name => b.spec().nodes.find(n => n.name === name)};
};
const sw = () => rig([{name: "S", kind: "switch"}, {name: "H", kind: "host", ifaces: {e: "10.0.0.1/24"}}, {name: "G", kind: "host", ifaces: {e: "10.0.0.2/24"}}],
  [["H:e", "S:p1"], ["G:e", "S:p2"]]);
const routers = () => rig([{name: "R1", kind: "router", ifaces: {g0: "10.0.0.1/24"}}, {name: "R2", kind: "router", ifaces: {g0: "10.0.0.2/24"}}], [["R1:g0", "R2:g0"]]);

test("a member of a shut port-channel cannot be opened on its own", () => {
  const {on, node} = sw(), s = on("S");
  run(s, "interface range p1 - p2", "channel-group 1 mode active", "exit", "interface Po1", "shutdown", "exit", "interface p1");
  assert.match(s.exec("no shutdown").output, /^% p1 is part of Po1, which is shut down: .*interface port-channel 1/);
  assert.deepEqual(node("S").blocked, ["p1", "p2"]);
  assert.equal(run(s, "exit", "interface Po1", "no shutdown"), "");
  assert.equal(node("S").blocked, undefined);
});

test("deleting a port-channel that a mirroring session reads says so and removes it from the session", () => {
  const {on, b} = sw(), s = on("S");
  assert.equal(run(s, "interface Po1", "exit", "monitor session 1 source interface Po1", "monitor session 1 destination interface p2"), "");
  assert.match(s.exec("no interface po1").output, /Po1 .*monitor session 1/);
  assert.doesNotMatch(run(s, "do show running-config"), /source interface Po1|interface Po1/);
  assert.ok(b.network());
});

test("a port-channel with no members shows as down", () => {
  const s = sw().on("S");
  assert.match(run(s, "interface port-channel 2", "exit", "do show interfaces Po2"), /^Po2 is down/);
});

test("ip helper-address on a switch port or port-channel is refused in plain words", () => {
  const {on} = sw(), s = on("S");
  run(s, "interface vlan 1", "ip address 10.0.0.5/24", "exit", "interface Po2");
  assert.match(s.exec("ip helper-address 10.0.0.9").output, /^% Po2 is a switch port: ip helper-address goes on an interface with an address/);
});

test("a switch takes a default gateway before it has a VLAN interface", () => {
  const {on, node} = sw(), s = on("S");
  assert.equal(run(s, "ip default-gateway 10.0.0.254"), "");
  assert.equal(node("S").gw, "10.0.0.254");
  assert.match(run(s, "do show running-config"), /ip route 0\.0\.0\.0 0\.0\.0\.0 10\.0\.0\.254/);
  assert.equal(run(s, "interface vlan 1", "ip address 10.0.0.5/24"), "");
  assert.equal(node("S").gw, "10.0.0.254");
});

test("ip ospf interface settings are accepted and kept before router ospf, and used by it", () => {
  const {on, node, b} = routers(), r = on("R1");
  assert.equal(run(r, "interface g0", "ip ospf cost 5", "ip ospf hello-interval 5", "ip ospf priority 0", "ip ospf network point-to-point"), "");
  const lines = /interface g0\n(?: .*\n)*? ip ospf network point-to-point\n ip ospf cost 5\n ip ospf priority 0\n ip ospf hello-interval 5/;
  assert.match(run(r, "do show running-config"), lines);
  assert.doesNotMatch(run(r, "do show running-config"), /router ospf/);
  run(on("R2"), "hostname changed");   // another device changing loses nothing
  assert.match(run(r, "do show running-config"), lines);
  run(r, "do write");
  assert.match(run(r, "do show startup-config"), lines);
  run(r, "exit", "router ospf 1", "network 10.0.0.0/24 area 0");
  assert.deepEqual(node("R1").ospf.interfaces.g0, {type: "point-to-point", priority: 0, cost: 5, hello: 5});
  assert.equal(node("R1").ospfInterfaces, undefined);
  run(r, "exit", "no router ospf 1");
  assert.match(run(r, "do show running-config"), lines);
  assert.equal(run(r, "interface g0", "no ip ospf cost"), "");
  assert.doesNotMatch(run(r, "do show running-config"), /ip ospf cost/);
  assert.ok(b.network());
});

test("OSPFv3 runs on interfaces that only have a link-local address, and no ipv6 address removes it", () => {
  const {on, b, node} = rig([{name: "R1", kind: "router", ifaces: {g0: null}}, {name: "R2", kind: "router", ifaces: {g0: null}}], [["R1:g0", "R2:g0"]]);
  for (const [name, n] of [["R1", 1], ["R2", 2]]) {
    assert.equal(run(on(name), "ipv6 unicast-routing", "ipv6 router ospf 1", `router-id ${n}.${n}.${n}.${n}`, "exit", "interface g0", `ipv6 address fe80::${n} link-local`, "ipv6 ospf 1 area 0"), "");
  }
  const net = b.network(); net.run(net.time + 60);
  assert.equal(net.node("R1").ospf6.neighbors().filter(x => /full/i.test(x.state)).length, 1);
  const r = on("R1");
  assert.equal(run(r, "interface g0", "no ipv6 ospf 1 area 0", "no ipv6 address"), "");
  assert.equal(node("R1").linkLocal6, undefined);
});

test("ip ospf settings on an interface without an address wait for one, and network commands keep working", () => {
  const {on, node} = rig([{name: "R1", kind: "router", model: "R2", ifaces: {"GigabitEthernet0/0": "10.0.0.1/24"}}, {name: "H", kind: "host", ifaces: {e: "10.0.0.2/24"}}], [["R1:GigabitEthernet0/0", "H:e"]]);
  const r = on("R1");
  assert.equal(run(r, "router ospf 1", "network 10.0.0.0/24 area 0", "exit", "interface g0/1", "ip ospf cost 5"), "");
  assert.equal(run(r, "exit", "router ospf 1", "network 10.1.0.0/24 area 0"), "");
  assert.match(run(r, "do show running-config"), /ip ospf cost 5/);
  assert.equal(run(r, "exit", "interface g0/1", "ip address 10.1.0.1 255.255.255.0"), "");
  assert.deepEqual(node("R1").ospf.interfaces["GigabitEthernet0/1"], {cost: 5});
  assert.equal(node("R1").ospfInterfaces, undefined);
});
