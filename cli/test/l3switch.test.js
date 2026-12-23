// Layer 3 switches on the command line: routing protocols, backup gateways, DHCP and access lists, as on a router.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {allSpecs, blankDevice, reload} from "./helpers.js";

const trunkIfaces = {"GigabitEthernet1/1/1": {trunk: [10, 20]}, "GigabitEthernet1/0/1": {access: 10}};
const spec = () => ({version: 1, name: "l3-cli", nodes: [
  {name: "PC", kind: "host", ifaces: {eth0: "dhcp"}},
  {name: "SW", kind: "switch", model: "L3-24"},
  {name: "R1", kind: "router", ifaces: {eth0: "10.1.1.2/30", eth1: "10.9.0.1/24"}, ospf: {networks: ["10.0.0.0/8"]}},
  {name: "SRV", kind: "server", ifaces: {eth0: "10.9.0.10/24"}, gw: "10.9.0.1"},
  {name: "S2", kind: "switch", model: "S24"},
], links: [["PC:eth0", "SW:GigabitEthernet1/0/1"], ["SW:GigabitEthernet1/0/24", "R1:eth0"], ["SRV:eth0", "R1:eth1"], ["S2:FastEthernet0/1", "SW:GigabitEthernet1/0/2"]]});

const BUILD = ["configure terminal", "ip routing", "vlan 10", "vlan 20",
  "interface GigabitEthernet1/0/1", "switchport mode access", "switchport access vlan 10",
  "interface GigabitEthernet1/0/24", "no switchport", "ip address 10.1.1.1 255.255.255.252", "no shutdown",
  "interface vlan10", "ip address 10.0.10.1 255.255.255.0", "standby 10 ip 10.0.10.254", "standby 10 priority 110", "standby 10 preempt", "standby 10 track GigabitEthernet1/0/24 decrement 20",
  "interface vlan20", "ip address 10.0.20.1 255.255.255.0", "vrrp 20 address 10.0.20.254", "ip ospf cost 5", "ip access-group MGMT in",
  "ip access-list extended MGMT", "permit ip any any",
  "ip dhcp excluded-address 10.0.10.1 10.0.10.9", "ip dhcp pool LAN", "network 10.0.10.0 255.255.255.0", "default-router 10.0.10.254",
  "router ospf 1", "network 10.0.0.0 0.255.255.255 area 0", "end"];

const session = (b, dev = "SW") => createSession(b, dev, {mode: "priv"});
const run = (s, cmds) => { for (const c of cmds) { const r = s.exec(c); assert.ok(!r.error && !/^\s*(\^\n)?%/m.test(r.output || ""), `${c}: ${r.output}`); } };
const configured = () => { const b = engineBackend(spec()), s = session(b); run(s, BUILD); return {b, s}; };

test("a layer 3 switch is configured with the router's commands and shows the same things", () => {
  const {b, s} = configured();
  b.advance(60);
  const show = c => s.exec(c).output;
  assert.match(show("show ip route"), /10\.9\.0\.0\/24/);
  assert.match(show("show ip ospf neighbor"), /10\.1\.1\.2/);
  assert.match(show("show ip ospf interface brief"), /vlan10/);
  assert.match(show("show standby brief"), /vlan10\s+10\s+110\s+P\s+Active/);
  assert.match(show("show vrrp"), /vlan20/);
  assert.match(show("show ip dhcp binding"), /10\.0\.10\.10/);
  assert.match(show("show ip dhcp pool"), /LAN/);
  assert.match(show("show ip protocols"), /ospf/i);
  assert.match(show("show access-lists"), /MGMT/);
  assert.match(show("show ip interface brief"), /vlan10\s+10\.0\.10\.1/);
  assert.match(s.exec("ping 10.9.0.10").output, /Success|100%|bytes from|!!/i);
});

test("EIGRP and RIP are configured on a layer 3 switch too", () => {
  for (const cmds of [["router rip", "version 2", "network 10.0.0.0/8"], ["router eigrp 5", "network 10.0.0.0"]]) {
    const b = engineBackend(spec()), s = session(b);
    run(s, ["configure terminal", "interface vlan10", "ip address 10.0.10.1 255.255.255.0", ...cmds, "end"]);
    const n = b.spec().nodes.find(x => x.name === "SW");
    assert.ok(n.rip || n.eigrp);
    assert.match(s.exec("show running-config").output, new RegExp(cmds[0]));
  }
});

test("a layer 2 switch refuses routing commands in plain words", () => {
  const s = session(engineBackend(spec()), "S2");
  run(s, ["configure terminal", "interface vlan 1", "ip address 10.0.0.2 255.255.255.0"]);
  for (const c of ["standby 1 ip 10.0.0.1", "vrrp 1 address 10.0.0.1"]) assert.match(s.exec(c).output, /layer 2 only/i, c);
  s.exec("exit");
  for (const c of ["router ospf 1", "router rip", "router eigrp 1", "ip dhcp pool X"]) assert.match(s.exec(c).output, /layer 2 only/i, c);
});

test("routing commands need ip routing", () => {
  const s = session(engineBackend(spec()));
  run(s, ["configure terminal", "no ip routing"]);
  for (const c of ["router ospf 1", "router rip", "router eigrp 1"]) assert.match(s.exec(c).output, /ip routing/, c);
});

