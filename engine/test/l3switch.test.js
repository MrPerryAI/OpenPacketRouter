// Layer 3 switches: routing protocols, backup gateways, DHCP and access lists on VLAN interfaces and routed ports.
import test from "node:test";
import assert from "node:assert/strict";
import {Network, ping, validateSpec} from "../src/index.js";
import {applySpec} from "../src/live.js";

const at = (net, t) => { net.run(t); if (net.time < t) net.time = t; };
const trunk = {trunk: [10, 20]};
const hsrp = (ip, over = {}) => ({group: ip.split(".")[2] === "10" ? 10 : 20, ip, ...over});

// PC10/PC20 - ACC - {D1, D2} (trunks, D1-D2 trunk too) - R1 on routed ports - SRV
const spec = ({proto = "ospf", stp = false} = {}) => {
  const routing = (nets) => proto === "ospf" ? {ospf: {networks: nets}} : proto === "rip" ? {rip: {networks: nets}} : {eigrp: {asn: 1, networks: nets}};
  const dist = (name, n, up, pri) => ({name, kind: "switch", model: "L3-24", ...(stp ? {stp: {mode: "rapid-pvst"}} : {}),
    vlans: {"GigabitEthernet1/1/1": trunk, "GigabitEthernet1/0/2": trunk},
    ifaces: {vlan10: `10.0.10.${n}/24`, vlan20: `10.0.20.${n}/24`, "GigabitEthernet1/0/24": up},
    hsrp: [hsrp("10.0.10.254", {iface: "vlan10", priority: pri[0], preempt: true}), hsrp("10.0.20.254", {iface: "vlan20", priority: pri[1], preempt: true})],
    ...routing(["10.0.0.0/8"])});
  return {version: 1, nodes: [
    {name: "PC10", kind: "host", ifaces: {eth0: "10.0.10.10/24"}, gw: "10.0.10.254"},
    {name: "PC20", kind: "host", ifaces: {eth0: "10.0.20.10/24"}, gw: "10.0.20.254"},
    {name: "ACC", kind: "switch", model: "S24", vlans: {"FastEthernet0/1": {access: 10}, "FastEthernet0/2": {access: 20}, "GigabitEthernet0/1": trunk, "GigabitEthernet0/2": trunk}},
    dist("D1", 1, "10.1.1.1/30", [110, 90]),
    dist("D2", 2, "10.1.2.1/30", [90, 110]),
    {name: "R1", kind: "router", ifaces: {eth0: "10.1.1.2/30", eth1: "10.1.2.2/30", eth2: "10.9.0.1/24"}, ...routing(["10.0.0.0/8"])},
    {name: "SRV", kind: "server", ifaces: {eth0: "10.9.0.10/24"}, gw: "10.9.0.1"},
  ], links: [
    ["PC10:eth0", "ACC:FastEthernet0/1"], ["PC20:eth0", "ACC:FastEthernet0/2"],
    ["ACC:GigabitEthernet0/1", "D1:GigabitEthernet1/1/1"], ["ACC:GigabitEthernet0/2", "D2:GigabitEthernet1/1/1"],
    ["D1:GigabitEthernet1/0/2", "D2:GigabitEthernet1/0/2"],
    ["D1:GigabitEthernet1/0/24", "R1:eth0"], ["D2:GigabitEthernet1/0/24", "R1:eth1"], ["SRV:eth0", "R1:eth2"],
  ]};
};
// spanning tree is needed: the three switches form a loop
const build = (o = {}, t = 100) => { const net = Network.fromSpec(spec({stp: true, ...o})); at(net, t); return net; };
const l3 = (net, n) => net.node(n).l3 || net.node(n);
const states = (net, n) => l3(net, n).hsrp.describe().map(g => g.state);
const table = (net, n) => l3(net, n).routingTable().map(r => `${r.protocol} ${r.cidr}`);

