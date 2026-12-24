import test from "node:test";
import assert from "node:assert/strict";
import {Nat} from "../src/nat.js";
import {loadSpec, applySpec, validateSpec, ping} from "../src/index.js";
import {eigrpMetric} from "../src/eigrp.js";

test("PAT can borrow a loopback address on an outside link", () => {
  const net = loadSpec({version:1,nodes:[{kind:"router",name:"R",ifaces:{Loopback0:"192.0.2.1/32",wan:"10.0.0.2/24"}}],links:[]});
  const nat = new Nat(net.node("R"), {inside:["lan"],outside:["wan"],overload:{interface:"Loopback0"}});
  const packet = {src:"10.1.1.2",dst:"203.0.113.2",proto:"udp",udp:{sport:2000,dport:53}};
  assert.equal(nat.post(null,"lan","wan",packet).src,"192.0.2.1");
});

test("loopbacks supply router IDs, GRE endpoints and both ends of an iBGP session", () => {
  const nodes = [1,2].map(id => {
    const peer = 3-id;
    return {name:"R"+id,kind:"router",
      ifaces:{eth0:"192.0.2."+id+"/24",Loopback0:"10.0.0."+id+"/32",Tunnel0:"172.16.0."+id+"/30"},
      ifaces6:{Loopback0:"2001:db8::"+id+"/128"},
      routes:[["10.0.0."+peer+"/32","192.0.2."+peer]],
      tunnels:{Tunnel0:{source:"Loopback0",destination:"10.0.0."+peer}},
      ospf:{networks:["Loopback0"]}, ospf6:{interfaces:{Loopback0:{}}},
      eigrp:{asn:1,networks:["Loopback0"]},
      bgp:{asn:65001,networks:[],neighbors:[{ip:"10.0.0."+peer,remoteAs:65001,updateSource:"Loopback0"}]}};
  });
  const net = loadSpec({version:1,nodes,links:[["R1:eth0","R2:eth0"]]});
  net.run(30);
  const r = net.node("R1");
  for (const id of [r.ospf.routerId(), r.ospf6.rid, r.eigrp.routerId(), r.bgp.routerId(), r.tunnels.sourceAddress(nodes[0].tunnels.Tunnel0)]) assert.equal(id,"10.0.0.1");
  assert.equal(r.bgp.neighbors()[0].state,"Established");
});

// ----- changes to virtual interfaces are live (review of 097f6d7) -----

const clone = o => JSON.parse(JSON.stringify(o));
const NETS = ["10.0.0.0/8", "192.0.2.0/24"];
/** A - B on one cable; B must learn A's loopback networks from the protocol under test. */
function pair(proto, {loopback = true} = {}) {
  const settings = i => proto === "ospf" ? {ospf: {networks: NETS}}
    : proto === "eigrp" ? {eigrp: {asn: 1, networks: NETS}}
    : proto === "rip" ? {rip: {networks: NETS}}
    : {bgp: {asn: 65000 + i, networks: i === 1 ? ["10.7.7.7/32", "10.7.7.8/32"] : [], neighbors: [{ip: "192.0.2." + (3 - i), remoteAs: 65003 - i}]}};
  return {version: 1, links: [["A:eth0", "B:eth0"]], nodes: [1, 2].map(i => ({
    name: i === 1 ? "A" : "B", kind: "router",
    ifaces: {eth0: "192.0.2." + i + "/24", ...(i === 1 && loopback ? {Loopback0: "10.7.7.7/32"} : {})},
    ...settings(i),
  }))};
}
const learned = (net, cidr) => net.node("B").routingTable().some(r => r.cidr === cidr && r.protocol !== "connected");
function live(net, spec) {
  const r = applySpec(net, clone(spec));
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.swapped, [], "no device may restart");
}
const neighborSince = (net, proto) => proto === "ospf" ? net.node("A").ospf.neighbors().map(n => n.state).join()
  : proto === "bgp" ? net.node("A").bgp.neighbors().map(n => n.state).join()
  : proto === "eigrp" ? net.node("A").eigrp.neighbors().length : null;

