import test from "node:test";
import assert from "node:assert/strict";
import {Network, validateSpec, runActions, applySpec, frameBytes, processing} from "../src/index.js";
import {encodeFrame, wireLength} from "../src/pcap.js";
import {describe} from "../src/network.js";

const PIN = {queryResponseInterval: 1, startupQueryCount: 1, startupQueryInterval: 1, queryInterval: 3600, membershipInterval: 3600, querierInterval: 3600, lastMemberInterval: 1, lastMemberCount: 1};
const host = (name, ip, extra = {}) => ({name, kind: "host", ifaces: {eth0: `${ip}/24`}, ...extra});
const spec = {nodes: [
  host("A", "10.0.0.1"), host("B", "10.0.0.2"), host("C", "10.0.0.3"),
  {name: "S", kind: "switch", igmp: PIN}, {name: "Q", kind: "switch", igmp: {querier: true, ...PIN}}],
  links: [["A:eth0", "S:pa"], ["B:eth0", "S:pb"], ["C:eth0", "S:pc"], ["S:pq", "Q:q0"]]};
const run = a => runActions(spec, a);
const G = "239.1.1.1", data = {do: "multicast", src: "A", group: G, port: 9000, count: 3};
const wait = seconds => ({do: "wait", seconds}), join = (src, group = G) => ({do: "igmpJoin", src, group}), leave = (src, group = G) => ({do: "igmpLeave", src, group});
const table = {do: "igmpSnooping", switch: "S"};
const at = (net, s) => { net.run(net.time + s); if (net.time < s) net.time = s; };
const vlan = (r, id = 1) => r.vlans.find(v => v.vlan === id);
/** The frames of one kind sent on each cable direction while `act` runs. */
function sent(net, act, seconds = 0.5) {
  const before = net.snapshot(); act(); net.run(net.time + seconds); return net.diff(before);
}

test("igmp: with no members, multicast data goes to the router port only", () => {
  const r = run([wait(3), data]);
  assert.deepEqual(r[1].frames, {"A:eth0>S:pa": 3, "S:pq>Q:q0": 3});
});
test("igmp: a join sends two reports to the router port, then data reaches the member and the router port, not other hosts", () => {
  const r = run([wait(3), join("B"), wait(1), table, data]);
  assert.deepEqual(r[1].frames, {"B:eth0>S:pb": 2, "S:pq>Q:q0": 2});
  assert.deepEqual(vlan(r[3].result).groups, {[G]: ["pb"]});
  assert.deepEqual(vlan(r[3].result).routers, ["pq"]);
  assert.deepEqual(r[4].frames, {"A:eth0>S:pa": 3, "S:pb>B:eth0": 3, "S:pq>Q:q0": 3});
});
test("igmp: a leave is flooded, the querier asks for the group, and the entry goes a second later", () => {
  const r = run([wait(3), join("B"), wait(1), leave("B"), wait(3), table, data]);
  assert.deepEqual(r[3].frames, {"B:eth0>S:pb": 1, "S:pa>A:eth0": 2, "S:pb>B:eth0": 1, "S:pc>C:eth0": 2, "S:pq>Q:q0": 1, "Q:q0>S:pq": 1});
  assert.deepEqual(vlan(r[5].result).groups, {});
  assert.deepEqual(r[6].frames, {"A:eth0>S:pa": 3, "S:pq>Q:q0": 3});
});
test("igmp: without a querier everything is flooded, and the table says there is none", () => {
  const s = {...spec, nodes: spec.nodes.map(n => n.name === "Q" ? {...n, igmp: {...n.igmp, querier: false}} : n)};
  const r = runActions(s, [wait(3), data, table]);
  assert.deepEqual(r[1].frames, {"A:eth0>S:pa": 3, "S:pb>B:eth0": 3, "S:pc>C:eth0": 3, "S:pq>Q:q0": 3});
  assert.equal(vlan(r[2].result).querier, null);
});
test("igmp: a member answers a general query with one report to the group; a host that left does not", () => {
  const s = {...spec, nodes: spec.nodes.map(n => n.name === "Q" ? {...n, igmp: {...n.igmp, startupQueryCount: 2, startupQueryInterval: 5}} : n)};
  const r = runActions(s, [wait(3), join("B"), wait(1), wait(2.5)]);
  assert.equal(r[3].frames["Q:q0>S:pq"], 1); assert.equal(r[3].frames["S:pb>B:eth0"], 1); assert.equal(r[3].frames["B:eth0>S:pb"], 1); assert.equal(r[3].frames["S:pc>C:eth0"], 1);
});
test("igmp: with two queriers the lowest address is elected, so a leave is still acted on", () => {
  const s = {...spec, nodes: spec.nodes.map(n => n.name === "S" ? {...n, igmp: {...n.igmp, querier: true}} : n)};
  const r = runActions(s, [wait(15), join("B"), wait(1), leave("B"), wait(3), table, {do: "igmpSnooping", switch: "Q"}]);
  const [mine, theirs] = [vlan(r[5].result), vlan(r[6].result)];
  assert.equal([mine.querier, theirs.querier].filter(q => q === "self").length, 1);
  assert.deepEqual(mine.groups, {});
});
test("igmp: a port that goes down loses its groups", () => {
  const net = Network.fromSpec(spec); at(net, 3);
  runOn(net, "B", G); at(net, 1);
  assert.deepEqual(vlan(net.node("S").igmp.describe()).groups, {[G]: ["pb"]});
  net.setLink("B:eth0", false); at(net, 1);
  assert.deepEqual(vlan(net.node("S").igmp.describe()).groups, {});
});
function runOn(net, hostName, group) { const n = net.node(hostName); n.joinGroup("eth0", group); }

