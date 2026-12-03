// The interactive terminal on a live network (src/liveconsole.js): simulated time follows the clock, messages are drawn as `logging synchronous` says.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {startLive, renderMessage} from "../src/liveconsole.js";

const ospf = () => JSON.parse(fs.readFileSync(new URL("../../validate/ospf/ospf-p2p.net", import.meta.url)));

test("a message at the prompt: synchronous erases the prompt line and redraws it with what was typed; otherwise it just interrupts", () => {
  assert.deepEqual(renderMessage("%LINK-3-UPDOWN: x", {synchronous: true, typing: true}), {before: "\r\x1b[2K", text: "%LINK-3-UPDOWN: x\n", redraw: true});
  assert.deepEqual(renderMessage("m", {synchronous: false, typing: true}), {before: "\n", text: "m\n", redraw: false});
  assert.deepEqual(renderMessage("m", {synchronous: false, typing: false}), {before: "", text: "m\n", redraw: false});
});

test("startLive: time follows the (fake) wall clock, a typed configuration change is applied by the loop, messages are written and the prompt redrawn", () => {
  const b = engineBackend(ospf()), s = createSession(b, "R1", {mode: "config"});
  let wall = 0, loop = null; const written = []; const rl = {line: "sho", prompt: keep => written.push(["prompt", keep])};
  const out = {write: t => written.push(t)};
  const live = startLive({backend: b, session: s, rl, out, speed: 4, now: () => wall, setTimer: f => { loop = f; return 1; }, clearTimer: () => {}});
  const t0 = b.network().time;
  wall += 1000; loop();
  assert.ok(Math.abs(b.network().time - t0 - 4) < 0.5, "1 s of wall time at speed 4 is about 4 simulated seconds");
  for (const l of ["line console 0", "logging synchronous", "exit"]) s.exec(l);
  const ifname = Object.keys(b.spec().nodes.find(n => n.name === "R1").ifaces)[0];
  live.executing(true); for (const l of [`interface ${ifname}`, "shutdown", "end"]) s.exec(l); live.executing(false);
  assert.ok(written.every(w => typeof w === "string"), "while a command runs, messages are plain lines before its output (no redraw)");
  written.length = 0; wall += 100; loop();
  const text = written.filter(w => typeof w === "string").join("");
  assert.match(text, /%LINK-5-CHANGED: Interface \S+ is now administratively down/, "the loop applied the shutdown and the message appeared");
  assert.ok(text.startsWith("\r\x1b[2K"), "synchronous: the prompt line was erased first");
  assert.ok(written.some(w => Array.isArray(w) && w[0] === "prompt" && w[1] === true), "and the prompt (with the typed text) was redrawn");
  const ospfLines = text.match(/OSPF-5-ADJCHG/g);
  assert.ok(ospfLines && ospfLines.length >= 1, "the neighbour on the shut interface went down in the same moment");
  live.stop();
});

test("the standalone live console: a long ping holds the console as the clock carries it; abort returns the prompt with a partial summary", () => {
  const b = engineBackend(ospf()), s = createSession(b, "R1", {mode: "config"});
  let wall = 0, loop = null; const written = [];
  const live = startLive({backend: b, session: s, rl: null, out: {write: t => written.push(t)}, speed: 0.05, now: () => wall, setTimer: f => { loop = f; return 1; }, clearTimer: () => {}});
  s.exec("end");
  const target = "10.12.0.2";
  live.executing(true); s.exec(`ping ${target} repeat 50`); live.executing(false);
  assert.equal(s.busy, true, "the ping does not block");
  assert.deepEqual([s.exec("show clock").busy], [true]);
  wall += 300; loop();
  assert.equal(s.abort(), true);
  assert.equal(s.busy, false);
  assert.match(written.join(""), /stopped by Ctrl-Shift-6/);
  live.stop();
});
