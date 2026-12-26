import {readFileSync} from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import {Network} from "../src/index.js";
import {tcpAction, tcpConnect, tcpWrite, growCwnd} from "../src/tcp.js";

function lan() {
  const net = new Network(); net.addSwitch("SW");
  net.addHost("C", {ifaces: {eth0: "10.0.0.1/24"}});
  net.addServer("S", {ifaces: {eth0: "10.0.0.2/24"}, services: {tcp: {7: "echo", 9: "discard"}}});
  net.link("C:eth0", "SW:p1"); net.link("S:eth0", "SW:p2"); return net;
}
function dropData(net, n) { (net.dropOnce ||= []).push({cable: "C:eth0", n, seen: 0, done: false}); }

test("TCP: the congestion window starts at ten segments and a delayed cable shows it as flights", () => {
  const net = new Network(); net.addSwitch("SW");
  net.addHost("C", {ifaces: {eth0: "10.0.0.1/24"}});
  net.addServer("S", {ifaces: {eth0: "10.0.0.2/24"}, services: {tcp: {9: "discard"}}});
  net.link("C:eth0", "SW:p1", {delay: 0}); net.link("SW:p2", "S:eth0", {delay: 0.02});
  const r = tcpAction(net, {src: "C", dst: "10.0.0.2", port: 9, size: 70 * 1448, discard: true, pause: 1, flights: true});
  assert.deepEqual(r.flights, [10, 20, 40]);                // ten at once; each round trip the ACKs double the window
  assert.equal(r.wire.filter(w => w.startsWith("out") && / \d+$/.test(w)).length, 70);
  assert.equal(r.wire.filter(w => w === "in A").length, 70);   // every segment is acknowledged at once
  assert.deepEqual(r.wire.map((w, i) => w === "out PA 1448" ? i : -1).filter(i => i >= 0).length, 4);   // PSH on the 23rd, 46th, 69th (half the SYN+ACK window written) and last segment
});

test("TCP: Reno growth: slow start up to ssthresh, then one segment per window acknowledged", () => {
  const c = {cwnd: 4, ssthresh: 6};
  growCwnd(c, 1); assert.equal(c.cwnd, 5);
  growCwnd(c, 3); assert.equal(c.cwnd, 6);            // 1 of the 3 reaches ssthresh, 2 count toward congestion avoidance
  assert.equal(c.cwndCnt, 2);
  growCwnd(c, 4); assert.equal(c.cwnd, 7);            // 2 + 4 = 6 acknowledged = one full window
  assert.equal(c.cwndCnt, 0);
});

test("TCP: fast retransmit halves the window (ssthresh = cwnd/2) and recovery ends with cwnd = ssthresh", () => {
  const net = lan(); dropData(net, 35);
  const r = tcpAction(net, {src: "C", dst: "10.0.0.2", port: 9, size: 101360, size2: 144600, gap: 1, discard: true, pause: 1, cwnd: true, flights: true});
  assert.equal(r.retransmits, 1);
  assert.equal(r.ssthresh, 22);                       // cwnd was 10 + 34 acknowledged segments = 44
  assert.ok(r.cwnd > 22 && r.cwnd < 44, `window grows from the threshold in congestion avoidance, got ${r.cwnd}`);
});

test("IPv6 uploads have the same initial window and growth", () => {
  const net = Network.fromSpec({nodes: [
    {name: "C", kind: "host", ifaces6: {eth0: "2001:db8::1/64"}},
    {name: "S", kind: "server", ifaces6: {eth0: "2001:db8::2/64"}, services: {tcp: {9: "discard"}}}
  ], links: [["C:eth0", "S:eth0", 20]]});
  const r = tcpAction(net, {src: "C", dst: "2001:db8::2", port: 9, size: 101360, discard: true, pause: 1, flights: true});
  assert.deepEqual(r.flights, [10, 20, 40]);
  assert.equal(r.unacked, 0);
});

test("a closed receive window stops a long write until the reader drains it", () => {
  const net = lan();
  net.node("S").services.tcp[9] = "slow";
  const r = tcpAction(net, {src: "C", dst: "10.0.0.2", port: 9, size: 101360, discard: true, pause: 3, flights: true});
  assert.ok(r.win.includes(0));
  assert.ok(r.flights[0] < 10);
  assert.equal(r.flights.reduce((a, b) => a + b), 70);
  assert.equal(r.unacked, 0);
});

test("a long echo through port translation delivers every byte", () => {
  const spec = JSON.parse(readFileSync(new URL("../../validate/nat/nat-lab.json", import.meta.url)));
  const net = Network.fromSpec(spec);
  const r = tcpAction(net, {src: "B", dst: "203.0.113.50", port: 7, size: 101360});
  assert.equal(r.bytes, 101360);
  assert.equal(r.wire.filter(w => w.endsWith(" 1448")).length, 140);
});

// The numbers below are what Linux 6.12 did in validate/tcp (tcp-cwndcut, tcp-cwndrto): bursts, window and threshold.
const delayed = () => Network.fromSpec(JSON.parse(readFileSync(new URL("../../validate/tcp/tcp-cwndcut.json", import.meta.url))));
const twoWrites = {src: "C", dst: "10.0.0.2", port: 9, size: 101360, size2: 144600, gap: 1, discard: true, pause: 1, cwnd: true, flights: true};

test("after a loss and a pause the sender starts at ten and returns to the threshold with the first acknowledgment", () => {
  const net = delayed(); dropData(net, 35);
  const r = tcpAction(net, twoWrites);
  assert.deepEqual(r.flights, [10, 20, 40, 1, 10, 22, 23, 24, 21]);
  assert.deepEqual([r.cwnd, r.ssthresh, r.retransmits], [26, 22, 1]);
});

test("a timeout halves the window for the threshold and starts again at one segment", () => {
  const net = delayed(); dropData(net, 70);
  const r = tcpAction(net, twoWrites);
  assert.deepEqual(r.flights, [10, 20, 40, 1, 2, 4, 8, 16, 32, 38]);
  assert.deepEqual([r.cwnd, r.ssthresh, r.retransmits], [40, 39, 1]);
});

test("losing the resend too does not cut the threshold a second time", () => {
  const net = delayed(); dropData(net, 35); dropData(net, 71);   // 71st data segment on the cable: the resend
  const r = tcpAction(net, {...twoWrites, size2: 0, pause: 3});
  assert.equal(r.ssthresh, 22);
  assert.equal(r.unacked, 0);
});

test("a window that small writes never fill does not grow", () => {
  const net = lan(), conn = tcpConnect(net.node("C"), "10.0.0.2", 9, () => {});
  net.run(0.5);
  for (let i = 0; i < 30; i++) { tcpWrite(conn, 20); net.run(net.time + 0.1); }
  assert.equal(conn.cwnd, 10);
});
