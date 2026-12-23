// Password recovery on routers and switches: interrupt the start, skip the saved configuration, copy it back, set a new password.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {credentialDigest} from "../../engine/src/management.js";
import {validateSpec} from "../../engine/src/spec.js";

const locked = hostname => ({hostname, management: {enable: {secret: credentialDigest("forgotten")}, console: {password: "lost", login: "password"}}});
const spec = () => ({version: 1, nodes: [
  {name: "R1", kind: "router", model: "R2", ifaces: {"GigabitEthernet0/0": "10.1.0.1/24"}, ...locked("Edge")},
  {name: "SW", kind: "switch", model: "S8", vlanNames: {"10": "staff"}, vlanIds: [10], ...locked("Closet")},
  {name: "PC1", kind: "host", ifaces: {eth0: "10.1.0.10/24"}, gw: "10.1.0.1"},
], links: [["PC1:eth0", "R1:GigabitEthernet0/0"]]});

const reopen = b => engineBackend(JSON.parse(JSON.stringify(b.exportSpec())));
const run = (s, ...lines) => { let r; for (const l of lines) { r = s.exec(l); assert.doesNotMatch(r.output, /^%/m, `${l}\n${r.output}`); } return r; };
const open = (b, name) => createSession(b, name, {console: true});
const ping = b => b.run("PC1", {do: "ping", dst: "10.1.0.1"}).ok;
const cycle = s => { run(s, "power off", "power on"); };

test("a router: break, confreg 0x2142, reset, copy the saved settings back, new password, write", () => {
  const b = engineBackend(spec()), s = open(b, "R1");
  assert.equal(s.prompt(), "Password: ");
  const off = s.exec("power off");
  assert.equal(off.changed, "reload");
  assert.match(run(s, "power on").output, /type break now/);
  assert.equal(s.prompt(), "Password: ", "it starts with its saved settings, password and all");
  run(s, "break");
  assert.equal(s.prompt(), "rommon 1 > ");
  assert.equal(ping(b), false, "a router in the boot monitor forwards nothing");
  assert.match(b.network().linkStatus()[0].reason, /boot monitor/);
  run(s, "confreg 0x2142");
  assert.equal(s.prompt(), "rommon 2 > ");
  run(s, "reset");
  assert.equal(s.prompt(), "Run the guided first-time setup? [yes/no]: ");
  assert.match(s.exec("maybe").output, /yes or no/);
  run(s, "no");
  assert.equal(s.prompt(), "Router>");
  run(s, "enable");
  assert.equal(b.unsaved("R1"), false, "nothing has been changed yet, so nothing can be lost");
  assert.match(run(s, "show startup-config").output, /^hostname Edge$/m);
  assert.doesNotMatch(run(s, "show running-config").output, /Edge|enable secret/);
  assert.match(run(s, "show version").output, /Configuration register is 0x2142$/m);
  run(s, "copy startup-config running-config");
  assert.equal(s.prompt(), "Edge#");
  run(s, "configure terminal", "enable secret Fresh1", "line console 0", "password Fresh2", "exit", "config-register 0x2102",
    "interface GigabitEthernet0/0", "no shutdown", "end");
  assert.match(run(s, "show version").output, /Configuration register is 0x2142 \(will be 0x2102 at next reload\)/);
  run(s, "write memory");
  s.exec("reload"); s.exec("");
  assert.equal(s.prompt(), "Password: ");
  s.exec("Fresh2"); run(s, "enable"); s.exec("Fresh1");
  assert.equal(s.prompt(), "Edge#");
  assert.match(run(s, "show version").output, /Configuration register is 0x2102$/m);
  assert.equal(ping(b), true);
});

