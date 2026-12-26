import test from "node:test";
import assert from "node:assert/strict";
import {Network, ACTIONS} from "../src/index.js";
import {startPdu, canPause} from "../src/pdu.js";

const spec = {version: 1, nodes: [
  {name: "A", kind: "host", ifaces: {eth0: "10.0.0.2/24"}, gw: "10.0.0.1"},
  {name: "R", kind: "router", ifaces: {eth0: "10.0.0.1/24", eth1: "10.0.1.1/24"}},
  {name: "B", kind: "server", ifaces: {eth0: "10.0.1.2/24"}, gw: "10.0.1.1", services: {tcp: {"80": "http", "7": "echo"}, http: {"/": "hi\n"}}}],
  links: [["A:eth0", "R:eth0"], ["R:eth1", "B:eth0"]]};
const fresh = () => { const net = Network.fromSpec(JSON.parse(JSON.stringify(spec))); net.run(2); return net; };

// A paused PDU is the same exchange as the blocking action: same frames, same answer, same time. It just does not run by itself.
for (const a of [{do: "ping", src: "A", dst: "10.0.1.2"}, {do: "udp", src: "A", dst: "10.0.1.2", port: 9}, {do: "tcp", src: "A", dst: "10.0.1.2", port: 7}, {do: "tcp", src: "A", dst: "10.0.1.2", port: 80, http: "/"}, {do: "ping", src: "A", dst: "10.0.9.9"}]) {
  test(`paused ${a.do} ${a.port ?? ""} ${a.dst}: stepping it event by event gives the blocking action's result and frames`, () => {
    const blocking = fresh(), paused = fresh();
    const frames = {b: [], p: []}; blocking.taps = new Set([(n, i, f) => frames.b.push(`${n.name}/${i} ${f.type}`)]); paused.taps = new Set([(n, i, f) => frames.p.push(`${n.name}/${i} ${f.type}`)]);
    blocking.flushCaches(); paused.flushCaches();
    const want = ACTIONS[a.do].run(blocking, a);
    let got = null; const h = startPdu(paused, a, r => { got = r; });
    assert.equal(h.error, undefined); assert.ok(canPause(a));
    assert.equal(got, null, "nothing has happened yet beyond the first frame: no result at injection");
    const t0 = paused.time; assert.ok(frames.p.length >= 1, "the first frame is on the wire");
    for (let n = 0; got === null && n < 5000; n++) paused.stepEvent();
    assert.ok(got, "the exchange ended as the network was stepped");
    assert.equal(got.ok, want.ok); assert.equal(got.error, want.error);
    if (want.rtt_ms !== undefined) assert.equal(got.rtt_ms, want.rtt_ms, "same round-trip time");
    paused.run(paused.time + 1, null, 5e6, false); blocking.settle(a.settle ?? 1);   // the closing handshake finishes on its own
    assert.deepEqual(frames.p, frames.b, "the very same frames in the same order");
    assert.ok(paused.time >= t0);
  });
}

test("a paused PDU needs an address and a pausable kind; the reason is one line", () => {
  const net = fresh();
  assert.match(startPdu(net, {do: "ping", src: "A", dst: "b.example"}, () => {}).error, /IP address/);
  assert.match(startPdu(net, {do: "traceroute", src: "A", dst: "10.0.1.2"}, () => {}).error, /ping, udp or tcp/);
});

test("a paused ping that nobody answers ends by timeout, on the queue, not by running ahead", () => {
  const net = fresh(); let got = null;
  startPdu(net, {do: "ping", src: "A", dst: "10.0.1.77", timeout: 2}, r => { got = r; });
  const t0 = net.time; for (let n = 0; got === null && n < 5000; n++) net.stepEvent();
  assert.equal(got.ok, false); assert.ok(net.time - t0 >= 2 - 1e-9, "the timeout is 2 simulated seconds after the send");
});

test("a cancelled paused PDU never reports: its answer or timeout is ignored, and what is already on the wire travels on", () => {
  for (const dst of ["10.0.1.2", "10.0.9.9"]) {
    const net = fresh(); let got = null;
    const h = startPdu(net, {do: "ping", src: "A", dst}, r => { got = r; });
    h.cancel();
    for (let n = 0; n < 5000 && net.nextEventTime() !== null && net.time < 10; n++) net.stepEvent();
    assert.equal(got, null, `${dst}: no result after cancel`);
  }
});

for (const enc of ["hdlc", "ppp"]) test("a paused IPv6 ping tracks both directions on " + enc, () => {
  const port = "Serial0/0/0";
  const net = Network.fromSpec({version: 1, nodes: [1, 2].map(i => ({
    name: "R" + i, kind: "router", model: "R1941", ifaces6: {[port]: "2001:db8::" + i + "/64"},
    encapsulation: {[port]: enc}, ...(i === 1 ? {clockRate: {[port]: 64000}} : {})
  })), links: [["R1:" + port, "R2:" + port, 1, {cable: "serial", dce: "R1:" + port}]]});
  net.run(5);
  const frames = [];
  net.taps = new Set([(n, i, f) => frames.push(f)]);
  const h = startPdu(net, {do: "ping", src: "R1", dst: "2001:db8::2"}, r => assert.ok(r.ok));
  net.run(8);
  assert.ok(h.done);
  assert.deepEqual(frames.filter(h.matches).map(f => [f.type, f.ip6.icmp.type]), [[enc, 128], [enc, 129]]);
});

for (const enc of ["hdlc", "ppp"]) test("an IPv6 frame sent on " + enc + " is noted like an IPv4 one", () => {
  const port = "Serial0/0/0";
  const net = Network.fromSpec({version: 1, nodes: [1, 2].map(i => ({
    name: "R" + i, kind: "router", model: "R1941", ifaces6: {[port]: "2001:db8::" + i + "/64"},
    encapsulation: {[port]: enc}, ...(i === 1 ? {clockRate: {[port]: 64000}} : {})
  })), links: [["R1:" + port, "R2:" + port, 1, {cable: "serial", dce: "R1:" + port}]]});
  net.run(5);
  const h = startPdu(net, {do: "ping", src: "R1", dst: "2001:db8::2"}, () => {});
  net.run(8);
  assert.ok(h.done);
  const notes = net.trace.filter(e => e.event === enc).map(e => e.detail);
  assert.ok(notes.includes(`${enc.toUpperCase()} frame out ${port}: IPv6 2001:db8::1 → 2001:db8::2 ICMPv6 type 128`), JSON.stringify(notes.slice(0, 5)));
});
