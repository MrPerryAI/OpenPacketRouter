import test from "node:test";
import assert from "node:assert/strict";
import {Live} from "../../studio/src/live/project.js";
import {failedRun, tcpBrief} from "../../studio/src/sim.js";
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

test("the TCP lab asks only for window sizes a student can see", () => {
  const backend = freshBackend(lab);
  applyAnswer(lab, backend);
  const live = new Live({manual: true});
  live.build(backend.exportSpec(), lab.actions);
  live.advance(live.sim.scriptStart + 15);
  const at = live.steps.filter(st => st.from === "PC" && st.state?.PC?.tcp?.[0]?.cwnd).map(st => ({desc: st.desc, ...st.state.PC.tcp[0]}));
  assert.ok(at.some(c => c.cwnd === 40), "40 is on a frame before the loss");
  const resend = at.find(c => c.retransmits > 0);
  assert.deepEqual([resend.cwnd, resend.ssthresh], [44, 22], "at the resend the window still reads 44 and the threshold 22");
  const text = lab.tasks[2].text;
  for (const n of ["40", "44", "22"]) assert.match(text, new RegExp(`\\b${n}\\b`));
  assert.match(text, /slow-start threshold/i);
  assert.doesNotMatch(text, /compare the congestion window with its size before/);
});

test("the TCP lab's uploads run again with the student's settings, and only the second loses a segment", () => {
  const live = new Live({manual: true});
  live.build(freshBackend(lab).exportSpec(), lab.actions);
  live.advance(live.sim.scriptStart + 15);
  assert.ok(failedRun(live.actions), "the uploads fail before anything is configured");
  const backend = freshBackend(lab);
  applyAnswer(lab, backend);
  live.build(backend.exportSpec(), lab.actions);   // what "Run the actions again" does
  live.advance(live.sim.scriptStart + 15);
  assert.equal(failedRun(live.actions), false);
  const [first, , second] = live.actions;
  assert.deepEqual([first.result.retransmits, second.result.retransmits], [0, 1]);
  assert.match(lab.tasks[2].text, /Run the actions again/);
});

test("a compact frame row tells TCP data from a bare acknowledgment", () => {
  const backend = freshBackend(lab);
  applyAnswer(lab, backend);
  const live = new Live({manual: true});
  live.build(backend.exportSpec(), lab.actions);
  live.advance(live.sim.scriptStart + 15);
  const brief = new Set(live.steps.map(tcpBrief));
  for (const word of ["SYN", "SYN+ACK", "ACK", "1448 B", ""]) assert.ok(brief.has(word), JSON.stringify([...brief]));
});
