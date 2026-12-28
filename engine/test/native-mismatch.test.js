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