test("the spec check takes routing on a Layer 3 switch and refuses it on a Layer 2 one in plain words", () => {
  assert.deepEqual(validateSpec(spec()).errors, []);
  for (const [key, value] of [["ospf", {networks: ["10.0.0.0/8"]}], ["rip", {networks: ["10.0.0.0/8"]}], ["eigrp", {asn: 1, networks: ["10.0.0.0/8"]}],
    ["hsrp", [{iface: "vlan10", group: 1, ip: "10.0.10.254"}]], ["vrrp", [{iface: "vlan10", vrid: 1, ip: "10.0.10.254"}]]]) {
    const s = spec(); s.nodes[2].ifaces = {vlan10: "10.0.10.3/24"}; s.nodes[2][key] = value;
    const messages = validateSpec(s).errors.map(e => e.message).join("\n");
    assert.match(messages, /layer 2 only/i, key);
  }
});

for (const proto of ["ospf", "rip", "eigrp"]) test(`${proto} runs over VLAN interfaces and routed ports and hosts reach the server`, () => {
  const net = build({proto}, proto === "rip" ? 150 : 100);
  assert.ok(table(net, "D1").includes(`${proto} 10.9.0.0/24`), table(net, "D1").join());
  assert.ok(table(net, "R1").includes(`${proto} 10.0.10.0/24`), table(net, "R1").join());
  assert.ok(ping(net, "PC10", "10.9.0.10").ok);
  assert.ok(ping(net, "PC20", "10.9.0.10").ok);
});

test("OSPF neighbors form on both the VLAN interfaces and the routed port", () => {
  const net = build();
  const n = l3(net, "D1").ospf.neighbors().filter(x => x.state.startsWith("Full") || x.state === "Full");
  const on = new Set(n.map(x => x.interface ?? x.iface));
  for (const i of ["vlan10", "vlan20", "GigabitEthernet1/0/24"]) assert.ok(on.has(i), `${i}: ${JSON.stringify(l3(net, "D1").ospf.neighbors())}`);
});

test("two switches back each other up: each is active for one VLAN, and takes both when the other fails, then gives one back", () => {
  const net = build();
  assert.deepEqual(states(net, "D1"), ["active", "standby"]);
  assert.deepEqual(states(net, "D2"), ["standby", "active"]);
  assert.ok(ping(net, "PC10", "10.0.10.254").ok);
  assert.equal(net.node("PC10").arp.get("10.0.10.254").mac, "00:00:0c:07:ac:0a");
  // D1 loses both of its downlinks: D2 takes VLAN 10
  net.setLink("D1:GigabitEthernet1/1/1", false); net.setLink("D1:GigabitEthernet1/0/2", false);
  at(net, net.time + 40);
  assert.deepEqual(states(net, "D2"), ["active", "active"]);
  assert.ok(ping(net, "PC10", "10.9.0.10").ok, "PC10 goes through D2");
  net.setLink("D1:GigabitEthernet1/1/1", true); net.setLink("D1:GigabitEthernet1/0/2", true);
  at(net, net.time + 80);
  assert.deepEqual(states(net, "D1"), ["active", "standby"]);
  assert.ok(ping(net, "PC10", "10.9.0.10").ok);
});

test("tracking a routed port lowers the priority and hands the VLAN over", () => {
  const s = spec({stp: true});
  s.nodes[3].hsrp[0].track = [{iface: "GigabitEthernet1/0/24", decrement: 30}];
  const net = Network.fromSpec(s); at(net, 100);
  assert.equal(states(net, "D1")[0], "active");
  net.setLink("D1:GigabitEthernet1/0/24", false); at(net, net.time + 30);
  assert.equal(states(net, "D2")[0], "active");
  assert.equal(l3(net, "D1").hsrp.describe()[0].effectivePriority, 80);
});

test("VRRP on VLAN interfaces", () => {
  const s = spec({stp: true});
  for (const [i, n] of [[3, 1], [4, 2]]) { delete s.nodes[i].hsrp; s.nodes[i].vrrp = [{iface: "vlan10", vrid: 10, ip: "10.0.10.254", priority: n === 1 ? 120 : 100, virtualMac: true}]; }
  const net = Network.fromSpec(s); at(net, 100);
  assert.equal(l3(net, "D1").vrrp.describe()[0].state, "master");
  assert.equal(l3(net, "D2").vrrp.describe()[0].state, "backup");
  assert.ok(ping(net, "PC10", "10.9.0.10").ok);
  net.setLink("D1:GigabitEthernet1/1/1", false); net.setLink("D1:GigabitEthernet1/0/2", false); at(net, net.time + 30);
  assert.equal(l3(net, "D2").vrrp.describe()[0].state, "master");
  assert.ok(ping(net, "PC10", "10.9.0.10").ok);
});

