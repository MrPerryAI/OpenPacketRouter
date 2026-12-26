import test from "node:test";
import assert from "node:assert/strict";
import {frameKind, describeFrame} from "../../studio/src/sim.js";
import {decodeStep} from "../../studio/src/pdu.js";
import {loadSpec} from "../../engine/src/spec.js";
import {startPdu} from "../../engine/src/pdu.js";

for (const type of ["hdlc", "ppp"]) for (const [kind, payload] of Object.entries({
  icmp6: {proto: "icmp6", icmp: {type: 128, code: 0, id: 1, seq: 1}},
  ospf6: {proto: "ospf6", ospf6: {type: "hello", routerId: "1.1.1.1", area: "0.0.0.0", neighbors: []}},
  ripng: {proto: "udp", udp: {sport: 521, dport: 521, payload: {ripng: {command: "response", entries: []}}}},
})) test(type + " carries " + kind, () => {
  const ip6 = {src: "fe80::1", dst: "fe80::2", hl: 1, ...payload};
  const frame = {type, proto: "ipv6", ip6}, ethernet = {type: "ipv6", ip6};
  assert.equal(frameKind(frame), kind);
  assert.ok(describeFrame(frame).includes(describeFrame(ethernet)));
  assert.ok(describeFrame(frame).includes(type.toUpperCase()));
  const decode = frame => decodeStep({from: "A", to: "B", fromIf: "s0", toIf: "s0", t: 0, arrive: 1, frame}, {nodes: [], links: []});
  const cards = decode(frame);
  assert.ok(cards.find(c => c.layer === 2).title.includes(type.toUpperCase()));
  assert.ok(cards.some(c => c.layer === 3 && c.title.includes("IPv6")));
  assert.deepEqual(cards.filter(c => c.layer >= 3), decode(ethernet).filter(c => c.layer >= 3));
});

// the frames the engine really puts on the line: advertisements asked for, RIPng, OSPFv3 (every message type) and a ping
for (const enc of ["hdlc", "ppp"]) test("every IPv6 frame the engine sends over " + enc + " has a kind, a line and an IPv6 layer", () => {
  const port = "Serial0/0/0";
  const spec = {version: 1, nodes: [1, 2].map(i => ({
    name: "R" + i, kind: "router", model: "R1941", ifaces6: {[port]: `2001:db8::${i}/64`, Loopback1: `2001:db8:${i}::1/64`},
    encapsulation: {[port]: enc}, ...(i === 1 ? {clockRate: {[port]: 64000}} : {}), ipv6UnicastRouting: true, ra: {[port]: {suppress: false}},
    ripng: {networks: [port, "Loopback1"]}, ospf6: {routerId: `${i}.${i}.${i}.${i}`, interfaces: {[port]: {}, Loopback1: {}}},
  })), links: [["R1:" + port, "R2:" + port, 1, {cable: "serial", dce: "R1:" + port}]]};
  const net = loadSpec(spec), seen = new Set();
  net.taps = new Set([(_, __, frame) => {
    if (!frame.ip6) return;
    const kind = frameKind(frame), line = describeFrame(frame);
    seen.add(kind);
    assert.doesNotMatch(line, /undefined|NaN/);
    assert.ok(line.startsWith(enc.toUpperCase() + " · "), line);
    const cards = decodeStep({from: "R1", to: "R2", fromIf: port, toIf: port, t: 0, arrive: 1, link: 0, kind, frame}, spec);
    assert.ok(cards.some(c => c.layer === 3 && c.title.includes("IPv6")), line);
  }]);
  net.run(700);   // past one advertisement interval
  startPdu(net, {do: "ping", src: "R1", dst: "2001:db8::2"}, () => {});
  net.run(710);
  for (const kind of ["ra", "ripng", "ospf6", "icmp6"]) assert.ok(seen.has(kind), kind + " in " + [...seen]);
});
