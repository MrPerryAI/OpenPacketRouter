// Every configuration command can be undone, or says in its definition why it cannot ("undo": reason).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createSession, DEFINITIONS} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {ROOT} from "./helpers.js";

const isArg = w => /^[A-Z][A-Z0-9_-]*$/.test(w);
const all = DEFINITIONS.flatMap(f => f.commands.map(c => ({feature: f.feature, ...c})));
const config = all.filter(c => c.modes.some(m => m.startsWith("config")));
const nos = config.filter(c => c.syntax.startsWith("no ")).map(c => ({words: c.syntax.split(" ").slice(1), modes: c.modes}));

/** Does `no WORDS` cover the command? Compared by keywords (arguments are skipped): the no-form names the same keywords, or the first of them. */
const keywords = words => words.filter(w => !isArg(w));
const covers = (no, c) => {
  const k = keywords(no.words), want = keywords(c.syntax.split(" "));
  return k.length > 0 && k.length <= want.length && k.every((w, i) => w === want[i]);
};

test("every configuration command has a no-form that covers it, or documents why not", () => {
  const missing = [];
  for (const c of config) {
    if (c.syntax.startsWith("no ") || c.syntax.startsWith("default ") || typeof c.undo === "string") continue;
    if (!nos.some(n => n.modes.some(m => c.modes.includes(m)) && covers(n, c))) missing.push(`${c.feature}: "${c.syntax}" (${c.modes.join(",")})`);
  }
  assert.deepEqual(missing, [], "add a `no` command or an \"undo\": \"reason\" field to these definitions");
});

test("an \"undo\" reason is a real sentence, and only on commands with no no-form", () => {
  for (const c of config) if (c.undo !== undefined) {
    assert.ok(typeof c.undo === "string" && c.undo.length > 20, `${c.syntax}: undo reason too short`);
    assert.ok(!nos.some(n => n.modes.some(m => c.modes.includes(m)) && covers(n, c)), `${c.syntax} has a no-form: drop its "undo" reason`);
  }
});

const R1 = () => createSession(engineBackend(JSON.parse(fs.readFileSync(path.join(ROOT, "examples/routed-lan-dns/spec.json"), "utf8"))), "R1", {mode: "priv"});
const run = (s, ...lines) => lines.map(l => s.exec(l).output);
const cfg = s => s.exec((s.mode.startsWith("config") ? "do " : "") + "show running-config").output;

test("management undo forms really remove the setting", () => {
  const s = R1();
  run(s, "conf t", "enable secret hunter2", "username bob password pw", "ip domain-name lab.lan");
  assert.match(cfg(s), /enable secret/); assert.match(cfg(s), /username bob/);
  assert.deepEqual(run(s, "no enable secret", "no username bob", "no ip domain-name"), ["", "", ""]);
  assert.ok(!/enable secret|username bob|domain-name/.test(cfg(s)), cfg(s));
  assert.match(s.exec("no username bob").output, /^% There is no local user bob/);
  run(s, "line vty 0 4", "password x", "exec-timeout 5 0", "logging synchronous", "transport input ssh");
  assert.match(cfg(s), / transport input ssh/);
  assert.deepEqual(run(s, "no password", "no exec-timeout", "no logging synchronous", "no transport input"), ["", "", "", ""]);
  assert.ok(!/ password x| exec-timeout| logging synchronous| transport input/.test(cfg(s)), cfg(s));
});

test("acl rules are deleted by their text; no passive-interface default; no version", () => {
  const s = R1();
  run(s, "conf t", "ip access-list BLOCK", "deny tcp any 10.0.0.0/24:80", "permit ip any any");
  assert.match(cfg(s), /deny tcp/);
  assert.equal(s.exec("no deny tcp any 10.0.0.0/24:80").output, "");
  assert.ok(!/deny tcp/.test(cfg(s)));
  assert.match(s.exec("no deny tcp any any").output, /^% No rule like that/);
  run(s, "exit", "router rip", "version 1", "passive-interface default");
  assert.match(cfg(s), /passive-interface/);
  assert.deepEqual(run(s, "no passive-interface default", "no version"), ["", ""]);
  assert.ok(!/passive-interface| version 1/.test(cfg(s)));
});

test("no interface deletes a logical interface; default interface clears one port", () => {
  const s = R1();
  run(s, "conf t", "interface eth0", "description uplink", "shutdown", "exit");
  assert.match(s.exec("no interface eth0").output, /physical port/);
  assert.equal(s.exec("default interface eth0").output, "");
  const text = cfg(s);
  assert.ok(!/description uplink/.test(text) && !/shutdown/.test(text), text);
  assert.ok(!/10\.0\.0\.1/.test(text), "default interface also removes the address");
});
