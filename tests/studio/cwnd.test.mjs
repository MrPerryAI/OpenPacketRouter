import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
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
  const second = live.actions[2], frames = live.steps.slice(second.first, second.last + 1).filter(st => st.from === "PC" && st.state?.PC?.tcp?.[0]?.cwnd);
  const until = frames.findIndex(st => st.state.PC.tcp[0].retransmits > 0), sizes = frames.slice(0, until).filter(st => /1448 B/.test(st.desc)).map(st => st.state.PC.tcp[0].cwnd);
  assert.equal(Math.max(...sizes), 40, "the window reads 40 on the last data frames before the resend, and never more");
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

test("only a lab whose own uploads could not be sent offers to run them again", () => {
  const root = new URL("../../examples/", import.meta.url), offered = [];
  for (const d of fs.readdirSync(root)) {
    const file = new URL(`${d}/actions.json`, root);
    if (!fs.existsSync(file)) continue;
    const live = new Live({manual: true});
    live.build(JSON.parse(fs.readFileSync(new URL(`${d}/spec.json`, root))), JSON.parse(fs.readFileSync(file)));
    let seen = false;   // at any moment, not only at the end
    live.listeners.add(() => { seen ||= failedRun(live.actions, live.sim?.scheduled); });
    live.advance((live.sim.scriptStart || 0) + 20);
    if (seen || failedRun(live.actions, live.sim.scheduled)) offered.push(d);
  }
  assert.deepEqual(offered, ["itn-11-tcp-window"], "failures that are the lesson of an example are left alone");
});

test("the offer stays while the student has finished only a part of the lab", () => {
  const backend = freshBackend(lab);
  applyAnswer({...lab, answer: {...lab.answer, SERVER: lab.answer.SERVER.replace("service tcp-discard 9", "")}}, backend);
  const live = new Live({manual: true});
  live.build(backend.exportSpec(), lab.actions);
  live.advance(live.sim.scriptStart + 15);
  assert.equal(live.actions[0].result.error, "refused");
  assert.ok(failedRun(live.actions), "the service is still off, so the uploads can be tried again later");
});

test("a student's own failed ping does not offer to run the actions again", () => {
  const live = new Live({manual: true});
  live.build(freshBackend(lab).exportSpec(), []);
  live.advance(1);
  live.run({do: "ping", src: "PC", dst: "192.0.2.10"});
  assert.equal(live.actions[0].result.ok, false);
  assert.equal(failedRun(live.actions), false);
  // and in the lab itself, it neither hides nor causes the offer
  live.build(freshBackend(lab).exportSpec(), lab.actions);
  live.advance(live.sim.scriptStart + 15);
  live.run({do: "ping", src: "PC", dst: "192.0.2.10"});
  assert.equal(failedRun(live.actions), true);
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
