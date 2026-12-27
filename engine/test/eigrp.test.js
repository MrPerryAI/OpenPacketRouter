import test from "node:test";
import assert from "node:assert/strict";
import {Network, ping, validateSpec} from "../src/index.js";
import {eigrpMetric} from "../src/eigrp.js";

const at = (net, t) => { net.run(t); if (net.time < t) net.time = t; };
const FE = n => ({[n]: {speed: 100}});
const net1 = (cidr, wild) => ({network: cidr, wildcard: wild});
const router = (name, ifaces, eigrp, extra = {}) => ({name, kind: "router", ifaces, ethernet: Object.assign({}, ...Object.keys(ifaces).map(FE)), eigrp: {asn: 1, ...eigrp}, ...extra});
const host = (name, ip, gw) => ({name, kind: "host", ifaces: {eth0: ip}, gw});
const routes = (net, r) => net.node(r).eigrp.describe().map(x => `${x.network} via ${x.nextHop} ${x.metric}`);

// H1 - R1 - R2 - R3 - H3, FastEthernet everywhere
const chain = (extra = {}) => ({version: 1, name: "chain", nodes: [
  router("R1", {eth0: "10.12.0.1/24", eth1: "10.1.0.1/24"}, {networks: [net1("10.0.0.0", "0.255.255.255")], passive: ["eth1"], ...extra}),
  router("R2", {eth0: "10.12.0.2/24", eth1: "10.23.0.2/24"}, {networks: [net1("10.0.0.0", "0.255.255.255")], ...extra}),
  router("R3", {eth0: "10.23.0.3/24", eth1: "10.3.0.1/24"}, {networks: [net1("10.0.0.0", "0.255.255.255")], passive: ["eth1"], ...extra}),
  host("H1", "10.1.0.10/24", "10.1.0.1"), host("H3", "10.3.0.10/24", "10.3.0.1")],
  links: [["R1:eth0", "R2:eth0", 1], ["R2:eth1", "R3:eth0", 1], ["R1:eth1", "H1:eth0", 1], ["R3:eth1", "H3:eth0", 1]]});

// R1 - R2 - R4 and R1 - R3 - R4: R2 path cheaper, R3 path a feasible successor
const diamond = () => ({version: 1, name: "diamond", nodes: [
  router("R1", {eth0: "10.12.0.1/24", eth1: "10.13.0.1/24", eth2: "10.1.0.1/24"}, {networks: [net1("10.0.0.0", "0.255.255.255")], passive: ["eth2"], interfaces: {eth1: {bandwidth: 10000}}}),
  router("R2", {eth0: "10.12.0.2/24", eth1: "10.24.0.2/24"}, {networks: [net1("10.0.0.0", "0.255.255.255")]}),
  router("R3", {eth0: "10.13.0.3/24", eth1: "10.34.0.3/24"}, {networks: [net1("10.0.0.0", "0.255.255.255")]}),
  router("R4", {eth0: "10.24.0.4/24", eth1: "10.34.0.4/24", eth2: "10.4.0.1/24"}, {networks: [net1("10.0.0.0", "0.255.255.255")], passive: ["eth2"]}),
  host("H1", "10.1.0.10/24", "10.1.0.1"), host("H4", "10.4.0.10/24", "10.4.0.1")],
  links: [["R1:eth0", "R2:eth0", 1], ["R1:eth1", "R3:eth0", 1], ["R2:eth1", "R4:eth0", 1], ["R3:eth1", "R4:eth1", 1], ["R1:eth2", "H1:eth0", 1], ["R4:eth2", "H4:eth0", 1]]});

test("metric formula gives the known Cisco numbers", () => {
  assert.equal(eigrpMetric({bw: 100000, delay: 10}), 28160);             // one FastEthernet link
  assert.equal(eigrpMetric({bw: 100000, delay: 20}), 30720);             // a network one FastEthernet hop away
  assert.equal(eigrpMetric({bw: 1544, delay: 2000}), 2169856);           // a T1 serial line
  assert.equal(eigrpMetric({bw: 100000, delay: 10}, [0, 0, 1, 0, 0]), 2560);
  assert.equal(eigrpMetric({bw: 100000, delay: 10}, [1, 0, 0, 0, 0]), 25600);
});

