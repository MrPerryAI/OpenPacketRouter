// Editing a routing or redundancy setting on a running router: the edit reaches the neighbours and everything unrelated stays up.
import test from "node:test";
import assert from "node:assert/strict";
import {Network, applySpec, ping, validateSpec} from "../src/index.js";

const clone = o => JSON.parse(JSON.stringify(o));
const at = (net, t) => { net.run(t); if (net.time < t) net.time = t; };
const later = (net, s) => at(net, net.time + s);
const N = (spec, name) => spec.nodes.find(n => n.name === name);

// A triangle of routers, each with a LAN.
const tri = (make = () => ({})) => ({version: 1, nodes: [
  {name: "R1", kind: "router", ifaces: {lan: "10.1.0.1/24", e12: "10.12.0.1/24", e13: "10.13.0.1/24"}},
  {name: "R2", kind: "router", ifaces: {lan: "10.2.0.1/24", e12: "10.12.0.2/24", e23: "10.23.0.2/24"}},
  {name: "R3", kind: "router", ifaces: {lan: "10.3.0.1/24", e13: "10.13.0.3/24", e23: "10.23.0.3/24"}},
  {name: "H1", kind: "host", ifaces: {e: "10.1.0.10/24"}, gw: "10.1.0.1"},
  {name: "H2", kind: "host", ifaces: {e: "10.2.0.10/24"}, gw: "10.2.0.1"},
  {name: "H3", kind: "host", ifaces: {e: "10.3.0.10/24"}, gw: "10.3.0.1"},
].map(n => ({...n, ...clone(make(n.name) || {})})), links: [["R1:e12", "R2:e12"], ["R1:e13", "R3:e13"], ["R2:e23", "R3:e23"], ["H1:e", "R1:lan"], ["H2:e", "R2:lan"], ["H3:e", "R3:lan"]]});
const router = n => /^R/.test(n);

/** Build, settle, then return an `edit` that applies a change in place. */
function live(spec, settle = 60) {
  assert.deepEqual(validateSpec(spec).errors, []);
  const net = Network.fromSpec(spec);
  at(net, settle);
  let current = spec;
  const edit = change => {
    const next = clone(current); change(next);
    assert.deepEqual(validateSpec(next).errors, []);
    const res = applySpec(net, next);
    assert.equal(res.ok, true, res.reason);
    current = next;
    return res;
  };
  return {net, edit};
}
const prefixes = (net, r, proto) => net.node(r).routingTable().filter(x => x.protocol === proto).map(x => `${x.net}/${x.prefix}`);
const has = (net, r, proto, cidr) => net.node(r).routingTable().some(x => x.protocol === proto && x.cidr === cidr);
const route = (net, r, cidr) => net.node(r).routingTable().find(x => x.cidr === cidr);

// ---------- EIGRP ----------
const eigrp = (extra = {}) => tri(n => router(n) && {eigrp: {asn: 1, networks: ["10.0.0.0/8"], passive: ["lan"], ...(extra[n] || {})}});
const eigrpNbrs = (net, r) => net.node(r).eigrp.neighbors().map(n => `${n.address}`).sort();
const uptime = (net, r, address) => net.node(r).eigrp.neighbors().find(n => n.address === address)?.uptime;

test("EIGRP passive interface: that neighbour is dropped at once, the other neighbour and the routes stay", () => {
  const {net, edit} = live(eigrp());
  const proc = net.node("R1").eigrp;
  edit(s => N(s, "R1").eigrp.passive.push("e12"));
  later(net, 2);
  assert.ok(net.node("R1").eigrp === proc, "the process keeps running");
  assert.deepEqual(eigrpNbrs(net, "R2"), ["10.23.0.3"], "R2 was told");
  assert.ok(uptime(net, "R1", "10.13.0.3") > 50, "the R3 adjacency was not reset");
  assert.ok(has(net, "R1", "eigrp", "10.2.0.0/24"));
  assert.equal(route(net, "R1", "10.2.0.0/24").nextHop, "10.13.0.3");
  edit(s => N(s, "R1").eigrp.passive.pop());
  later(net, 20);
  assert.equal(route(net, "R1", "10.2.0.0/24").nextHop, "10.12.0.2");
  assert.equal(route(net, "R2", "10.1.0.0/24").nextHop, "10.12.0.1");
});

