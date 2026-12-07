// Routing details of real gear: interface bandwidth for OSPF costs, static routes with a next hop and an exit interface, floating distances.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const run = (backend, device, ...cmds) => { const s = createSession(backend, device, {mode: "priv"}); return cmds.map(c => s.exec(c.replace(/^(conf t)$/, "configure terminal"))); };

test("bandwidth on an interface sets the OSPF cost and round-trips", () => {
  const b = engineBackend({format: "openpacketrouter.spec/1", name: "bw", nodes: [{name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24"}, ospf: {routerId: "1.1.1.1", networks: ["10.0.0.0/8"]}}, {name: "S1", kind: "switch"}], links: [["R1:eth0", "S1:p1"]]});
  run(b, "R1", "conf t", "interface eth0", "bandwidth 10000", "end");
  assert.deepEqual(b.spec().nodes[0].bandwidth, {eth0: 10000});
  assert.match(run(b, "R1", "show running-config")[0].output, / bandwidth 10000/);
  run(b, "R1", "conf t", "interface eth0", "no bandwidth", "end");
  assert.equal(b.spec().nodes[0].bandwidth, undefined);
});

test("ip route with a next hop and an exit interface, and a floating distance, round-trip", () => {
  const b = engineBackend({format: "openpacketrouter.spec/1", name: "st", nodes: [{name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24"}}, {name: "S1", kind: "switch"}], links: [["R1:eth0", "S1:p1"]]});
  const out = run(b, "R1", "conf t", "ip route 10.9.0.0 255.255.255.0 eth0 10.0.0.9", "ip route 10.9.0.0/24 eth0 10.0.0.8 150", "end");
  assert.ok(out.every(o => !o.error), JSON.stringify(out.filter(o => o.error)));
  assert.deepEqual(b.spec().nodes[0].routes, [["10.9.0.0/24", "10.0.0.9", null, "eth0"], ["10.9.0.0/24", "10.0.0.8", 150, "eth0"]]);
  const cfg = run(b, "R1", "show running-config")[0].output;
  assert.match(cfg, /ip route 10\.9\.0\.0 255\.255\.255\.0 eth0 10\.0\.0\.9\nip route 10\.9\.0\.0 255\.255\.255\.0 eth0 10\.0\.0\.8 150/);
  run(b, "R1", "conf t", "no ip route 10.9.0.0 255.255.255.0 eth0 10.0.0.9", "end");
  assert.deepEqual(b.spec().nodes[0].routes, [["10.9.0.0/24", "10.0.0.8", 150, "eth0"]]);
});

test("OSPFv3 uses the router syntax of real gear: ipv6 router ospf, ipv6 ospf PID area 0, passive-interface", () => {
  const spec = {format: "openpacketrouter.spec/1", name: "o6", nodes: [{name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24"}, ifaces6: {eth0: "2001:db8::1/64", eth1: "2001:db8:1::1/64"}}, {name: "S1", kind: "switch"}], links: [["R1:eth0", "S1:p1"]]};
  const b = engineBackend(spec);
  const out = run(b, "R1", "conf t", "interface eth0", "ipv6 ospf 2 area 0", "ipv6 ospf cost 30", "exit", "ipv6 router ospf 2", "router-id 1.1.1.1", "passive-interface eth0", "end");
  assert.ok(out.every(o => !o.error && !o.output.startsWith("%")), JSON.stringify(out.map(o => o.output)));
  const n = b.spec().nodes[0];
  assert.deepEqual(n.ospf6, {routerId: "1.1.1.1", processId: 2, interfaces: {eth0: {cost: 30, passive: true}}});
  assert.match(run(b, "R1", "show running-config")[0].output, /ipv6 router ospf 2\n router-id 1\.1\.1\.1\n passive-interface eth0\n!/);
  assert.match(run(b, "R1", "conf t", "interface eth0", "ipv6 ospf 3 area 0")[2].output, /only one process/);
});