test("the register and the saved settings survive saving the project in the middle of a recovery", () => {
  let b = engineBackend(spec()), s = open(b, "R1");
  cycle(s); run(s, "break", "confreg 0x2142");
  b = reopen(b); s = open(b, "R1");
  assert.equal(s.prompt(), "rommon 1 > ");
  run(s, "reset", "no", "enable");
  b = reopen(b); s = open(b, "R1");
  run(s, "enable");
  assert.match(run(s, "show startup-config").output, /^hostname Edge$/m);
  assert.doesNotMatch(run(s, "show running-config").output, /^hostname Edge$/m);
  run(s, "copy startup-config running-config");
  assert.equal(s.prompt(), "Edge#");
});

test("with the register still 0x2142 every start skips the saved settings, and they stay saved", () => {
  const b = engineBackend(spec()), s = open(b, "R1");
  cycle(s); run(s, "break", "confreg 0x2142", "reset", "no");
  cycle(s); run(s, "no", "enable");
  assert.equal(s.prompt(), "Router#");
  assert.match(run(s, "show startup-config").output, /^hostname Edge$/m);
});

test("a switch: break, rename the saved configuration aside, boot, rename it back, copy it, new password, write", () => {
  const b = engineBackend(spec()), s = open(b, "SW");
  cycle(s); run(s, "break");
  assert.equal(s.prompt(), "switch: ");
  run(s, "flash_init");
  assert.match(run(s, "dir flash:").output, /config\.text/);
  run(s, "rename flash:config.text flash:config.old");
  assert.match(run(s, "dir flash:").output, /config\.old/);
  run(s, "boot", "no", "enable");
  assert.equal(s.prompt(), "Switch#");
  assert.match(run(s, "show startup-config").output, /startup-config is not present/);
  assert.match(run(s, "show flash:").output, /config\.old/);
  run(s, "rename flash:config.old flash:config.text", "copy startup-config running-config");
  assert.equal(s.prompt(), "Closet#");
  assert.match(run(s, "show vlan brief").output, /staff/);
  run(s, "configure terminal", "enable secret Fresh1", "line console 0", "password Fresh2", "end", "write memory");
  cycle(s);
  s.exec("Fresh2"); run(s, "enable"); s.exec("Fresh1");
  assert.equal(s.prompt(), "Closet#");
});

test("the start can only be interrupted right after it, and only from the console", () => {
  const b = engineBackend(spec()), s = open(b, "R1");
  assert.equal(b.bootState("R1").interruptible, false);
  s.exec("break");
  assert.equal(s.prompt(), "Password: ", "nothing has just started");
  cycle(s); s.exec("lost"); s.exec("break");
  assert.doesNotMatch(s.prompt(), /rommon/);
  cycle(s);
  assert.doesNotMatch(createSession(b, "R1", {mode: "priv"}).exec("break").output, /rommon/);
});

test("erased settings: the next start asks the setup question", () => {
  const b = engineBackend(spec()), s = createSession(b, "R1", {mode: "priv", console: true});
  run(s, "write erase");
  s.exec("reload");
  if (/Save/.test(s.prompt())) s.exec("no");
  s.exec("");
  assert.match(s.prompt(), /guided first-time setup/);
  assert.match(s.exec("yes").output, /There is no guided setup here/);
  run(s, "no");
  assert.equal(s.prompt(), "Router>");
});

test("config-register is a router command with two values", () => {
  const b = engineBackend(spec());
  const r = createSession(b, "R1", {mode: "config"});
  assert.match(r.exec("config-register 0x1234").output, /^% .*0x2102 or 0x2142/);
  run(r, "config-register 0x2142", "no config-register");
  assert.equal(b.exportSpec().nodes[0].configRegister, undefined);
  assert.match(createSession(b, "SW", {mode: "config"}).exec("config-register 0x2142").output, /^% /m);
});

test("broken project files are refused in plain words", () => {
  const bad = patch => { const s = spec(); Object.assign(s.nodes[0], patch); return validateSpec(s).errors[0].message; };
  assert.match(bad({configRegister: "2142"}), /configuration register is 0x2102 or 0x2142/);
  assert.match(bad({bootMonitor: "yes"}), /true or false/);
  assert.match(bad({configOld: {node: {}}}), /./);
});
