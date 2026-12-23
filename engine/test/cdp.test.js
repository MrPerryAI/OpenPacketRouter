import test from "node:test";
import assert from "node:assert/strict";
import {Network, loadSpec, ping, validateSpec} from "../src/index.js";
import {CDP_MAC, cdpConfig} from "../src/cdp.js";

const cdp = (extra = {}) => ({timer: 60, holdtime: 180, disabled: new Set(), ...extra});
function topo(opts = {}) {
  const net = new Network();
  net.addRouter("R1", {ifaces: {e0: "10.0.0.1/24"}, cdp: cdp({hostname: "R1", ...opts.r1})});
  net.addSwitch("SW", {vlans: {p1: {access: 10}, p2: {access: 10}}, cdp: cdp({hostname: "SW"}), ...(opts.sw || {})});
  net.addRouter("R2", {ifaces: {e0: "10.0.0.2/24"}, cdp: cdp({hostname: "R2"})});
  net.addHost("H", {ifaces: {eth0: "10.0.0.9/24"}});
  net.link("R1:e0", "SW:p1"); net.link("R2:e0", "SW:p2");
  return net;
}
test("CDP: routers and switches learn each other (a switch consumes CDP, so neighbours are the directly cabled ones)", () => {
  const net = topo(); net.run(5);
  assert.deepEqual(net.node("R1").cdp.neighbors().map(n => [n.iface, n.deviceId, n.portId]), [["e0", "SW", "p1"]]);
  assert.deepEqual(net.node("SW").cdp.neighbors().map(n => [n.iface, n.deviceId, n.portId]), [["p1", "R1", "e0"], ["p2", "R2", "e0"]]);
  const n = net.node("SW").cdp.neighbors()[0]; assert.deepEqual([n.caps, n.address, n.holdtime], [["router"], "10.0.0.1", 180]);
});
test("CDP: frames are their own type to the CDP multicast, 60 s apart, with a 180 s holdtime", () => {
  const net = topo(); const seen = [];
  const sw = net.node("SW"), o = sw.receive.bind(sw); sw.receive = (i, f) => { if (f.type === "cdp" && i === "p1") seen.push([net.time, f]); o(i, f); };
  net.run(130);
  assert.equal(seen.length, 3); assert.equal(seen[0][1].dst, CDP_MAC); assert.equal(seen[0][1].vlan, undefined);
  assert.ok(Math.abs(seen[1][0] - seen[0][0] - 60) < 0.01); assert.equal(seen[0][1].cdp.holdtime, 180);
});
test("CDP: an entry ages out after the holdtime when the neighbour stops sending; carrier loss removes it at once", () => {
  const net = topo(); net.run(5);
  net.node("R1").cdp.timer = 1e9;   // R1 stops advertising (its own timer is armed, but the next period is endless)
  net.node("R1").cdp._arm("e0", 1e9);
  net.run(5 + 175); assert.equal(net.node("SW").cdp.neighbors().filter(n => n.deviceId === "R1").length, 1);
  net.run(5 + 185); assert.equal(net.node("SW").cdp.neighbors().filter(n => n.deviceId === "R1").length, 0);
  net.setLink("R2:e0", false); net.run(net.time + 1); assert.equal(net.node("SW").cdp.neighbors().length, 0);
});
test("CDP: no cdp run on one side: it neither sends nor listens", () => {
  const net = new Network();
  net.addRouter("R1", {ifaces: {e0: "10.0.0.1/24"}, cdp: cdp()}); net.addRouter("R2", {ifaces: {e0: "10.0.0.2/24"}}); net.link("R1:e0", "R2:e0"); net.run(130);
  assert.deepEqual(net.node("R1").cdp.neighbors(), []); assert.equal(net.node("R1").cdp.counters.in, 0); assert.ok(net.node("R1").cdp.counters.out >= 2);
});
test("CDP: no cdp enable on an interface silences it in both directions", () => {
  const net = topo({r1: {disabled: new Set(["e0"])}}); net.run(5);
  assert.deepEqual(net.node("R1").cdp.neighbors(), []); assert.equal(net.node("SW").cdp.neighbors().some(n => n.deviceId === "R1"), false);
});
test("CDP: hosts do not send; a router next to a host hears nothing", () => {
  const net = new Network(); net.addRouter("R1", {ifaces: {e0: "10.0.0.1/24"}, cdp: cdp()}); net.addHost("H", {ifaces: {eth0: "10.0.0.9/24"}}); net.link("R1:e0", "H:eth0"); net.run(70);
  assert.deepEqual(net.node("R1").cdp.neighbors(), []); assert.ok(!net.node("H").cdp);
});
test("CDP: clear table empties it; the next advertisement refills it", () => {
  const net = topo(); net.run(5); net.node("SW").cdp.clearTable(); assert.equal(net.node("SW").cdp.neighbors().length, 0);
  net.run(70); assert.equal(net.node("SW").cdp.neighbors().length, 2);
});
test("CDP: a custom timer and holdtime are what the frame says", () => {
  const net = topo({r1: {timer: 10, holdtime: 30}}); net.run(5);
  assert.equal(net.node("SW").cdp.neighbors()[0].holdtime, 30); net.run(5 + 25); assert.ok(net.node("SW").cdp.neighbors()[0].remaining > 0);
});
test("CDP: a switch with SVIs says router and switch; a VLAN-aware switch reports its native VLAN", () => {
  const net = new Network(); net.addSwitch("S3", {vlans: {p1: {access: 10}}, ifaces: {vlan10: "10.0.10.1/24"}, cdp: cdp({hostname: "S3"})}); net.addRouter("R", {ifaces: {e0: "10.0.10.2/24"}, cdp: cdp()});
  net.link("R:e0", "S3:p1"); net.run(5);
  const n = net.node("R").cdp.neighbors()[0]; assert.deepEqual(n.caps, ["router", "switch"]); assert.equal(n.nativeVlan, 10); assert.equal(n.address, "10.0.10.1");
});
test("CDP: it adds no frames to a network that does not ask for it", () => {
  const net = new Network(); net.addRouter("R", {ifaces: {e0: "10.0.0.1/24"}}); net.addHost("H", {ifaces: {eth0: "10.0.0.9/24"}}); net.link("R:e0", "H:eth0");
  assert.equal(ping(net, "H", "10.0.0.1").ok, true); net.run(200);
  assert.equal([...net.counters.keys()].length, 2); assert.equal(net.trace.some(e => /cdp|dtp/i.test(e.event)), false);
});
test("CDP: spec key: a model device runs it unless cdp is false; a plain device only when asked", () => {
  assert.equal(cdpConfig({kind: "router"}), null); assert.ok(cdpConfig({kind: "router", cdp: true})); assert.ok(cdpConfig({kind: "router"}, true));
  assert.equal(cdpConfig({kind: "switch", cdp: false}, true), null); assert.equal(cdpConfig({kind: "host", cdp: true}), null);
  assert.deepEqual([...cdpConfig({kind: "switch", cdp: {timer: 20, disabled: ["p1"]}}).disabled], ["p1"]);
  const base = cdp => ({version: 1, nodes: [{name: "R", kind: "router", ifaces: {e0: "10.0.0.1/24"}, cdp}, {name: "H", kind: "host", ifaces: {eth0: "10.0.0.9/24"}}], links: [["R:e0", "H:eth0"]]});
  const errs = c => validateSpec(base(c)).errors.map(e => e.message ?? e).join("\n");
  assert.equal(errs(true), ""); assert.equal(errs({timer: 30, holdtime: 90, disabled: ["e0"]}), "");
  assert.match(errs({timer: 1}), /5 to 254/); assert.match(errs({holdtime: 300}), /10 to 255/); assert.match(errs({x: 1}), /unknown cdp key/); assert.match(errs("yes"), /true, false, or an object/);
  const hostSpec = base(true); hostSpec.nodes[1].cdp = true; assert.match(validateSpec(hostSpec).warnings.map(e => e.message ?? e).join("\n"), /unknown key "cdp"/);
});
test("CDP: from a spec, a model switch runs it by default and cdp false stops it", () => {
  const spec = cdp => ({version: 1, nodes: [{name: "S", kind: "switch", model: "S8", ...(cdp === undefined ? {} : {cdp}), vlans: {"FastEthernet0/1": {access: 1}}, stp: {}}, {name: "R", kind: "router", model: "R2", ifaces: {"GigabitEthernet0/0": "10.0.0.1/24"}, shutdown: []}], links: [["S:FastEthernet0/1", "R:GigabitEthernet0/0"]]});
  const a = Network.fromSpec(spec()); a.run(5); assert.equal(a.node("S").cdp.neighbors()[0].deviceId, "R"); assert.match(a.node("R").cdp.platform, /R2 branch router/);
  const b = Network.fromSpec(spec(false)); b.run(5); assert.equal(b.node("S").cdp, null); assert.equal(b.node("R").cdp.neighbors().length, 0);
});
const mid = swOpts => {
  const net = new Network();
  net.addRouter("R1", {ifaces: {e0: "10.0.0.1/24"}, cdp: cdp({hostname: "R1"})}); net.addRouter("R2", {ifaces: {e0: "10.0.0.2/24"}, cdp: cdp({hostname: "R2"})});
  net.addSwitch("SW", swOpts); net.link("R1:e0", "SW:p1"); net.link("R2:e0", "SW:p2"); return net;
};
test("CDP: a switch that does not run CDP forwards the frames like any multicast, so the routers on either side see each other", () => {
  const off = mid({vlans: {p1: {access: 10}, p2: {access: 10}}}); off.run(5);
  assert.deepEqual(off.node("R1").cdp.neighbors().map(n => n.deviceId), ["R2"]); assert.deepEqual(off.node("R2").cdp.neighbors().map(n => n.deviceId), ["R1"]);
  const plain = mid({}); plain.run(5); assert.deepEqual(plain.node("R1").cdp.neighbors().map(n => n.deviceId), ["R2"]);
});
test("CDP: a switch that runs CDP consumes them, so the routers do not see each other", () => {
  const on = mid({vlans: {p1: {access: 10}, p2: {access: 10}}, cdp: cdp({hostname: "SW"})}); on.run(5);
  assert.deepEqual(on.node("R1").cdp.neighbors().map(n => n.deviceId), ["SW"]); assert.deepEqual(on.node("R2").cdp.neighbors().map(n => n.deviceId), ["SW"]);
});
test("CDP: a model switch with cdp false (no cdp run) forwards; the default model switch consumes", () => {
  const spec = cdp => ({version: 1, nodes: [{name: "S", kind: "switch", model: "S8", ...(cdp === undefined ? {} : {cdp}), vlans: {"FastEthernet0/1": {access: 10}, "FastEthernet0/2": {access: 10}}},
    {name: "R1", kind: "router", model: "R2", ifaces: {"GigabitEthernet0/0": "10.0.0.1/24"}, cdp: true}, {name: "R2", kind: "router", model: "R2", ifaces: {"GigabitEthernet0/0": "10.0.0.2/24"}, cdp: true}],
    links: [["R1:GigabitEthernet0/0", "S:FastEthernet0/1"], ["R2:GigabitEthernet0/0", "S:FastEthernet0/2"]]});
  const a = Network.fromSpec(spec(false)); a.run(5); assert.deepEqual(a.node("R1").cdp.neighbors().map(n => n.deviceId), ["R2"]);
  const b = Network.fromSpec(spec()); b.run(5); assert.deepEqual(b.node("R1").cdp.neighbors().map(n => n.deviceId), ["S"]);
});
test("CDP: a switch advertises its voice VLAN on an access port that has one", () => {
  const net = new Network(); net.addSwitch("SW", {vlans: {p1: {access: 10, voice: 20}, p2: {access: 10}}, cdp: cdp({hostname: "SW"})});
  net.addRouter("R1", {ifaces: {e0: "10.0.0.1/24"}, cdp: cdp({hostname: "R1"})}); net.addRouter("R2", {ifaces: {e0: "10.0.0.2/24"}, cdp: cdp({hostname: "R2"})});
  net.link("R1:e0", "SW:p1"); net.link("R2:e0", "SW:p2"); net.run(5);
  assert.equal(net.node("R1").cdp.neighbors()[0].voiceVlan, 20); assert.equal(net.node("R2").cdp.neighbors()[0].voiceVlan, null);
});

test("the address advertised is the one of the port the frame leaves from", () => {
  const net = loadSpec({version: 1, nodes: [
    {name: "HQ", kind: "router", ifaces: {eth0: "10.71.1.1/24", eth1: "10.71.0.1/30"}, cdp: {}},
    {name: "BRANCH", kind: "router", ifaces: {eth0: "10.71.0.2/30"}, cdp: {}},
    {name: "PC", kind: "host", ifaces: {eth0: "10.71.1.9/24"}},
  ], links: [["HQ:eth1", "BRANCH:eth0"], ["HQ:eth0", "PC:eth0"]]});
  net.run(70);
  assert.equal(net.node("BRANCH").cdp.neighbors()[0].address, "10.71.0.1");
});

test("an unaddressed router port advertises no address", () => {
  assert.equal(topo().node("R1").cdp.address("e1"), null);
});

test("a switch reserves its management address for switching ports", () => {
  const net = new Network();
  net.addSwitch("S", {ifaces: {vlan10: "10.0.0.1/24", p1: null}, cdp: cdp({hostname: "S"})});
  const agent = net.node("S").cdp;
  assert.equal(agent.address("p2"), "10.0.0.1");
  assert.equal(agent.address("p1"), null);
});
