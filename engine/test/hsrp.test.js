import test from "node:test";
import assert from "node:assert/strict";
import {Network, ping, validateSpec} from "../src/index.js";
import {hsrpVirtualMac} from "../src/hsrp.js";

// H1 - S1 - {R1 (priority 110), R2 (priority 100)}, virtual address 10.0.0.254; SRV behind both routers.
const group = (over = {}) => ({iface: "eth0", group: 1, ip: "10.0.0.254", ...over});
const spec = (r1 = {}, r2 = {}) => ({
  version: 1,
  nodes: [
    {name: "H1", kind: "host", ifaces: {eth0: "10.0.0.10/24"}, gw: "10.0.0.254"},
    {name: "S1", kind: "switch"},
    {name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24", eth1: "10.1.0.1/24"}, hsrp: [group({priority: 110, ...r1})]},
    {name: "R2", kind: "router", ifaces: {eth0: "10.0.0.2/24", eth1: "10.1.0.2/24"}, hsrp: [group(r2)]},
    {name: "SRV", kind: "server", ifaces: {eth0: "10.1.0.10/24"}, gw: "10.1.0.1"},
    {name: "S2", kind: "switch"},
  ],
  links: [["H1:eth0", "S1:p1"], ["R1:eth0", "S1:p2"], ["R2:eth0", "S1:p3"], ["R1:eth1", "S2:p1"], ["R2:eth1", "S2:p2"], ["SRV:eth0", "S2:p3"]],
});
const at = (net, t) => { net.run(t); if (net.time < t) net.time = t; };
const build = (r1, r2, t = 60) => { const net = Network.fromSpec(spec(r1, r2)); at(net, t); return net; };
const st = (net, r, i = 0) => net.node(r).hsrp.describe()[i].state;

test("the spec check accepts hsrp and catches bad groups", () => {
  assert.ok(validateSpec(spec()).ok);
  const s = spec(); s.nodes[2].hsrp = [{iface: "eth9", group: 300, ip: "10.9.9", priority: 300, hello: 5, hold: 5, preempt: "yes", track: [{iface: ""}], extra: 1}, {iface: "eth0", group: 1, ip: "10.0.0.1"}];
  const paths = validateSpec(s).errors.map(e => e.path);
  for (const p of ["iface", "group", "ip", "priority", "hold", "preempt", "extra", "track[0].iface"]) assert.ok(paths.includes(`$.nodes[2].hsrp[0].${p}`), p);
  assert.ok(paths.includes("$.nodes[2].hsrp[1].ip"));
  const v2 = spec({version: 2, group: 300}); v2.nodes[3].hsrp = [group({version: 2, group: 300})];
  assert.ok(validateSpec(v2).ok);
});

test("virtual MACs: version 1 is 0000.0c07.acGG, version 2 is 0000.0c9f.fGGG", () => {
  assert.equal(hsrpVirtualMac(1, 10), "00:00:0c:07:ac:0a");
  assert.equal(hsrpVirtualMac(2, 4095), "00:00:0c:9f:ff:ff");
  assert.equal(hsrpVirtualMac(2, 1), "00:00:0c:9f:f0:01");
});

test("the higher priority becomes active, the other standby, and hosts reach the server through the virtual address", () => {
  const net = build();
  assert.equal(st(net, "R1"), "active"); assert.equal(st(net, "R2"), "standby");
  const d = net.node("R2").hsrp.describe()[0];
  assert.equal(d.activeIp, "10.0.0.1");
  assert.ok(ping(net, "H1", "10.0.0.254").ok);
  assert.equal(net.node("H1").arp.get("10.0.0.254").mac, "00:00:0c:07:ac:01");
  assert.ok(ping(net, "H1", "10.1.0.10").ok);
});

test("a router alone becomes active after listening, speaking and waiting for a standby", () => {
  const s = spec(); s.nodes[3].hsrp = []; delete s.nodes[3].hsrp;
  const net = Network.fromSpec(s); at(net, 5); assert.equal(st(net, "R1"), "listen");
  at(net, 40); assert.equal(st(net, "R1"), "active");
});

test("equal priorities go to the higher interface address", () => {
  const net = build({priority: 100});
  assert.equal(st(net, "R2"), "active"); assert.equal(st(net, "R1"), "standby");
});

test("when the active router loses carrier the standby takes over after the hold time", () => {
  const net = build();
  net.setLink("R1:eth0", false); at(net, net.time + 5);
  assert.equal(st(net, "R2"), "standby");
  at(net, net.time + 8);
  assert.equal(st(net, "R1"), "init"); assert.equal(st(net, "R2"), "active");
  assert.ok(ping(net, "H1", "10.0.0.254").ok);
  assert.equal(net.node("H1").arp.get("10.0.0.254").mac, "00:00:0c:07:ac:01");
});

test("with preempt the returning higher priority takes the role back; without it the standby stays active", () => {
  const a = build({preempt: true}); a.setLink("R1:eth0", false); at(a, a.time + 15); assert.equal(st(a, "R2"), "active");
  a.setLink("R1:eth0", true); at(a, a.time + 40);
  assert.equal(st(a, "R1"), "active"); assert.equal(st(a, "R2"), "standby");
  const b = build(); b.setLink("R1:eth0", false); at(b, b.time + 15); b.setLink("R1:eth0", true); at(b, b.time + 40);
  assert.equal(st(b, "R2"), "active"); assert.equal(st(b, "R1"), "standby");
});

test("preempt delay holds the takeover back", () => {
  const net = build({}, {priority: 90, preempt: true, preemptDelay: 20}, 60);
  assert.equal(st(net, "R1"), "active");
  net.node("R1").hsrp.groups[0].priority = 50;     // the active router's priority drops (as it would after tracking)
  at(net, net.time + 10); assert.equal(st(net, "R1"), "active");
  at(net, net.time + 20); assert.equal(st(net, "R2"), "active"); assert.equal(st(net, "R1"), "standby");   // it resigned, heard no standby router and stepped into that role
});

test("tracking an interface lowers the priority; a standby with preempt then takes over", () => {
  const net = build({track: [{iface: "eth1", decrement: 20}]}, {preempt: true});
  assert.equal(st(net, "R1"), "active");
  net.setLink("R1:eth1", false); at(net, net.time + 10);
  assert.equal(net.node("R1").hsrp.describe()[0].effectivePriority, 90);
  assert.equal(st(net, "R2"), "active"); assert.equal(st(net, "R1"), "standby");   // it resigned, heard no standby router and stepped into that role
  net.setLink("R1:eth1", true); at(net, net.time + 5);
  assert.equal(net.node("R1").hsrp.describe()[0].effectivePriority, 110);
});

test("version 2 uses its own multicast address and virtual MAC and does not form a group with version 1", () => {
  const s = spec({version: 2, group: 5}, {version: 2, group: 5});
  const net = Network.fromSpec(s); at(net, 60);
  assert.equal(st(net, "R1"), "active");
  assert.ok(ping(net, "H1", "10.1.0.10").ok);
  assert.equal(net.node("H1").arp.get("10.0.0.254").mac, "00:00:0c:9f:f0:05");
  const m = Network.fromSpec(spec({version: 2}, {})); at(m, 60);
  assert.equal(st(m, "R1"), "active"); assert.equal(st(m, "R2"), "active");
});

test("hello and hold timers decide how long the standby waits", () => {
  const net = build({hello: 1, hold: 3}, {hello: 1, hold: 3}, 30);
  assert.equal(st(net, "R1"), "active"); assert.equal(st(net, "R2"), "standby");
  net.setLink("R1:eth0", false); at(net, net.time + 5);
  assert.equal(st(net, "R2"), "active");
});

test("the standby uses the advertised active hold time", () => {
  const net = build({hello: 2, hold: 18}, {hello: 2, hold: 30}, 50);
  assert.equal(st(net, "R1"), "active");
  assert.equal(st(net, "R2"), "standby");
  net.setLink("R1:eth0", false);
  at(net, 60); assert.equal(st(net, "R2"), "standby");
  at(net, 70); assert.equal(st(net, "R2"), "active");
});

test("an HSRP group on a VLAN subinterface follows its physical link", () => {
  const topology = spec();
  topology.nodes[1].vlans = {p1: {access: 10}, p2: {trunk: [10]}, p3: {trunk: [10]}};
  for (const router of topology.nodes.slice(2, 4)) {
    router.ifaces["eth0.10"] = router.ifaces.eth0;
    delete router.ifaces.eth0;
    router.hsrp[0].iface = "eth0.10";
  }
  const net = Network.fromSpec(topology);
  at(net, 60);
  assert.equal(st(net, "R1"), "active");
  assert.equal(st(net, "R2"), "standby");
  assert.ok(ping(net, "H1", "10.0.0.254").ok);
  net.setLink("R1:eth0", false);
  at(net, 75);
  assert.equal(st(net, "R1"), "init");
  assert.equal(st(net, "R2"), "active");
});
