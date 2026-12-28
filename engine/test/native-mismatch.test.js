// Two per-VLAN switches cabled to each other whose trunk native VLANs differ: what one sends untagged in its native VLAN arrives in
// the other's. The port is blocked in both VLANs (PVID-inconsistent) until the two agree again.
import test from "node:test";
import assert from "node:assert/strict";
import {Network, applySpec, ping} from "../src/index.js";
import {hasLoop} from "../src/storm.js";
import {encodeFrame} from "../src/pcap.js";
import {storms} from "./mixed-stp-nets.js";

const trunk = (native = 1) => ({mode: "trunk", trunk: [1, 10, 20], ...(native === 1 ? {} : {native})});
/** S1 and S2 with a host each in VLANs 1, 10 and 20; `cables` lists what each cable's two ports are. */
function pair(mode, cables, {priority = [{}, {}], extra = {}} = {}) {
  const sw = i => ({name: "S" + (i + 1), kind: "switch", stp: {mode, mac: "02:00:00:00:01:0" + (i + 1), ...priority[i]},
    vlans: {h1: {access: 1}, h10: {access: 10}, h20: {access: 20}, ...Object.fromEntries(cables.map((c, k) => ["t" + k, c[i]]))}, ...extra});
  const hosts = [1, 2].flatMap(i => [1, 10, 20].map(v => ({name: `H${i}_${v}`, kind: "host", ifaces: {eth0: `10.0.${v}.${i}/24`}})));
  return {nodes: [sw(0), sw(1), ...hosts], links: [...[1, 2].flatMap(i => [1, 10, 20].map(v => [`H${i}_${v}:eth0`, `S${i}:h${v}`])), ...cables.map((_, k) => [`S1:t${k}`, `S2:t${k}`])]};
}
const run = (spec, t = 60) => { const net = Network.fromSpec(spec); net._start(); net.run(t); return net; };
/** "S1 t0 10 pvid" for every port a tree holds inconsistent. */
const marks = net => ["S1", "S2"].flatMap(n => Object.entries(net.node(n).stp.describe().vlans).flatMap(([v, t]) => Object.entries(t.ports).filter(([, p]) => p.inconsistent).map(([p, x]) => `${n} ${p} ${v} ${x.inconsistent}`)));
const reach = (net, v) => ping(net, `H1_${v}`, `10.0.${v}.2`, {timeout: 5}).ok;
/** Some switch holds the port in both VLANs of the mismatch. */
const blocksBoth = (net, port, a, b, what = "") => assert.ok(["S1", "S2"].some(n => [a, b].every(v => marks(net).includes(`${n} ${port} ${v} pvid`))), `${what} ${marks(net).join("; ")}`);
const roots = [[{}, {}], [{vlans: {10: {priority: 4096}}}, {vlans: {1: {priority: 4096}}}], [{vlans: {1: {priority: 4096}}}, {vlans: {10: {priority: 4096}}}], [{priority: 4096}, {}], [{}, {priority: 4096}]];

