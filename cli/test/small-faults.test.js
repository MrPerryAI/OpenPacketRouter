import {test} from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
const spec = () => ({nodes: [
  {name: "R", kind: "router", model: "R2"},
  {name: "S", kind: "switch", model: "S24"},
  {name: "A", kind: "host", ifaces: {eth0: "dhcp"}},
], links: [["R:GigabitEthernet0/0", "S:FastEthernet0/1"], ["A:eth0", "S:FastEthernet0/2"]]});
const open = (device = "R", net = spec()) => {
  const backend = engineBackend(net), s = createSession(backend, device, {authenticate: false, mode: "priv"});
  const out = l => s.exec(l).output || "";
  const ok = (...lines) => { for (const l of lines) { const o = out(l); assert.ok(!o.startsWith("%") && !o.includes("^\n%"), `${l} -> ${o}`); } };
  return {backend, out, ok, running: () => { s.exec("end"); const t = out("show running-config"); s.exec("configure terminal"); return t; }};
};
import {uciCommands, uciNotRendered} from "../src/backends/openwrt.js";
const sections = (backend, dev = "S") => uciCommands(backend.getConfig(dev), {ports: backend.ports(dev)});
const vlanSections = lines => lines.filter(x => x.endsWith("=bridge-vlan")).map(x => +/bvlan(\d+)=/.exec(x)[1]).sort((a, b) => a - b);
test("OpenWrt export carries only the active VLANs of the database", () => {
  const {backend, ok} = open("S");
  ok("conf t", "vlan 10", "exit", "vlan 20", "shutdown", "exit", "int gi0/1", "switchport mode trunk");
  assert.deepEqual(vlanSections(sections(backend)), [1, 10, 1002, 1003, 1004, 1005]);
});
test("OpenWrt export leaves a port with no forwarding VLAN out of the bridge", () => {
  const {backend, ok} = open("S", {nodes: [{name: "S", kind: "switch", ports: ["p1", "p2"], vlanDb: {10: {shutdown: true}}, vlans: {p1: {access: 10}, p2: {access: 1}}}], links: []});
  ok("conf t");
  const lines = uciCommands(backend.getConfig("S"));
  assert.deepEqual(vlanSections(lines), [1]);
  assert.deepEqual(lines.filter(x => x.includes("br0.ports")), ["add_list network.br0.ports='p2'"]);
});
test("excluded pool warning",()=>{
  const {backend,ok}=open();
  ok("conf t","int g0/0","ip address 192.0.2.1 255.255.255.0","no shutdown","exit","ip dhcp excluded-address 192.0.2.1 192.0.2.254","ip dhcp pool P","network 192.0.2.0 255.255.255.0");
  assert.match(JSON.stringify(uciNotRendered(backend.getConfig("R"),{kind:"router",ports:backend.ports("R")})),/exclusions/);
});
for(const cmd of ["show ipv6 ospf","show ipv6 ospf neighbor"]) test(cmd,()=>{
  const {ok,out}=open();
  ok("conf t","int g0/0","ipv6 address 2001:db8::1/64","ipv6 ospf 1 area 0","end");
  assert.match(out(cmd),/router ID/i);
});
for(const cmd of ["interface Loopback2.10","interface lo2.10","ipv6 nd managed-config-flag","ipv6 nd other-config-flag","ip helper-address 192.0.2.1","ipv6 dhcp server P","standby version 2","delay 10","ip hello-interval eigrp 1 5","ip hold-time eigrp 1 15"]) test(cmd,()=>{
  const {ok,out}=open();
  ok("conf t","int loopback2");
  assert.match(out(cmd), cmd.startsWith("interface") ? /cannot have subinterfaces/ : /does not apply to a loopback/);
});
// R1 has a loopback to source from; R2 is the neighbor that serves as time, log and trap host
const pair = (back = true) => ({nodes: [
  {name: "R", kind: "router", ifaces: {"eth0": "192.0.2.1/24", "eth1": "198.51.100.1/24"}},
  {name: "N", kind: "router", ifaces: {"eth0": "192.0.2.2/24"}, routes: back ? [["10.9.9.9/32", "192.0.2.1"]] : []},
], links: [["R:eth0", "N:eth0"]]});
const sources = (backend, port) => {
  const node = backend.network().node("R"), send = node.sendIp.bind(node), seen = [];
  node.sendIp = p => { if (p.udp?.dport === port) seen.push(p.src ?? "outgoing"); return send(p); };
  return seen;
};
const loop = ["conf t", "int Loopback0", "ip address 10.9.9.9 255.255.255.255", "exit"];
for (const [cmd, port, setup, trigger] of [
  ["ntp source", 123, ["ntp server 192.0.2.2"], []],
  ["logging source-interface", 514, ["logging host 192.0.2.2"], ["int eth0", "shutdown", "no shutdown", "end", "configure terminal"]],
  ["snmp-server trap-source", 162, ["snmp-server host 192.0.2.2 version 2c public", "snmp-server enable traps"], ["int eth1", "shutdown", "exit"]],
]) test(`${cmd}: the packets carry that interface's address`, () => {
  const {ok, running, backend} = open("R", pair());
  ok(...loop, `${cmd} Loopback0`);
  assert.ok(running().includes(`${cmd} Loopback0`));
  const seen = sources(backend, port);
  for (const l of [...setup, ...trigger]) { ok(l); backend.network(); }   // applied one at a time, so a link that goes down and up is seen
  backend.advance(70);
  assert.ok(seen.length, "nothing was sent");
  assert.deepEqual([...new Set(seen)], ["10.9.9.9"]);
  ok(`no ${cmd}`);
  assert.ok(!running().includes(cmd));
});
test("traceroute source: replies go to the chosen address", () => {
  const without = open("R", pair(false));
  without.ok(...loop, "end");
  assert.match(without.out("traceroute 192.0.2.2"), /destination reached/);
  assert.match(without.out("traceroute 192.0.2.2 source Loopback0"), /no answer/);
  assert.doesNotMatch(without.out("traceroute 192.0.2.2 source Loopback0"), /destination reached/);
  const withRoute = open("R", pair());
  withRoute.ok(...loop, "end");
  assert.match(withRoute.out("traceroute 192.0.2.2 source Loopback0"), /destination reached/);
});
test("saved inspection",()=>{
  const {ok,out}=open("S");
  ok("conf t","ip arp inspection vlan 10","int fa0/1","ip verify source","end");
  assert.match(out("show ip dhcp snooping"),/inspection vlan 10[\s\S]*verify source/);
});
test("named protocol",()=>{
  const {ok,out}=open();
  ok("conf t","ip access-list extended TEST");
  assert.match(out("permit ospf any any"),/cannot be matched.*icmp.*tcp.*udp/i);
  assert.match(out("permit any any"),/name the protocol first/);
});
for(const [proto,command] of [["ospf","clear ip ospf process"],["eigrp","clear ip eigrp neighbors"]]) test(command,()=>{
  const {ok,backend}=open();
  ok("conf t","int g0/0","ip address 192.0.2.1 255.255.255.0","no shutdown","exit","router "+proto+" 1",proto==="ospf"?"network 192.0.2.0 0.0.0.255 area 0":"network 192.0.2.0","end");
  const process=()=>backend.network().node("R")[proto];
  assert.equal(process().routerId(),"192.0.2.1");
  ok("conf t","int Loopback1","ip address 198.51.100.9 255.255.255.255","end",command);
  assert.equal(process().routerId(),"198.51.100.9");
});
test("native VLAN unset",()=>{
  const {ok,out}=open("S");
  ok("conf t","int gi0/1","switchport mode trunk","end");
  assert.match(out("show interfaces | json"),/"nativeVlan":\s*null/);
});
test("layer 3 switch: show ip ospf interface NAME and clear ip ospf process", () => {
  const {ok, out} = open("S", {nodes: [{name: "S", kind: "switch", model: "L3-24"}], links: []});
  ok("conf t", "ip routing", "int Loopback0", "ip address 10.9.9.9 255.255.255.255", "exit", "router ospf 1", "network 10.9.9.9 0.0.0.0 area 0", "end");
  assert.match(out("show ip ospf interface Loopback0"), /Loopback0\s+Loopback/);
  assert.match(out("clear ip ospf process"), /Cleared 1 OSPF process/);
});
test("clear ip eigrp neighbors: the neighbor and its routes come back", () => {
  const net = {nodes: [
    {name: "R", kind: "router", ifaces: {eth0: "192.0.2.1/24"}, eigrp: {asn: 1, networks: ["192.0.2.0/24"]}},
    {name: "N", kind: "router", ifaces: {eth0: "192.0.2.2/24", eth1: "198.51.100.1/24"}, eigrp: {asn: 1, networks: ["192.0.2.0/24", "198.51.100.0/24"]}},
    {name: "H", kind: "host", ifaces: {eth0: "198.51.100.2/24"}},
  ], links: [["R:eth0", "N:eth0"], ["N:eth1", "H:eth0"]]};
  const {ok, out, backend} = open("R", net);
  const later = () => backend.advance(20);
  later();
  assert.match(out("show ip route"), /198\.51\.100\.0\/24/);
  ok("clear ip eigrp neighbors");
  later();
  assert.match(out("show ip eigrp neighbors"), /192\.0\.2\.2/);
  assert.match(out("show ip route"), /198\.51\.100\.0\/24/);
});
test("reserved file",()=>assert.doesNotMatch(open("S").out("copy running-config flash:config.text"),/\.\./));
import ensa16 from "../../tools/ccna-labs/ensa-16-ipsec-faults.mjs";
import net03 from "../../tools/ccna-labs/net-03-fix-vlan-and-dns-faults.mjs";
test("fault labs: the steps say where to look, not what is wrong", () => {
  const steps = [ensa16.tasks[0].text, ensa16.tasks[0].hint, ensa16.tasks[1].text, ensa16.tasks[1].hint, net03.tasks[3].text, ...net03.troubleshooting].join("\n");
  assert.doesNotMatch(steps, /Begin with BRANCH|deny ip|Put a deny|new source address|right VLAN|carry VLAN 10|Fa0\/2/);
});