test("EIGRP network statements added and removed change what the neighbours learn, without resetting them", () => {
  const nets = ["10.12.0.0/24", "10.13.0.0/24", "10.23.0.0/24"];
  const {net, edit} = live(tri(n => router(n) && {eigrp: {asn: 1, networks: [...nets, "10.2.0.0/24", "10.3.0.0/24"]}}));
  assert.ok(!has(net, "R2", "eigrp", "10.1.0.0/24"));
  edit(s => N(s, "R1").eigrp.networks.push("10.1.0.0/24"));
  later(net, 10);
  assert.ok(has(net, "R2", "eigrp", "10.1.0.0/24"));
  assert.ok(has(net, "R3", "eigrp", "10.1.0.0/24"));
  assert.ok(uptime(net, "R2", "10.12.0.1") > 50);
  edit(s => N(s, "R1").eigrp.networks.pop());
  later(net, 10);
  assert.ok(!has(net, "R2", "eigrp", "10.1.0.0/24"));
  assert.ok(!has(net, "R3", "eigrp", "10.1.0.0/24"));
});

test("EIGRP redistribute static added and removed reaches the neighbours", () => {
  const spec = eigrp();
  N(spec, "R1").routes = [["192.168.50.0/24", "10.1.0.10"]];
  const {net, edit} = live(spec);
  edit(s => { N(s, "R1").eigrp.redistribute = [{source: "static", metric: [10000, 100, 255, 1, 1500]}]; });
  later(net, 10);
  assert.ok(has(net, "R2", "eigrp", "192.168.50.0/24"));
  assert.ok(uptime(net, "R2", "10.12.0.1") > 50);
  edit(s => { delete N(s, "R1").eigrp.redistribute; });
  later(net, 10);
  assert.ok(!has(net, "R2", "eigrp", "192.168.50.0/24"));
  assert.ok(has(net, "R2", "eigrp", "10.1.0.0/24"));
});

for (const [what, change] of [
  ["router ID", s => { N(s, "R1").eigrp.routerId = "1.1.1.1"; }],
  ["AS number (changed and put back)", null],
  ["interface address", s => { N(s, "R1").ifaces.lan = "10.1.0.2/24"; }],
]) test(`EIGRP after a restart (${what}): the neighbours send their tables again`, () => {
  const {net, edit} = live(eigrp());
  if (change) edit(change);
  else { edit(s => { N(s, "R1").eigrp.asn = 2; }); later(net, 1); edit(s => { N(s, "R1").eigrp.asn = 1; }); }
  later(net, 30);
  assert.deepEqual(eigrpNbrs(net, "R1"), ["10.12.0.2", "10.13.0.3"]);
  assert.ok(has(net, "R1", "eigrp", "10.2.0.0/24"), prefixes(net, "R1", "eigrp").join());
  assert.ok(has(net, "R1", "eigrp", "10.3.0.0/24"));
  assert.ok(has(net, "R2", "eigrp", "10.1.0.0/24"));
});

