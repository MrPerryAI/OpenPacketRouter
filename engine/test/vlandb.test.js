import test from "node:test";
import assert from "node:assert/strict";
import {Network, ping, validateSpec} from "../src/index.js";

// Two switches joined by a trunk; A and C in VLAN 10. `db` is each switch's VLAN database (undefined: implicit).
function build({db1, db2, allowed = [10], native} = {}) {
  const net = new Network();
  net.addSwitch("S1", {vlans: {p1: {access: 10}, t: {trunk: allowed, ...(native ? {native} : {})}}, ...(db1 ? {vlanDb: db1} : {})});
  net.addSwitch("S2", {vlans: {p1: {access: 10}, t: {trunk: allowed, ...(native ? {native} : {})}}, ...(db2 ? {vlanDb: db2} : {})});
  net.addHost("A", {ifaces: {eth0: "10.0.0.1/24"}}); net.addHost("C", {ifaces: {eth0: "10.0.0.3/24"}});
  net.link("A:eth0", "S1:p1"); net.link("C:eth0", "S2:p1"); net.link("S1:t", "S2:t");
  return net;
}
const ok = net => ping(net, "A", "10.0.0.3", {timeout: 2}).ok;

test("VLAN database: without one, ports imply it (specs written before it keep working)", () => assert.equal(ok(build()), true));
test("VLAN database: VLAN exists and is active on both switches -> forwards", () => assert.equal(ok(build({db1: {10: {}}, db2: {10: {name: "sales"}}})), true));
test("VLAN database: VLAN deleted (missing) on one switch -> nothing forwards, the port keeps its configuration", () => {
  assert.equal(ok(build({db1: {10: {}}, db2: {}})), false);
  assert.equal(ok(build({db1: {}, db2: {10: {}}})), false);
});
test("VLAN database: recreating the VLAN restores forwarding", () => {
  const net = build({db1: {10: {}}, db2: {}});
  assert.equal(ok(net), false);
  net.node("S2").setVlanDb({10: {}});
  assert.equal(ok(net), true);
  net.node("S2").setVlanDb({});
  assert.equal(ok(net), false);
  assert.deepEqual(net.node("S2").vlans.p1, {access: 10});   // the port was never touched
});
test("VLAN database: a suspended or shut down VLAN forwards nothing; active again, it does", () => {
  assert.equal(ok(build({db1: {10: {state: "suspend"}}, db2: {10: {}}})), false);
  assert.equal(ok(build({db1: {10: {}}, db2: {10: {shutdown: true}}})), false);
  const net = build({db1: {10: {}}, db2: {10: {state: "suspend"}}});
  assert.equal(ok(net), false); net.node("S2").setVlanDb({10: {}}); assert.equal(ok(net), true);
});
test("VLAN database: a trunk's allowed list does not create a VLAN", () => {
  // S1 has VLAN 10 on its access port and in the database; the middle switch lists 10 on its trunks only
  const net = new Network();
  net.addSwitch("S1", {vlans: {p1: {access: 10}, t: {trunk: [10]}}, vlanDb: {10: {}}});
  net.addSwitch("M", {vlans: {a: {trunk: [10]}, b: {trunk: [10]}}, vlanDb: {}});
  net.addSwitch("S3", {vlans: {p1: {access: 10}, t: {trunk: [10]}}, vlanDb: {10: {}}});
  net.addHost("A", {ifaces: {eth0: "10.0.0.1/24"}}); net.addHost("C", {ifaces: {eth0: "10.0.0.3/24"}});
  net.link("A:eth0", "S1:p1"); net.link("S1:t", "M:a"); net.link("M:b", "S3:t"); net.link("C:eth0", "S3:p1");
  assert.equal(ok(net), false);
  net.node("M").setVlanDb({10: {}}); assert.equal(ok(net), true);
});
test("VLAN database: a native VLAN that is not in the database forwards nothing", () => {
  const net = build({db1: {}, db2: {}, allowed: [10, 99], native: 99});
  assert.equal(net.node("S1").vcfg("t").member.has(99), false);
  const net2 = build({db1: {99: {}}, db2: {99: {}}, allowed: [10, 99], native: 99});
  assert.equal(net2.node("S1").vcfg("t").member.has(99), true);
});
test("VLAN database: VLAN 1 and 1002-1005 always exist; extended range is allowed", () => {
  const sw = new Network().addSwitch("S", {vlans: {p1: {access: 1}}, vlanDb: {2000: {name: "ext"}}});
  for (const v of [1, 1002, 1003, 1004, 1005, 2000]) assert.equal(sw.vlanActive(v), true, String(v));
  for (const v of [2, 10, 1006]) assert.equal(sw.vlanActive(v), false, String(v));
  assert.deepEqual(sw.vlanDb.list().map(e => e.id), [1, 1002, 1003, 1004, 1005, 2000]);
  assert.equal(sw.vlanDb.status(1), "active"); assert.equal(sw.vlanDb.name(1), "default");
});
test("VLAN database: SVI line state follows the VLAN", () => {
  const mk = db => { const net = new Network(); net.addSwitch("S", {vlans: {p1: {access: 10}}, ifaces: {vlan10: "10.0.0.254/24"}, vlanDb: db});
    net.addHost("A", {ifaces: {eth0: "10.0.0.1/24"}}); net.link("A:eth0", "S:p1"); net.settle(); return net; };
  assert.equal(mk({10: {}}).node("S").l3.linkUp(mk({10: {}}).node("S").svi(10)), true);
  const down = mk({}); assert.equal(down.node("S").l3.linkUp(down.node("S").svi(10)), false);
  assert.equal(ping(mk({10: {}}), "A", "10.0.0.254").ok, true);
  assert.equal(ping(mk({}), "A", "10.0.0.254", {timeout: 2}).ok, false);
});
test("VLAN database: the drop is explained in the trace", () => {
  const net = build({db1: {10: {}}, db2: {}}); ping(net, "A", "10.0.0.3", {timeout: 1});
  assert.ok(net.trace.some(e => e.node === "S2" && e.event === "vlan-drop" && /VLAN 10 is not in the VLAN database/.test(e.detail)));
});
test("spec: vlanDb is validated", () => {
  const base = vlanDb => ({version: 1, nodes: [{name: "S", kind: "switch", vlans: {p1: {access: 10}}, vlanDb}, {name: "H", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}], links: [["H:eth0", "S:p1"]]});
  const errs = db => validateSpec(base(db)).errors.map(e => e.message ?? e).join("\n");
  assert.equal(errs({10: {name: "sales"}, 20: {state: "suspend"}, 30: {shutdown: true}}), "");
  assert.match(errs({0: {}}), /not a VLAN number/); assert.match(errs({5000: {}}), /not a VLAN number/);
  assert.match(errs({10: {state: "bogus"}}), /active/); assert.match(errs({1: {state: "suspend"}}), /always exists/);
  assert.match(errs({10: {name: "x"}, 20: {name: "x"}}), /same name/); assert.match(errs({10: {name: "a".repeat(33)}}), /1 to 32/);
});
