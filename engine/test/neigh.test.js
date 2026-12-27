// ARP and IPv6 neighbor entries age: Linux neighbour states on hosts and servers, the 4 hour ARP timeout on routers.
import test from "node:test";
import assert from "node:assert/strict";
import {Network, ping, validateSpec} from "../src/index.js";
import {applySpec} from "../src/spec.js";
import {tcpAction} from "../src/tcp.js";

const lan = (extra = {}) => ({version: 1, nodes: [
  {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}, ifaces6: {eth0: "2001:db8::1/64"}},
  {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}, ifaces6: {eth0: "2001:db8::2/64"}},
  {name: "R", kind: "router", ifaces: {eth0: "10.0.0.254/24"}, ...extra},
  {name: "S", kind: "switch"},
], links: [["A:eth0", "S:p1"], ["B:eth0", "S:p2"], ["R:eth0", "S:p3"]]});
const at = (net, t) => { net.run(t); if (net.time < t) net.time = t; };
const wait = (net, s) => at(net, net.time + s);
const arps = net => { const out = []; net.log = ((log) => function (node, event, detail) { if (event === "arp-request" || event === "arp-failed") out.push([node, detail]); return log.call(this, node, event, detail); })(net.log); return out; };
/** A network card swap: same address, another MAC. */
const swap = (net, name, mac = "02:00:00:00:00:99") => { net.node(name).ifaces.eth0.mac = mac; net.node(name).flush(); return mac; };

test("a host checks a used entry after 5 seconds with a request to that address only", () => {
  const net = Network.fromSpec(lan()), seen = arps(net);
  assert.ok(ping(net, "A", "10.0.0.2").ok);
  const b = net.node("B");
  assert.equal(b.neighborState("10.0.0.1"), "delay");   // learned from the request (stale), then used for the echo reply
  assert.equal(net.node("A").neighborState("10.0.0.2"), "reachable");   // the answer to its own request
  seen.length = 0; wait(net, 6);
  assert.equal(seen.length, 1); assert.equal(seen[0][0], "B");
  assert.equal(b.neighborState("10.0.0.1"), "reachable");
});

test("a host forgets a neighbor that no longer answers and asks everyone again", () => {
  const net = Network.fromSpec(lan()), a = net.node("A");
  assert.ok(ping(net, "A", "10.0.0.2").ok);
  wait(net, 60);
  assert.equal(a.neighborState("10.0.0.2"), "stale");
  const mac = swap(net, "B");
  assert.equal(ping(net, "A", "10.0.0.2").ok, false, "the old address is still used");
  wait(net, 9);   // 5 s delay, 3 probes 1 s apart
  assert.equal(a.arp.has("10.0.0.2"), false);
  assert.ok(ping(net, "A", "10.0.0.2").ok);
  assert.equal(a.arp.get("10.0.0.2").mac, mac);
});

test("an IPv6 neighbor entry is checked and replaced the same way", () => {
  const net = Network.fromSpec(lan()), a = net.node("A");
  const p = () => ping(net, "A", "2001:db8::2").ok;
  assert.ok(p());
  wait(net, 60);
  const mac = swap(net, "B");
  assert.equal(p(), false);
  wait(net, 9);
  assert.equal(a.v6.cache.has("eth0|2001:db8::2"), false);
  assert.ok(p());
  assert.equal(a.v6.cache.get("eth0|2001:db8::2").mac, mac);
});

test("a router keeps an entry for 4 hours, or for the interface's arp timeout", () => {
  for (const [extra, seconds] of [[{}, 14400], [{arpTimeout: {eth0: 120}}, 120]]) {
    const net = Network.fromSpec(lan(extra)), r = net.node("R");
    assert.ok(ping(net, "R", "10.0.0.2").ok);
    wait(net, 6);   // past the host's own check of the router, which the router hears
    const t = r.arp.get("10.0.0.2").at;
    at(net, t + seconds - 2);
    assert.deepEqual(r.arpEntries().map(([ip]) => ip), ["10.0.0.2"]);
    assert.equal(r.neighborState("10.0.0.2"), undefined);
    const mac = swap(net, "B");
    assert.equal(ping(net, "R", "10.0.0.2", {timeout: 1}).ok, false);
    at(net, t + seconds + 1);
    assert.deepEqual(r.arpEntries(), []);
    assert.ok(ping(net, "R", "10.0.0.2").ok);
    assert.equal(r.arp.get("10.0.0.2").mac, mac);
  }
  const net = Network.fromSpec(lan({arpTimeout: {eth0: 0}}));
  assert.ok(ping(net, "R", "10.0.0.2").ok); at(net, 100000);
  assert.equal(net.node("R").arpEntries().length, 1, "0 means never");
});