// ---------- OSPF ----------
const ospf = (extra = {}) => tri(n => router(n) && {ospf: {routerId: `${n[1]}.${n[1]}.${n[1]}.${n[1]}`, networks: ["10.0.0.0/8"], passive: ["lan"], ...(extra[n] || {})}});
const full = (net, r) => net.node(r).ospf.neighbors().filter(n => n.state === "Full").map(n => n.routerId).sort();
/** Edit, and fail if an adjacency named in `keep` leaves Full at any time afterwards. */
function keeping(net, edit, keep, change, seconds = 60) {
  const procs = ["R1", "R2", "R3"].map(r => net.node(r).ospf), lost = [];
  edit(change);
  for (let i = 0; i < seconds; i++) { later(net, 1); for (const [r, rid] of keep) if (!full(net, r).includes(rid)) lost.push(`${r}-${rid} at +${i}s`); }
  assert.deepEqual(lost.slice(0, 3), []);
  ["R1", "R2", "R3"].forEach((r, i) => assert.ok(net.node(r).ospf === procs[i], `${r} keeps its OSPF process`));
}
const others = [["R1", "3.3.3.3"], ["R3", "1.1.1.1"], ["R2", "3.3.3.3"]];
const every = [...others, ["R1", "2.2.2.2"], ["R2", "1.1.1.1"]];

test("OSPF passive interface drops only that adjacency and the neighbour routes around it", () => {
  const {net, edit} = live(ospf());
  keeping(net, edit, others, s => N(s, "R1").ospf.passive.push("e12"));
  assert.deepEqual(full(net, "R2"), ["3.3.3.3"]);
  assert.equal(route(net, "R2", "10.1.0.0/24").nextHop, "10.23.0.3");
  keeping(net, edit, others, s => N(s, "R1").ospf.passive.pop());
  assert.equal(route(net, "R2", "10.1.0.0/24").nextHop, "10.12.0.1");
});

test("OSPF cost changes move traffic with no adjacency reset", () => {
  const {net, edit} = live(ospf());
  keeping(net, edit, every, s => { N(s, "R1").ospf.interfaces = {e12: {cost: 100}}; });
  assert.equal(route(net, "R1", "10.2.0.0/24").nextHop, "10.13.0.3");
  keeping(net, edit, every, s => { delete N(s, "R1").ospf.interfaces; N(s, "R1").ospf.referenceBandwidth = 100000; });
  assert.equal(route(net, "R1", "10.2.0.0/24").nextHop, "10.12.0.2");
});

test("OSPF priority: no reset and no new election until the adjacency is reset", () => {
  const {net, edit} = live(ospf());
  const dr = () => net.node("R2").ospf.interfaces().find(i => i.iface === "e12").dr;
  const was = dr();
  keeping(net, edit, every, s => { N(s, "R1").ospf.interfaces = {e12: {priority: 200}}; });
  assert.equal(dr(), was, "OSPF elections do not pre-empt");
});

test("OSPF network statements added and removed: the LAN appears and disappears on the neighbours", () => {
  const transit = ["10.12.0.0/24", "10.13.0.0/24", "10.23.0.0/24"];
  const {net, edit} = live(ospf({R1: {networks: transit, passive: []}}));
  assert.ok(!has(net, "R2", "ospf", "10.1.0.0/24"));
  keeping(net, edit, every, s => N(s, "R1").ospf.networks.push("10.1.0.0/24"));
  assert.ok(has(net, "R2", "ospf", "10.1.0.0/24"));
  keeping(net, edit, every, s => N(s, "R1").ospf.networks.pop());
  assert.ok(!has(net, "R2", "ospf", "10.1.0.0/24"));
});

test("OSPF redistribute and default-information originate added and removed with no adjacency reset", () => {
  const spec = ospf();
  N(spec, "R1").routes = [["192.168.50.0/24", "10.1.0.10"], ["0.0.0.0/0", "10.1.0.10"]];
  const {net, edit} = live(spec);
  keeping(net, edit, every, s => { N(s, "R1").ospf.redistribute = [{source: "static"}]; N(s, "R1").ospf.defaultOriginate = "conditional"; });
  assert.ok(has(net, "R2", "ospf", "192.168.50.0/24"));
  assert.ok(has(net, "R2", "ospf", "0.0.0.0/0"));
  keeping(net, edit, every, s => { delete N(s, "R1").ospf.redistribute; delete N(s, "R1").ospf.defaultOriginate; });
  assert.ok(!has(net, "R2", "ospf", "192.168.50.0/24"));
  assert.ok(!has(net, "R2", "ospf", "0.0.0.0/0"));
});

