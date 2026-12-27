// More than one IPv4 address on a router or Layer 3 switch interface (spec key `secondary`). validate/l3 (secondary) compares it with Linux.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {runActions, validateSpec, Network} from "../src/index.js";

const read = f => JSON.parse(fs.readFileSync(new URL(`../../validate/l3/${f}`, import.meta.url)));
const lab = () => read("secondary.json");
const router = s => s.nodes.find(n => n.name === "R");
const ping = (src, dst, more) => ({do: "ping", src, dst, ...more});
const run = (spec, ...actions) => runActions(spec, actions).map(r => r.result);

test("the lab validates", () => { const v = validateSpec(lab(), read("secondary.actions.json")); assert.ok(v.ok, JSON.stringify(v.errors)); assert.deepEqual(v.warnings, []); });

test("the interface answers for both addresses and forwards between the two subnets on the one port", () => {
  const res = runActions(lab(), [ping("A", "10.1.1.1"), ping("A", "10.1.2.1"), ping("B", "10.1.2.1"), ping("B", "10.1.1.1"), ping("A", "10.1.2.10"), ping("B", "10.1.1.10")]);
  assert.deepEqual(res.map(r => r.result.ok), [true, true, true, true, true, true], JSON.stringify(res.map(r => r.result)));
  assert.deepEqual(res.map(r => r.result.from), ["10.1.1.1", "10.1.2.1", "10.1.2.1", "10.1.1.1", "10.1.2.10", "10.1.1.10"]);
});

test("the router's own packets, ARP requests and ICMP errors use the address of the other end's subnet", () => {
  const res = run(lab(), ping("R", "10.1.1.10"), ping("R", "10.1.2.10"), ping("A", "10.1.2.99", {timeout: 5}), ping("B", "10.1.1.99", {timeout: 5}), ping("B", "172.16.0.1"));
  assert.deepEqual(res.map(r => r.from), ["10.1.1.10", "10.1.2.10", "10.1.1.1", "10.1.2.1", "10.1.2.1"]);
  const net = Network.fromSpec(lab()), asked = [];
  const r = net.node("R"), send = r.send.bind(r);
  r.send = (port, f) => { if (f.type === "arp" && f.arp.op === "request") asked.push([f.arp.spa, f.arp.tpa]); return send(port, f); };
  for (const dst of ["10.1.2.10", "10.1.1.10"]) r.sendIp({dst, ttl: 64, proto: "icmp", icmp: {type: 8, code: 0, id: 1, seq: 1}});
  net.run(net.time + 1);
  assert.deepEqual(asked, [["10.1.2.1", "10.1.2.10"], ["10.1.1.1", "10.1.1.10"]]);
});

test("each subnet has its own connected route; a next hop on the further subnet works", () => {
  const s = lab(); router(s).routes = [["192.168.9.0/24", "10.1.2.10"]];
  const table = Network.fromSpec(s).node("R").routingTable();
  assert.deepEqual(table.filter(r => r.protocol === "connected").map(r => r.cidr).sort(), ["10.1.1.0/24", "10.1.2.0/24", "10.9.0.0/24"]);
  assert.equal(table.find(r => r.cidr === "192.168.9.0/24")?.iface, "eth0");
  assert.ok(validateSpec(s).ok); assert.deepEqual(validateSpec(s).warnings, []);
});

test("a file without the key is unchanged: no property on any interface, same results", () => {
  const s = lab(); delete router(s).secondary;
  const net = Network.fromSpec(s);
  for (const node of net.nodes.values()) for (const i of Object.values(node.ifaces)) assert.equal(Object.hasOwn(i, "secondaries"), false);
  assert.deepEqual(run(s, ping("A", "10.1.1.1"), ping("B", "10.1.1.1")).map(r => r.ok), [true, false]);
});

test("validation refuses what is not modelled, in plain words", () => {
  const bad = change => { const s = lab(); change(s); const v = validateSpec(s); assert.equal(v.ok, false); return v.errors.map(e => e.message).join(" | "); };
  assert.match(bad(s => { router(s).secondary.eth0 = ["10.1.1.7/24"]; }), /overlaps/);
  assert.match(bad(s => { router(s).secondary.eth0 = ["10.9.0.7/24"]; }), /overlaps/);
  assert.match(bad(s => { router(s).secondary.eth0 = ["10.1.2.0/24"]; }), /network itself|broadcast/);
  assert.match(bad(s => { router(s).secondary = {eth9: ["10.1.3.1/24"]}; }), /eth9/);
  assert.match(bad(s => { router(s).secondary.eth0 = "10.1.2.1/24"; }), /list/);
  assert.match(bad(s => { router(s).ifaces.eth0 = "dhcp"; }), /DHCP/i);
  assert.match(bad(s => { router(s).ifaces.Loopback0 = "1.1.1.1/32"; router(s).secondary.Loopback0 = ["2.2.2.2/32"]; }), /loopback/i);
  const s = lab(); s.nodes.find(n => n.name === "A").secondary = {eth0: ["10.1.3.1/24"]};   // a PC has one address
  assert.match(validateSpec(s).warnings.map(w => w.message).join(), /secondary/);
});

