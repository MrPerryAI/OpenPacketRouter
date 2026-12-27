import test from "node:test";
import assert from "node:assert/strict";
import {Network} from "../src/index.js";
import {tcpAction, tcpConnect, tcpListen, tcpWrite} from "../src/tcp.js";
import {shape} from "../src/link.js";

function lan() {
  const net = new Network(); net.addSwitch("SW");
  net.addHost("C", {ifaces: {eth0: "10.0.0.1/24"}});
  net.addServer("S", {ifaces: {eth0: "10.0.0.2/24"}, services: {tcp: {7: "echo", 9: "discard"}}});
  net.link("C:eth0", "SW:p1"); net.link("S:eth0", "SW:p2"); return net;
}
const act = (net, a) => tcpAction(net, {src: "C", dst: "10.0.0.2", port: 7, ...a});

test("TCP: handshake, echo, and a three-segment close", () => {
  const r = act(lan(), {size: 100});
  assert.equal(r.ok, true); assert.equal(r.bytes, 100);
  assert.deepEqual(r.wire, ["out S", "in SA", "out A", "out PA 100", "in A", "in PA 100", "out A", "out FA", "in FA", "out A"]);
});
test("TCP: a closed port answers RST+ACK and the client sees 'refused'", () => {
  const r = act(lan(), {port: 8});
  assert.equal(r.error, "refused"); assert.deepEqual(r.wire, ["out S", "in RA"]);
});
test("TCP: an unanswered SYN is retransmitted at 1 s and 3 s", () => {
  const net = new Network(); net.addSwitch("SW");
  net.addHost("C", {ifaces: {eth0: "10.0.0.1/24"}}); net.addHost("H", {ifaces: {eth0: "10.0.0.2/24"}});   // H has no TCP service and drops nothing... until we cut its replies
  net.link("C:eth0", "SW:p1"); net.link("H:eth0", "SW:p2");
  const times = []; net.taps = new Set([(n, i, f) => { if (n.name === "C" && f.ip?.proto === "tcp") times.push(+net.time.toFixed(3)); }]);
  net.node("H").tcpInput = null;
  net.node("H").deliver = () => {};                      // a host that silently ignores everything
  const r = act(net, {timeout: 4});
  assert.equal(r.error, "timeout");
  assert.equal(times.filter((t, k) => k === 0 || t - times[0] > 0.5).length >= 3, true);
  assert.deepEqual(r.wire, ["out S", "out S", "out S"]);
});

function lossy(limit = 1600) {   // the switch's port toward S queues at most `limit` bytes
  const net = new Network(); net.addSwitch("SW");
  net.addHost("C", {ifaces: {eth0: "10.0.0.1/24"}});
  net.addServer("S", {ifaces: {eth0: "10.0.0.2/24"}, services: {tcp: {7: "echo", 9: "discard"}}});
  net.link("C:eth0", "SW:p1"); net.link("S:eth0", "SW:p2"); shape(net, "SW:p2", {rate: "10mbit", burst: 1700, limit}); return net;
}
const dataTimes = net => { const t = []; net.taps = new Set([(n, i, f) => { if (n.name === "C" && f.ip?.proto === "tcp" && f.ip.tcp.len) t.push(net.time); }]); return t; };
test("TCP: a write is cut into 1448-byte segments, PSH on the last", () => {
  const r = act(lossy(5000), {port: 9, size: 3000, discard: true});
  assert.deepEqual(r.wire.filter(w => /^out \w+ \d+$/.test(w)), ["out A 1448", "out A 1448", "out PA 104"]);
});
test("TCP: a segment dropped on the way is retransmitted after 200 ms, then the close", () => {
  const net = lossy(), t = dataTimes(net);
  const r = act(net, {port: 9, size: 3000, discard: true, pause: 1});
  assert.equal(r.ok, true); assert.equal(r.unacked, 0); assert.equal(r.retransmits, 1);
  assert.deepEqual(r.wire, ["out S", "in SA", "out A", "out A 1448", "out A 1448", "out PA 104", "in A", "in A", "out PA 104", "in A", "out FA", "in FA", "out A"]);
  assert.ok(t[3] - t[2] > 0.19 && t[3] - t[2] < 0.22, `retransmitted after ${t[3] - t[2]} s`);
});
test("TCP: the retransmission timer doubles while nothing is acknowledged", () => {
  const net = lossy(100), t = dataTimes(net);               // every data segment is dropped
  const r = act(net, {port: 9, size: 100, discard: true, pause: 2});
  assert.equal(r.ok, true);
  net.run(net.time + 1);
  // 200 ms and the round trip (8 ms here, the ARP exchange included), as measured on Linux 27 Dec 2026: 0.212, 0.632, 1.496, 3.192 s with a 4 ms round trip
  assert.deepEqual(t.map(x => +(x - t[0]).toFixed(3)), [0, 0.208, 0.624, 1.456, 3.12]);   // the close at 2 s neither restarts the timer nor ends the connection: a FIN behind a gap is kept, not accepted
});
test("TCP: a FIN dropped on the way is retransmitted like data (close() with the queue full)", () => {
  const net = lossy(1560), t = [];
  net.taps = new Set([(n, i, f) => { if (n.name === "C" && f.ip?.proto === "tcp" && f.ip.tcp.flags === "FA") t.push(net.time); }]);
  const r = act(net, {port: 9, size: 2896, discard: true});
  assert.deepEqual(r.wire, ["out S", "in SA", "out A", "out A 1448", "out PA 1448", "out FA", "in A", "in A", "out FA", "in FA", "out A"]);
  assert.ok(t[1] - t[0] > 0.19 && t[1] - t[0] < 0.22, `FIN again after ${t[1] - t[0]} s`);
});
test("TCP: the FIN waits behind data the window does not yet allow", () => {
  const net = lossy(), r = act(net, {port: 7, size: 100});
  assert.equal(r.ok, true); assert.deepEqual(r.wire.slice(-3), ["out FA", "in FA", "out A"]);
});

