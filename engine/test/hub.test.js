// Hubs, repeaters, half duplex and collisions (a teaching model: a Linux bridge cannot collide).
import test from "node:test";
import assert from "node:assert/strict";
import {Network} from "../src/network.js";
import {validateSpec} from "../src/spec.js";
import {ping} from "../src/apps.js";
import {startPdu} from "../src/pdu.js";
import {stormAnalysis} from "../src/storm.js";

const pc = (name, k, extra = {}) => ({name, kind: "host", model: "PC", ifaces: {FastEthernet0: `10.0.0.${k}/24`}, ...extra});
const cable = (name, hubPort, hub = "H", type = "Ethernet") => [`${name}:FastEthernet0`, `${hub}:${type}0/${hubPort}`];
const hubLan = (extra = {}) => ({nodes: [{name: "H", kind: "hub", model: "HUB"}, pc("A", 1), pc("B", 2), pc("C", 3)],
  links: [cable("A", 1), cable("B", 2), cable("C", 3)], ...extra});
const errorsOf = (net, ref) => { const [n, p] = ref.split(":"); return {collisions: 0, lateCollisions: 0, excessiveCollisions: 0, crc: 0, runts: 0, ...net.node(n).ifaces[p].errors}; };
const frames = (net, from, to) => net.counters.get(`${from}>${to}`) || 0;
/** Both senders start a ping at the same instant. */
function together(net, pairs, seconds = 3) {
  const results = pairs.map(() => null);
  pairs.forEach(([src, dst], k) => startPdu(net, {do: "ping", src, dst}, r => { results[k] = r; }));
  net.run(net.time + seconds);
  return results;
}

test("hub and repeater models load; a hub takes no configuration", () => {
  for (const model of ["HUB", "HUB-100", "REPEATER"]) {
    const v = validateSpec({nodes: [{name: "H", kind: "hub", model}], links: []});
    assert.deepEqual(v.errors, []);
  }
  assert.equal(Object.keys(Network.fromSpec(hubLan()).node("H").ifaces).length, 8);
  assert.equal(Object.keys(Network.fromSpec({nodes: [{name: "R", kind: "hub", model: "REPEATER"}], links: []}).node("R").ifaces).length, 2);
  assert.equal(validateSpec({nodes: [{name: "H", kind: "hub"}], links: []}).ok, false);
  assert.equal(validateSpec({nodes: [{name: "H", kind: "hub", model: "HUB", management: {}}], links: []}).ok, false);
  assert.equal(validateSpec({...hubLan(), nodes: [...hubLan().nodes]}).ok, true);
  assert.throws(() => ping(Network.fromSpec(hubLan()), "H", "10.0.0.1"), /hub/);
});

test("a hub repeats every frame out of every other port and keeps no table; a switch does not", () => {
  const net = Network.fromSpec(hubLan());
  assert.equal(ping(net, "A", "10.0.0.2").ok, true);
  assert.equal(frames(net, "H:Ethernet0/3", "C:FastEthernet0"), 4, "C sees ARP request, reply, echo and echo reply");
  assert.equal(net.node("H").table, undefined);
  assert.ok(net.trace.some(e => e.node === "H" && /every other port/.test(e.detail)));
  const sw = Network.fromSpec({nodes: [{name: "S", kind: "switch", model: "S8", cdp: false}, pc("A", 1), pc("B", 2), pc("C", 3)],
    links: [1, 2, 3].map(k => [`${"ABC"[k - 1]}:FastEthernet0`, `S:FastEthernet0/${k}`])});
  assert.equal(ping(sw, "A", "10.0.0.2").ok, true);
  assert.equal(frames(sw, "S:FastEthernet0/3", "C:FastEthernet0") < 3, true);
});