test("a further address waits, unused, while the interface has no first address", () => {
  const s = lab(); router(s).ifaces.eth0 = null;
  assert.ok(validateSpec(s).ok, JSON.stringify(validateSpec(s).errors));
  assert.deepEqual(Network.fromSpec(s).node("R").routingTable().map(r => r.cidr), ["10.9.0.0/24"]);
});

test("Layer 3 switch: a VLAN interface, a routed port; a router's subinterface", () => {
  const sw = {nodes: [
    {name: "S", kind: "switch", vlans: {p1: {access: 10}, p2: {access: 10}}, ifaces: {vlan10: "10.1.1.1/24", p3: "10.3.1.1/24"}, secondary: {vlan10: ["10.1.2.1/24"], p3: ["10.3.2.1/24"]}},
    {name: "A", kind: "host", ifaces: {eth0: "10.1.1.10/24"}, gw: "10.1.1.1"},
    {name: "B", kind: "host", ifaces: {eth0: "10.1.2.10/24"}, gw: "10.1.2.1"},
    {name: "C", kind: "host", ifaces: {eth0: "10.3.2.10/24"}, gw: "10.3.2.1"}],
    links: [["A:eth0", "S:p1"], ["B:eth0", "S:p2"], ["C:eth0", "S:p3"]]};
  assert.ok(validateSpec(sw).ok, JSON.stringify(validateSpec(sw).errors));
  assert.deepEqual(run(sw, ping("A", "10.1.2.10"), ping("B", "10.3.2.10"), ping("C", "10.3.2.1"), ping("A", "10.3.2.10")).map(r => r.ok), [true, true, true, true]);
  const sub = {nodes: [
    {name: "R", kind: "router", ifaces: {"eth0.10": "10.1.1.1/24"}, secondary: {"eth0.10": ["10.1.2.1/24"]}},
    {name: "S", kind: "switch", vlans: {p1: {trunk: [10]}, p2: {access: 10}, p3: {access: 10}}},
    {name: "A", kind: "host", ifaces: {eth0: "10.1.1.10/24"}, gw: "10.1.1.1"},
    {name: "B", kind: "host", ifaces: {eth0: "10.1.2.10/24"}, gw: "10.1.2.1"}],
    links: [["R:eth0", "S:p1"], ["A:eth0", "S:p2"], ["B:eth0", "S:p3"]]};
  assert.ok(validateSpec(sub).ok, JSON.stringify(validateSpec(sub).errors));
  assert.deepEqual(run(sub, ping("A", "10.1.2.10"), ping("B", "10.1.2.1")).map(r => r.ok), [true, true]);
});

test("an access list on the port filters both subnets", () => {
  const s = lab(); router(s).acl = {lists: {NO_B: [{action: "deny", src: "10.1.2.0/24"}, {action: "permit"}]}, bind: {eth0: {in: "NO_B"}}};
  assert.ok(validateSpec(s).ok, JSON.stringify(validateSpec(s).errors));
  assert.deepEqual(run(s, ping("A", "10.9.0.10"), ping("B", "10.9.0.10")).map(r => r.ok), [true, false]);
});

test("NAT: both subnets on the inside port are translated; overload uses the outside interface's first address", () => {
  const s = lab(), r = router(s);
  r.secondary.eth1 = ["10.9.1.1/24"];
  r.nat = {inside: ["eth0"], outside: ["eth1"], overload: true};
  const res = runActions(s, [ping("A", "10.9.0.10"), ping("B", "10.9.0.10")]);
  assert.deepEqual(res.map(x => x.result.ok), [true, true]);
  assert.deepEqual(res[1].nat.R.map(c => [c.orig.src, c.reply.dst]), [["10.1.1.10", "10.9.0.1"], ["10.1.2.10", "10.9.0.1"]]);
});

test("a DHCP request that arrives without a relay gets the pool of the first address's subnet, not the further one's", () => {
  const s = lab(); router(s).services = {dhcp: {range: ["10.1.2.100", "10.1.2.110"], router: "10.1.2.1", pools: [{range: ["10.1.1.100", "10.1.1.110"], router: "10.1.1.1"}]}};
  s.nodes.find(n => n.name === "A").ifaces.eth0 = "dhcp"; delete s.nodes.find(n => n.name === "A").gw;
  assert.ok(validateSpec(s).ok, JSON.stringify(validateSpec(s).errors));
  const net = Network.fromSpec(s); net.run(net.time + 20);
  assert.equal(net.node("A").ifaces.eth0.ip, "10.1.1.100");
});