test("OSPF area change on one link resets that link only", () => {
  const {net, edit} = live(ospf());
  const areas = [{network: "10.12.0.0/24", area: 1}, {network: "10.0.0.0/8", area: 0}];
  keeping(net, edit, others, s => { N(s, "R1").ospf.networks = areas; N(s, "R2").ospf.networks = areas; });
  assert.deepEqual(full(net, "R1"), ["2.2.2.2", "3.3.3.3"]);
  assert.equal(net.node("R2").ospf.interfaces().find(i => i.iface === "e12").area, "0.0.0.1");
});

// ---------- RIP ----------
const rip = (extra = {}) => tri(n => router(n) && {rip: {networks: ["10.0.0.0/8"], passive: ["lan"], ...(extra[n] || {})}});

test("RIP network and passive changes reach the neighbours without restarting the process", () => {
  const transit = ["e12", "e13"];
  const {net, edit} = live(rip({R1: {networks: transit, passive: []}}), 90);
  const proc = net.node("R1").rip;
  assert.ok(!has(net, "R2", "rip", "10.1.0.0/24"));
  edit(s => N(s, "R1").rip.networks.push("lan"));
  later(net, 10);
  assert.ok(net.node("R1").rip === proc);
  assert.ok(has(net, "R2", "rip", "10.1.0.0/24"));
  assert.ok(has(net, "R1", "rip", "10.2.0.0/24"), "R1 kept what it had learned");
  edit(s => N(s, "R1").rip.networks.pop());
  later(net, 40);
  assert.ok(!has(net, "R2", "rip", "10.1.0.0/24"));
  assert.ok(has(net, "R1", "rip", "10.2.0.0/24"));
  edit(s => { N(s, "R1").rip.passive = ["e12"]; });
  later(net, 260);   // R2 hears nothing more from R1 on that link, and its routes through R1 time out
  assert.ok(net.node("R1").rip === proc);
  assert.ok(!net.node("R2").routingTable().some(x => x.protocol === "rip" && x.nextHop === "10.12.0.1"));
});

// ---------- BGP ----------
const bgp = () => tri(n => router(n) && {bgp: {asn: 65000 + +n[1], routerId: `${n[1]}.${n[1]}.${n[1]}.${n[1]}`, networks: [`10.${n[1]}.0.0/24`],
  neighbors: n === "R1" ? [{ip: "10.12.0.2", remoteAs: 65002}, {ip: "10.13.0.3", remoteAs: 65003}]
    : n === "R2" ? [{ip: "10.12.0.1", remoteAs: 65001}, {ip: "10.23.0.3", remoteAs: 65003}] : [{ip: "10.13.0.1", remoteAs: 65001}, {ip: "10.23.0.2", remoteAs: 65002}]}});
const peer = (net, r, ip) => net.node(r).bgp.neighbors().find(n => n.ip === ip);

test("BGP network statements are advertised and withdrawn on the running sessions", () => {
  const spec = bgp(); N(spec, "R1").bgp.networks = [];
  const {net, edit} = live(spec, 90);
  const proc = net.node("R1").bgp;
  edit(s => { N(s, "R1").bgp.networks = ["10.1.0.0/24"]; });
  later(net, 5);
  assert.ok(net.node("R1").bgp === proc);
  assert.ok(has(net, "R2", "bgp", "10.1.0.0/24"));
  assert.ok(peer(net, "R2", "10.12.0.1").upSeconds > 60, "the session stayed up");
  edit(s => { N(s, "R1").bgp.networks = []; });
  later(net, 5);
  assert.ok(!has(net, "R2", "bgp", "10.1.0.0/24"));
  assert.ok(!has(net, "R3", "bgp", "10.1.0.0/24"));
  assert.ok(peer(net, "R3", "10.13.0.1").upSeconds > 60);
});

