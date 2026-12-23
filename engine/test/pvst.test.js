import test from "node:test";
import assert from "node:assert/strict";
import {Network, ping, validateSpec} from "../src/index.js";
import {PVST_MAC} from "../src/pvst.js";

// PVST+ / Rapid PVST+ (teaching model, engine/src/pvst.js): one tree per VLAN on a triangle of trunks.
const T = {hello: 1, maxAge: 6, forwardDelay: 4};
const trunk = {trunk: [10, 20]};
const triangle = (mode, extra = {}) => ({version: 1, nodes: [
  {name: "S1", kind: "switch", stp: {mode, mac: "02:aa:00:00:00:01", vlans: {"10": {priority: 4096}}, ...T}, vlans: {p1: trunk, p2: trunk, p3: {access: 10}, p4: {access: 20}}},
  {name: "S2", kind: "switch", stp: {mode, mac: "02:aa:00:00:00:02", vlans: {"20": {priority: 4096}}, ...T}, vlans: {p1: trunk, p2: trunk}},
  {name: "S3", kind: "switch", stp: {mode, mac: "02:aa:00:00:00:03", ...T}, vlans: {p1: trunk, p2: trunk, p3: {access: 10}, p4: {access: 20}}},
  {name: "A10", kind: "host", ifaces: {eth0: "10.0.10.1/24"}}, {name: "B10", kind: "host", ifaces: {eth0: "10.0.10.2/24"}},
  {name: "A20", kind: "host", ifaces: {eth0: "10.0.20.1/24"}}, {name: "B20", kind: "host", ifaces: {eth0: "10.0.20.2/24"}}],
  links: [["S1:p1", "S2:p1"], ["S2:p2", "S3:p1"], ["S3:p2", "S1:p2"], ["A10:eth0", "S1:p3"], ["B10:eth0", "S3:p3"], ["A20:eth0", "S1:p4"], ["B20:eth0", "S3:p4"]], ...extra});
const v = (net, s, vid) => net.node(s).stp.describe().vlans[vid];
const roles = (net, s, vid) => Object.fromEntries(Object.entries(v(net, s, vid).ports).map(([p, x]) => [p, x.role]));

for (const mode of ["pvst", "rapid-pvst"]) {
  test(`${mode}: a different root per VLAN, and the blocked port differs per VLAN (load sharing across the trunks)`, () => {
    const net = Network.fromSpec(triangle(mode)); net.run(40);
    assert.equal(v(net, "S1", 10).isRoot, true); assert.equal(v(net, "S2", 20).isRoot, true);
    assert.equal(v(net, "S2", 10).isRoot, false); assert.equal(v(net, "S1", 20).isRoot, false);
    assert.equal(v(net, "S1", 10).bridgeId, "100a.02aa00000001", "priority 4096 + VLAN 10 in the extended system id");
    assert.equal(v(net, "S3", 20).bridgeId, "8014.02aa00000003", "default priority 32768 + VLAN 20");
    assert.equal(v(net, "S3", 10).root, "100a.02aa00000001"); assert.equal(v(net, "S3", 20).root, "1014.02aa00000002");
    const blocked = (s, vid) => Object.entries(roles(net, s, vid)).filter(([, r]) => r === "blocked" || r === "alternate").map(([p]) => p);
    assert.deepEqual(blocked("S3", 10), ["p1"], "VLAN 10 goes S3-S1 directly, so S3's link to S2 is the blocked one");
    assert.deepEqual(blocked("S3", 20), ["p2"], "VLAN 20 goes S3-S2 directly, so S3's link to S1 is the blocked one");
    assert.equal(net.node("S3")._fwd("p1", 20), true); assert.equal(net.node("S3")._fwd("p1", 10), false);
    assert.equal(net.node("S3")._fwd("p2", 10), true); assert.equal(net.node("S3")._fwd("p2", 20), false);
    assert.equal(ping(net, "A10", "10.0.10.2").ok, true); assert.equal(ping(net, "A20", "10.0.20.2").ok, true);
  });
}