test("ports on a hub run at half duplex at the hub's speed, and auto settles on it", () => {
  for (const [model, type, speed] of [["HUB", "Ethernet", 10], ["HUB-100", "FastEthernet", 100]]) {
    const net = Network.fromSpec({nodes: [{name: "H", kind: "hub", model}, pc("A", 1)], links: [cable("A", 1, "H", type)]});
    const status = net.linkStatus()[0];
    assert.equal(status.half, true);
    assert.equal(net.node("A").ifaces.FastEthernet0.link.ethernetSpeed, speed);
    assert.equal(net.node("A").ifaces.FastEthernet0.link.duplexMismatch, false);
  }
  const forced = Network.fromSpec(hubLan({nodes: [{name: "H", kind: "hub", model: "HUB"}, pc("A", 1, {ethernet: {FastEthernet0: {duplex: "full"}}}), pc("B", 2), pc("C", 3)]}));
  assert.equal(forced.node("A").ifaces.FastEthernet0.link.duplexMismatch, true);
});

test("two devices that send at once collide, back off and both get through, the same way every run", () => {
  const run = () => {
    const net = Network.fromSpec(hubLan());
    const results = together(net, [["A", "10.0.0.3"], ["B", "10.0.0.3"]]);
    return {net, results};
  };
  const {net, results} = run();
  assert.deepEqual(results.map(r => r.ok), [true, true]);
  assert.ok(errorsOf(net, "A:FastEthernet0").collisions >= 1);
  assert.ok(errorsOf(net, "B:FastEthernet0").collisions >= 1);
  assert.equal(errorsOf(net, "A:FastEthernet0").lateCollisions, 0);
  assert.equal(errorsOf(net, "C:FastEthernet0").collisions, 0);
  assert.ok(net.trace.some(e => e.event === "collision" && /waits/.test(e.detail)));
  const again = run();
  assert.deepEqual(again.results, results);
  assert.deepEqual(errorsOf(again.net, "A:FastEthernet0"), errorsOf(net, "A:FastEthernet0"));
  assert.equal(again.net.time, net.time);
});

test("many senders at once all get through", () => {
  const nodes = [{name: "H", kind: "hub", model: "HUB"}, ...Array.from({length: 8}, (_, k) => pc(`P${k + 1}`, k + 1))];
  const net = Network.fromSpec({nodes, links: nodes.slice(1).map((n, k) => cable(n.name, k + 1))});
  const results = together(net, [2, 3, 4, 5, 6, 7, 8].map(k => [`P${k}`, "10.0.0.1"]));
  assert.deepEqual(results.map(r => r?.ok), Array(7).fill(true));
});

test("sending one after another never collides", () => {
  const net = Network.fromSpec(hubLan());
  for (const [a, b] of [["A", "10.0.0.2"], ["B", "10.0.0.3"], ["C", "10.0.0.1"]]) assert.equal(ping(net, a, b).ok, true);
  for (const n of "ABC") assert.equal(errorsOf(net, `${n}:FastEthernet0`).collisions, 0);
});

const mismatch = () => ({nodes: [pc("A", 1, {ethernet: {FastEthernet0: {speed: 10, duplex: "half"}}}), pc("B", 2, {ethernet: {FastEthernet0: {speed: 10, duplex: "full"}}})],
  links: [["A:FastEthernet0", "B:FastEthernet0", 0.001]]});

test("duplex mismatch: a single ping works", () => {
  const net = Network.fromSpec(mismatch());
  assert.equal(ping(net, "A", "10.0.0.2").ok, true);
  assert.deepEqual(errorsOf(net, "A:FastEthernet0"), errorsOf(Network.fromSpec(mismatch()), "A:FastEthernet0"));
});

test("duplex mismatch under load: late collisions on the half side, CRC errors or runts on the full side, frames lost with a reason", () => {
  const net = Network.fromSpec(mismatch());
  assert.equal(ping(net, "A", "10.0.0.2").ok, true);
  const send = (name, size) => net.node(name).sendIp({dst: name === "A" ? "10.0.0.2" : "10.0.0.1", ttl: 64, proto: "icmp", icmp: {type: 8, code: 0, id: 9, seq: 1, size}});
  // the half side is well past its first 64 bytes when the full side starts
  send("A", 1400); net._after(0.0005, () => send("B", 1400)); net.run(net.time + 1);
  assert.equal(errorsOf(net, "A:FastEthernet0").lateCollisions, 1);
  assert.equal(errorsOf(net, "B:FastEthernet0").crc, 1);
  assert.equal(errorsOf(net, "B:FastEthernet0").collisions, 0);
  assert.ok(net.trace.some(e => e.event === "late-collision" && /not sent again/.test(e.detail)));
  // both at the same instant: an ordinary collision for the half side, a runt for the full side
  send("A", 1400); send("B", 1400); net.run(net.time + 1);
  assert.equal(errorsOf(net, "A:FastEthernet0").collisions, 1);
  assert.equal(errorsOf(net, "B:FastEthernet0").runts, 1);
});

