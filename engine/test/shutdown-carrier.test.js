// `shutdown` on a switch port drops the carrier on both ends, like `ip link set down` (and a cut cable): the neighbour sees the link go down.
// Also: syslog header time.
import test from "node:test";
import assert from "node:assert/strict";
import {Network} from "../src/index.js";

test("a shut switch port: spanning tree on the peer loses its root port, and no BPDU crosses", () => {
  const spec = {version: 1, nodes: [{name: "A", kind: "switch", stp: {}}, {name: "B", kind: "switch", stp: {}, blocked: []}], links: [["A:p1", "B:p1"]]};
  const net = Network.fromSpec(spec); net.run(40);
  assert.equal(net.node("B").stp.ports.get("p1").role, "root");
  spec.nodes[0].blocked = ["p1"];
  const shut = Network.fromSpec(spec); const bpdus = []; shut.taps.add((n, i, f) => { if (f.type === "bpdu") bpdus.push(n.name); });
  shut.run(60);
  assert.deepEqual(bpdus, [], "nothing is sent on a down link");
  const live = Network.fromSpec({...spec, nodes: [spec.nodes[0], spec.nodes[1]].map(n => ({...n, blocked: []}))}); let n = 0; live.taps.add((x, i, f) => { if (f.type === "bpdu") n++; }); live.run(10);
  assert.ok(n > 0, "the tap does see BPDUs on a live link");
  for (const sw of ["A", "B"]) assert.equal(shut.node(sw).stp.ports.get("p1").state, "disabled", `${sw} sees the port down`);
});

test("a shut LACP member: the peer shows it down, and the channel carries on with the other member", () => {
  const spec = {version: 1, nodes: [
    {name: "A", kind: "switch", channels: {Po1: {ports: ["p1", "p2"]}}, blocked: ["p1"]},
    {name: "B", kind: "switch", channels: {Po1: {ports: ["p1", "p2"]}}}], links: [["A:p1", "B:p1"], ["A:p2", "B:p2"]]};
  const net = Network.fromSpec(spec); net.run(30);
  const up = (sw, p) => net.node(sw).channels.get("Po1").describe().members.find(m => m.port === p);
  assert.equal(up("B", "p1").up, false);
  assert.equal(up("B", "p2").state, 0x3d);
});

import {syslogText} from "../src/index.js";
test("a forwarded syslog message carries the sender's own date and time, as its local log shows", () => {
  const clock = Date.parse("2026-05-06T09:00:00Z");
  assert.match(syslogText("R1", 4, {message: "x"}, clock), /^<13>May {2}6 09:00:04 R1 user: x$/);
  assert.match(syslogText("R1", 4, {message: "x"}), /^<13>Jan {2}1 00:00:04 R1 user: x$/, "no clock: the fixed day the Linux comparison uses");
});