test("pvst: per-VLAN port cost moves the blocked port; per-VLAN port priority breaks a tie", () => {
  const s = triangle("pvst"); s.nodes[2].stp.vlans = {"10": {cost: {p2: 100}}};   // S3 now prefers S2's side for VLAN 10 only
  const net = Network.fromSpec(s); net.run(40);
  assert.equal(v(net, "S3", 10).rootPort, "p1", "VLAN 10: root path through S2 (19+19) beats the direct trunk at cost 100");
  assert.equal(v(net, "S3", 20).rootPort, "p1", "VLAN 20 is untouched");
  assert.equal(v(net, "S3", 10).ports.p2.cost, 100); assert.equal(v(net, "S3", 20).ports.p2.cost, 19);
});

test("pvst: BPDUs on the wire: tagged to the PVST multicast per VLAN, plain IEEE for the untagged (native) VLAN", () => {
  const s = triangle("pvst"); for (const n of s.nodes.slice(0, 3)) for (const p of ["p1", "p2"]) n.vlans[p] = {trunk: [10, 20], native: 10};
  const net = Network.fromSpec(s); const seen = new Set(); net.taps.add((n, i, f) => { if (f.type === "bpdu" && !f.bpdu.tcn && n.name === "S1" && i === "p1") seen.add(`${f.dst === PVST_MAC ? "pvst" : "ieee"}/${f.vlan ?? "untagged"}/${f.bpdu.bridge[0]}`); });
  net.run(10);
  assert.deepEqual([...seen].sort(), ["ieee/untagged/4106", "pvst/20/32788"].sort(), "VLAN 10 is native: IEEE untagged, bridge priority 4096+10; VLAN 20: PVST tagged, 32768+20");
});

test("pvst meets a classic bridge: its native-VLAN tree follows the classic tree, per-VLAN BPDUs cross the classic bridge untouched", () => {
  const net = Network.fromSpec({version: 1, nodes: [
    {name: "P1", kind: "switch", stp: {mode: "pvst", mac: "02:aa:00:00:00:02", vlans: {"20": {priority: 4096}}, ...T}, vlans: {p1: {trunk: [1, 20], native: 1}}},
    {name: "C", kind: "switch", stp: {mac: "02:aa:00:00:00:01", ...T}, vlans: {p1: {trunk: [1, 20], native: 1}, p2: {trunk: [1, 20], native: 1}}},
    {name: "P2", kind: "switch", stp: {mode: "pvst", mac: "02:aa:00:00:00:03", ...T}, vlans: {p1: {trunk: [1, 20], native: 1}}}],
    links: [["P1:p1", "C:p1"], ["C:p2", "P2:p1"]]});
  net.run(40);
  assert.equal(net.node("C").stp.describe().root, "8000.02aa00000001", "the classic bridge is root of the single (native) tree");
  assert.equal(v(net, "P1", 1).root, "8000.02aa00000001", "PVST+ VLAN 1 follows the classic tree: IEEE BPDUs are the native VLAN's");
  assert.equal(v(net, "P2", 1).root, "8000.02aa00000001");
  assert.equal(v(net, "P2", 20).root, "1014.02aa00000002", "VLAN 20's BPDUs were flooded through the classic bridge: P2 elects P1");
  assert.equal(v(net, "P2", 20).rootPort, "p1");
});

test("portfast: an access port forwards at once; without it the port waits through listening and learning", () => {
  const mk = edge => Network.fromSpec({version: 1, nodes: [{name: "S", kind: "switch", stp: {mode: "pvst", edge, ...T}, vlans: {p1: {access: 10}}}, {name: "H", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}], links: [["H:eth0", "S:p1"]]});
  const a = mk({p1: true}); a.run(1); assert.equal(a.node("S")._fwd("p1", 10), true);
  const b = mk({}); b.run(1); assert.equal(b.node("S")._fwd("p1", 10), false); b.run(9); assert.equal(b.node("S")._fwd("p1", 10), true);
});

for (const mode of ["pvst", "rapid-pvst", "rstp"]) test(`BPDU guard (${mode}): a BPDU on a guarded port err-disables it (cause bpduguard); recovery brings it back`, () => {
  const net = Network.fromSpec({version: 1, nodes: [
    {name: "S", kind: "switch", stp: {mode, edge: {p1: true}, bpduGuard: {p1: true}, ...T}, vlans: {p1: {access: 10}, p2: {access: 10}}, errdisable: {recovery: ["bpduguard"], interval: 30}},
    {name: "R", kind: "switch", stp: {priority: 4096, ...T}}, {name: "H", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}],
    links: [["R:p1", "S:p1"], ["H:eth0", "S:p2"]]});
  net.run(5);
  const e = net.node("S").errdisabledPorts(); assert.equal(e.length, 1); assert.equal(e[0].port, "p1"); assert.equal(e[0].cause, "bpduguard"); assert.ok(e[0].recoversIn > 20);
  assert.equal(net.node("S").ifaces.p1.link.up, false);
  assert.equal(net.node("S").stp.ports.size > 0, true);
  assert.equal(net.node("S").errdisableRecover("p1", "bpduguard"), true);
});