test("the running configuration pastes back, and write and reload keep everything", () => {
  const {b, s} = configured();
  const before = b.spec().nodes.find(n => n.name === "SW");
  const text = s.exec("show running-config").output;
  const blank = engineBackend(blankDevice(b.spec(), "SW")), r = createSession(blank, "SW", {mode: "config"});
  for (const line of text.split("\n")) if (!/^\s*(!|end$)/.test(line)) { const out = r.exec(line.trim()); assert.ok(!/^%/m.test(out.output), `${line}: ${out.output}`); }
  assert.equal(createSession(blank, "SW", {mode: "priv"}).exec("show running-config").output, text);
  run(s, ["write"]);
  reload(s);
  const after = b.spec().nodes.find(n => n.name === "SW");
  for (const k of ["ifaces", "ospf", "hsrp", "vrrp", "services", "acl"]) assert.deepEqual(after[k], before[k], k);
  b.advance(70);
  assert.match(s.exec("show ip route").output, /10\.9\.0\.0\/24/);
});

test("changing one setting keeps the switch running: MAC table, spanning tree and other neighbors stay", () => {
  const {b, s} = configured();
  b.advance(60);
  const net = b.network(), sw = net.node("SW"), stp = sw.stp, ospf = sw.l3.ospf;
  assert.ok(sw.table.size > 0);
  run(s, ["configure terminal", "interface vlan20", "no vrrp 20", "ip address 10.0.21.1 255.255.255.0", "interface vlan10", "standby 10 priority 90", "end"]);
  b.advance(1);
  assert.equal(b.network(), net); assert.equal(net.node("SW"), sw); assert.equal(sw.stp, stp); assert.equal(sw.l3.ospf, ospf);
  assert.ok(sw.table.size > 0);
  assert.ok(ospf.neighbors().some(x => x.state === "Full"), "the neighbor on the routed port stayed");
});

test("no ip routing removes the routing protocols, and a switch port refuses a backup gateway", () => {
  const {b, s} = configured();
  run(s, ["configure terminal", "interface GigabitEthernet1/0/1"]);
  assert.match(s.exec("standby 1 ip 10.0.10.200").output, /switch port/);
  s.exec("exit");
  assert.match(s.exec("no ip routing").output, /removed/);
  const n = b.spec().nodes.find(x => x.name === "SW");
  assert.equal(n.ospf, undefined);
  assert.equal(n.ipRouting, false);
});

test("a switch serves a DHCP pool to each of two VLANs", () => {
  const sp = spec();
  sp.nodes.push({name: "PC2", kind: "host", ifaces: {eth0: "dhcp"}});
  sp.links.push(["PC2:eth0", "SW:GigabitEthernet1/0/3"]);
  const b = engineBackend(sp), s = session(b);
  run(s, ["configure terminal", "vlan 10", "vlan 20", "interface GigabitEthernet1/0/1", "switchport access vlan 10", "interface GigabitEthernet1/0/3", "switchport access vlan 20",
    "interface vlan10", "ip address 10.0.10.1 255.255.255.0", "interface vlan20", "ip address 10.0.20.1 255.255.255.0",
    "ip dhcp pool TEN", "network 10.0.10.0 255.255.255.0", "default-router 10.0.10.1", "exit", "ip dhcp pool TWENTY", "network 10.0.20.0 255.255.255.0", "default-router 10.0.20.1", "end"]);
  b.advance(90);
  const out = s.exec("show ip dhcp binding").output;
  assert.match(out, /10\.0\.10\.\d+/);
  assert.match(out, /10\.0\.20\.\d+/);
});

test("show running-config pasted back into a layer 3 switch is silent", () => {
  const layer3 = n => n.kind === "switch" && (n.model?.startsWith("L3-") || Object.keys(n.ifaces || {}).length > 0);
  const cases = allSpecs().filter(x => x.file.startsWith("examples")).flatMap(x => x.spec.nodes.filter(layer3).map(n => ({label: `${x.file} ${n.name}`, b: engineBackend(x.spec), name: n.name})));
  assert.ok(cases.length, "the examples have a layer 3 switch");
  cases.push({label: "a switch with a routed port", b: configured().b, name: "SW"});
  for (const {label, b, name} of cases) {
    const s = session(b, name), text = s.exec("show running-config").output;
    run(s, ["configure terminal"]);
    for (const line of text.split("\n")) if (!/^\s*(!|end$)/.test(line)) assert.equal(s.exec(line.trim()).output, "", `${label}: "${line.trim()}"`);
    run(s, ["end"]);
  }
});

test("a saved project that already has MAC addresses gets the ones a new VLAN interface or routed port brings, and keeps them through a rename", () => {
  const first = engineBackend({version: 1, nodes: [{name: "D1", kind: "switch", model: "L3-24"}], links: []}).exportSpec();
  assert.ok(first.nodes[0].macs);
  let saved;
  const b = engineBackend(first, {save: s => { saved = s; }});
  const s = createSession(b, "D1", {mode: "priv"});
  for (const line of ["configure terminal", "interface vlan 1", "ip address 10.0.0.1 255.255.255.0", "exit",
    "interface GigabitEthernet1/0/5", "no switchport", "ip address 10.0.5.1 255.255.255.0", "end", "write memory"]) assert.doesNotMatch(s.exec(line).output, /^%/m, line);
  const macs = saved.nodes[0].macs;
  assert.ok(macs[":bridge"] && macs["routed:GigabitEthernet1/0/5"], JSON.stringify(macs));
  assert.deepEqual(b.exportSpec().nodes[0].macs, macs);
  const renamed = {...saved, nodes: [{...saved.nodes[0], name: "CORE"}]};
  assert.deepEqual(engineBackend(renamed).exportSpec().nodes[0].macs, macs);
});
