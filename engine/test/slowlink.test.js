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
      size: 40 * 1448, discard: true, pause: 2, flights: true});
    assert.ok(r.ok);
    assert.equal(r.unacked, 0);
    assert.equal(r.retransmits, Number(loss));
    assert.deepEqual(r.flights, loss ? [10, 20, 10, 1] : [10, 20, 10]);
  });
}

test("the handshake sets the timer and a retransmitted segment supplies no RTT sample", () => {
  const net = new Network();
  net.addHost("C", {ifaces: {eth0: "10.0.0.1/24"}});
  net.addServer("S", {ifaces: {eth0: "10.0.0.2/24"}, services: {tcp: {9: "discard"}}});
  net.link("C:eth0", "S:eth0", {delay: 0.12});
  const conn = tcpConnect(net.node("C"), "10.0.0.2", 9, () => {});
  net.run(1);
  assert.ok(Math.round(conn.srtt * 1000) >= 240);
  assert.equal(conn.rto, conn.srtt + 2 * conn.srtt);
  const initial = conn.srtt;
  net.dropOnce = [{cable: "C:eth0", n: 1, seen: 0, done: false}];
  tcpWrite(conn, 100);
  net.run(4);
  assert.equal(conn.retransmits, 1);
  assert.equal(conn.unacked.length, 0);
  assert.equal(conn.srtt, initial);
});