for (const mode of ["pvst", "rapid-pvst"]) {
  test(`${mode}: one trunk with native 10 and native 1 is blocked in VLANs 1 and 10, and VLAN 20 still crosses`, () => {
    for (const priority of roots) for (const [a, b] of [[10, 1], [1, 10]]) {
      const net = run(pair(mode, [[trunk(a), trunk(b)]], {priority})), what = `${a}/${b} ${JSON.stringify(priority)}`;
      blocksBoth(net, "t0", 1, 10, what);
      assert.ok(marks(net).every(m => / (1|10) pvid$/.test(m)), what + marks(net));
      assert.equal(reach(net, 1), false, what); assert.equal(reach(net, 10), false, what); assert.equal(reach(net, 20), true, what);
      const held = marks(net); net.run(net.time + 120); assert.deepEqual(marks(net), held, what + ": stays");
    }
  });

  test(`${mode}: two trunks, one with a mismatch: no loop, and every VLAN crosses the other`, () => {
    for (const priority of roots) for (const bad of [0, 1]) {
      const cables = [[trunk(), trunk()], [trunk(), trunk()]]; cables[bad] = [trunk(10), trunk()];
      const net = run(pair(mode, cables, {priority})), what = `bad t${bad} ${JSON.stringify(priority)}`;
      blocksBoth(net, "t" + bad, 1, 10, what);
      assert.equal(hasLoop(net), false, what);
      assert.equal(storms(net, 2), null, what);
      for (const v of [1, 10, 20]) assert.equal(reach(net, v), true, `${what} VLAN ${v}`);
    }
  });

  test(`${mode}: the port recovers when the native VLANs agree again, and a mismatch made later is found`, () => {
    for (const priority of roots) {
      const net = run(pair(mode, [[trunk(), trunk()]], {priority}));
      assert.deepEqual(marks(net), []);
      const set = native => { const spec = structuredClone(net.spec); spec.nodes[0].vlans.t0 = trunk(native); assert.ok(applySpec(net, spec).ok); net.run(net.time + 60); };
      set(10); blocksBoth(net, "t0", 1, 10, "made later " + JSON.stringify(priority));
      set(1); assert.deepEqual(marks(net), [], JSON.stringify(priority));
      for (const v of [1, 10, 20]) assert.equal(reach(net, v), true, `VLAN ${v}`);
    }
  });

  test(`${mode}: the mismatch is logged, and counts over a port-channel and across a hub`, () => {
    const channel = {channels: {Po1: {ports: ["t0", "t1"], mode: "on"}}};
    const spec = pair(mode, [[trunk(10), trunk()], [trunk(10), trunk()]], {extra: channel});
    for (const [i, n] of [10, 1].entries()) { delete spec.nodes[i].vlans.t0; delete spec.nodes[i].vlans.t1; spec.nodes[i].vlans.Po1 = trunk(n); }
    const net = run(spec);
    blocksBoth(net, "Po1", 1, 10);
    assert.ok(net.trace.some(e => /Blocking Po1 in VLAN (1|10): .*native VLANs/.test(e.detail)));
    const hub = pair(mode, [[trunk(10), trunk()]]);
    hub.nodes.push({name: "H", kind: "hub", model: "HUB"});
    hub.links.splice(-1, 1, ["S1:t0", "H:Ethernet0/1"], ["S2:t0", "H:Ethernet0/2"]);
    blocksBoth(run(hub), "t0", 1, 10, "hub");
  });

  test(`${mode}: a layer 3 switch checks too`, () => {
    const net = run(pair(mode, [[trunk(10), trunk()]], {extra: {ipRouting: true}}));
    blocksBoth(net, "t0", 1, 10);
  });

  test(`${mode}: an access port facing a trunk is type-inconsistent; two access ports in different VLANs are not`, () => {
    for (const native of [1, 10]) {
      const net = run(pair(mode, [[trunk(native), {access: 10}]]));
      assert.deepEqual(marks(net), ["S2 t0 10 type"]);
      assert.equal(reach(net, 10), false);
    }
    const net = run(pair(mode, [[{access: 1}, {access: 10}]]));
    assert.deepEqual(marks(net), []);
  });

  test(`${mode}: a trunk that DTP forms at start-up is never marked`, () => {
    for (const [a, b] of [[trunk(), {mode: "dynamic-auto"}], [{mode: "dynamic-auto"}, trunk()], [{mode: "dynamic-desirable"}, {mode: "dynamic-auto"}], [trunk(), {mode: "dynamic-desirable"}]]) {
      const net = run(pair(mode, [[a, b]]));
      assert.ok(!net.trace.some(e => e.detail.includes("inconsistent") || e.detail.startsWith("Blocking ")), JSON.stringify([a, b]));
      assert.deepEqual(marks(net), []);
    }
  });
}

for (const mode of ["pvst", "rapid-pvst"]) test(`${mode}: turning one end of a working link into a trunk does not mark the dynamic end, which follows`, () => {
  for (const [a, b] of [["dynamic-auto", "access"], ["access", "dynamic-auto"], ["dynamic-auto", "dynamic-auto"], ["dynamic-desirable", "dynamic-desirable"]]) {
    const net = run(pair(mode, [[{mode: a}, {mode: b}]])), end = a.startsWith("dynamic") && b !== "dynamic-auto" ? 1 : 0;
    const spec = structuredClone(net.spec); spec.nodes[end].vlans.t0 = {mode: "trunk"}; assert.ok(applySpec(net, spec).ok); net.run(net.time + 60);
    assert.ok(!net.trace.some(e => e.detail.startsWith("Blocking ")), JSON.stringify([a, b]));
  }
});