for (const proto of ["ospf", "eigrp", "rip", "bgp"]) test(`${proto}: a loopback is added, shut, readdressed and removed without a restart`, () => {
  const without = pair(proto, {loopback: false});
  const net = loadSpec(clone(without)); net.run(60);
  const A = net.node("A"), process = A[proto], id = A[proto].routerId?.(), session = neighborSince(net, proto);
  const settle = proto === "rip" ? 40 : 12;
  const spec = pair(proto);
  const step = (next, present, absent = []) => {
    live(net, next); net.run(net.time + settle);
    for (const c of present) assert.ok(learned(net, c), `B must have ${c}`);
    for (const c of absent) assert.ok(!learned(net, c), `B must not have ${c}`);
    assert.equal(A[proto], process, "the process keeps running");
    assert.equal(A[proto].routerId?.(), id, "the router ID stays");
    assert.equal(neighborSince(net, proto), session);
  };
  const gone = proto === "rip" ? [] : ["10.7.7.7/32"];   // RIP holds a poisoned route down, checked below
  const usable = () => proto === "rip" ? !net.node("B").rip.fib().some(r => r.cidr === "10.7.7.7/32") : true;
  step(spec, ["10.7.7.7/32"]);
  const shut = clone(spec); shut.nodes[0].shutdown = ["Loopback0"];
  step(shut, [], gone); assert.ok(usable());
  step(spec, ["10.7.7.7/32"]);
  const moved = clone(spec); moved.nodes[0].ifaces.Loopback0 = "10.7.7.8/32";
  step(moved, ["10.7.7.8/32"], gone); assert.ok(usable());
  step(without, [], proto === "rip" ? [] : ["10.7.7.8/32"]);
});

for (const proto of ["ospf", "eigrp", "rip"]) test(`${proto}: a project opened with a shut loopback learns it after no shutdown`, () => {
  const spec = pair(proto), shut = clone(spec); shut.nodes[0].shutdown = ["Loopback0"];
  const net = loadSpec(clone(shut)); net.run(60);
  assert.ok(!learned(net, "10.7.7.7/32"));
  live(net, spec); net.run(net.time + 40);
  assert.ok(learned(net, "10.7.7.7/32"));
});

test("a Layer 3 switch withdraws a shut loopback and announces it again", () => {
  const spec = {version: 1, links: [["A:GigabitEthernet1/0/1", "B:eth0"]], nodes: [
    {name: "A", kind: "switch", model: "L3-24", ifaces: {"GigabitEthernet1/0/1": "192.0.2.1/24", Loopback0: "10.7.7.7/32"}, ospf: {networks: NETS}},
    {name: "B", kind: "router", ifaces: {eth0: "192.0.2.2/24"}, ospf: {networks: NETS}},
  ]};
  const net = loadSpec(clone(spec)); net.run(60);
  assert.ok(learned(net, "10.7.7.7/32"));
  const shut = clone(spec); shut.nodes[0].shutdown = ["Loopback0"];
  live(net, shut); net.run(net.time + 12); assert.ok(!learned(net, "10.7.7.7/32"));
  live(net, spec); net.run(net.time + 12); assert.ok(learned(net, "10.7.7.7/32"));
});

test("a subinterface address is added to a running router", () => {
  const spec = pair("ospf");
  const net = loadSpec(clone(spec)); net.run(60);
  const A = net.node("A"), ospf = A.ospf, next = clone(spec);
  next.nodes[0].ifaces["eth0.10"] = "10.10.10.1/24";
  live(net, next); net.run(net.time + 45);
  assert.equal(net.node("A"), A); assert.equal(A.ospf, ospf);
  assert.equal(A.ifaces["eth0.10"].mac, A.ifaces.eth0.mac);
  assert.ok(learned(net, "10.10.10.0/24"));
  live(net, spec); net.run(net.time + 45);
  assert.ok(!learned(net, "10.10.10.0/24"));
});

test("a router that had no address takes its first loopback as the router ID", () => {
  const spec = {version: 1, links: [], nodes: [{name: "A", kind: "router", ifaces: {},
    ospf: {networks: NETS}, eigrp: {asn: 1, networks: NETS}, bgp: {asn: 1, networks: [], neighbors: [{ip: "192.0.2.9", remoteAs: 1}]}}]};
  const net = loadSpec(clone(spec)); net.run(5);
  const A = net.node("A"); A.eigrp.routerId(); A.ospf.routerId(); A.bgp.routerId();
  const next = clone(spec); next.nodes[0].ifaces.Loopback0 = "10.7.7.7/32";
  live(net, next); net.run(net.time + 5);
  for (const p of [A.ospf, A.eigrp, A.bgp]) assert.equal(p.routerId(), "10.7.7.7");
});

