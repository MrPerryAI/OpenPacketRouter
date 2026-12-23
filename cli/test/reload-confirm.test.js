// reload asks before it restarts (offering to save when the running settings were changed); no hostname; running-config hides defaults.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const example = name => JSON.parse(readFileSync(new URL(`../../examples/${name}/spec.json`, import.meta.url)));
const run = (s, ...lines) => { let r; for (const l of lines) { r = s.exec(l); assert.doesNotMatch(r.output, /^%/m, `${l}\n${r.output}`); } return r; };

test("reload with nothing unsaved only asks to proceed; Enter confirms, anything else cancels", () => {
  const b = engineBackend(example("switch-hardware")), s = createSession(b, "R1", {mode: "priv"});
  run(s, "write memory");
  assert.equal(b.unsaved("R1"), false);
  assert.equal(s.exec("reload").output, "");
  assert.equal(s.prompt(), "Proceed with reload? [confirm]");
  assert.equal(s.exec("n").output, "Reload cancelled.");
  assert.match(s.prompt(), /#$/);
  s.exec("reload");
  assert.match(s.exec("").output, /^Reloaded /);
});

test("reload with unsaved changes offers to save first", () => {
  const b = engineBackend(example("switch-hardware")), s = createSession(b, "R1", {mode: "priv"});
  run(s, "configure terminal", "hostname KEEP", "end");
  assert.equal(b.unsaved("R1"), true);
  assert.equal(s.exec("reload").output, "System configuration has been modified.");
  assert.equal(s.prompt(), "Save? [yes/no]: ");
  assert.match(s.exec("maybe").output, /^% Please answer yes or no/);
  assert.match(s.exec("yes").output, /saved/);
  assert.equal(s.prompt(), "Proceed with reload? [confirm]");
  assert.match(s.exec("").output, /^Reloaded KEEP/);
  assert.equal(b.unsaved("R1"), false);
  // answering no to the save loses the change
  run(s, "enable", "configure terminal", "hostname LOST", "end");
  s.exec("reload"); s.exec("no");
  assert.match(s.exec("").output, /^Reloaded KEEP/);
});

test("in a batch the answers are the next lines", () => {
  const b = engineBackend(example("switch-hardware")), s = createSession(b, "R1", {mode: "priv"});
  const out = ["reload", "", "show clock"].map(l => s.exec(l).output);
  assert.match(out[1], /Reloaded/);
});

test("no hostname goes back to the factory name of the kind", () => {
  const b = engineBackend(example("switch-hardware")), s = createSession(b, "R1", {mode: "config"});
  run(s, "hostname MYROUTER");
  assert.equal(s.prompt(), "MYROUTER(config)#");
  run(s, "no hostname");
  assert.equal(s.prompt(), "Router(config)#");
  const sw = createSession(b, b.devices().find(d => b.kind(d) === "switch"), {mode: "config"});
  run(sw, "hostname LAB-SW", "no hostname");
  assert.equal(sw.prompt(), "Switch(config)#");
});

test("running-config of a hardware device: bare ports print, defaults do not, a router's enabled port says no shutdown", () => {
  const b = engineBackend(example("switch-hardware")), sw = b.devices().find(d => b.kind(d) === "switch"), router = b.devices().find(d => b.kind(d) === "router");
  const s = createSession(b, sw, {mode: "priv"});
  const text = s.exec("show running-config").output;
  assert.match(text, /^interface FastEthernet0\/3\n!/m, "a port nobody configured still prints");
  assert.doesNotMatch(text, /^spanning-tree$/m, "spanning tree on is the factory default for a model switch");
  run(createSession(b, sw, {mode: "config"}), "no spanning-tree");
  assert.match(s.exec("show running-config").output, /^no spanning-tree$/m);
  const r = createSession(b, router, {mode: "priv"});
  run(createSession(b, router, {mode: "config"}), "interface GigabitEthernet0/1", "ip address 10.9.9.1 255.255.255.0", "no shutdown");
  assert.match(r.exec("show running-config").output, /interface GigabitEthernet0\/1\n ip address 10\.9\.9\.1 255\.255\.255\.0\n no shutdown\n/);
});

test("after saving and reopening the project, startup and running still differ and reload still asks", () => {
  const b = engineBackend(example("switch-hardware")), s = createSession(b, "R1", {mode: "priv"});
  run(s, "configure terminal", "hostname SAVED", "end", "write memory", "configure terminal", "hostname UNSAVED", "end");
  const again = engineBackend(JSON.parse(JSON.stringify(b.exportSpec()))), t = createSession(again, "R1", {mode: "priv"});
  assert.match(t.exec("show running-config").output, /^hostname UNSAVED$/m);
  assert.match(t.exec("show startup-config").output, /^hostname SAVED$/m);
  t.exec("reload");
  assert.equal(t.prompt(), "Save? [yes/no]: ");
  t.exec("no");
  assert.match(t.exec("").output, /^Reloaded SAVED\./);
  assert.doesNotMatch(t.exec("show running-config").output, /UNSAVED/);
});
