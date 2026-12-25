import test from "node:test";
import assert from "node:assert/strict";
import {simulate} from "../../studio/src/sim.js";
import lab from "../../tools/ccna-labs/net-10-osi-layers.mjs";
import {freshBackend, applyConfig} from "../../tools/ccna-labs/lib.mjs";

test("the first routed ping explains why R1 sent the packet after ARP", () => {
  const backend = freshBackend(lab);
  assert.deepEqual(applyConfig(lab.answer, backend, {}).refused, []);
  const sim = simulate(backend.exportSpec(), [{do: "wait", seconds: 65}, {do: "ping", src: "PC1", dst: "10.93.2.10"}]);
  const request = sim.steps.find(s => s.from === "R1" && s.to === "SRV" && s.kind === "icmp");
  assert.ok(request);
  assert.ok(request.notes.some(n => n.node === "R1" && n.detail.includes("10.93.2.10")));
});