test("neighbors form, topology shows successors, a host pings across three routers", () => {
  const net = Network.fromSpec(chain());
  at(net, 20);
  const r2 = net.node("R2").eigrp;
  assert.deepEqual(r2.neighbors().map(n => `${n.address} ${n.iface}`), ["10.12.0.1 eth0", "10.23.0.3 eth1"]);
  assert.deepEqual(routes(net, "R1"), ["10.3.0.0/24 via 10.12.0.2 33280", "10.23.0.0/24 via 10.12.0.2 30720"]);
  const t = net.node("R1").eigrp.topology().find(x => x.prefix === "10.3.0.0/24");
  assert.equal(t.state, "P"); assert.equal(t.fd, 33280); assert.equal(t.paths[0].reported, 30720);
  assert.ok(ping(net, "H1", "10.3.0.10", {timeout: 2}).ok);
  assert.equal(net.node("R1").routingTable().find(r => r.cidr === "10.3.0.0/24").distance, 90);
});

test("a wildcard network statement selects only the interfaces it covers", () => {
  const spec = chain();
  spec.nodes[1].eigrp.networks = [net1("10.12.0.0", "0.0.0.255")];
  const net = Network.fromSpec(spec); at(net, 20);
  assert.deepEqual(net.node("R2").eigrp.interfaces().map(i => i.iface), ["eth0"]);
  assert.deepEqual(net.node("R2").eigrp.neighbors().map(n => n.address), ["10.12.0.1"]);
  assert.deepEqual(routes(net, "R3"), []);                               // R2 never speaks EIGRP on eth1
});

test("a passive interface is advertised but forms no neighbor", () => {
  const net = Network.fromSpec(chain()); at(net, 20);
  assert.deepEqual(net.node("R1").eigrp.interfaces().map(i => `${i.iface} ${i.passive} ${i.peers}`), ["eth0 false 1", "eth1 true 0"]);
  assert.ok(routes(net, "R3").some(r => r.startsWith("10.1.0.0/24")));
});

test("mismatched K values prevent the adjacency", () => {
  const spec = chain(); spec.nodes[2].eigrp.k = [1, 1, 1, 0, 0];
  const net = Network.fromSpec(spec); at(net, 30);
  assert.deepEqual(net.node("R3").eigrp.neighbors(), []);
  assert.deepEqual(net.node("R2").eigrp.neighbors().map(n => n.address), ["10.12.0.1"]);
});

test("a different AS number does not form an adjacency", () => {
  const spec = chain(); spec.nodes[2].eigrp.asn = 2;
  const net = Network.fromSpec(spec); at(net, 30);
  assert.deepEqual(net.node("R3").eigrp.neighbors(), []);
});

test("a feasible successor takes over at once when the successor fails, with no query", () => {
  const net = Network.fromSpec(diamond()); at(net, 20);
  const t0 = net.node("R1").eigrp.topology().find(x => x.prefix === "10.4.0.0/24");
  assert.deepEqual(t0.paths.map(p => [p.via, p.successor, p.feasible]), [["10.12.0.2", true, true], ["10.13.0.3", false, true]]);
  const queries = [];
  net.taps.add((node, iface, f) => { if (f.ip?.eigrp?.op === "query") for (const e of f.ip.eigrp.entries) queries.push(`${node.name} ${e.net}`); });
  net.setLink("R1:eth0", false); at(net, 21);
  assert.equal(net.node("R1").eigrp.neighbors().length, 1);
  assert.ok(routes(net, "R1").some(r => r.startsWith("10.4.0.0/24 via 10.13.0.3")));
  assert.ok(ping(net, "H1", "10.4.0.10", {timeout: 2}).ok);
  assert.ok(!queries.some(q => q.startsWith("R1 ") && q.includes(String(0x0a040000))), "R1 never asks about 10.4.0.0");   // R2 and R4 do go active for 10.1.0.0: no feasible successor there
  net.setLink("R1:eth0", true); at(net, 40);
  assert.ok(routes(net, "R1").some(r => r.startsWith("10.4.0.0/24 via 10.12.0.2")));
});

test("with no feasible successor the prefix goes active, queries are answered and the route converges", () => {
  // H3's LAN hangs off R3 only; R1 - R2 - R3 is a chain, so cutting R2-R3 leaves R1 and R2 with no path at all
  const net = Network.fromSpec(chain()); at(net, 20);
  const seen = new Set();
  net.taps.add((node, iface, f) => { if (f.ip?.eigrp?.op === "query") seen.add(node.name); });
  net.setLink("R2:eth1", false); at(net, 25);
  assert.ok(seen.has("R2"));
  assert.deepEqual(routes(net, "R1"), []);
  assert.deepEqual(net.node("R1").eigrp.topology().map(t => t.state).filter(s => s === "A"), []);   // nothing left active
  net.setLink("R2:eth1", true); at(net, 50);
  assert.ok(routes(net, "R1").some(r => r.startsWith("10.3.0.0/24")));
  assert.ok(ping(net, "H1", "10.3.0.10", {timeout: 2}).ok);
});