function six(extra = {}) {
  return {version: 1, links: [["A:eth0", "B:eth0"]], nodes: [1, 2].map(i => ({
    name: i === 1 ? "A" : "B", kind: "router", ifaces: {eth0: "192.0.2." + i + "/24"},
    ifaces6: {eth0: "2001:db8:1::" + i + "/64"}, ospf6: {interfaces: {eth0: {}}}, ...(i === 1 ? extra : {}),
  }))};
}
const has6 = (net, cidr) => net.node("B").ospf6.fib().some(r => r.cidr === cidr);
const withLoop = () => six({ifaces: {eth0: "192.0.2.1/24", Loopback0: "10.7.7.7/32"},
  ifaces6: {eth0: "2001:db8:1::1/64", Loopback0: "2001:db8::7/128"}, ospf6: {interfaces: {eth0: {}, Loopback0: {}}}});

test("OSPFv3 announces and withdraws a loopback without restarting, and keeps its router ID", () => {
  const net = loadSpec(six()); net.run(60);
  const A = net.node("A"), process = A.ospf6;
  live(net, withLoop()); net.run(net.time + 12);
  assert.ok(has6(net, "2001:db8::7/128"));
  const shut = withLoop(); shut.nodes[0].shutdown = ["Loopback0"];
  live(net, shut); net.run(net.time + 12); assert.ok(!has6(net, "2001:db8::7/128"));
  live(net, withLoop()); net.run(net.time + 12); assert.ok(has6(net, "2001:db8::7/128"));
  const moved = withLoop(); moved.nodes[0].ifaces6.Loopback0 = "2001:db8::8/128";
  live(net, moved); net.run(net.time + 12); assert.ok(has6(net, "2001:db8::8/128")); assert.ok(!has6(net, "2001:db8::7/128"));
  live(net, six()); net.run(net.time + 12); assert.ok(!has6(net, "2001:db8::8/128"));
  assert.equal(A.ospf6, process); assert.equal(A.ospf6.rid, "192.0.2.1");
  assert.equal(A.ospf6.neighbors()[0].state, "Full");
});

test("removing the loopback that gave OSPFv3 its router ID leaves it running", () => {
  const net = loadSpec(withLoop()); net.run(60);
  const A = net.node("A"); assert.equal(A.ospf6.rid, "10.7.7.7");
  live(net, six()); net.run(net.time + 12);
  assert.equal(A.ospf6.rid, "10.7.7.7"); assert.equal(A.ospf6.neighbors()[0].state, "Full");
});

test("OSPFv3 ignores a shut loopback when it picks a router ID", () => {
  const spec = withLoop(); spec.nodes[0].shutdown = ["Loopback0"];
  const net = loadSpec(spec); net.run(60);
  assert.equal(net.node("A").ospf6.rid, "192.0.2.1");
});

test("OSPFv3 without any IPv4 address waits for one", () => {
  const spec = six({ifaces: {}}); const net = loadSpec(clone(spec)); net.run(40);
  assert.equal(net.node("A").ospf6.started, false);
  const next = clone(spec); next.nodes[0].ifaces = {Loopback0: "10.7.7.7/32"};
  live(net, next); net.run(net.time + 60);
  assert.equal(net.node("A").ospf6.rid, "10.7.7.7");
  assert.equal(net.node("A").ospf6.neighbors()[0]?.state, "Full");
});

test("EIGRP reports a loopback as IOS does", () => {
  const net = loadSpec(pair("eigrp")); net.run(30);
  const i = net.node("A").eigrp.ifs.get("Loopback0");
  assert.equal(i.bw, 8000000); assert.equal(i.delay, 500);
  assert.equal(eigrpMetric({bw: i.bw, delay: i.delay}), 128256);
});