test("full duplex links never collide and hubless networks have no error counters", () => {
  const net = Network.fromSpec({nodes: [pc("A", 1), pc("B", 2)], links: [["A:FastEthernet0", "B:FastEthernet0"]]});
  assert.deepEqual(together(net, [["A", "10.0.0.2"], ["B", "10.0.0.1"]]).map(r => r.ok), [true, true]);
  assert.equal(net.node("A").ifaces.FastEthernet0.errors, undefined);
  assert.equal(net.linkStatus()[0].half, undefined);
});

test("two hubs in a loop: the storm is reported and the run stays bounded", () => {
  const spec = {nodes: [{name: "H", kind: "hub", model: "HUB"}, {name: "J", kind: "hub", model: "HUB"}, pc("A", 1), pc("B", 2)],
    links: [cable("A", 1), ["B:FastEthernet0", "J:Ethernet0/1"], ["H:Ethernet0/7", "J:Ethernet0/7"], ["H:Ethernet0/8", "J:Ethernet0/8"], ["H:Ethernet0/6", "J:Ethernet0/6"]]};
  const net = Network.fromSpec(spec);
  assert.equal(stormAnalysis(net).regime, "AMPLIFYING");
  assert.deepEqual(stormAnalysis(net).hostsReached, ["A", "B"]);
  assert.throws(() => net.node("A").sendIp({dst: "10.0.0.2", ttl: 64, proto: "icmp", icmp: {type: 8, code: 0, id: 1, seq: 1}}) && net.run(net.time + 2, null, 20000), /event limit/);
});

test("switches joined through two hubs: spanning tree blocks one path and ping works", () => {
  const sw = (name, priority) => ({name, kind: "switch", model: "S8", stp: {priority}, cdp: false});
  const net = Network.fromSpec({nodes: [sw("S1", 4096), sw("S2", 8192), {name: "H", kind: "hub", model: "HUB"}, {name: "J", kind: "hub", model: "HUB"}, pc("A", 1), pc("B", 2)],
    links: [["A:FastEthernet0", "S1:FastEthernet0/1"], ["B:FastEthernet0", "S2:FastEthernet0/1"],
      ["S1:FastEthernet0/2", "H:Ethernet0/1"], ["S2:FastEthernet0/2", "H:Ethernet0/2"], ["S1:FastEthernet0/3", "J:Ethernet0/1"], ["S2:FastEthernet0/3", "J:Ethernet0/2"]]});
  net._start(); net.run(60);
  const states = ["S1:FastEthernet0/2", "S1:FastEthernet0/3", "S2:FastEthernet0/2", "S2:FastEthernet0/3"].map(r => { const [n, p] = r.split(":"); return net.node(n).stp.ports.get(p).state; });
  assert.equal(states.filter(s => s === "forwarding").length, 3);
  assert.equal(ping(net, "A", "10.0.0.2").ok, true);
});

test("a switch with two ports on the same hub blocks one of them", () => {
  const net = Network.fromSpec({nodes: [{name: "S", kind: "switch", model: "S8", stp: {}, cdp: false}, {name: "H", kind: "hub", model: "HUB"}],
    links: [["S:FastEthernet0/1", "H:Ethernet0/1"], ["S:FastEthernet0/2", "H:Ethernet0/2"]]});
  net._start(); net.run(60);
  assert.equal(["FastEthernet0/1", "FastEthernet0/2"].filter(p => net.node("S").stp.ports.get(p).state === "forwarding").length, 1);
});