test("removing a further address while the ARP table holds its neighbors: they are forgotten, the other subnet keeps working", async () => {
  const {applySpec} = await import("../src/live.js");
  const s = lab(), net = Network.fromSpec(s);
  const {ping: send} = await import("../src/apps.js");
  assert.ok(send(net, "A", "10.1.2.10").ok);
  const r = net.node("R");
  assert.ok(r.arp.has("10.1.2.10") && r.arp.has("10.1.1.10"));
  const next = lab(); delete router(next).secondary;
  assert.ok(applySpec(net, next).ok);
  assert.ok(net.node("R") === r, "changed in place, not restarted");
  assert.ok(!r.arp.has("10.1.2.10") && r.arp.has("10.1.1.10"));
  assert.equal(Object.hasOwn(r.ifaces.eth0, "secondaries"), false);
  assert.equal(send(net, "B", "10.1.1.10").ok, false);
  assert.equal(send(net, "A", "10.1.1.1").ok, true);
  assert.ok(applySpec(net, lab()).ok);
  assert.equal(send(net, "B", "10.1.1.10").ok, true);
});

const chain = extra => ({nodes: [
  {name: "R1", kind: "router", ifaces: {eth0: "10.0.1.1/24", eth1: "10.0.12.1/30"}, secondary: {eth0: ["172.16.5.1/24"]}, ...extra},
  {name: "R2", kind: "router", ifaces: {eth1: "10.0.12.2/30"}},
  {name: "H", kind: "host", ifaces: {eth0: "172.16.5.10/24"}, gw: "172.16.5.1"}],
  links: [["R1:eth1", "R2:eth1"], ["R1:eth0", "H:eth0"]]});
const learned = (s, at = 90) => { const net = Network.fromSpec(s); net.run(net.time + at); return net.node("R2").routingTable().filter(r => r.protocol !== "connected").map(r => r.cidr).sort(); };

test("OSPF, EIGRP and RIP advertise a further subnet that a network statement covers, and only then", () => {
  const ospf = nets => { const s = chain({ospf: {networks: nets}}); s.nodes[1].ospf = {networks: ["10.0.12.0/30"]}; return s; };
  const eigrp = nets => { const s = chain({eigrp: {asn: 1, networks: nets}}); s.nodes[1].eigrp = {asn: 1, networks: ["10.0.12.0/30"]}; return s; };
  const rip = nets => { const s = chain({rip: {networks: nets}}); s.nodes[1].rip = {networks: ["10.0.12.0/30"]}; return s; };
  for (const [name, make] of [["ospf", ospf], ["eigrp", eigrp], ["rip", rip]]) {
    const all = make(["10.0.1.0/24", "10.0.12.0/30", "172.16.5.0/24"]), v = validateSpec(all);
    assert.ok(v.ok, name + JSON.stringify(v.errors));
    assert.deepEqual(learned(all), ["10.0.1.0/24", "172.16.5.0/24"], name);
    assert.deepEqual(learned(make(["10.0.1.0/24", "10.0.12.0/30"])), ["10.0.1.0/24"], name + " uncovered");
  }
});

test("redistribute connected carries a further subnet the protocol does not cover", () => {
  const s = chain({ospf: {networks: ["10.0.12.0/30"], redistribute: [{source: "connected"}]}});
  s.nodes[1].ospf = {networks: ["10.0.12.0/30"]};
  assert.deepEqual(learned(s), ["10.0.1.0/24", "172.16.5.0/24"]);
});

test("adding and removing a further address while routing runs updates the neighbors", async () => {
  const {applySpec} = await import("../src/live.js");
  for (const key of ["ospf", "eigrp", "rip"]) {
    const make = on => {
      const nets = ["10.0.1.0/24", "10.0.12.0/30", "172.16.5.0/24"];
      const s = chain({[key]: key === "ospf" ? {networks: nets} : {...(key === "eigrp" ? {asn: 1} : {}), networks: nets}});
      s.nodes[1][key] = key === "ospf" ? {networks: ["10.0.12.0/30"]} : {...(key === "eigrp" ? {asn: 1} : {}), networks: ["10.0.12.0/30"]};
      if (!on) delete s.nodes[0].secondary;
      return s;
    };
    const net = Network.fromSpec(make(false)); net.run(net.time + 90);
    const seen = () => net.node("R2").routingTable().some(r => r.cidr === "172.16.5.0/24");
    assert.equal(seen(), false, key);
    assert.ok(applySpec(net, make(true)).ok, key); net.run(net.time + 90);
    assert.equal(seen(), true, key + " added");
    assert.ok(applySpec(net, make(false)).ok, key); net.run(net.time + 400);
    assert.equal(seen(), false, key + " removed");
  }
});

test("NAT overload uses the address in the next hop's subnet", () => {
  const lab = f => JSON.parse(fs.readFileSync(new URL(`../../validate/nat/nat-further-lab${f}.json`, import.meta.url)));
  assert.deepEqual(runActions(lab(""), lab(".actions")).map(r => r.result.ok), [true, true, true, true, true]);
});
