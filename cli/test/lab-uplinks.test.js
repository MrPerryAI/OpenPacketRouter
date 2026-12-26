import test from "node:test";
import assert from "node:assert/strict";
import patch from "../../tools/ccna-labs/net-33-patch-room.mjs";
import desk from "../../tools/ccna-labs/net-34-service-desk.mjs";
import {freshBackend, prepare, applyConfig} from "../../tools/ccna-labs/lib.mjs";
import {runPracticeChecks} from "../src/checks.js";

test("working links must keep the planned modules and unshielded copper", () => {
  const backend = freshBackend(patch);
  prepare(patch, backend);
  const spec = backend.exportSpec();
  assert.ok(runPracticeChecks(spec).every(r => r.status === "done"));
  spec.links.find(l => l[3]?.length === 6)[3].shielded = true;
  spec.links.find(l => l[3]?.fiber === "om3")[3].transceivers = ["lx","lx"];
  const failed = runPracticeChecks(spec).filter(r => r.status === "no");
  assert.deepEqual(failed.map(r => r.text.split(" ")[0]), ["AUX","EAST"]);
});

test("the service desk needs alternating replies and specific feedback", () => {
  const backend = freshBackend(desk);
  const start = runPracticeChecks(backend.exportSpec()).map(r => r.seen).join(" ");
  assert.match(start, /forwarding|routing/i);
  assert.match(start, /10\.34\.20\.11.*pool|pool.*10\.34\.20\.11/);
  applyConfig({...desk.answer, ENTRY: desk.answer.ENTRY+"\nbalancer sticky"}, backend);
  assert.ok(runPracticeChecks(backend.exportSpec()).some(r => r.status === "no" && /same copy/.test(r.seen)));
});