test("a lost neighbor is noticed when its hellos stop for the hold time", () => {
  const net = Network.fromSpec(chain()); at(net, 20);
  const r3 = net.node("R3"); r3.eigrp.ifs.get("eth0").hello = 1000;                  // R3 goes silent
  r3.eigrp._off(r3.eigrp.ifs.get("eth0").tHello);
  at(net, 29); assert.equal(net.node("R2").eigrp.neighbors().length, 2);      // its last hello was at 15 s
  at(net, 31); assert.equal(net.node("R2").eigrp.neighbors().length, 1);
});

test("auto-summary advertises the classful network across a major network boundary", () => {
  let net;
  // a third router across a different major network sees only the summary
  const s3 = {version: 1, name: "as3", nodes: [
    router("R1", {eth0: "172.16.1.1/24"}, {networks: [net1("172.16.0.0")], autoSummary: true}),
    router("R2", {eth0: "172.16.1.2/24", eth1: "10.0.0.2/24"}, {networks: [net1("172.16.1.0", "0.0.0.255"), net1("10.0.0.0", "0.255.255.255")], autoSummary: true}),
    router("R3", {eth0: "10.0.0.3/24"}, {networks: [net1("10.0.0.0")], autoSummary: true})],
    links: [["R1:eth0", "R2:eth0", 1], ["R2:eth1", "R3:eth0", 1]]};
  net = Network.fromSpec(s3); at(net, 20);
  assert.deepEqual(routes(net, "R3").map(r => r.split(" ")[0]), ["172.16.0.0/16"]);
  const off = JSON.parse(JSON.stringify(s3)); for (const n of off.nodes) n.eigrp.autoSummary = false;
  net = Network.fromSpec(off); at(net, 20);
  assert.deepEqual(routes(net, "R3").map(r => r.split(" ")[0]), ["172.16.1.0/24"]);
});

test("a serial line uses its clock rate and 20000 microseconds of delay in the metric", () => {
  const eg = {asn: 1, networks: [net1("10.0.0.0", "0.255.255.255")]};
  const spec = {version: 1, name: "ser", nodes: [
    {name: "R1", kind: "router", ifaces: {"s0/0": "10.0.0.1/30", eth1: "10.1.0.1/24"}, media: {"s0/0": "serial"}, clockRate: {"s0/0": 1544000}, eigrp: eg},
    {name: "R2", kind: "router", ifaces: {"s0/0": "10.0.0.2/30"}, media: {"s0/0": "serial"}, eigrp: eg},
    host("H1", "10.1.0.10/24", "10.1.0.1")],
    links: [["R1:s0/0", "R2:s0/0", 1, {cable: "serial", dce: "R1:s0/0"}], ["R1:eth1", "H1:eth0", 1]]};
  assert.ok(validateSpec(spec).ok, JSON.stringify(validateSpec(spec).errors));
  const net = Network.fromSpec(spec); at(net, 30);
  assert.deepEqual(routes(net, "R2"), ["10.1.0.0/24 via 10.0.0.1 2170112"]);
  assert.deepEqual(net.node("R2").eigrp.interfaces().map(i => [i.bandwidth, i.delay]), [[1544, 20000]]);
});

test("the spec check catches bad eigrp settings", () => {
  const s = chain();
  s.nodes[0].eigrp = {asn: 0, routerId: "1.1", networks: [{network: "10.0"}], k: [1, 2], variance: 0, extra: 1, interfaces: {eth0: {hello: 0, bogus: 1}}};
  const paths = validateSpec(s).errors.map(e => e.path);
  for (const p of ["asn", "routerId", "networks[0]", "k", "variance", "extra", "interfaces.eth0.hello", "interfaces.eth0.bogus"]) assert.ok(paths.includes(`$.nodes[0].eigrp.${p}`), p);
  assert.ok(validateSpec(chain()).ok);
});

test("redistributing static routes: the other routers learn them as external routes (distance 170)", () => {
  const spec = chain();
  const r3 = spec.nodes.find(n => n.name === "R3");
  r3.routes = [["192.168.50.0/24", "10.3.0.10"]];
  r3.eigrp.redistribute = [{source: "static", metric: [10000, 100, 255, 1, 1500]}];
  const net = Network.fromSpec(spec); at(net, 20);
  const d = net.node("R1").eigrp.describe().find(x => x.network === "192.168.50.0/24");
  assert.ok(d && d.external && d.nextHop === "10.12.0.2", JSON.stringify(net.node("R1").eigrp.describe()));
  assert.equal(net.node("R1").routingTable().find(r => r.cidr === "192.168.50.0/24").distance, 170);
  assert.equal(net.node("R3").routingTable().find(r => r.cidr === "192.168.50.0/24").distance, 1);      // R3 keeps its own static route
  net.node("R3").routes.length = 0; at(net, 24);                                                          // the static route goes away
  assert.equal(net.node("R1").eigrp.describe().find(x => x.network === "192.168.50.0/24"), undefined);
});