test("igmp: a saved membership is joined when the network starts", () => {
  const s = {...spec, nodes: spec.nodes.map(n => n.name === "B" ? {...n, services: {multicast: [G]}} : n)};
  const r = runActions(s, [wait(3), table, data]);
  assert.deepEqual(vlan(r[1].result).groups, {[G]: ["pb"]});
  assert.deepEqual(r[2].frames, {"A:eth0>S:pa": 3, "S:pb>B:eth0": 3, "S:pq>Q:q0": 3});
});
test("igmp: a member counts the datagrams it receives, and nobody answers them with an error", () => {
  const net = Network.fromSpec(spec); at(net, 3);
  runOn(net, "B", G); at(net, 1);
  const frames = sent(net, () => net.node("A").sendGroup("eth0", G, {port: 9000, count: 3}));
  assert.deepEqual(net.node("B").groupReceived, {[G]: 3});
  assert.equal(frames["B:eth0>S:pb"], undefined);
});
test("igmp: the steady traffic generator can send to a group", () => {
  const s = {...spec, nodes: spec.nodes.map(n => n.name === "A" ? {...n, services: {traffic: [{to: G, rate: 8000, size: 100}]}} : n.name === "B" ? {...n, services: {multicast: [G]}} : n)};
  const net = Network.fromSpec(s); at(net, 6);
  assert.ok(net.node("B").groupReceived[G] >= 20);
  assert.equal(net.node("C").groupReceived?.[G], undefined);
});

// Two VLANs: A and B in VLAN 10, C and D in VLAN 20, over one trunk to the querier switch Q.
const vlans = {p1: {access: 10}, p2: {access: 10}, p3: {access: 20}, p4: {access: 20}, t: {trunk: [10, 20]}};
const two = (s = {}, q = {}) => ({nodes: [
  host("A", "10.0.10.1"), host("B", "10.0.10.2"), host("C", "10.0.20.1"), host("D", "10.0.20.2"),
  {name: "S", kind: "switch", vlans, igmp: {...PIN, ...s}}, {name: "Q", kind: "switch", vlans: {t: {trunk: [10, 20]}}, igmp: {querier: true, ...PIN, ...q}}],
  links: [["A:eth0", "S:p1"], ["B:eth0", "S:p2"], ["C:eth0", "S:p3"], ["D:eth0", "S:p4"], ["S:t", "Q:t"]]});

