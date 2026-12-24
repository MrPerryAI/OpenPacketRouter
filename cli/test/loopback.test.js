import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {modelPorts} from "../../engine/src/models.js";

for (const model of ["R4321","R4331","S2960"]) test(model, () => {
  const ports = modelPorts(model);
  if (model === "S2960") assert.equal(ports.find(p => p.name === "GigabitEthernet0/1")?.media, "copper");
  else {
    assert.equal(ports.length, model === "R4321" ? 4 : 5);
    assert.ok(ports.some(p => p.name === "GigabitEthernet0/0/0"));
  }
});
for (const [kind, model] of [["router","R2"],["switch","L3-24"]]) test(kind+" loopback", () => {
  const s = createSession(engineBackend({version:1,nodes:[{name:"A",kind,model}],links:[]}),"A");
  const run = line => s.exec(line).output;
  for (const line of ["enable","conf t","interface loopback 0","ip address 10.0.0.1 255.255.255.255","ipv6 address 2001:db8::1/128","end"]) assert.doesNotMatch(run(line), /%/,line);
  assert.match(run("show ip interface brief"), /Loopback0.*up.*up/);
  assert.match(run("show running-config"), /interface Loopback0/);
  run("conf t"); assert.doesNotMatch(run("no interface lo0"), /%/); run("end");
  assert.doesNotMatch(run("show running-config"), /Loopback0/);
});

test("a Layer 2 switch keeps its physical ports", () => {
  const s = createSession(engineBackend({version:1,nodes:[{name:"S",kind:"switch",model:"S24"}],links:[]}),"S");
  s.exec("enable"); s.exec("conf t");
  assert.match(s.exec("int lo0").output, /Layer 3 switch/);
});

test("a loopback can source IPv4 and IPv6 pings and a BGP session", () => {
  const nodes = [1,2].map(id => ({name:"R"+id,kind:"router",
    ifaces:{eth0:"192.0.2."+id+"/24",Loopback0:"10.0.0."+id+"/32"},
    ifaces6:{eth0:"2001:db8:1::"+id+"/64",Loopback0:"2001:db8::"+id+"/128"},
    routes:[["10.0.0."+(3-id)+"/32","192.0.2."+(3-id)]],
    routes6:[["2001:db8::"+(3-id)+"/128","2001:db8:1::"+(3-id)]]}));
  const b = engineBackend({version:1,nodes,links:[["R1:eth0","R2:eth0"]]});
  const s = createSession(b,"R1");
  s.exec("enable");
  for (const dst of ["10.0.0.2","2001:db8::2"]) assert.match(s.exec("ping "+dst+" source loopback 0").output,/100% success/);
  for (const l of ["conf t","router bgp 65001","neighbor 10.0.0.2 remote-as 65001","neighbor 10.0.0.2 update-source Lo0","end"])
    assert.doesNotMatch(s.exec(l).output,/%/,l);
  assert.match(s.exec("show run").output,/update-source Loopback0/);
  assert.equal(b.exportSpec().nodes[0].bgp.neighbors[0].updateSource,"Loopback0");
});

// ----- review of 097f6d7 -----
import {uciCommands, cableNotRendered} from "../src/backends/openwrt.js";

function one(kind = "router", extra = {model: "R2"}) {
  const b = engineBackend({version: 1, nodes: [{name: "A", kind, ...extra}], links: []});
  const s = createSession(b, "A");
  const run = l => s.exec(l).output;
  for (const l of ["enable", "conf t"]) run(l);
  return {s, run, b};
}
const ok = (run, lines) => { for (const l of lines) assert.doesNotMatch(run(l), /%/, l); };

for (const cmd of ["speed 100", "duplex full", "ip address dhcp", "standby 1 ip 10.0.0.2", "vrrp 1 address 10.0.0.2"])
  test("a loopback refuses " + cmd, () => {
    const {run} = one(); ok(run, ["int lo0", "ip address 10.0.0.1 255.255.255.0"]);   // a /24, so that 10.0.0.2 is in its subnet
    assert.match(run(cmd), /%.*(no cable|physical)/i);
  });
test("a loopback takes a bandwidth, as IOS does", () => {
  const {run} = one(); ok(run, ["int lo0", "bandwidth 100"]);
});
test("a router refuses an address that overlaps another interface", () => {
  const {run} = one(); ok(run, ["int g0/0", "ip address 10.1.0.1 255.255.255.0", "int lo1"]);
  assert.match(run("ip address 10.1.0.2 255.255.255.255"), /%.*overlaps.*0\/0/i);
  assert.match(run("ip address 10.0.0.1 255.0.0.0"), /%.*overlaps/i);
  ok(run, ["ip address 10.2.0.1 255.255.255.255", "int g0/0", "ip address 10.1.0.9 255.255.255.0"]);
});

test("help and Tab lead to a loopback number", () => {
  const {s} = one();
  assert.equal(s.complete("int l").line, "int loopback ");
  assert.equal(s.complete("interface loop").line, "interface loopback ");
  assert.match(s.help("interface ?"), /loopback/i);
  assert.match(s.help("interface loopback ?"), /<0-2147483647>/);
  assert.match(s.help("int lo ?"), /<0-2147483647>/);
  const pc = one("host", {ifaces: {eth0: "10.0.0.1/24"}});
  assert.doesNotMatch(pc.s.help("interface ?"), /loopback/i);
});

test("OSPF shows a loopback as a loopback", () => {
  const {run} = one();
  ok(run, ["int lo0", "ip address 10.0.0.1 255.255.255.255", "router ospf 1", "network 10.0.0.1 0.0.0.0 area 0", "end"]);
  assert.match(run("show ip ospf interface"), /Loopback0\s+Loopback\s+loopback/);
});