test("a source with no metric and no default metric is not redistributed, and the spec check says so", () => {
  const spec = chain(); spec.nodes[2].eigrp.redistribute = [{source: "static"}];
  assert.ok(validateSpec(spec).errors.some(e => /no metric to start from/.test(e.message)));
  spec.nodes[2].eigrp.defaultMetric = [10000, 100, 255, 1, 1500];
  assert.ok(validateSpec(spec).ok);
});

test("mutual redistribution at one border router between EIGRP and OSPF: hosts on both sides reach each other", () => {
  const E = "0.255.255.255", m = [10000, 100, 255, 1, 1500];
  const spec = {version: 1, name: "border", nodes: [
    router("R1", {eth0: "10.1.0.1/24", eth1: "10.12.0.1/24"}, {networks: [net1("10.0.0.0", E)], passive: ["eth0"]}),
    router("R2", {eth0: "10.12.0.2/24", eth1: "10.23.0.2/24"}, {networks: [net1("10.0.0.0", E)]}),
    {...router("R3", {eth0: "10.23.0.3/24", eth1: "172.16.34.3/24"}, {networks: [net1("10.23.0.0", "0.0.0.255")], redistribute: [{source: "ospf", metric: m}]}),
      ospf: {networks: ["172.16.34.3/24"], redistribute: [{source: "eigrp", metric: 30}]}},
    {name: "R4", kind: "router", ifaces: {eth0: "172.16.34.4/24", eth1: "172.16.4.1/24"}, ospf: {networks: ["172.16.0.0/16"], passive: ["eth1"]}},
    host("H1", "10.1.0.10/24", "10.1.0.1"), host("H4", "172.16.4.10/24", "172.16.4.1")],
    links: [["R1:eth0", "H1:eth0", 1], ["R1:eth1", "R2:eth0", 1], ["R2:eth1", "R3:eth0", 1], ["R3:eth1", "R4:eth0", 1], ["R4:eth1", "H4:eth0", 1]]};
  assert.ok(validateSpec(spec).ok, JSON.stringify(validateSpec(spec).errors));
  const net = Network.fromSpec(spec); at(net, 90);
  assert.ok(net.node("R1").eigrp.describe().some(x => x.network === "172.16.4.0/24" && x.external), "R1 learns R4's LAN from EIGRP as external");
  assert.ok(net.node("R4").routingTable().some(r => r.cidr === "10.1.0.0/24" && r.protocol === "ospf"), "R4 learns H1's LAN through OSPF");
  assert.ok(ping(net, "H1", "172.16.4.10", {timeout: 3}).ok);
  assert.ok(ping(net, "H4", "10.1.0.10", {timeout: 3}).ok);
  // the subnets R3 itself runs each protocol on go across too
  const route = (name, cidr) => net.node(name).routingTable().find(r => r.cidr === cidr);
  assert.ok(net.node("R1").eigrp.describe().some(x => x.network === "172.16.34.0/24" && x.external), "R1 learns the subnet between R3 and R4");
  assert.equal(route("R4", "10.23.0.0/24")?.protocol, "ospf", "R4 learns the subnet between R2 and R3");
  assert.equal(route("R3", "172.16.34.0/24").protocol, "connected");
  // and goes away with the cable, on either side
  net.setLink("R2:eth1", false); at(net, 100);
  assert.equal(route("R4", "10.23.0.0/24"), undefined);
  net.setLink("R2:eth1", true); at(net, 130);
  assert.equal(route("R4", "10.23.0.0/24")?.protocol, "ospf");
  net.setLink("R4:eth0", false); at(net, 140);
  assert.equal(route("R1", "172.16.34.0/24"), undefined);
});

