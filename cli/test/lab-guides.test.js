// docs/labs/*.md: every console line in a guide ("DEVICE> command" or "DEVICE# command") must be accepted by the CLI on that lab's spec.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {ROOT} from "./helpers.js";
import {loadDefs, freshBackend, applyAnswer, answerLines} from "../../tools/ccna-labs/lib.mjs";

const dir = path.join(ROOT, "docs/labs");
const defs = new Map((await loadDefs()).map(d => [d.id, d]));
// A console line: "DEVICE> command", "DEVICE# command" or "DEVICE(config…)# command".
const LINE = /^([A-Za-z][\w-]*)(\([\w-]+\))?([>#]) (.+)$/;
// Whose console a line is typed on: the name in its prompt, unless the block is introduced with "At the DEVICE console:"
// (the prompt then shows another name: the factory's, or the far device's in a remote session).
const AT = /^At the ([\w-]+) console:$/;
function consoleLines(text) {
  const out = [];
  let at = null, fenced = false;
  for (const [i, line] of text.split("\n").entries()) {
    if (line.startsWith("```")) { if (fenced) at = null; fenced = !fenced; continue; }
    at = AT.exec(line)?.[1] ?? at;
    const reply = fenced && /^Password: (.+)$/.exec(line), m = LINE.exec(line);
    if (reply) out.push({i, line, reply: reply[1]});
    else if (m) out.push({i, line, device: at ?? m[1], prompt: m[1] + (m[2] ?? "") + m[3], sub: m[2], command: m[4]});
    else out.push({i, line, fenced});
  }
  return out;
}
const guides = fs.readdirSync(dir).filter(f => f.endsWith(".md") && f !== "README.md" && f !== "task-coverage.md");   // the coverage page is generated from the task list, not a lab guide

test("there is a guide for every example lab, and the index lists them", () => {
  const labs = fs.readdirSync(path.join(ROOT, "examples"), {withFileTypes: true}).filter(e => e.isDirectory()).map(e => e.name).sort();
  assert.deepEqual(guides.map(f => f.replace(/\.md$/, "")).sort(), labs);
  const index = fs.readFileSync(path.join(dir, "README.md"), "utf8");
  for (const l of labs) assert.ok(index.includes(`(${l}.md)`), `index lists ${l}`);
});

for (const f of guides) test(`guide ${f}: console commands work and relative links exist`, () => {
  const lab = f.replace(/\.md$/, ""), text = fs.readFileSync(path.join(dir, f), "utf8");
  const backend = engineBackend(JSON.parse(fs.readFileSync(path.join(ROOT, "examples", lab, "spec.json"), "utf8")));
  const sessions = {};
  let n = 0;
  for (const {device, sub, command} of consoleLines(text)) {
    if (command === undefined) continue;
    const s = sessions[device] ||= createSession(backend, device);
    const out = s.exec(command).output;
    // `enable` and a configuration command print nothing when they work.
    assert.ok(!/^\s*\^?\s*$/.test(out) || command === "enable" || sub, `${f}: ${device}> ${command} printed nothing`);
    assert.ok(!/% (Unknown|Invalid|Incomplete|Ambiguous|Command is incomplete|Only)/.test(out), `${f}: ${device}> ${command} was refused: ${out}`);
    n++;
  }
  assert.ok(n > 0, "has console commands");
  for (const l of text.matchAll(/\]\((\.\.?\/[^)#]+)\)/g)) assert.ok(fs.existsSync(path.join(dir, l[1])), `${f}: link ${l[1]} exists`);
});

// The prompt in front of each line is the one the console really shows there, typed in the guide's order. A generated guide's
// results are those of the finished network, so it is walked there, with the cables pulled and the waits it asks for.
for (const f of guides) test(`guide ${f}: each console line shows the device's prompt`, () => {
  const lab = f.replace(/\.md$/, ""), def = defs.get(lab);
  const spec = JSON.parse(fs.readFileSync(path.join(ROOT, "examples", lab, "spec.json"), "utf8"));
  const backend = def ? freshBackend(def) : engineBackend(spec);
  if (def) assert.deepEqual(applyAnswer(def, backend).refused, []);
  const sessions = {}, wrong = [];
  // A finished lab may lock its console: the walk starts signed in there, and answers `enable` with the lab's own secret.
  const open = device => sessions[device] ||= createSession(backend, device, def ? {authenticate: false} : {});
  const secret = device => answerLines(def?.answer[device] ?? "").map(l => /^enable secret (\S+)$/.exec(l)?.[1]).find(Boolean);
  let last = null;
  for (const {i, line, fenced, reply, device, prompt, command} of consoleLines(fs.readFileSync(path.join(dir, f), "utf8"))) {
    const cable = /^(Unplug|Plug) the cable (?:from|back into) ([\w-]+) ([^\s]+)\./.exec(line), wait = /^Wait (\d+) seconds/.exec(line);
    if (cable) backend.unplugged[cable[1] === "Unplug" ? "add" : "delete"](spec.links.findIndex(l => l[0] === `${cable[2]}:${cable[3]}` || l[1] === `${cable[2]}:${cable[3]}`));
    if (wait && last) open(last).exec(`wait ${wait[1]}`);
    if (reply !== undefined) {
      const s = open(last);
      if (s.prompt() !== "Password: ") wrong.push(`${i + 1}: "${line}" but the console shows "${s.prompt()}"`);
      s.exec(reply);
    } else if (command !== undefined) {
      const s = open(last = device);
      if (s.prompt() !== prompt) wrong.push(`${i + 1}: "${line}" but the console shows "${s.prompt()}"`);
      s.exec(command);
      if (command === "enable" && s.prompt() === "Password: " && secret(device)) s.exec(secret(device));
    }
  }
  assert.deepEqual(wrong, []);
});