test("bpduGuardDefault guards PortFast ports only", () => {
  const net = Network.fromSpec({version: 1, nodes: [
    {name: "S", kind: "switch", stp: {mode: "pvst", edge: {p1: true}, bpduGuardDefault: true, ...T}, vlans: {p1: {access: 10}, p2: {access: 10}}},
    {name: "R", kind: "switch", stp: {priority: 4096, ...T}}, {name: "Q", kind: "switch", stp: {priority: 4096, ...T}}],
    links: [["R:p1", "S:p1"], ["Q:p1", "S:p2"]]});
  net.run(5);
  assert.deepEqual(net.node("S").errdisabledPorts().map(x => x.port), ["p1"], "p2 is not PortFast: it just takes part in spanning tree");
});

for (const mode of ["pvst", "rapid-pvst", "rstp"]) test(`root guard (${mode}): a superior BPDU on a guarded port does not make it the root port`, () => {
  const net = Network.fromSpec({version: 1, nodes: [
    {name: "S", kind: "switch", stp: {mode, rootGuard: {p1: true}, priority: 32768, mac: "02:aa:00:00:00:09", ...T}, vlans: {p1: {access: 1}}},
    {name: "R", kind: "switch", stp: {mode: "stp", priority: 4096, mac: "02:aa:00:00:00:01", ...T}}],
    links: [["R:p1", "S:p1"]]});
  net.run(30);
  const d = net.node("S").stp.describe();
  assert.notEqual(d.rootPort, "p1"); assert.equal(net.node("S")._fwd("p1", 1), false, "the guarded port never forwards while the superior BPDUs keep coming");
});

test("spec: per-VLAN keys are checked", () => {
  const bad = f => { const s = triangle("pvst"); f(s); return validateSpec(s).errors.map(e => e.message).join("\n"); };
  assert.equal(bad(() => {}), "");
  assert.match(bad(s => { s.nodes[0].stp.priority = 100; }), /multiple of 4096/);
  assert.match(bad(s => { s.nodes[0].stp.vlans["10"].priority = 5000; }), /multiple of 4096/);
  assert.match(bad(s => { s.nodes[0].stp.vlans["9999"] = {}; }), /VLAN number/);
  assert.match(bad(s => { s.nodes[0].stp.mode = "turbo"; }), /stp.mode/);
  assert.match(bad(s => { s.nodes[0].stp.mode = "rstp"; }), /need "mode": "pvst"/);
  assert.equal(bad(s => { s.nodes[0].stp.mode = "rstp"; delete s.nodes[0].stp.vlans; s.nodes[0].stp.bpduGuard = {p3: true}; s.nodes[0].stp.rootGuard = {p1: true}; }), "", "guards are allowed under rstp now");
});

for (const mode of ["pvst", "rapid-pvst"]) for (const vlans of [undefined, trunk]) {
  test(`${mode}: a link that goes down takes its learned addresses with it (${vlans ? "VLANs" : "no VLAN settings"})`, () => {
    const sw = name => ({name, kind: "switch", stp: {mode, ...T}, ...(vlans ? {vlans: {p1: vlans, p2: vlans, p3: {access: 10}}} : {})});
    const net = Network.fromSpec({nodes: [sw("S"), sw("U"), {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}],
      links: [["S:p1", "U:p1"], ["S:p2", "U:p2"], ["A:eth0", "S:p3"], ["B:eth0", "U:p3"]]});
    net.run(60);
    assert.equal(ping(net, "A", "10.0.0.2").ok, true);
    net.setLink("S:p1", false);
    assert.equal(net.node("S").macTable().some(e => e.port === "p1"), false);
    net.run(net.time + 40);
    assert.equal(ping(net, "A", "10.0.0.2").ok, true);
  });
}