test("a subnet that both `redistribute connected` and the protocol on it would carry takes connected's metric, in either order", () => {
  for (const flip of [false, true]) {
    const order = list => flip ? [...list].reverse() : list;
    const spec = {version: 1, name: "both", nodes: [
      {name: "R1", kind: "router", ifaces: {eth0: "10.12.0.1/24", eth1: "172.16.0.1/24"}, eigrp: {asn: 10, networks: [net1("10.12.0.0", "0.0.0.255")],
        redistribute: order([{source: "connected", metric: [100000, 10, 255, 1, 1500]}, {source: "ospf", metric: [100, 100, 255, 1, 1500]}])},
        ospf: {networks: ["172.16.0.0/24"], redistribute: order([{source: "connected", metric: 30}, {source: "eigrp", metric: 99}])}},
      {name: "R2", kind: "router", ifaces: {eth0: "10.12.0.2/24"}, eigrp: {asn: 10, networks: [net1("10.12.0.0", "0.0.0.255")]}},
      {name: "R3", kind: "router", ifaces: {eth0: "172.16.0.3/24"}, ospf: {networks: ["172.16.0.0/24"]}}],
      links: [["R1:eth0", "R2:eth0", 1], ["R1:eth1", "R3:eth0", 1]]};
    assert.ok(validateSpec(spec).ok, JSON.stringify(validateSpec(spec).errors));
    const net = Network.fromSpec(spec); at(net, 90);
    assert.equal(net.node("R1").eigrp.ext.get("172.16.0.0/24").source, "connected", `EIGRP, flipped: ${flip}`);
    assert.equal(net.node("R1").ospf.externals.get("10.12.0.0").metric, 30, `OSPF, flipped: ${flip}`);
  }
});

test("redistributing RIP brings the subnets RIP runs on, into EIGRP and into OSPF, but no other connected subnet", () => {
  const m = [10000, 100, 255, 1, 1500], N = {eth0: "10.9.0.1/24", eth1: "10.12.0.1/24", eth2: "10.77.0.1/24"};
  for (const to of ["eigrp", "ospf"]) {
    const spec = {version: 1, name: "rip border", nodes: [
      {name: "R1", kind: "router", ifaces: N, rip: {networks: ["10.9.0.0/24"]},
        ...(to === "eigrp" ? {eigrp: {asn: 10, networks: [net1("10.12.0.0", "0.0.0.255")], redistribute: [{source: "rip", metric: m}]}} : {ospf: {networks: ["10.12.0.0/24"], redistribute: [{source: "rip"}]}})},
      {name: "R2", kind: "router", ifaces: {eth0: "10.12.0.2/24"}, ...(to === "eigrp" ? {eigrp: {asn: 10, networks: [net1("10.12.0.0", "0.0.0.255")]}} : {ospf: {networks: ["10.12.0.0/24"]}})},
      host("A", "10.9.0.10/24", "10.9.0.1"), host("B", "10.77.0.10/24", "10.77.0.1")],
      links: [["R1:eth0", "A:eth0", 1], ["R1:eth1", "R2:eth0", 1], ["R1:eth2", "B:eth0", 1]]};
    assert.ok(validateSpec(spec).ok, JSON.stringify(validateSpec(spec).errors));
    const net = Network.fromSpec(spec); at(net, 90);
    const learned = net.node("R2").routingTable().filter(r => r.protocol === to).map(r => r.cidr);
    assert.deepEqual(learned, ["10.9.0.0/24"], to);
  }
});

test("variance lets a feasible successor with a higher metric into the table too; forwarding still uses the best one", () => {
  const spec = diamond(); spec.nodes[0].eigrp.variance = 8;
  const net = Network.fromSpec(spec); at(net, 20);
  assert.deepEqual(net.node("R1").eigrp.describe().filter(x => x.network === "10.4.0.0/24").map(x => `${x.nextHop} ${x.metric}`), ["10.12.0.2 33280", "10.13.0.3 263680"]);
  assert.equal(net.node("R1").route("10.4.0.10").nextHop, "10.12.0.2");
  const one = Network.fromSpec(diamond()); at(one, 20);
  assert.deepEqual(one.node("R1").eigrp.describe().filter(x => x.network === "10.4.0.0/24").map(x => x.nextHop), ["10.12.0.2"]);
});

test("hello and hold times per interface: a short hold time drops a silent neighbor sooner", () => {
  const spec = chain();
  for (const n of spec.nodes) if (n.eigrp) n.eigrp.interfaces = {...(n.eigrp.interfaces || {}), ...Object.fromEntries(Object.keys(n.ifaces).map(i => [i, {hello: 1, hold: 3}]))};
  const net = Network.fromSpec(spec); at(net, 10);
  const r3 = net.node("R3").eigrp; r3._off(r3.ifs.get("eth0").tHello);
  at(net, 20); assert.equal(net.node("R2").eigrp.neighbors().filter(n => n.address === "10.23.0.3").length, 0);
  assert.equal(net.node("R2").eigrp.neighbors().length, 1);
});