test("ebgp-multihop is typed, shown, saved and removed", () => {
  const {run, b, s} = one();
  ok(run, ["router bgp 1", "neighbor 192.0.2.2 remote-as 2", "neighbor 192.0.2.2 ebgp-multihop", "neighbor 192.0.2.2 update-source g0/0"]);
  assert.equal(b.exportSpec().nodes[0].bgp.neighbors[0].ebgpMultihop, 255);
  assert.match(s.help("neighbor 192.0.2.2 ?"), /ebgp-multihop/);
  ok(run, ["neighbor 192.0.2.2 ebgp-multihop 2", "end"]);
  assert.match(run("show run"), /neighbor 192\.0\.2\.2 ebgp-multihop 2/);
  ok(run, ["conf t", "router bgp 1", "no neighbor 192.0.2.2 ebgp-multihop", "end"]);
  assert.doesNotMatch(run("show run"), /ebgp-multihop/);
});

test("the OpenWrt export says it cannot carry a loopback", () => {
  const {run, b} = one(); ok(run, ["int lo0", "ip address 10.0.0.1 255.255.255.255"]);
  assert.throws(() => uciCommands(b.getConfig("A")), /loopback/i);
});

const running = () => {
  const nodes = [1, 2].map(i => ({name: "R" + i, kind: "router", model: "R4321", ifaces: {"GigabitEthernet0/0/0": "192.0.2." + i + "/24"},
    ifaces6: {"GigabitEthernet0/0/0": "2001:db8:1::" + i + "/64"},
    ospf: {networks: ["0.0.0.0/0"]}, ospf6: {interfaces: {"GigabitEthernet0/0/0": {}}}, eigrp: {asn: 1, networks: ["0.0.0.0/0"]}}));
  const b = engineBackend({version: 1, nodes, links: [["R1:GigabitEthernet0/0/0", "R2:GigabitEthernet0/0/0"]]});
  const s = createSession(b, "R1"), peer = createSession(b, "R2");
  s.exec("enable"); peer.exec("enable");
  return {b, run: l => s.exec(l).output, far: l => peer.exec(l).output};
};
test("typing a loopback on a running router restarts nothing and announces it", () => {
  const {b, run, far} = running();
  b.advance(60);
  ok(run, ["conf t", "int lo0", "ip address 10.7.7.7 255.255.255.255", "ipv6 address 2001:db8::7/128", "ipv6 ospf 1 area 0",
    "router ospf 1", "network 10.7.7.7 0.0.0.0 area 0", "end"]);
  b.advance(20);
  assert.match(far("show ip route"), /10\.7\.7\.7\/32/);
  assert.match(far("show ipv6 route"), /2001:db8::7\/128/);
  assert.match(run("show ip ospf neighbor"), /192\.0\.2\.2.*Full/i);
  assert.doesNotMatch(run("show logging"), /new configuration/);
  ok(run, ["conf t", "int lo0", "shutdown", "end"]);
  b.advance(20);
  assert.doesNotMatch(far("show ip route"), /10\.7\.7\.7/);
  ok(run, ["conf t", "no interface lo0", "end"]);
  b.advance(20);
  assert.match(run("show ipv6 ospf neighbor"), /Full/i);
});

test("the FRRouting export says when its OSPF route for a loopback differs", () => {
  const {run, b} = one();
  ok(run, ["int lo0", "ip address 10.0.0.1 255.255.255.0", "router ospf 1", "network 10.0.0.1 0.0.0.0 area 0", "end"]);
  const notes = () => cableNotRendered(b.getConfig("A"), {ports: b.ports("A")}).map(n => n.what).join("\n");
  assert.match(notes(), /Loopback0.*\/32/);
  ok(run, ["conf t", "int lo0", "ip ospf network point-to-point", "end"]);
  assert.doesNotMatch(notes(), /Loopback0/);
});

test("removing a loopback also takes it off the passive interfaces", () => {
  const {run} = one();
  ok(run, ["int lo0", "ip address 1.1.1.1 255.255.255.255", "ipv6 address 2001:db8::7/128", "ipv6 ospf 1 area 0", "exit", "router eigrp 1", "network 1.0.0.0", "passive-interface lo0",
    "exit", "ipv6 router ospf 1", "passive-interface lo0", "exit", "no interface lo0", "end"]);
  assert.doesNotMatch(run("show running-config"), /Loopback0/);
  ok(run, ["conf t", "int lo1", "ip address 1.1.1.2 255.255.255.255", "exit", "router eigrp 1", "passive-interface default", "no passive-interface lo1", "exit", "no interface lo1", "end"]);
  assert.doesNotMatch(run("show running-config"), /Loopback1/);
});

for (const [kind, model, name] of [["router", "R2", "Loopback0"], ["router", "R2", "GigabitEthernet0/0.10"], ["switch", "L3-24", "Loopback0"]]) test(`${kind} ${name}: OSPF set on the interface goes with it`, () => {
  const s = createSession(engineBackend({version: 1, nodes: [{name: "A", kind, model}], links: []}), "A"), run = l => s.exec(l).output;
  ok(run, ["enable", "conf t", ...(kind === "switch" ? ["ip routing"] : []), `interface ${name}`, "ip address 1.1.1.1 255.255.255.0", "ip ospf 1 area 0", "exit"]);
  assert.match(run("do show running-config"), new RegExp(`network interface ${name}`));
  ok(run, [`no interface ${name}`, `interface ${name}`, "ip address 1.1.1.1 255.255.255.0", "end"]);
  assert.doesNotMatch(run("show running-config"), new RegExp(`network interface ${name}`));
});
