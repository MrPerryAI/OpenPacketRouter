import test from "node:test";
import assert from "node:assert/strict";
import {Network, ping, validateSpec} from "../src/index.js";
import {negotiate, DTP_MAC, DTP_INTERVAL} from "../src/dtp.js";

const port = (mode, extra = {}) => ({mode, access: 10, trunk: [10, 20], native: 1, ...extra});
function pair(m1, m2, x1 = {}, x2 = {}) {
  const net = new Network();
  net.addSwitch("S1", {vlans: {t: port(m1, x1), p: {access: 10}}}); net.addSwitch("S2", {vlans: {t: port(m2, x2), p: {access: 10}}});
  net.addHost("A", {ifaces: {eth0: "10.0.0.1/24"}}); net.addHost("C", {ifaces: {eth0: "10.0.0.3/24"}});
  net.link("A:eth0", "S1:p"); net.link("C:eth0", "S2:p"); net.link("S1:t", "S2:t");
  net.run(10);
  return net;
}
const oper = (net, sw) => net.node(sw).dtp.oper("t");

// administrative mode of one side, of the other -> operational mode of each (the real matrix)
const MATRIX = [
  ["trunk", "trunk", "trunk", "trunk"], ["trunk", "dynamic-desirable", "trunk", "trunk"], ["trunk", "dynamic-auto", "trunk", "trunk"],
  ["dynamic-desirable", "dynamic-desirable", "trunk", "trunk"], ["dynamic-desirable", "dynamic-auto", "trunk", "trunk"],
  ["dynamic-auto", "dynamic-auto", "access", "access"],
  ["trunk", "access", "trunk", "access"],               // mismatch: the trunk side is a trunk port, the access side an access port
  ["access", "dynamic-auto", "access", "access"], ["access", "dynamic-desirable", "access", "access"], ["access", "access", "access", "access"],
];
for (const [a, b, ea, eb] of MATRIX) test(`DTP: ${a} / ${b} -> ${ea} / ${eb}`, () => {
  const net = pair(a, b);
  assert.equal(oper(net, "S1"), ea, "S1"); assert.equal(oper(net, "S2"), eb, "S2");
  const reverse = pair(b, a); assert.equal(oper(reverse, "S1"), eb, "reverse S1"); assert.equal(oper(reverse, "S2"), ea, "reverse S2");
});
test("DTP: negotiate() is the same table", () => {
  assert.equal(negotiate("dynamic-auto", "desirable"), "trunk"); assert.equal(negotiate("dynamic-auto", "auto"), "access");
  assert.equal(negotiate("dynamic-desirable", "auto"), "trunk"); assert.equal(negotiate("dynamic-desirable", null), "access");
});
test("DTP: traffic follows the negotiated mode (VLAN 10 over an auto/desirable trunk, nothing over auto/auto)", () => {
  assert.equal(ping(pair("dynamic-desirable", "dynamic-auto"), "A", "10.0.0.3").ok, true);
  // auto/auto: both ends are access ports in VLAN 10 (their access VLAN), so VLAN 10 still crosses -- untagged
  const net = pair("dynamic-auto", "dynamic-auto"); const seen = [];
  const sw = net.node("S2"), o = sw.receive.bind(sw); sw.receive = (i, f) => { if (i === "t" && f.type !== "dtp") seen.push(f.vlan); o(i, f); };
  assert.equal(ping(net, "A", "10.0.0.3").ok, true); assert.ok(seen.length && seen.every(v => v === undefined));
});
test("DTP: a negotiated trunk carries its allowed VLANs tagged", () => {
  const net = pair("dynamic-desirable", "dynamic-auto"); const seen = [];
  const sw = net.node("S2"), o = sw.receive.bind(sw); sw.receive = (i, f) => { if (i === "t" && f.type !== "dtp") seen.push(f.vlan); o(i, f); };
  assert.equal(ping(net, "A", "10.0.0.3").ok, true); assert.ok(seen.length && seen.every(v => v === 10));
});
test("DTP: nonegotiate stops the frames; the other side stays access unless it is a trunk itself", () => {
  const trunkNn = pair("trunk", "dynamic-auto", {nonegotiate: true});
  assert.equal(oper(trunkNn, "S1"), "trunk"); assert.equal(oper(trunkNn, "S2"), "access");   // a dynamic port hears nothing, so it stays access
  assert.equal(trunkNn.node("S1").dtp.describe().find(d => d.port === "t").sent, 0);
  assert.equal(oper(pair("trunk", "trunk", {nonegotiate: true}, {nonegotiate: true}), "S2"), "trunk");
  assert.equal(oper(pair("trunk", "dynamic-desirable", {nonegotiate: true}), "S2"), "access");
  const acc = pair("access", "access", {nonegotiate: true}); assert.equal(acc.node("S1").dtp.describe().find(d => d.port === "t").sent, 0);
  assert.equal(acc.node("S2").dtp.describe().find(d => d.port === "t").sent > 0, true);
});
test("DTP: frames are their own type, to the DTP multicast, untagged, and show in the trace", () => {
  const net = new Network(); const frames = [];
  net.addSwitch("S1", {vlans: {t: port("dynamic-desirable")}}); net.addSwitch("S2", {vlans: {t: port("dynamic-auto")}});
  net.link("S1:t", "S2:t"); const sw = net.node("S2"), o = sw.receive.bind(sw); sw.receive = (i, f) => { frames.push(f); o(i, f); };
  net.run(2);
  const f = frames.find(x => x.type === "dtp"); assert.ok(f);
  assert.equal(f.dst, DTP_MAC); assert.equal(f.vlan, undefined); assert.deepEqual([f.dtp.status, f.dtp.type], ["desirable", "dot1q"]);
  assert.ok(net.trace.some(e => e.node === "S2" && e.event === "dtp" && /operational mode is now trunk/.test(e.detail)));
});
test("DTP: four quick frames after link-up, then one every 30 seconds", () => {
  const net = pair("dynamic-desirable", "dynamic-auto"); const n0 = net.node("S1").dtp.describe().find(d => d.port === "t").sent;
  assert.equal(n0, 4 + Math.floor((10 - 4) / DTP_INTERVAL));
  net.run(10 + 2 * DTP_INTERVAL); assert.ok(net.node("S1").dtp.describe().find(d => d.port === "t").sent >= n0 + 1);
});
test("DTP: a switch consumes DTP; it is not forwarded to the next switch", () => {
  const net = new Network(); let reached = 0;
  net.addSwitch("S1", {vlans: {t: port("dynamic-desirable")}}); net.addSwitch("M", {vlans: {a: {trunk: [10]}, b: {trunk: [10]}}}); net.addSwitch("S3", {vlans: {t: port("dynamic-desirable")}});
  net.link("S1:t", "M:a"); net.link("M:b", "S3:t");
  const sw = net.node("S3"), o = sw.receive.bind(sw); sw.receive = (i, f) => { if (f.type === "dtp" && f.src === net.node("S1").ifaces.t.mac) reached++; o(i, f); };
  net.run(10); assert.equal(reached, 0);
});
test("DTP: a host or router neighbour sends nothing, a dynamic port stays access", () => {
  const net = new Network(); net.addSwitch("S", {vlans: {p: port("dynamic-desirable")}}); net.addHost("H", {ifaces: {eth0: "10.0.0.1/24"}}); net.link("H:eth0", "S:p"); net.run(40);
  assert.equal(net.node("S").dtp.oper("p"), "access"); assert.equal(net.node("S").dtp.describe()[0].received, 0);
});
test("DTP: a static (no mode) trunk answers a dynamic neighbour, and never starts a conversation", () => {
  const net = new Network(); net.addSwitch("S1", {vlans: {t: {trunk: [10]}}}); net.addSwitch("S2", {vlans: {t: port("dynamic-auto")}}); net.link("S1:t", "S2:t"); net.run(10);
  assert.equal(net.node("S2").dtp.oper("t"), "trunk"); assert.ok(net.node("S1").dtp.describe()[0].sent > 0);
  const quiet = new Network(); quiet.addSwitch("S1", {vlans: {t: {trunk: [10]}}}); quiet.addSwitch("S2", {vlans: {t: {trunk: [10]}}}); quiet.link("S1:t", "S2:t"); quiet.run(100);
  assert.equal(quiet.counters.get("S1:t>S2:t"), undefined);
});
test("DTP: the neighbour's state is forgotten when the cable goes down, and the port falls back", () => {
  const net = pair("dynamic-desirable", "dynamic-auto"); assert.equal(oper(net, "S2"), "trunk");
  net.setLink("S1:t", false); net.run(net.time + 1);
  assert.equal(oper(net, "S2"), "access"); assert.equal(net.node("S2").dtp.describe()[0].neighbour, null);
  net.setLink("S1:t", true); net.run(net.time + 6); assert.equal(oper(net, "S2"), "trunk");
});
test("DTP: a switch model's ports default to dynamic auto (models.js), a plain switch's to static access", () => {
  const sw = new Network().addSwitch("S", {defaultMode: "dynamic-auto"});
  assert.equal(sw.dtp.cfg("anything").admin, "dynamic-auto");
  assert.equal(new Network().addSwitch("T", {vlans: {}}).dtp.cfg("p").admin, "access");
});
test("voice VLAN: tagged voice frames are accepted on the access port, data stays untagged", () => {
  const net = new Network(); const seen = [];
  net.addSwitch("S", {vlans: {p1: {access: 10, voice: 20}, p2: {access: 10}, t: {trunk: [10, 20]}}});
  const sw = net.node("S"); assert.deepEqual([...sw.vcfg("p1").member].sort(), [10, 20]); assert.deepEqual([...sw.vcfg("p1").untagged], [10]);
  net.addHost("P", {ifaces: {"eth0.20": "10.0.20.5/24"}}); net.addHost("Q", {ifaces: {"eth0.20": "10.0.20.6/24"}});
  net.addSwitch("R", {vlans: {t: {trunk: [10, 20]}, p: {access: 20}}}); net.addHost("V", {ifaces: {eth0: "10.0.20.9/24"}});
  net.link("P:eth0", "S:p1"); net.link("S:t", "R:t"); net.link("V:eth0", "R:p");
  assert.equal(ping(net, "P", "10.0.20.9").ok, true);   // tagged voice frames from the phone side reach the voice VLAN beyond the trunk
  assert.equal(ping(net, "V", "10.0.20.5").ok, true);   // and the way back: the access port sends voice frames tagged
});
test("spec: port mode keys are validated", () => {
  const base = vlans => ({version: 1, nodes: [{name: "S", kind: "switch", vlans}, {name: "H", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}], links: [["H:eth0", "S:p1"]]});
  const errs = v => validateSpec(base(v)).errors.map(e => e.message ?? e).join("\n");
  assert.equal(errs({p1: {mode: "dynamic-auto", access: 10, trunk: [10, 20]}}), ""); assert.equal(errs({p1: {mode: "trunk", nonegotiate: true}}), "");
  assert.match(errs({p1: {mode: "dynamic-auto", nonegotiate: true}}), /nonegotiate/); assert.match(errs({p1: {mode: "bogus"}}), /mode is one of/);
  assert.match(errs({p1: {mode: "trunk", voice: 20}}), /voice VLAN belongs to an access port/); assert.match(errs({p1: {access: 10, voice: 10}}), /must differ/);
  assert.match(errs({p1: {}}), /needs "access" or "trunk"/);
});
test("DTP: a plain bridge (no VLAN awareness, so no DTP) forwards the frames like any multicast: two dynamic switches behind it still negotiate a trunk", () => {
  const net = new Network();
  net.addSwitch("S1", {vlans: {t: port("dynamic-desirable")}}); net.addSwitch("B", {}); net.addSwitch("S3", {vlans: {t: port("dynamic-desirable")}});
  net.link("S1:t", "B:a"); net.link("B:b", "S3:t"); net.run(10);
  assert.equal(net.node("S1").dtp.oper("t"), "trunk"); assert.equal(net.node("S3").dtp.oper("t"), "trunk");
});