/** Drop the n-th (1-based) data segment the client sends, once (what the `dropOnce` action arms). */
function dropData(net, n) { (net.dropOnce ||= []).push({cable: "C:eth0", n, seen: 0, done: false}); }
test("TCP: the third duplicate ACK resends a dropped middle segment before the timer (fast retransmit)", () => {
  const net = lan(); dropData(net, 2);
  const t = []; net.taps = new Set([(n, i, f) => { if (n.name === "C" && f.ip?.proto === "tcp" && f.ip.tcp.len) t.push(+net.time.toFixed(4)); }]);
  const r = act(net, {port: 9, size: 7240, discard: true, pause: 1});
  assert.equal(r.unacked, 0); assert.equal(r.retransmits, 1);
  assert.deepEqual(r.wire, ["out S", "in SA", "out A", "out A 1448", "out A 1448", "out A 1448", "out A 1448", "out PA 1448", "in A", "in A", "in A", "in A", "out A 1448", "in A", "out FA", "in FA", "out A"]);
  assert.ok(t[5] - t[4] < 0.01, "resent at once, not after 200 ms");
});

// A half-open connection is given up as Linux does it (tcp_synack_retries 5): SYN+ACK again after 1, 2, 4, 8 and 16 s, then gone at 63 s.
const synAcks = net => { const t = []; net.taps = new Set([(n, i, f) => { if (n.name === "S" && f.ip?.tcp?.flags === "SA") t.push(Math.round(net.time)); }]); return t; };
const halfOpen = net => [...net.node("S").tcpConns.values()].filter(c => c.state === "SYN_RCVD").length;
test("TCP: a SYN+ACK that is never answered is sent five more times, then the connection is gone", () => {
  const net = lan(), times = synAcks(net);
  net.dropSynAck = new Set(["S:eth0"]);
  assert.equal(act(net, {timeout: 0.5, settle: 0}).error, "timeout");
  net.run(62); assert.equal(halfOpen(net), 1);
  net.run(70); assert.equal(halfOpen(net), 0);
  assert.deepEqual(times, [0, 1, 3, 7, 15, 31]);
  net.run(300); assert.equal(times.length, 6);
});
test("TCP: a lost last ACK is sent again when the SYN+ACK comes again, and data sent meanwhile completes the handshake", () => {
  for (const data of [false, true]) {
    const net = lan(); let lost = 0; const events = [];
    const deliver = net.node("S").deliver.bind(net.node("S"));
    net.node("S").deliver = (i, p, ...rest) => p.tcp?.flags === "A" && !lost++ ? undefined : deliver(i, p, ...rest);
    tcpListen(net.node("S"), 179, conn => { conn.onEvent = (ev, n) => events.push(ev === "data" ? `data ${n}` : ev); return true; });
    const conn = tcpConnect(net.node("C"), "10.0.0.2", 179, ev => { if (ev === "connected" && data) tcpWrite(conn, 100); });
    net.run(10);
    assert.equal(lost > 0, true);
    assert.deepEqual(events, data ? ["connected", "data 100"] : ["connected"]);
    assert.equal(halfOpen(net), 0);
  }
});
