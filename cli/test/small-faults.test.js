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
  ok("conf t","ip dhcp excluded-address 192.0.2.1","ip dhcp pool P","network 192.0.2.0 255.255.255.0");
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