test("BGP neighbour removed and added back: the other session is untouched", () => {
  const {net, edit} = live(bgp(), 90);
  edit(s => N(s, "R1").bgp.neighbors.shift());
  later(net, 5);
  assert.notEqual(peer(net, "R2", "10.12.0.1").state, "Established", "R2 was told");
  assert.equal(peer(net, "R1", "10.12.0.2"), undefined);
  assert.ok(peer(net, "R1", "10.13.0.3").upSeconds > 60);
  assert.equal(route(net, "R1", "10.2.0.0/24").nextHop, "10.13.0.3");
  later(net, 400);   // past every retry timer: the removed neighbour must stay gone
  assert.equal(route(net, "R1", "10.2.0.0/24").nextHop, "10.13.0.3");
  assert.notEqual(peer(net, "R2", "10.12.0.1").state, "Established");
  edit(s => N(s, "R1").bgp.neighbors.unshift({ip: "10.12.0.2", remoteAs: 65002}));
  later(net, 150);
  assert.equal(peer(net, "R2", "10.12.0.1").state, "Established");
  assert.equal(route(net, "R1", "10.2.0.0/24").nextHop, "10.12.0.2");
  assert.ok(peer(net, "R1", "10.13.0.3").upSeconds > 600);
});

test("BGP neighbour policy changes are sent without resetting the session", () => {
  const {net, edit} = live(bgp(), 90);
  edit(s => { N(s, "R1").bgp.neighbors[0].med = 50; N(s, "R1").bgp.neighbors[1].localPref = 200; });
  later(net, 5);
  assert.equal(net.node("R2").bgp.describe().find(p => p.prefix === "10.1.0.0/24" && p.from === "10.12.0.1").med, 50);
  assert.equal(route(net, "R1", "10.2.0.0/24").nextHop, "10.13.0.3", "local preference 200 wins over the shorter path");
  assert.ok(peer(net, "R1", "10.12.0.2").upSeconds > 60);
  assert.ok(peer(net, "R1", "10.13.0.3").upSeconds > 60);
});

// ---------- HSRP and VRRP ----------
const fhrp = (key, a, b) => ({version: 1, nodes: [
  {name: "H1", kind: "host", ifaces: {e: "10.0.0.10/24"}, gw: "10.0.0.254"},
  {name: "S1", kind: "switch"},
  {name: "G1", kind: "router", ifaces: {lan: "10.0.0.1/24", up: "10.9.1.1/24"}, [key]: [a]},
  {name: "G2", kind: "router", ifaces: {lan: "10.0.0.2/24", up: "10.9.2.1/24"}, [key]: [b]},
  {name: "U", kind: "switch"},
], links: [["H1:e", "S1:p1"], ["G1:lan", "S1:p2"], ["G2:lan", "S1:p3"], ["G1:up", "U:p1"], ["G2:up", "U:p2"]]});
const hsrpGroup = over => ({iface: "lan", group: 1, ip: "10.0.0.254", ...over});
const state = (net, r, key) => net.node(r)[key].describe()[0].state;

test("HSRP: raising the active router's priority keeps it active, and the standby sees the new value", () => {
  const {net, edit} = live(fhrp("hsrp", hsrpGroup({priority: 110}), hsrpGroup({})));
  const proc = net.node("G1").hsrp;
  edit(s => { N(s, "G1").hsrp[0].priority = 120; });
  later(net, 0.5);
  assert.equal(state(net, "G1", "hsrp"), "active");
  later(net, 30);
  assert.ok(net.node("G1").hsrp === proc);
  assert.equal(state(net, "G1", "hsrp"), "active");
  assert.equal(state(net, "G2", "hsrp"), "standby");
});