test("igmp: each VLAN has its own table and its own querier", () => {
  const r = runActions(two(), [wait(3), join("B"), wait(1), table, data, {...data, src: "C"}]);
  assert.deepEqual(vlan(r[3].result, 10).groups, {[G]: ["p2"]});
  assert.deepEqual(vlan(r[3].result, 20).groups, {});
  assert.deepEqual(vlan(r[3].result, 10).routers, ["t"]);
  assert.deepEqual(r[4].frames, {"A:eth0>S:p1": 3, "S:p2>B:eth0": 3, "S:t>Q:t": 3});
  assert.deepEqual(r[5].frames, {"C:eth0>S:p3": 3, "S:t>Q:t": 3});   // nobody in VLAN 20 joined, and VLAN 10's member does not count
});
test("igmp: snooping turned off for one VLAN floods that VLAN only", () => {
  const r = runActions(two({vlansOff: [20]}), [wait(3), data, {...data, src: "C"}, table]);
  assert.deepEqual(r[1].frames, {"A:eth0>S:p1": 3, "S:t>Q:t": 3});
  assert.deepEqual(r[2].frames, {"C:eth0>S:p3": 3, "S:p4>D:eth0": 3, "S:t>Q:t": 3});
  assert.deepEqual(r[3].result.vlans.map(v => v.vlan), [10]);
});
test("igmp: the querier asks in each of its VLANs, tagged on the trunk", () => {
  const net = Network.fromSpec(two()), seen = [];
  net.taps.add((node, port, f) => { if (f.ip?.igmp?.type === "query") seen.push(`${node.name}:${port} ${f.vlan ?? "untagged"}`); });
  at(net, 3);
  assert.deepEqual(seen.filter(x => x.startsWith("Q:")).sort(), ["Q:t 10", "Q:t 20"]);
  assert.deepEqual(seen.filter(x => x.startsWith("S:")).sort(), ["S:p1 untagged", "S:p2 untagged", "S:p3 untagged", "S:p4 untagged"]);
});

const edit = (s, name, change) => { const next = structuredClone(s); change(next.nodes.find(n => n.name === name)); return next; };
test("igmp: settings change on a running switch without restarting it", () => {
  const off = edit(edit(spec, "S", n => delete n.igmp), "Q", n => delete n.igmp);
  const net = Network.fromSpec(off); net.run(1); runOn(net, "B", G); sent(net, () => net.node("A").sendGroup("eth0", G, {port: 9000}));
  const S = net.node("S"), macs = S.macTable().length;
  const apply = next => { const r = applySpec(net, next); assert.ok(r.ok, r.reason); assert.deepEqual(r.swapped, []); net.run(net.time + 12); };
  apply(spec);
  assert.equal(net.node("S"), S);
  assert.ok(S.macTable().length >= macs);
  assert.deepEqual(vlan(S.igmp.describe()).groups, {[G]: ["pb"]});   // the querier's first question found the member
  assert.equal(sent(net, () => net.node("A").sendGroup("eth0", G, {port: 9000}))["S:pc>C:eth0"], undefined);
  apply(edit(spec, "S", n => n.igmp.vlansOff = [1]));
  assert.equal(sent(net, () => net.node("A").sendGroup("eth0", G, {port: 9000}))["S:pc>C:eth0"], 1);
  apply(off);
  assert.equal(S.igmp, null);
  assert.equal(sent(net, () => net.node("A").sendGroup("eth0", G, {port: 9000}))["S:pc>C:eth0"], 1);
});
test("igmp: a membership added or removed on a running host sends a report or a leave", () => {
  const net = Network.fromSpec(spec); at(net, 3);
  const B = net.node("B"), joined = edit(spec, "B", n => n.services = {multicast: [G]});
  assert.equal(sent(net, () => assert.ok(applySpec(net, joined).ok))["B:eth0>S:pb"], 2);
  assert.equal(net.node("B"), B);
  assert.ok(sent(net, () => assert.ok(applySpec(net, spec).ok))["B:eth0>S:pb"] >= 1);
  at(net, 3);
  assert.deepEqual(vlan(net.node("S").igmp.describe()).groups, {});
});
test("igmp: `off` keeps the settings and does nothing", () => {
  const net = Network.fromSpec(edit(spec, "S", n => n.igmp.off = true));
  assert.equal(net.node("S").igmp, null);
});

test("igmp: spec validation", () => {
  const bad = (igmp, extra = {}) => validateSpec({nodes: [{name: "S", kind: "switch", igmp, ...extra}], links: []});
  assert.equal(bad({querier: true}).ok, true);
  assert.equal(bad({querier: true, vlansOff: [10]}, {vlans: {p1: {access: 10}}}).ok, true);
  assert.equal(bad({querier: "yes"}).ok, false);
  assert.equal(bad({off: 1}).ok, false);
  assert.equal(bad({vlansOff: [5000]}).ok, false);
  assert.equal(bad({bogus: 1}).ok, false);
  assert.equal(bad({queryInterval: -1}).ok, false);
  const onHost = multicast => validateSpec({nodes: [host("H", "10.0.0.1", {services: {multicast}})], links: []}).ok;
  assert.equal(onHost([G]), true);
  assert.equal(onHost(["10.0.0.9"]), false);
  assert.equal(onHost(["224.0.0.5"]), false);
  assert.throws(() => run([join("B", "10.0.0.9")]), /not a multicast group/);
});
test("igmp: an IGMP frame is 46 bytes on the wire", () => {
  assert.equal(frameBytes({type: "ipv4", ip: {proto: "igmp", igmp: {type: "report"}}}), 46);
});