for (const mode of ["pvst", "rapid-pvst"]) test(`${mode}: making one end of a trunk an access port does not mark it while the dynamic end follows`, () => {
  for (const b of ["dynamic-auto", "dynamic-desirable"]) {
    const net = run(pair(mode, [[{mode: "trunk"}, {mode: b}]]));
    const spec = structuredClone(net.spec); spec.nodes[0].vlans.t0 = {mode: "access"}; assert.ok(applySpec(net, spec).ok); net.run(net.time + 60);
    assert.ok(!net.trace.some(e => e.detail.startsWith("Blocking ")), b);
  }
});

test("the check adds no bytes: a BPDU is captured as before", () => {
  const net = Network.fromSpec(pair("pvst", [[trunk(), trunk()]])); const seen = [];
  net.taps.add((n, i, f) => { if (f.type === "bpdu" && i === "t0") seen.push(f); });
  net.run(10);
  assert.ok(seen.length);
  for (const f of seen) { const {native, ...plain} = f; assert.deepEqual(encodeFrame(f), encodeFrame(plain)); }
});

for (const mode of ["pvst", "rapid-pvst"]) test(`${mode}: a trunk end made an access port and put right again never makes a loop, on either side`, () => {
  const T = {mode: "trunk", trunk: [1, 10, 20], native: 10};
  for (const priority of [[{}, {priority: 8192}], [{}, {}]]) for (const i of [0, 1]) for (const port of ["t0", "t1"]) {
    const net = run(pair(mode, [[T, T], [T, T]], {priority}), 120), good = structuredClone(net.spec), bad = structuredClone(good), what = `${JSON.stringify(priority)} S${i + 1} ${port}`;
    bad.nodes[i].vlans[port] = {mode: "access", access: 1};
    assert.ok(applySpec(net, bad).ok); net.run(net.time + 60);
    assert.deepEqual(marks(net), [`S${i + 1} ${port} 1 type`], what);
    assert.ok(["S1", "S2"].some(n => net.node(n).stp.describe().vlans[10].isRoot), what + ": VLAN 10 has a root");
    assert.ok(applySpec(net, good).ok);
    let loop = 0; for (let k = 0; k < 90; k++) { net.run(net.time + 1); loop += hasLoop(net); }
    assert.ok(loop <= (mode === "pvst" ? 0 : 1), `${what}: loop for ${loop} s`);
    assert.deepEqual(marks(net), [], what);
  }
});

for (const mode of ["pvst", "rapid-pvst"]) test(`${mode}: an access port facing a trunk stays blocked when its switch is the root`, () => {
  const net = run(pair(mode, [[{mode: "trunk", trunk: [1]}, {access: 10}]], {priority: [{}, {priority: 4096}]}));
  for (let k = 0; k < 90; k++) { assert.deepEqual(marks(net), ["S2 t0 10 type"], `after ${k} s`); net.run(net.time + 1); }
});

test("the log says when a port is used again, and how to put an access port right", () => {
  const net = run(pair("pvst", [[trunk(), {access: 10}]])), said = [];
  net.logbus = new Proxy({}, {get: (_, k) => k === "emit" ? (node, m) => { if (m.facility === "SPANTREE") said.push(`${node} ${m.mnemonic} ${m.text}`); } : () => {}});
  const next = structuredClone(net.spec); next.nodes[0].vlans.t0 = {access: 10}; assert.ok(applySpec(net, next).ok); net.run(net.time + 60);
  assert.deepEqual(said, ["S2 UNBLOCK_CONSIST_PORT Unblocking t0 in VLAN 10: the mismatch is no longer seen"]);
  assert.ok(net.trace.some(e => e.detail === "Blocking t0 in VLAN 10: this is an access port, but a trunk's spanning tree message arrived. Make both ends of the link the same."));
});

for (const other of ["rstp", undefined]) test(`rapid-pvst beside a switch with ${other ?? "no spanning tree"}: an access cable and a trunk, both right, keep the PCs together`, () => {
  const sw = (i, mode) => ({name: "S" + i, kind: "switch", ...(mode ? {stp: {mode, mac: "02:00:00:00:01:0" + i}} : {}), vlans: {t1: {access: 1}, t2: {mode: "trunk", trunk: [1, 20]}, h: {access: 1}}});
  const net = run({nodes: [sw(1, "rapid-pvst"), sw(2, other), ...[1, 2].map(i => ({name: "H" + i, kind: "host", ifaces: {eth0: `10.0.0.${i}/24`}}))],
    links: [["H1:eth0", "S1:h"], ["H2:eth0", "S2:h"], ["S1:t1", "S2:t1"], ["S1:t2", "S2:t2"]]}, 65);
  for (let k = 0; k < 60; k++) { net.run(net.time + 5); assert.ok(ping(net, "H1", "10.0.0.2", {timeout: 0.9, count: 1}).ok, `after ${net.time} s`); assert.equal(hasLoop(net), false); }
  assert.ok(net.trace.filter(e => /^Blocking/.test(e.detail)).length <= 2, "not blocked again and again");
});

