import test from "node:test";
import assert from "node:assert/strict";
import {frameKind, describeFrame} from "../../studio/src/sim.js";
import {decodeStep} from "../../studio/src/pdu.js";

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