test("HSRP: preempt, priority and tracking changes act on the running group", () => {
  const {net, edit} = live(fhrp("hsrp", hsrpGroup({priority: 110, preempt: true}), hsrpGroup({})));
  edit(s => { N(s, "G2").hsrp[0].priority = 150; });
  later(net, 20);
  assert.equal(state(net, "G1", "hsrp"), "active", "no preempt on G2");
  edit(s => { N(s, "G2").hsrp[0].preempt = true; });
  later(net, 5);
  assert.equal(state(net, "G2", "hsrp"), "active");
  edit(s => { N(s, "G2").hsrp[0].priority = 100; });
  later(net, 5);
  assert.equal(state(net, "G1", "hsrp"), "active", "G1 preempts the lower priority");
  edit(s => { N(s, "G2").hsrp[0].preempt = true; N(s, "G1").shutdown = ["up"]; });
  edit(s => { N(s, "G1").hsrp[0].track = [{iface: "up", decrement: 30}]; });
  later(net, 10);
  assert.equal(net.node("G1").hsrp.describe()[0].effectivePriority, 80);
  assert.equal(state(net, "G2", "hsrp"), "active");
});

test("HSRP: new timers apply to the running group; a removed group resigns", () => {
  const {net, edit} = live(fhrp("hsrp", hsrpGroup({priority: 110}), hsrpGroup({})));
  edit(s => { for (const r of ["G1", "G2"]) Object.assign(N(s, r).hsrp[0], {hello: 1, hold: 4}); });
  later(net, 20);
  assert.equal(state(net, "G1", "hsrp"), "active");
  assert.equal(state(net, "G2", "hsrp"), "standby");
  edit(s => { delete N(s, "G1").hsrp; });
  later(net, 0.5);
  assert.equal(state(net, "G2", "hsrp"), "active", "the resign message hands over at once");
});

test("VRRP: the master keeps the role through a priority raise; priority and preempt changes move it", () => {
  const g = over => ({iface: "lan", vrid: 1, ip: "10.0.0.254", ...over});
  const {net, edit} = live(fhrp("vrrp", g({priority: 110}), g({})));
  const proc = net.node("G1").vrrp;
  edit(s => { N(s, "G1").vrrp[0].priority = 120; });
  assert.ok(net.node("G1").vrrp === proc);
  assert.equal(state(net, "G1", "vrrp"), "master");
  later(net, 10);
  assert.equal(state(net, "G2", "vrrp"), "backup");
  edit(s => { N(s, "G1").vrrp[0].priority = 50; });
  later(net, 10);
  assert.equal(state(net, "G2", "vrrp"), "master", "preempt is on by default");
  assert.equal(state(net, "G1", "vrrp"), "backup");
  edit(s => { delete N(s, "G2").vrrp; });
  later(net, 1);
  assert.equal(state(net, "G1", "vrrp"), "master", "priority 0 goodbye: the backup takes over after the skew time");
});

// ---------- spanning tree ----------
test("narrowing a trunk removes the spanning-tree instance that has no ports left", () => {
  const sw = name => ({name, kind: "switch", stp: {mode: "pvst"}, vlans: {p1: {trunk: [10, 20]}, p2: {access: 10}}});
  const {net, edit} = live({version: 1, nodes: [sw("S1"), sw("S2")], links: [["S1:p1", "S2:p1"]]}, 40);
  assert.ok(net.node("S1").stp.inst.has(20));
  const gone = net.node("S1").stp.inst.get(20);
  edit(s => { for (const n of s.nodes) n.vlans.p1.trunk = [10]; });
  const fresh = Network.fromSpec(net.spec); at(fresh, 40);
  assert.deepEqual([...net.node("S1").stp.inst.keys()].sort(), [...fresh.node("S1").stp.inst.keys()].sort());
  assert.ok(!net.node("S1").stp.inst.has(20));
  assert.ok(gone.retired);
  later(net, 40);
  edit(s => { for (const n of s.nodes) n.vlans.p1.trunk = [10, 20]; });
  later(net, 40);
  assert.equal(net.node("S1").stp.inst.get(20).ports.get("p1").state, net.node("S1").stp.inst.get(10).ports.get("p1").state);
});