// Two networks from a random search, each put right again after a few wrong settings, where one switch does not run per-VLAN trees.
const T4 = {mode: "trunk", trunk: [1, 10, 20, 99]};
function mixed(stps, cables, hubs) {
  const nodes = stps.map((stp, i) => ({name: "S" + (i + 1), kind: "switch", ...(stp ? {stp: {mac: "02:00:00:00:01:0" + (i + 1), ...stp}} : {}), vlans: {h: {access: 10}}}));
  const links = [["A:eth0", "S1:h"], ["B:eth0", "S2:h"], ...cables];
  for (const end of cables.flat()) { const [n, p] = end.split(":"), sw = nodes.find(x => x.name === n); if (sw) sw.vlans[p] = {...T4}; }
  return {nodes: [...nodes, ...hubs.map(name => ({name, kind: "hub", model: "HUB"})), {name: "A", kind: "host", ifaces: {eth0: "10.0.10.1/24"}}, {name: "B", kind: "host", ifaces: {eth0: "10.0.10.2/24"}}], links};
}
/** Run the network, make each change and wait, put everything right. A change is [switch number, port, settings] or [null, cable to unplug]. */
function repaired(spec, steps) {
  const net = run(spec, 100), good = structuredClone(net.spec), now = structuredClone(good);
  for (const [i, port, settings, wait] of steps) {
    if (i === null) now.links = now.links.filter(l => !l.includes(port)); else now.nodes[i - 1].vlans[port] = settings ?? structuredClone(good.nodes[i - 1].vlans[port]);
    assert.ok(applySpec(net, structuredClone(now)).ok); net.run(net.time + wait);
  }
  assert.ok(applySpec(net, good).ok);
  return net;
}

test("a repaired trunk beside a switch without per-VLAN trees starts afresh: no loop", () => {
  const net = repaired(mixed([{mode: "rstp"}, {mode: "pvst"}, {mode: "pvst"}],
    [["S1:c0", "U0:Ethernet0/1"], ["S2:c0", "U0:Ethernet0/2"], ["S3:c1", "U0:Ethernet0/3"], ["S2:c2", "S3:c2"], ["S3:c3", "S1:c3"], ["S3:c4", "S1:c4"]], ["U0"]),
    [[1, "c0", {mode: "trunk", trunk: [10]}, 3], [2, "c2", {mode: "access", access: 1, voice: 20}, 90], [3, "c4", {mode: "access", access: 10}, 90], [2, "c0", {...T4, native: 1}, 45]]);
  for (let k = 1; k <= 60; k++) { net.run(net.time + 1); assert.equal(hasLoop(net), false, `${k} s after the repair`); }
});

test("a repaired network of per-VLAN switches, hubs and a switch without spanning tree settles, and its PCs reach each other", () => {
  const net = repaired(mixed([{mode: "rapid-pvst", priority: 12288}, {mode: "pvst", priority: 16384}, null],
    [["S1:c0", "U0:Ethernet0/1"], ["S2:c0", "U0:Ethernet0/2"], ["S3:c1", "U0:Ethernet0/3"], ["S2:c2", "U1:Ethernet0/1"], ["S3:c2", "U1:Ethernet0/2"], ["S1:c3", "U1:Ethernet0/3"],
      ["S1:c4", "S2:c4"], ["S2:c5", "U2:Ethernet0/1"], ["S3:c5", "U2:Ethernet0/2"], ["S1:c6", "U2:Ethernet0/3"]], ["U0", "U1", "U2"]),
    [[3, "c5", {mode: "access", access: 10}, 1], [3, "c2", undefined, 25], [null, "S1:c0", undefined, 25], [1, "c3", undefined, 45], [3, "c1", {mode: "trunk", trunk: [1, 20]}, 25]]);
  net.run(net.time + 65);
  for (let k = 0; k < 20; k++) { net.run(net.time + 10); assert.ok(ping(net, "A", "10.0.10.2", {timeout: 0.9, count: 1}).ok, `ping at ${net.time} s`); }
});
