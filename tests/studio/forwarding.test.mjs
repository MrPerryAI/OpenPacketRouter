// A frame in Simulation mode shows what was done with that frame: by the device that sent it and by the device that received it.
import test from "node:test";
import assert from "node:assert/strict";
import {existsSync, readdirSync, readFileSync} from "node:fs";
import {simulate} from "../../studio/src/sim.js";
import {describe} from "../../engine/src/network.js";

const read = (lab, name) => JSON.parse(readFileSync(new URL(`../../examples/${lab}/${name}.json`, import.meta.url)));
const has = (lab, name) => existsSync(new URL(`../../examples/${lab}/${name}.json`, import.meta.url));
const labs = readdirSync(new URL("../../examples", import.meta.url), {withFileTypes: true}).filter(d => d.isDirectory() && has(d.name, "spec")).map(d => d.name);

// every note is from one end of the frame's cable, and a switching note names the frame it was made for
const misplaced = steps => steps.flatMap(s => s.notes
  .filter(n => !(n.node === s.from || n.node === s.to) || (["forward", "flood", "repeat"].includes(n.event) && s.frame && !n.detail.startsWith(describe(s.frame))))
  .map(n => `frame ${s.i + 1} ${s.from}>${s.to} ${s.desc}: ${n.node} ${n.event} ${n.detail}`));

test("no example shows a frame the work done for another frame", () => {
  const wrong = [];
  for (const lab of labs) {
    const {steps} = simulate(read(lab, "spec"), has(lab, "actions") ? read(lab, "actions") : []);
    wrong.push(...misplaced(steps).map(line => `${lab}: ${line}`));
  }
  assert.deepEqual(wrong.slice(0, 5), []);
});

const spec = {version: 1, name: "fault-b", nodes: [
  {name: "SW1", kind: "switch", model: "S24"},
  {name: "PC1", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.10/24"}},
  {name: "SRV", kind: "server", model: "SERVER", ifaces: {GigabitEthernet0: "10.0.0.20/24"}},
], links: [["PC1:FastEthernet0", "SW1:FastEthernet0/1"], ["SRV:GigabitEthernet0", "SW1:FastEthernet0/2"]]};

test("a spanning-tree frame after a ping carries nothing of the ping", () => {
  const {steps} = simulate(spec, [{do: "wait", seconds: 35}, {do: "ping", src: "PC1", dst: "10.0.0.20"}, {do: "wait", seconds: 6}]);
  const last = steps.findLastIndex(s => s.kind === "icmp");
  const after = steps.slice(last + 1).filter(s => s.kind === "bpdu");
  assert.ok(last >= 0 && after.length, "a BPDU follows the ping");
  for (const s of after) for (const n of s.notes) assert.doesNotMatch(n.detail, /10\.0\.0\.|echo/);
});

test("the switch's decision is shown on the frame that reached it and on the frame it sent", () => {
  const {steps} = simulate(spec, [{do: "wait", seconds: 35}, {do: "ping", src: "PC1", dst: "10.0.0.20"}]);
  const sent = steps.find(s => s.from === "SW1" && /echo request/.test(s.desc));
  const received = steps.find(s => s.to === "SW1" && /echo request/.test(s.desc));
  for (const s of [sent, received]) assert.ok(s.notes.some(n => n.node === "SW1" && n.event === "forward" && /learned on FastEthernet0\/2/.test(n.detail)), s.desc);
});

test("a frame that a device refuses says why on that frame", () => {
  const acl = read("acl-lab", "spec"), {steps} = simulate(acl, read("acl-lab", "actions"));
  const refused = steps.filter(s => s.notes.some(n => n.node === s.to && /drop|den/i.test(`${n.event} ${n.detail}`)));
  assert.ok(refused.length, "the access list's drop is on the frame that was dropped");
});