test("removing or adding a mirroring session never leaves a port forwarding outside spanning tree", () => {
  const spec = (mode, monitor) => ({version: 1, nodes: [{name: "S1", kind: "switch", stp: {mode, priority: 4096}, ...(monitor ? {monitor} : {})}, {name: "S2", kind: "switch", stp: {mode}},
    {name: "A", kind: "host", ifaces: {e: "10.0.0.1/24"}}, {name: "B", kind: "host", ifaces: {e: "10.0.0.2/24"}}],
    links: [["S1:p1", "S2:p1"], ["S1:p2", "S2:p2"], ["A:e", "S1:p3"], ["B:e", "S2:p3"]]});   // two parallel cables: a loop without spanning tree
  const session = {1: {destination: "p2", sources: {p3: "both"}}};
  const blocked = net => ["S1", "S2"].flatMap(n => { const s = net.node(n).stp, ports = s.perVlan ? s.inst.get(1).ports : s.ports; return [...ports].filter(([, p]) => p.state === "blocking" || p.state === "discarding").map(([p]) => `${n}:${p}`); });
  for (const mode of ["pvst", "rapid-pvst", "rstp", "stp"]) for (const [before, after] of [[session, null], [null, session]]) {
    const net = Network.fromSpec(spec(mode, before));
    net.run(60);
    assert.equal(applySpec(net, spec(mode, after)).ok, true);
    net.run(net.time + 90);
    const fresh = Network.fromSpec(spec(mode, after));
    fresh.run(150);
    assert.deepEqual(blocked(net), blocked(fresh), mode);
    assert.ok(ping(net, "A", "10.0.0.2").ok, mode);
  }
});

test("EIGRP: edits with no time between them, or on both ends at nearly the same moment, settle instead of restarting the neighbors forever", () => {
  const settles = (net, what) => {
    later(net, 60);
    const starts = net.eigrpStarts;
    later(net, 5);
    assert.equal(net.eigrpStarts - starts, 0, `${what}: no more start-up updates`);
    assert.ok(uptime(net, "R1", "10.12.0.2") > 30, `${what}: the neighbor stays up`);
    assert.ok(has(net, "R1", "eigrp", "10.2.0.0/24"), `${what}: routes are back`);
  };
  {
    const {net, edit} = live(eigrp());
    edit(s => { N(s, "R1").eigrp.interfaces = {e12: {delay: 500}}; });
    edit(s => { delete N(s, "R1").eigrp.interfaces; });
    settles(net, "delay set and removed");
  }
  for (const gap of [0, 0.001, 0.002]) {
    const {net, edit} = live(eigrp());
    edit(s => { N(s, "R1").eigrp.routerId = "1.1.1.1"; });
    if (gap) later(net, gap);
    edit(s => { N(s, "R2").eigrp.routerId = "2.2.2.2"; });
    settles(net, `router IDs changed ${gap * 1000} ms apart`);
  }
});

test("EIGRP: two metric edits on different routers end on the same path as a fresh network", () => {
  const {net, edit} = live(eigrp());
  edit(s => { N(s, "R1").eigrp.interfaces = {e12: {delay: 500}}; });
  later(net, 20);
  edit(s => { N(s, "R2").eigrp.interfaces = {e23: {delay: 500}}; });
  later(net, 600);
  const fresh = Network.fromSpec(net.spec); at(fresh, net.time);
  for (const r of ["R1", "R2", "R3"]) {
    const table = n => n.node(r).routingTable().filter(x => x.protocol === "eigrp").map(x => `${x.cidr} ${x.nextHop} ${x.metric}`).sort();
    assert.deepEqual(table(net), table(fresh), r);
  }
});