// ---- source interfaces take every port name, and fall back when they cannot be used
const SOURCES = ["ntp source", "logging source-interface", "snmp-server trap-source"];
for (const model of ["R2", "L3-24", "R4"]) test(`source commands take every port name of model ${model}, kept on reopening`, () => {
  const net = {nodes: [{name: "X", kind: model.startsWith("L3") ? "switch" : "router", model}], links: []};
  const {ok, running, backend} = open("X", net);
  const names = [...backend.ports("X"), "lo0"];
  ok("conf t");
  if (model.startsWith("L3")) { ok("int vlan 1", "exit"); names.push("vlan1"); }
  else { ok(`int ${backend.ports("X")[0]}.10`, "exit"); names.push(`${backend.ports("X")[0]}.10`); }
  for (const name of names) for (const cmd of SOURCES) ok(`${cmd} ${name}`);
  const text = running();
  const reopened = open("X", JSON.parse(JSON.stringify(backend.network().spec)));
  for (const cmd of SOURCES) {
    const line = text.split("\n").find(l => l.startsWith(cmd + " "));
    assert.ok(line, `${cmd} is not in the configuration`);
    assert.ok(reopened.running().includes(line), `${line} was lost on reopening`);
  }
});

const SERVERS = [["ntp source", 123, ["ntp server 192.0.2.2"]], ["logging source-interface", 514, ["logging host 192.0.2.2"]],
  ["snmp-server trap-source", 162, ["snmp-server host 192.0.2.2 version 2c public", "snmp-server enable traps"]]];
