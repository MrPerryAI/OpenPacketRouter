import test from "node:test";
import assert from "node:assert/strict";
import {Live} from "../../studio/src/live/project.js";
import lab from "../../tools/ccna-labs/itn-11-tcp-window.mjs";
import {freshBackend, applyAnswer} from "../../tools/ccna-labs/lib.mjs";

test("the TCP lab shows the initial bursts and the smaller window after a loss", () => {
  const backend = freshBackend(lab);
  assert.deepEqual(applyAnswer(lab, backend).refused, []);
  const live = new Live({manual: true});
  live.build(backend.exportSpec(), lab.actions);
  live.advance(live.sim.scriptStart + 15);
  const [first, , second] = live.actions;
  assert.deepEqual(first.result.flights, [10, 20, 40]);
  assert.deepEqual(second.result.flights, [10, 20, 40, 1, 10, 22, 23, 24, 21]);
  assert.equal(second.result.ssthresh, 22);
  const rows = live.steps.map(step => step.state?.PC?.tcp?.[0]).filter(Boolean);
  assert.ok(rows.some(c => c.unacked === 9 && !("cwnd" in c)));
  assert.ok(rows.some(c => c.cwnd === 44 && c.ssthresh === 22));
  assert.ok(rows.some(c => c.cwnd === 23 && c.ssthresh === 22));
});