// ----- eBGP needs a connected neighbor or ebgp-multihop -----
function ebgp(hops = [undefined, undefined]) {
  return {version: 1, links: [["A:eth0", "B:eth0"]], nodes: [1, 2].map((id, k) => ({
    name: id === 1 ? "A" : "B", kind: "router", ifaces: {eth0: "192.0.2." + id + "/24", Loopback0: "10.0.0." + id + "/32"},
    routes: [["10.0.0." + (3 - id) + "/32", "192.0.2." + (3 - id)]],
    bgp: {asn: 65000 + id, networks: [], neighbors: [{ip: "10.0.0." + (3 - id), remoteAs: 65003 - id, updateSource: "Loopback0", ...(hops[k] ? {ebgpMultihop: hops[k]} : {}), timers: {connect: 5}}]},
  }))};
}
const up = (net, name = "A") => net.node(name).bgp.neighbors()[0].state === "Established";

test("eBGP between loopbacks needs ebgp-multihop on both routers", () => {
  for (const [hops, want] of [[[], false], [[2], false], [[undefined, 2], false], [[2, 2], true], [[255, 255], true]]) {
    const net = loadSpec(ebgp(hops)); net.run(40);
    assert.equal(up(net), want, JSON.stringify(hops));
  }
});

test("ebgp-multihop changes take effect on a running router", () => {
  const net = loadSpec(ebgp()); net.run(30);
  live(net, ebgp([2, 2])); net.run(net.time + 20); assert.ok(up(net));
  live(net, ebgp()); net.run(net.time + 20); assert.ok(!up(net));
});

test("the hop limit is the TTL: one hop does not cross a router", () => {
  const spec = hops => ({version: 1, links: [["A:eth0", "M:left"], ["M:right", "B:eth0"]], nodes: [
    {name: "A", kind: "router", ifaces: {eth0: "10.1.0.1/24"}, routes: [["10.2.0.0/24", "10.1.0.254"]], bgp: {asn: 1, networks: [], neighbors: [{ip: "10.2.0.1", remoteAs: 2, ebgpMultihop: hops, timers: {connect: 5}}]}},
    {name: "M", kind: "router", ifaces: {left: "10.1.0.254/24", right: "10.2.0.254/24"}},
    {name: "B", kind: "router", ifaces: {eth0: "10.2.0.1/24"}, routes: [["10.1.0.0/24", "10.2.0.254"]], bgp: {asn: 2, networks: [], neighbors: [{ip: "10.1.0.1", remoteAs: 1, ebgpMultihop: hops, timers: {connect: 5}}]}},
  ]});
  for (const [hops, want] of [[1, false], [2, true]]) {
    const net = loadSpec(spec(hops)); net.run(40);
    assert.equal(up(net), want, "hops " + hops);
  }
});

test("update-source may name a port that has no address yet; taking the address away ends the session", () => {
  const spec = {version: 1, links: [["A:eth0", "B:eth0"]], nodes: [1, 2].map(id => ({
    name: id === 1 ? "A" : "B", kind: "router", ifaces: {eth0: "192.0.2." + id + "/24", Loopback0: "10.0.0." + id + "/32"},
    routes: [["10.0.0." + (3 - id) + "/32", "192.0.2." + (3 - id)]],
    bgp: {asn: 1, networks: [], neighbors: [{ip: "10.0.0." + (3 - id), remoteAs: 1, updateSource: "Loopback0", timers: {connect: 5}}]},
  }))};
  const net = loadSpec(clone(spec)); net.run(30); assert.ok(up(net));
  const gone = clone(spec); delete gone.nodes[0].ifaces.Loopback0;
  assert.deepEqual(validateSpec(gone).errors, []);
  live(net, gone); net.run(net.time + 2); assert.ok(!up(net));
  live(net, spec); net.run(net.time + 200); assert.ok(up(net));   // the other router holds the old session until its hold time ends
  const bare = clone(spec); bare.nodes[0] = {name: "A", kind: "router", model: "R4321", bgp: {asn: 1, networks: [], neighbors: [{ip: "10.0.0.2", remoteAs: 1, updateSource: "GigabitEthernet0/0/0"}]}};
  bare.links = [];
  assert.deepEqual(validateSpec(bare).errors, []);
});