// X has a port to the server N (out) and a second one (other) that is the chosen source
const wired = (model, out, other) => ({nodes: [
  {name: "X", kind: model.startsWith("L3") ? "switch" : "router", model},
  {name: "N", kind: "router", ifaces: {eth0: "192.0.2.2/24"}, routes: [["198.51.100.0/24", "192.0.2.1"]]},
  {name: "H", kind: "host", ifaces: {eth0: "198.51.100.9/24"}},
], links: [[`X:${out}`, "N:eth0"], [`X:${other}`, "H:eth0"]]});
const wire = (model, source, setup) => {
  const l3 = model.startsWith("L3");
  const [out, other] = l3 ? ["GigabitEthernet1/0/1", "GigabitEthernet1/0/2"] : ["GigabitEthernet0/0", "GigabitEthernet0/1"];
  const x = open("X", wired(model, out, other));
  x.ok("conf t", ...(l3 ? ["ip routing", `int ${out}`, "no switchport"] : [`int ${out}`]), "ip address 192.0.2.1 255.255.255.0", "no shutdown", "exit", ...setup, "exit");
  x.ok("conf t");
  return x;
};
const sent = (x, port, server, source) => {
  const node = x.backend.network().node("X"), stack = node.l3 || node, send = stack.sendIp.bind(stack), seen = [];
  stack.sendIp = p => { if (p.udp?.dport === port) seen.push(p.src ?? "outgoing"); return send(p); };
  for (const l of [...server, "int Loopback7", "exit", "end", "configure terminal"]) { x.ok(l); x.backend.network(); }
  x.backend.advance(70);
  assert.ok(seen.length, `nothing was sent with source ${source}`);
  return [...new Set(seen)];
};
const ROUTED = ["int g0/1", "ip address 198.51.100.1 255.255.255.0", "no shutdown", "exit"];
for (const [model, source, setup] of [
  ["R2", "g0/1", ROUTED],
  ["R2", "g0/1.10", ["int g0/1", "no shutdown", "exit", "int g0/1.10", "encapsulation dot1q 10", "ip address 198.51.100.1 255.255.255.0", "exit"]],
  ["L3-24", "g1/0/2", ["int g1/0/2", "no switchport", "ip address 198.51.100.1 255.255.255.0", "no shutdown", "exit"]],
  ["L3-24", "vlan1", ["int vlan 1", "ip address 198.51.100.1 255.255.255.0", "no shutdown", "exit"]],
]) for (const [cmd, port, server] of SERVERS) test(`${cmd} ${source} on ${model}: the packets carry its address`, () => {
  const x = wire(model, source, setup);
  x.ok(`${cmd} ${source}`);
  assert.deepEqual(sent(x, port, server, source), ["198.51.100.1"]);
});
for (const [what, setup, source] of [
  ["missing", [], "lo9"],
  ["without an address", [], "g0/1"],
  ["shut", [...ROUTED, "int g0/1", "shutdown", "exit"], "g0/1"],
]) for (const [cmd, port, server] of SERVERS) test(`${cmd} with a source ${what}: the outgoing address, and the setting stays`, () => {
  const x = wire("R2", source, setup);
  x.ok(`${cmd} ${source}`);
  assert.deepEqual(sent(x, port, server, source), ["outgoing"]);
  assert.match(x.running(), new RegExp(`^${cmd} \\S+`, "m"));
});