test("the spec check knows arpTimeout", () => {
  assert.ok(validateSpec(lan({arpTimeout: {eth0: 60}})).ok);
  for (const bad of [{eth9: 60}, {eth0: -1}, {eth0: 1.5}, 60]) assert.equal(validateSpec(lan({arpTimeout: bad})).ok, false, JSON.stringify(bad));
});

test("waiting for a neighbor check does not hold back the clock after an action", () => {
  const spec = lan(); spec.nodes = spec.nodes.slice(0, 2); spec.links = [["A:eth0", "B:eth0"]];   // no switch: nothing else is pending
  const net = Network.fromSpec(spec);
  ping(net, "A", "10.0.0.2");
  const t = net.time; net.settle(1);
  assert.equal(net.time, t + 1);
});

// A live edit gives a device a new timer list, so a check that was running must start over at the next use.
for (const [state, seconds] of [["delay", 1], ["probe", 6]]) for (const address of ["10.0.0.2", "2001:db8::2"])
  test(`a live edit during the ${state} state does not stop ${address} being checked again`, () => {
    const spec = lan(), net = Network.fromSpec(spec), v6 = address.includes(":");
    const a = () => net.node("A"), entry = () => v6 ? a().v6.cache.get(`eth0|${address}`) : a().arp.get(address);
    assert.ok(ping(net, "A", address).ok);
    wait(net, 60);
    const mac = swap(net, "B");
    ping(net, "A", address, {timeout: 0.5});
    wait(net, seconds - 0.5);
    assert.equal(entry().checking, state);
    const edited = structuredClone(spec);
    if (v6) edited.nodes[0].ifaces6 = {eth0: "2001:db8::3/64"}; else edited.nodes[0].ifaces6 = {eth0: "2001:db8::1/64", lo1: "2001:db8:1::1/64"};
    const result = applySpec(net, edited);
    assert.ok(result.ok, result.reason);
    assert.deepEqual(result.swapped, ["A"]);
    ping(net, "A", address);
    wait(net, 9);
    ping(net, "A", address);
    assert.equal(entry().mac, mac);
  });

for (const v6 of [false, true]) test(`a server confirms a client's ${v6 ? "IPv6 neighbor" : "ARP"} entry with the next segment it sends, not when the handshake ends`, () => {
  const confirmedAt = size => {
    const spec = lan(); Object.assign(spec.nodes[1], {kind: "server", services: {tcp: {9: "quickack"}}});
    const net = Network.fromSpec(spec), b = net.node("B"), times = [], real = b.confirmNeighbor;
    b.confirmNeighbor = function (ip) { times.push(net.time); return real.call(this, ip); };
    assert.ok(tcpAction(net, {src: "A", dst: v6 ? "2001:db8::2" : "10.0.0.2", port: 9, size, discard: true, pause: 4}).ok);
    return times[0];
  };
  assert.ok(confirmedAt(0) >= 4, "only its answer to the client's FIN");
  assert.ok(confirmedAt(100) < 1, "its acknowledgement of the data");
});

test("a server that has sent nothing since the handshake checks the client's ARP entry after 5 seconds", () => {
  const checks = says => {
    const spec = lan(); Object.assign(spec.nodes[1], {kind: "server", services: {tcp: {9: "quickack"}}});
    const net = Network.fromSpec(spec), seen = arps(net);
    assert.ok(tcpAction(net, {src: "A", dst: "10.0.0.2", port: 9, ...says, discard: true, pause: 7, timeout: 10}).ok);
    return seen.filter(([node]) => node === "B").length;
  };
  assert.equal(checks({size: 0}), 1);
  assert.equal(checks({size: 0, size2: 100, gap: 1}), 0);
  assert.equal(checks({size: 100}), 1, "an answer in the first moments is more than 5 seconds old when the timer looks");
});