test("igmp: a saved capture holds real IGMPv2 messages", () => {
  const f = {src: "02:00:00:00:00:01", dst: "01:00:5e:01:01:01", type: "ipv4", ip: {src: "10.0.0.2", dst: G, ttl: 1, proto: "igmp", igmp: {type: "report", group: G}}};
  const b = [...encodeFrame(f)];
  assert.equal(b.length, 46); assert.equal(wireLength(f), 46);
  assert.equal(b[14], 0x46); assert.equal(b[23], 2);   // a 24-byte IPv4 header, protocol 2
  assert.deepEqual(b.slice(34, 38), [0x94, 4, 0, 0]);   // router alert
  assert.deepEqual([b[38], b[39]], [0x16, 0]); assert.deepEqual(b.slice(42), [239, 1, 1, 1]);
  const sum = part => { let s = 0; for (let i = 0; i < part.length; i += 2) s += (part[i] << 8) + part[i + 1]; while (s >> 16) s = (s & 0xffff) + (s >> 16); return s; };
  assert.equal(sum(b.slice(14, 38)), 0xffff); assert.equal(sum(b.slice(38)), 0xffff);
  const q = [...encodeFrame({...f, ip: {...f.ip, igmp: {type: "query", group: "0.0.0.0", maxResp: 100}}})];
  assert.deepEqual([q[38], q[39]], [0x11, 100]);
});
test("igmp: the frame explanation does not say a switch floods a group frame when it may not", () => {
  const data = {src: "02:00:00:00:00:01", dst: "01:00:5e:01:01:01", type: "ipv4", ip: {src: "10.0.0.1", dst: G, ttl: 1, proto: "udp", udp: {sport: 1, dport: 9, size: 20}}};
  const text = r => JSON.stringify(r);
  assert.match(text(processing(data, {fromKind: "switch", toKind: "host"})), /IGMP snooping/);
  assert.match(text(processing(data, {fromKind: "host", toKind: "switch"})), /IGMP snooping/);
  assert.match(text(processing(data, {fromKind: "switch", toKind: "host"})), /joined/);
  const report = {...data, ip: {src: "10.0.0.2", dst: G, ttl: 1, proto: "igmp", igmp: {type: "report", group: G}}};
  assert.match(text(processing(report, {fromKind: "host", toKind: "switch"})), /member of 239\.1\.1\.1/);
});
test("igmp: going back to the earlier description (undo) removes the settings and the membership", () => {
  const plain = edit(edit(spec, "S", n => delete n.igmp), "Q", n => delete n.igmp);
  const net = Network.fromSpec(plain); at(net, 1);
  const changed = edit(spec, "B", n => n.services = {multicast: [G]});
  assert.ok(applySpec(net, changed).ok); at(net, 5);
  assert.ok(net.node("S").igmp);
  assert.ok(applySpec(net, plain).ok); at(net, 5);
  assert.equal(net.node("S").igmp, null);
  assert.equal(net.node("Q").igmp, null);
  assert.equal(net.node("B").igmpHost?.groups.size ?? 0, 0);
  assert.equal(sent(net, () => net.node("A").sendGroup("eth0", G, {port: 9000}))["S:pc>C:eth0"], 1);
});
test("igmp: a port-channel is one port in the tables, and data crosses it on one cable", () => {
  const channels = {Po1: {ports: ["x1", "x2"]}};
  const net = Network.fromSpec({nodes: [host("A", "10.0.0.1"), host("B", "10.0.0.2"), host("C", "10.0.0.3"),
    {name: "S", kind: "switch", channels, igmp: PIN}, {name: "Q", kind: "switch", channels, igmp: {querier: true, ...PIN}}],
    links: [["B:eth0", "S:p1"], ["C:eth0", "S:p2"], ["A:eth0", "Q:p1"], ["S:x1", "Q:x1"], ["S:x2", "Q:x2"]]});
  at(net, 5); runOn(net, "B", G); at(net, 1);
  assert.deepEqual(vlan(net.node("S").igmp.describe()).routers, ["Po1"]);
  assert.deepEqual(vlan(net.node("Q").igmp.describe()).groups, {[G]: ["Po1"]});
  const d = sent(net, () => net.node("A").sendGroup("eth0", G, {port: 9000}));
  assert.equal(d["S:p1>B:eth0"], 1);
  assert.equal(d["S:p2>C:eth0"], undefined);
  assert.equal((d["Q:x1>S:x1"] ?? 0) + (d["Q:x2>S:x2"] ?? 0), 1);
});