// ---- a refused interface line must not leave its block to the interface chosen before
test("after a refused interface command the following lines are refused too", () => {
  const {ok, out, running} = open();
  ok("conf t", "interface Loopback2", "ip address 2.2.2.2 255.255.255.255");
  for (const header of ["interface Loopback2.10", "int lo2.10"]) {
    ok("interface Loopback2");
    assert.match(out(header), /cannot have subinterfaces/, header);
    assert.match(out("ip address 10.1.1.1 255.255.255.0"), /%/, header);
  }
  assert.match(running(), /ip address 2\.2\.2\.2/);
  assert.doesNotMatch(running(), /10\.1\.1\.1/);
});
test("a typing mistake after interface keeps the mode, and the right command works", () => {
  const backend = engineBackend(spec()), s = createSession(backend, "R", {authenticate: false, mode: "priv"});
  for (const l of ["conf t", "int g0/0"]) s.exec(l);
  for (const typo of ["int g0/11", "int bogus", "interface range"]) {
    assert.match(s.exec(typo).output, /%/, typo);
    assert.match(s.prompt(), /\(config-if\)#$/, typo);
  }
  assert.equal(s.exec("int g0/1").output || "", "");
  assert.match(s.prompt(), /\(config-if\)#$/);
});

// an older project holds these under a loopback: build one by moving what a physical port accepts
for (const [set, undo, kept = set] of [
  ["ipv6 nd managed-config-flag", "no ipv6 nd managed-config-flag"], ["ipv6 nd other-config-flag", "no ipv6 nd other-config-flag"],
  ["no ipv6 nd autonomous", "ipv6 nd autonomous"], ["ip helper-address 192.0.2.1", "no ip helper-address 192.0.2.1"],
  ["ipv6 dhcp server P", "no ipv6 dhcp server"],
]) test(`an older project's "${set}" on a loopback can be removed`, () => {
  const made = open("R", {nodes: [{name: "R", kind: "router", model: "R2"}], links: []});
  made.ok("conf t", "int g0/0", "ipv6 address 2001:db8::1/64", set);
  const older = JSON.parse(JSON.stringify(made.backend.network().spec).replaceAll("GigabitEthernet0/0", "Loopback2"));
  const {ok, running} = open("R", older);
  assert.ok(running().includes(` ${kept}`), `not in the older project: ${running()}`);
  ok("int loopback2", undo);
  assert.ok(!running().includes(` ${kept}`), `still there: ${running()}`);
});
for (const undo of ["no delay", "no standby version", "no ip hello-interval eigrp 1", "no ip hold-time eigrp 1"]) test(`${undo} works on a loopback`, () => {
  const {ok} = open();
  ok("conf t", "int loopback2", undo);
});

test("encapsulation on a loopback does not advise a loopback subinterface", () => {
  const {ok, out} = open();
  ok("conf t", "int loopback0");
  assert.match(out("encapsulation dot1q 5"), /loopback carries no VLAN/i);
});

test("show ipv6 ospf: an address on a shut interface gives no router ID, and the message still says so", () => {
  const {ok, out, backend} = open("R", {nodes: [{name: "R", kind: "router", model: "R2"}, {name: "H", kind: "host", ifaces: {eth0: "dhcp"}}], links: [["R:GigabitEthernet0/0", "H:eth0"]]});
  ok("conf t", "ipv6 unicast-routing", "int g0/0", "ipv6 address 2001:db8::1/64", "ipv6 ospf 1 area 0", "no shutdown", "end");
  assert.match(out("show ipv6 ospf"), /needs a router ID/);
  ok("conf t", "int g0/1", "ip address 192.0.2.7 255.255.255.0", "end");
  for (const cmd of ["show ipv6 ospf", "show ipv6 ospf neighbor"]) assert.match(out(cmd), /needs a router ID/);
  ok("conf t", "int g0/1", "no shutdown", "end");
  backend.advance(5);
  assert.match(out("show ipv6 ospf"), /router ID 192\.0\.2\.7/);
});

test("OpenWrt export carries the voice VLAN tagged", () => {
  const {backend, ok} = open("S");
  ok("conf t", "int fa0/1", "switchport mode access", "switchport access vlan 10", "switchport voice vlan 150");
  const lines = sections(backend);
  assert.ok(lines.includes("add_list network.bvlan150.ports='FastEthernet0/1:t'"), lines.join("\n"));
  assert.ok(lines.includes("add_list network.bvlan10.ports='FastEthernet0/1:u*'"));
});
