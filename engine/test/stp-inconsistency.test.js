import test from "node:test";
import assert from "node:assert/strict";
import {Network, applySpec} from "../src/index.js";

const trunk = native => ({mode: "trunk", trunk: [1, 10], native});
function pair(mode, other, guard = {}) {
  const nodes = [mode, other].map((m, i) => ({
    name: "S" + (i + 1), kind: "switch",
    stp: {mode: m, priority: i ? 4096 : 32768, ...(!i && guard)},
    vlans: {p1: trunk(1), p2: trunk(i ? 10 : 1)}
  }));
  return Network.fromSpec({nodes, links: [["S1:p1", "S2:p1"], ["S1:p2", "S2:p2"]]});
}

test("the single-tree root relays VLAN 10 from p1 back untagged on p2 until either cable is pulled", () => {
  for (const cable of ["p1", "p2"]) {
    const net = pair("pvst", "stp"), tree = net.node("S1").stp;
    net.run(60);
    for (const v of [1, 10]) {
      assert.equal(tree.describe().vlans[v].ports.p2.inconsistent, "pvid");
      assert.equal(tree.stateOf("p2", v), "blocking");
    }
    net.setLink("S1:" + cable, false);
    if (cable === "p1") {
      net.run(75);
      assert.equal(tree.describe().ports.p2.inconsistent, "pvid");
      net.run(85);
    }
    assert.equal(tree.describe().ports.p2.inconsistent, undefined);
  }
});

for (const mode of ["pvst", "rapid-pvst", "stp", "rstp"]) test(mode + " reports root guard once per transition", () => {
  const net = pair(mode, mode, {rootGuard: {p1: true, p2: true}});
  const events = [];
  net.logbus = {onTrace() {}, linkState() {}, emit(name, e) {
    if (name === "S1" && e.mnemonic.startsWith("ROOTGUARD") && e.text.includes("p1")) events.push(e.mnemonic);
  }};
  net.run(60);
  const tree = net.node("S1").stp;
  assert.equal(tree.describe().ports.p1.inconsistent, "root");
  net.setLink("S1:p1", false);
  assert.equal(tree.describe().ports.p1.inconsistent, undefined);
  const n = tree.perVlan ? 2 : 1;
  assert.deepEqual(events, [...Array(n).fill("ROOTGUARD_BLOCK"), ...Array(n).fill("ROOTGUARD_UNBLOCK")]);
});

test("a hub follows live changes to the far switch, including spanning tree off", () => {
  const net = Network.fromSpec({nodes: [
    {name: "S1", kind: "switch", stp: {mode: "pvst"}, vlans: {p1: trunk(1)}},
    {name: "H", kind: "hub", model: "HUB"},
    {name: "S2", kind: "switch", stp: {mode: "stp"}, vlans: {p1: trunk(1)}}
  ], links: [["S1:p1", "H:Ethernet0/1"], ["S2:p1", "H:Ethernet0/2"]]});
  net.run(40);
  const tree = net.node("S1").stp;
  assert.equal(tree.relayed("p1"), true);
  for (const mode of ["rapid-pvst", "rstp", null]) {
    const spec = structuredClone(net.spec);
    if (mode) spec.nodes[2].stp.mode = mode;
    else delete spec.nodes[2].stp;
    applySpec(net, spec);
    assert.equal(tree.relayed("p1"), mode !== "rapid-pvst");
  }
});

test("changing the native VLAN or restarting the switch retires the mismatch timer", () => {
  for (const reload of [false, true]) {
    const net = pair("pvst", "stp");
    net.run(60);
    assert.equal(net.node("S1").stp.describe().ports.p2.inconsistent, "pvid");
    if (reload) net.reload("S1");
    else {
      const spec = structuredClone(net.spec);
      spec.nodes[0].vlans.p2.native = 10;
      applySpec(net, spec);
    }
    assert.equal(net.node("S1").stp.describe().ports.p2.inconsistent, undefined);
    net.run(82);
    assert.ok(!net.trace.some(e => e.detail.includes("no longer pvid-inconsistent")));
  }
});

for (const mode of ["pvst", "rapid-pvst"]) {
  test(mode + " gives BPDU guard precedence over the access-port mismatch on a PortFast port", () => {
    for (const guarded of [false, true]) {
      const net = Network.fromSpec({nodes: [
        {name: "S", kind: "switch", stp: {mode, edge: {p2: true}, bpduGuardDefault: guarded},
          vlans: {p1: trunk(1), p2: {access: 10}}},
        {name: "B", kind: "switch", vlans: {p1: trunk(1), p2: {access: 10}}}
      ], links: [["S:p1", "B:p1"], ["S:p2", "B:p2"]]});
      net.run(60);
      const sw = net.node("S");
      assert.equal(sw.errdisabled.get("p2")?.cause, guarded ? "bpduguard" : undefined);
      assert.equal(sw.stp.describe().ports.p2.inconsistent, guarded ? undefined : "type");
      assert.equal(sw._fwd("p2", 10), false);
    }
  });

  test(mode + " shows loop guard when the single-tree root falls silent", () => {
    const net = pair(mode, "stp", {loopGuard: {p1: true}});
    net.setLink("S1:p2", false);
    net.run(60);
    const sw = net.node("S1"), receive = sw.receive;
    sw.receive = function (p, f) { if (f.type !== "bpdu") receive.call(this, p, f); };
    net.run(90);
    assert.equal(sw.stp.describe().vlans[1].ports.p1.inconsistent, "loop");
    sw.receive = receive;
    net.run(130);
    assert.equal(sw.stp.describe().vlans[1].ports.p1.inconsistent, undefined);
  });
}