// --- which VLANs are snooped (review 83) ---
const trunkPair = (s = {}, q = {}) => ({version: 1, nodes: [host("A", "10.0.0.1"), host("B", "10.0.0.2"),
  {name: "S", kind: "switch", igmp: {}, vlans: {t: {mode: "trunk"}}, ...s}, {name: "Q", kind: "switch", igmp: {querier: true}, vlans: {t: {mode: "trunk"}}, ...q}],
  links: [["A:eth0", "S:p1"], ["B:eth0", "S:p2"], ["S:t", "Q:t"]]});
const listed = (net, name) => net.node(name).igmp.describe().vlans.map(v => v.vlan);
const counted = net => { const c = {n: 0}; net.taps.add((node, port, f) => { if (f.ip?.igmp) c.n++; }); return c; };

test("igmp: an open trunk does not make snooping or the querier run in every VLAN", () => {
  const net = Network.fromSpec(trunkPair()), c = counted(net);
  at(net, 300);
  assert.deepEqual(listed(net, "S"), [1]);
  assert.deepEqual(listed(net, "Q"), [1]);
  assert.ok(c.n < 30, `${c.n} IGMP frames in 300 s`);
});

test("igmp: VLANs that exist on the switch are snooped, and one a frame arrives in joins them", () => {
  const s = trunkPair({vlans: {t: {mode: "trunk"}, p1: {access: 10}, p2: {access: 1, voice: 40}}}, {vlans: {t: {mode: "trunk", native: 20}, p9: {trunk: [21, 22]}}});
  s.nodes[3].vlanIds = [50]; s.nodes[3].vlanNames = {60: "lab"};
  const net = Network.fromSpec(s); at(net, 1);
  net.node("A").sendGroup("eth0", G, {port: 9000}); at(net, 1);
  assert.deepEqual(listed(net, "S"), [1, 10, 21, 22, 40, 50, 60]);   // the querier's questions arrive in 21, 22, 50 and 60
  assert.deepEqual(listed(net, "Q"), [1, 10, 20, 21, 22, 50, 60]);   // 10: a frame from A has arrived in it
});

test("igmp: a long list of allowed VLANs is not a list of VLANs that exist", () => {
  const most = Array.from({length: 4093}, (_, i) => i + 2);
  const net = Network.fromSpec(trunkPair({vlans: {t: {mode: "trunk", trunk: most}}}, {vlans: {t: {mode: "trunk", trunk: most}}}));
  at(net, 1);
  assert.ok(listed(net, "Q").length < 3, String(listed(net, "Q").length));
});

// --- spanning tree (review 83) ---
const tree = (mode, extra = {}) => ({mode, ...extra});
for (const mode of ["stp", "rstp", "pvst", "rapid-pvst"]) {
  test(`igmp: with ${mode}, a member is found again as soon as its port forwards`, () => {
    const net = Network.fromSpec({nodes: [host("A", "10.0.0.1"), host("B", "10.0.0.2", {services: {multicast: [G]}}),
      {name: "S", kind: "switch", stp: tree(mode, {priority: 4096}), igmp: {querier: true}}], links: [["A:eth0", "S:p1"], ["B:eth0", "S:p2"]]});
    at(net, 100);
    assert.deepEqual(vlan(net.node("S").igmp.describe()).groups, {[G]: ["p2"]});
    net.setLink("B:eth0", false); at(net, 2); net.setLink("B:eth0", true); at(net, 40);
    assert.deepEqual(vlan(net.node("S").igmp.describe()).groups, {[G]: ["p2"]});
  });
}
test("igmp: with spanning tree, a member on another switch is found when its port forwards", () => {
  const net = Network.fromSpec({nodes: [host("B", "10.0.0.2", {services: {multicast: [G]}}),
    {name: "Q", kind: "switch", stp: tree("stp", {priority: 4096}), igmp: {querier: true}}, {name: "S", kind: "switch", stp: tree("stp"), igmp: {}}],
    links: [["B:eth0", "S:p2"], ["S:t", "Q:t"]]});
  at(net, 100);
  net.setLink("B:eth0", false); at(net, 2); net.setLink("B:eth0", true); at(net, 40);
  assert.deepEqual(vlan(net.node("S").igmp.describe()).groups, {[G]: ["p2"]});
});

