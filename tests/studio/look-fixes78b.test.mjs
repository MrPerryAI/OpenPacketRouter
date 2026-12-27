// Faults found by playing the built-in labs.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Live} from "../../studio/src/live/project.js";
import {decodeStep} from "../../studio/src/pdu.js";
import {describeResult} from "../../engine/src/report.js";

const lab = (id, file) => JSON.parse(readFileSync(new URL(`../../examples/${id}/${file}.json`, import.meta.url)));

test("lldp-neighbors: the lab's own cable cut drops both neighbors at once, as the terminal run does", () => {
  const live = new Live({timers: undefined});
  live.build(lab("lldp-neighbors", "spec"), lab("lldp-neighbors", "actions"));
  live.advance(live.settleSeconds + 30);
  const [before, after] = live.actions.filter(a => a.action.do === "lldpNeighbors").map(a => a.result.neighbors.map(n => n.sysName));
  assert.deepEqual(before, ["R1", "H"]);
  assert.deepEqual(after, ["H"], "a frame still on the cable when it is cut never arrives");
});

test("the Actions panel names VLAN 1, not vlan 0, on a switch without VLANs", () => {
  const out = describeResult({do: "macTable"}, {switch: "SW1", entries: [{vlan: 0, mac: "02:00:00:00:00:01", port: "p1", age: 2}]});
  assert.match(out, /vlan 1 02:00:00:00:00:01 on p1/);
});

test("the frame inspector names the fields of a spanning tree BPDU and the bits of its flags", () => {
  const rows = bpdu => Object.fromEntries(decodeStep({from: "SW1", fromIf: "p1", to: "SW2", toIf: "p1", t: 0, arrive: 0.001, link: 0,
    frame: {type: "bpdu", src: "02:aa:00:00:00:01", dst: "01:80:c2:00:00:00", bpdu}}, null)[1].rows);
  const base = {root: [4096, "02:aa:00:00:00:01"], cost: 0, bridge: [4096, "02:aa:00:00:00:01"], port: 32769, age: 0, maxAge: 20, hello: 2, fwd: 15, tc: false, tca: false};
  const rapid = rows({...base, version: 2, flags: 0x0e});
  assert.equal(rapid["Version"], "2 (rapid spanning tree)");
  assert.equal(rapid["Flags"], "0x0e: proposal, designated port");
  assert.equal(rows({...base, version: 2, flags: 0x79})["Flags"], "0x79: topology change, root port, learning, forwarding, agreement");
  assert.equal(rapid["Max age"], "20 s");
  assert.equal(rapid["Forward delay"], "15 s");
  assert.equal(rapid["Topology change"], "no");
  assert.equal(rapid["Path cost to root"], "0");
  for (const raw of ["maxAge", "fwd", "tc", "tca", "flags", "age"]) assert.equal(raw in rapid, false, raw);
  assert.equal(rows({tcn: true})["Topology change notice"], "yes");
});