// one Layer 3 switch: PC on an access port in VLAN 10, a second switch across a trunk in VLAN 20
const small = (over = {}) => ({version: 1, nodes: [
  {name: "PC", kind: "host", ifaces: {eth0: "dhcp"}},
  {name: "H2", kind: "host", ifaces: {eth0: "10.0.20.10/24"}, gw: "10.0.20.1"},
  {name: "SW", kind: "switch", model: "L3-24", vlans: {"GigabitEthernet1/0/1": {access: 10}, "GigabitEthernet1/0/2": {access: 20}},
    ifaces: {vlan10: "10.0.10.1/24", vlan20: "10.0.20.1/24"}, ...over},
], links: [["PC:eth0", "SW:GigabitEthernet1/0/1"], ["H2:eth0", "SW:GigabitEthernet1/0/2"]]});

test("the switch serves DHCP to a VLAN", () => {
  const net = Network.fromSpec(small({services: {dhcp: {range: ["10.0.10.50", "10.0.10.60"], router: "10.0.10.1"}}}));
  at(net, 30);
  assert.equal(net.node("PC").ifaces.eth0.ip, "10.0.10.50");
  assert.ok(ping(net, "PC", "10.0.20.10").ok);
});

test("an access list on a VLAN interface blocks one VLAN", () => {
  const s = small({acl: {lists: {NO20: [{action: "deny", src: "10.0.20.0/24"}, {action: "permit"}]}, bind: {vlan20: {in: "NO20"}}}});
  s.nodes[0].ifaces.eth0 = "10.0.10.10/24"; s.nodes[0].gw = "10.0.10.1";
  const net = Network.fromSpec(s); at(net, 5);
  assert.ok(!ping(net, "H2", "10.0.10.10").ok);
  assert.ok(ping(net, "PC", "10.0.10.1").ok);
});

test("a VLAN interface goes down when its VLAN has no port up, and its routes go with it", () => {
  const s = small({ospf: {networks: ["10.0.0.0/8"]}}); s.nodes[0].ifaces.eth0 = "10.0.10.10/24";
  const net = Network.fromSpec(s); at(net, 60);
  const connected = () => l3(net, "SW").routingTable().map(r => r.iface);
  assert.ok(connected().includes("vlan10") && l3(net, "SW").ospf.interfaces().some(i => i.iface === "vlan10"));
  net.setLink("SW:GigabitEthernet1/0/1", false); at(net, net.time + 1);
  assert.ok(!connected().includes("vlan10"));
  assert.ok(!l3(net, "SW").ospf.interfaces().some(i => i.iface === "vlan10"), "OSPF stops on the interface");
  net.setLink("SW:GigabitEthernet1/0/1", true); at(net, net.time + 1);
  assert.ok(connected().includes("vlan10") && l3(net, "SW").ospf.interfaces().some(i => i.iface === "vlan10"));
});