/** Seconds after cutting the S1-S3 cable until a datagram from behind S2 reaches the member behind S3 again. */
function ringOutage(mode, querier, snooping = true) {
  const sw = n => ({name: n, kind: "switch", stp: tree(mode, {priority: n === "S1" ? 4096 : n === "S2" ? 8192 : 32768}), ...(snooping ? {igmp: n === querier ? {querier: true} : {}} : {})});
  const net = Network.fromSpec({nodes: [host("A", "10.0.0.1"), host("B", "10.0.0.2", {services: {multicast: [G]}}), sw("S1"), sw("S2"), sw("S3")],
    links: [["A:eth0", "S2:pa"], ["B:eth0", "S3:pb"], ["S1:a", "S2:a"], ["S2:b", "S3:b"], ["S3:c", "S1:c"]]});
  const got = () => net.node("B").groupReceived?.[G] ?? 0, send = () => { const n = got(); net.node("A").sendGroup("eth0", G, {port: 9000}); at(net, 1); return got() > n; };
  at(net, 120); assert.ok(send(), "before the cut");
  net.setLink("S1:c", false);
  for (let t = 1; t <= 300; t++) if (send()) return t;
  return Infinity;
}
for (const mode of ["stp", "rstp", "rapid-pvst"]) for (const querier of ["S1", "S3"]) {
  test(`igmp: ${mode} ring, querier on ${querier}: multicast returns within seconds of the new path`, () => {
    const without = ringOutage(mode, querier, false), with_ = ringOutage(mode, querier);
    assert.ok(with_ <= without + 8, `${with_} s with snooping, ${without} s without`);
  });
}

test("igmp: a port that joins a port-channel leaves the table", () => {
  const before = {nodes: [host("B", "10.0.0.2", {services: {multicast: [G]}}), {name: "S", kind: "switch", igmp: {querier: true}}, {name: "T", kind: "switch"}],
    links: [["B:eth0", "S:p2"], ["S:x1", "T:x1"]]};
  const net = Network.fromSpec(before); at(net, 20);
  assert.deepEqual(vlan(net.node("S").igmp.describe()).groups, {[G]: ["p2"]});
  const after = structuredClone(before); after.nodes[1].channels = {Po1: {ports: ["p2"], mode: "on"}};
  assert.ok(applySpec(net, after).ok); at(net, 2);
  assert.ok(!(vlan(net.node("S").igmp.describe()).groups[G] ?? []).includes("p2"), JSON.stringify(net.node("S").igmp.describe()));
});

test("igmp: the built-in VLANs 1002-1005 of a VLAN database carry no frames, so nothing is asked there", () => {
  const net = Network.fromSpec({nodes: [host("A", "10.0.0.1"), {name: "S", kind: "switch", vlanDb: {}, vlans: {t: {trunk: "all"}, p1: {access: 1}}, igmp: {querier: true}},
    {name: "Q", kind: "switch", vlanDb: {}, vlans: {t: {trunk: "all"}}, igmp: {}}], links: [["A:eth0", "S:p1"], ["S:t", "Q:t"]]});
  at(net, 10);
  assert.deepEqual(net.node("S").igmp.describe().vlans.map(v => v.vlan), [1]);
  assert.deepEqual(net.node("Q").igmp.describe().vlans.map(v => v.vlan), [1]);
});
test("igmp: the event list names a switch's request to the querier as a request, not a leave", () => {
  const frame = group => ({type: "ipv4", ip: {src: "0.0.0.0", dst: "224.0.0.2", igmp: {type: "leave", group}}});
  assert.equal(describe(frame("0.0.0.0")), "IGMP request for a query");
  assert.equal(describe(frame(G)), `IGMP leave ${G}`);
});