// ----- a device answers its own addresses -----
test("a router and a Layer 3 switch ping their own addresses, unless the interface is shut", () => {
  for (const [kind, extra] of [["router", {}], ["switch", {model: "L3-24"}]]) {
    const spec = {version: 1, links: [], nodes: [{name: "A", kind, ...extra, ifaces: {Loopback0: "10.0.0.1/32"}, ifaces6: {Loopback0: "2001:db8::1/128"}}]};
    const net = loadSpec(clone(spec));
    for (const dst of ["10.0.0.1", "2001:db8::1"]) assert.equal(ping(net, "A", dst).ok, true, `${kind} ${dst}`);
    spec.nodes[0].shutdown = ["Loopback0"];
    const off = loadSpec(spec);
    for (const dst of ["10.0.0.1", "2001:db8::1"]) assert.equal(ping(off, "A", dst).ok, false, `${kind} shut ${dst}`);
  }
});

test("bandwidth, a link-local address and the native VLAN of a virtual interface change without a restart", () => {
  const base = pair("eigrp");
  const net = loadSpec(clone(base)); net.run(60);
  const A = net.node("A"), eigrp = A.eigrp;
  const step = next => { live(net, next); net.run(net.time + 20); assert.equal(net.node("A"), A); assert.equal(A.eigrp, eigrp); };
  const wide = clone(base); wide.nodes[0].bandwidth = {Loopback0: 100};
  step(wide); assert.equal(eigrp.ifs.get("Loopback0").bw, 100);
  step(base); assert.equal(eigrp.ifs.get("Loopback0").bw, 8000000);
  const ll = clone(wide); ll.nodes[0].ifaces6 = {Loopback0: "2001:db8::7/128"}; ll.nodes[0].linkLocal6 = {Loopback0: "fe80::7"};
  step(ll); assert.equal(A.v6.linkLocal("Loopback0"), "fe80::7");
  const other = clone(ll); other.nodes[0].linkLocal6.Loopback0 = "fe80::8";
  step(other); assert.equal(A.v6.linkLocal("Loopback0"), "fe80::8");
  const native = clone(base); native.nodes[0].ifaces["eth0.1"] = "10.10.1.1/24"; native.nodes[0].nativeSubinterfaces = ["eth0.1"];
  step(native); assert.equal(A.ifaces["eth0.1"].native, true);
  const tagged = clone(native); delete tagged.nodes[0].nativeSubinterfaces;
  step(tagged); assert.equal(A.ifaces["eth0.1"].native, false);
  step(base);
});

test("RIPng announces and withdraws a router's loopback without a restart", () => {
  const base = {version: 1, links: [["A:eth0", "B:eth0"]], nodes: [1, 2].map(i => ({name: i === 1 ? "A" : "B", kind: "router", ifaces6: {eth0: "2001:db8:1::" + i + "/64"}, ripng: {networks: ["eth0"]}}))};
  const lo = clone(base); lo.nodes[0].ifaces6.Loopback0 = "2001:db8::7/128"; lo.nodes[0].ripng.networks.push("Loopback0");
  const net = loadSpec(clone(base)); net.run(60);
  const A = net.node("A"), has = () => net.node("B").ripng.fib().some(r => r.cidr === "2001:db8::7/128");
  const step = (next, want) => { live(net, next); net.run(net.time + 60); assert.equal(has(), want); assert.equal(net.node("A"), A); };
  step(lo, true);
  const shut = clone(lo); shut.nodes[0].shutdown = ["Loopback0"];
  step(shut, false); step(lo, true); step(base, false);
});

test("an OSPF loopback costs 1 and its router installs no route to its own address", () => {
  const spec = pair("ospf"); spec.nodes[0].ifaces.Loopback0 = "10.7.7.7/24";
  const net = loadSpec(spec); net.run(60);
  assert.equal(net.node("A").ospf.interfaces().find(i => i.iface === "Loopback0").cost, 1);
  assert.ok(!net.node("A").routingTable().some(r => r.cidr === "10.7.7.7/32" && r.protocol === "ospf"));
  assert.equal(net.node("B").ospf.fib().find(r => r.cidr === "10.7.7.7/32").metric, 2);   // the gigabit cable and the loopback
});
