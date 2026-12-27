import test from "node:test";
import assert from "node:assert/strict";
import {Network} from "../src/index.js";
import {tcpAction, tcpConnect, tcpWrite} from "../src/tcp.js";

for (const v6 of [false, true]) for (const loss of [false, true]) {
  test(`IPv${v6 ? 6 : 4} TCP on a 240 ms round trip, loss=${loss}`, () => {
    const addr = n => v6 ? {ifaces6: {eth0: `2001:db8::${n}/64`}} : {ifaces: {eth0: `10.0.0.${n}/24`}};
    const net = Network.fromSpec({nodes: [
      {name: "C", kind: "host", ...addr(1)}, {name: "SW", kind: "switch"},
      {name: "S", kind: "server", ...addr(2), services: {tcp: {9: "quickack"}}}
    ], links: [["C:eth0", "SW:p1", 0], ["SW:p2", "S:eth0", 120]]});
    if (loss) net.dropOnce = [{cable: "C:eth0", n: 40, seen: 0, done: false}];
    const r = tcpAction(net, {src: "C", dst: v6 ? "2001:db8::2" : "10.0.0.2", port: 9,
      size: 40 * 1448, discard: true, pause: 3, flights: true});
    assert.ok(r.ok);
    assert.equal(r.unacked, 0);
    assert.equal(r.retransmits, Number(loss));
    assert.deepEqual(r.flights, loss ? [10, 20, 10, 1] : [10, 20, 10]);
  });
}

const lan = (delay = 0) => {
  const net = new Network();
  net.addHost("C", {ifaces: {eth0: "10.0.0.1/24"}});
  net.addServer("S", {ifaces: {eth0: "10.0.0.2/24"}, services: {tcp: {9: "discard"}}});
  net.link("C:eth0", "S:eth0", {delay});
  return net;
};

test("the timer comes from the handshake, and a resent segment is measured from its last send", () => {
  const net = lan(0.12), conn = tcpConnect(net.node("C"), "10.0.0.2", 9, () => {});
  net.run(1);
  const first = conn.srtt;
  assert.ok(first >= 0.24 && Math.abs(conn.rto - 3 * first) < 1e-9);
  net.dropOnce = [{cable: "C:eth0", n: 1, seen: 0, done: false}];
  tcpWrite(conn, 100);
  net.run(4);
  assert.equal(conn.retransmits, 1); assert.equal(conn.unacked.length, 0);
  assert.ok(Math.abs(conn.srtt - (first + (0.24 - first) / 8)) < 0.001, `srtt ${conn.srtt}: the wait for the timer is not part of the round trip`);
});

test("six separate losses each wait the same time: the doubling ends with the next answer", () => {
  const net = lan(), waits = [], conn = tcpConnect(net.node("C"), "10.0.0.2", 9, () => {});
  net.run(1);
  for (let i = 0; i < 6; i++) {
    const t = []; net.taps = new Set([(n, p, f) => { if (n.name === "C" && f.ip?.tcp?.len) t.push(net.time); }]);
    net.dropOnce = [{cable: "C:eth0", n: 1, seen: 0, done: false}];
    tcpWrite(conn, 100); net.run(net.time + 8);
    waits.push(+(t[1] - t[0]).toFixed(1)); assert.equal(t.length, 2);
  }
  assert.deepEqual(waits, [0.2, 0.2, 0.2, 0.2, 0.2, 0.2]);
});

test("a lost SYN does not make the first data wait longer", () => {
  const net = lan(); let lost = false;
  const send = net._transmit.bind(net);
  net._transmit = (node, ifname, frame, ...rest) => { if (!lost && frame.ip?.tcp?.flags === "S") { lost = true; return; } return send(node, ifname, frame, ...rest); };
  const conn = tcpConnect(net.node("C"), "10.0.0.2", 9, () => {});
  net.run(5);
  assert.ok(lost); assert.equal(conn.state, "ESTABLISHED");
  assert.ok(conn.rto < 0.25, `the timer is ${conn.rto} s`);
});

test("the log shows waits in whole milliseconds", () => {
  const net = lan(0.02), conn = tcpConnect(net.node("C"), "10.0.0.2", 9, () => {}), lines = [];
  net.run(1); net.log = (...a) => lines.push(String(a.at(-1)));
  net.dropOnce = [{cable: "C:eth0", n: 1, seen: 0, done: false}]; tcpWrite(conn, 100); net.run(4);
  assert.match(lines.join("\n"), /within \d+(\.\d{1,3})? s: retransmitting/);
});

for (const v6 of [false, true]) for (const ms of [120, 300, 500, 600, 800]) test(`no loss, no resend: ${ms} ms each way, IPv${v6 ? 6 : 4}, although the SYN itself may be sent twice`, () => {
  const addr = n => v6 ? {ifaces6: {eth0: `2001:db8::${n}/64`}} : {ifaces: {eth0: `10.0.0.${n}/24`}};
  const net = Network.fromSpec({nodes: [{name: "C", kind: "host", ...addr(1)}, {name: "S", kind: "server", ...addr(2),
    services: {tcp: {9: "quickack", 80: "http"}, http: {"/": "x".repeat(60000)}}}], links: [["C:eth0", "S:eth0", ms]]});
  for (let i = 0; i < 2; i++) {   // the first connection also waits for ARP or neighbor discovery, the second does not
    const r = tcpAction(net, {src: "C", dst: v6 ? "2001:db8::2" : "10.0.0.2", port: 9, size: 57920, discard: true, pause: 15, timeout: 60});
    assert.ok(r.ok, r.error); assert.equal(r.retransmits, 0); assert.equal(r.unacked, 0);
  }
  const lines = []; net.log = (...a) => lines.push(String(a.at(-1)));
  const r = tcpAction(net, {src: "C", dst: v6 ? "2001:db8::2" : "10.0.0.2", port: 80, http: "/", timeout: 60});
  assert.equal(r.status, 200); assert.ok(!/retransmitting/.test(lines.join()), "the server does not send its page twice");
});

test("a late answer to the first copy is measured from the first copy", () => {
  const net = lan(0.02), conn = tcpConnect(net.node("C"), "10.0.0.2", 9, () => {});
  net.run(1);
  const before = conn.srtt;
  // for a while every answer takes 0.6 s instead of 0.04 s: the timer fires before the first is back
  const send = net._transmit.bind(net);
  net._transmit = (node, ifname, frame, ...rest) => { if (node.name === "S" && frame.ip?.tcp && net.time < 1.5) { net._after(0.56, () => send(node, ifname, frame, ...rest)); return; } return send(node, ifname, frame, ...rest); };
  tcpWrite(conn, 100); net.run(1.55);
  assert.equal(conn.retransmits, 1);
  net.run(1.7);
  assert.ok(Math.abs(conn.srtt - (before + (0.6 - before) / 8)) < 0.01, `srtt ${conn.srtt}`);
});