test("editing one setting never restarts the switch, drops its MAC table or its spanning tree", () => {
  const first = spec({stp: true});
  const net = Network.fromSpec(first); at(net, 100);
  assert.ok(ping(net, "PC10", "10.9.0.10").ok);
  const d1 = net.node("D1"), stp = d1.stp, stack = d1.l3, ospf = stack.ospf, macs = d1.table.size;
  let s = structuredClone(first);
  const edit = change => {
    change(s.nodes[3]); const r = applySpec(net, structuredClone(s)); assert.ok(r.ok, r.reason); assert.deepEqual(r.swapped, []);
    assert.equal(net.node("D1"), d1); assert.equal(d1.stp, stp); assert.equal(d1.l3, stack); assert.ok(d1.table.size >= macs);
    at(net, net.time + 60);
  };
  edit(n => { n.ospf.interfaces = {vlan10: {cost: 50}}; });
  assert.equal(stack.ospf, ospf, "the OSPF process keeps running");
  edit(n => { n.ifaces.vlan30 = "10.0.30.1/24"; });
  assert.ok(stack.ifaces.vlan30);
  edit(n => { n.ifaces.vlan20 = "10.0.20.3/24"; });
  assert.equal(stack.ifaces.vlan20.ip, "10.0.20.3");
  assert.ok(ping(net, "PC20", "10.0.20.3").ok);
  edit(n => { delete n.ifaces.vlan30; });
  assert.ok(!stack.ifaces.vlan30);
  edit(n => { n.shutdown = ["vlan20"]; });
  assert.ok(!stack.routingTable().some(r => r.iface === "vlan20"));
  edit(n => { delete n.shutdown; });
  assert.ok(stack.routingTable().some(r => r.iface === "vlan20"));
  edit(n => { n.hsrp[0].priority = 50; });
  assert.equal(states(net, "D2")[0], "active");
  edit(n => { n.services = {dhcp: {range: ["10.0.10.100", "10.0.10.110"]}}; });
  edit(n => { n.acl = {lists: {A: [{action: "permit"}]}, bind: {vlan10: {in: "A"}}}; });
  edit(n => { delete n.ospf; });
  assert.equal(stack.ospf, null);
  edit(n => { n.ospf = {networks: ["10.0.0.0/8"]}; });
  assert.ok(table(net, "D1").includes("ospf 10.9.0.0/24"));
  edit(n => { n.ipRouting = false; });
  assert.ok(!stack.ospf && !table(net, "D1").some(x => x.startsWith("ospf")), "no ip routing stops the protocols");
  edit(n => { delete n.ipRouting; });
  assert.ok(ping(net, "PC10", "10.9.0.10").ok);
});

test("turning a port into a routed port and back keeps the switch and its spanning tree", () => {
  const first = small(); first.nodes[2].stp = {mode: "rapid-pvst"};
  first.nodes[0].ifaces.eth0 = "10.0.10.10/24"; first.nodes[0].gw = "10.0.10.1";
  const net = Network.fromSpec(first); at(net, 40);
  const sw = net.node("SW"), stp = sw.stp;
  const s = structuredClone(first), n = s.nodes[2];
  delete n.vlans["GigabitEthernet1/0/2"]; n.ifaces = {vlan10: "10.0.10.1/24", "GigabitEthernet1/0/2": "10.0.20.1/24"};
  let r = applySpec(net, structuredClone(s)); assert.ok(r.ok, r.reason); assert.deepEqual(r.swapped, []);
  assert.equal(net.node("SW"), sw); assert.equal(sw.stp, stp);
  at(net, net.time + 10);
  net.node("H2").arp.clear();   // the gateway address moved to the routed port's own MAC
  assert.ok(ping(net, "H2", "10.0.10.10").ok);
  r = applySpec(net, structuredClone(first)); assert.ok(r.ok && !r.swapped.length, r.reason);
  at(net, net.time + 40);
  net.node("H2").arp.clear();
  assert.ok(ping(net, "H2", "10.0.10.10").ok);
});

test("reload boots the saved routing again", () => {
  const net = build();
  net.reload("D1", undefined, validateSpec);
  at(net, net.time + 100);
  assert.ok(table(net, "D1").includes("ospf 10.9.0.0/24"));
  assert.ok(ping(net, "PC20", "10.9.0.10").ok);
});

test("a port becomes a routed port on a running switch whose spanning tree has ports with nothing plugged in", () => {
  for (const mode of ["stp", "pvst", "rstp", "rapid-pvst"]) {
    const spec = {version: 1, nodes: [{name: "H", kind: "host", ifaces: {eth0: "10.0.10.10/24"}},
      {name: "SW", kind: "switch", model: "L3-24", stp: {mode}, vlans: {"GigabitEthernet1/0/1": {access: 10}}, ifaces: {vlan10: "10.0.10.1/24"}}],
    links: [["H:eth0", "SW:GigabitEthernet1/0/1"]]};
    const net = Network.fromSpec(spec); net.run(40);
    const next = structuredClone(spec); next.nodes[1].ifaces["GigabitEthernet1/0/24"] = "10.1.1.1/30";
    const r = applySpec(net, next);
    assert.ok(r.ok && !r.swapped.length, `${mode}: ${r.reason}`);
  }
});
