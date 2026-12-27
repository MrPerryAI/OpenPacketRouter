import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, readFileSync, writeFileSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {blankDevice, ROOT, reload} from "./helpers.js";

const lab = JSON.parse(readFileSync(new URL("../../examples/device-security/spec.json", import.meta.url)));
const execute = (s, ...lines) => {
  let r;
  for (const line of lines) {
    r = s.exec(line);
    assert.doesNotMatch(r.output, /^%/m, `${line}\n${r.output}`);
  }
  return r;
};

test("console line login, enable precedence, no credential history, and three attempts", () => {
  const b = engineBackend(lab), setup = createSession(b, "R1", {mode: "config"});
  execute(setup, "banner motd ^ Authorized  access | training? ^", "enable secret master!", "enable password backup",
    "line console 0", "password console?", "login", "logging synchronous", "end");
  const local = createSession(b, "R1");
  assert.equal(local.greeting, " Authorized  access | training? ");
  assert.equal(local.prompt(), "Password: ");
  assert.equal(local.hiddenInput, true);
  assert.match(local.exec("bad").output, /Try again/);
  execute(local, "console?");
  assert.equal(local.prompt(), "R1>");
  assert.equal(local.loggingSynchronous, true);
  execute(local, "enable");
  assert.equal(local.prompt(), "Password: ");
  for (const wrong of ["backup", "bad", "still-bad"]) assert.match(local.exec(wrong).output, /Credentials|three/);
  assert.equal(local.closed, false);
  assert.equal(local.mode, "user");
  execute(local, "enable", "master!");
  assert.equal(local.mode, "priv");
  assert.deepEqual(execute(local, "show history | json").json, ["enable", "enable", "show history | json"]);
  const refused = createSession(b, "R1");
  for (const wrong of ["one", "two", "three"]) refused.exec(wrong);
  assert.equal(refused.closed, true);
  assert.match(refused.exec("enable").output, /Session closed/);

  execute(setup, "configure terminal", "username student secret student-secret", "username operator password operator-pass", "line console 0", "login local", "end");
  const account = createSession(b, "R1");
  assert.equal(account.prompt(), "Username: ");
  execute(account, "student"); assert.equal(account.hiddenInput, true);
  assert.match(account.exec("wrong").output, /Try again/);
  assert.equal(account.prompt(), "Username: ");
  execute(account, "operator", "operator-pass");
  assert.ok(execute(account, "show users | json").json.some(u => u.line === "console" && u.username === "operator"));
});

test("password-only enable, line idle timer, clock, DNS lookup and SSH prerequisites", () => {
  let now = 1000;
  const b = engineBackend(lab, {now: () => now}), s = createSession(b, "R1", {mode: "config"});
  assert.match(s.exec("crypto key generate rsa").output, /hostname and an IP domain name/);
  execute(s, "hostname Router", "ip domain-name TRAINING.example");
  assert.match(s.exec("crypto key generate rsa").output, /non-default hostname/);
  execute(s, "hostname R1", "crypto key generate rsa", "ip ssh version 2", "enable password fallback", "end", "disable");
  execute(s, "enable"); assert.equal(s.hiddenInput, true);
  execute(s, "fallback");
  const ssh = execute(s, "show ip ssh | json").json;
  assert.deepEqual(ssh, {enabled: true, version: 2, modulus: 2048, identity: "R1.training.example", transport: "none"});
  const lookup = s.exec("missing");
  assert.equal(lookup.delayMs, undefined, "no fake lookup delay: the answer is the real lookup's");
  assert.match(lookup.output, /Unknown command "missing"[^]*missing\.training\.example[^]*no name server configured/);
  execute(s, "configure terminal", "no ip domain-lookup", "line console 0", "exec-timeout 0 2", "end");
  assert.equal(s.exec("missing").delayMs, undefined);
  assert.match(s.exec("missing").output, /Invalid input/);
  assert.match(s.exec("clock set 12:34:56 30 February 2026").output, /does not exist/);
  execute(s, "clock set 12:34:56 1 Dec 2026");
  assert.equal(execute(s, "show clock | json").json.time, "2026-12-01T12:34:56Z");
  now += 1000;
  assert.equal(execute(s, "show clock").output, "2026-12-01T12:34:57Z");
  now += 2000;
  assert.match(s.expire(), /expired after being idle/);
  assert.equal(s.closed, true);
});

test("running config masks passwords in text and JSON and replays both VTY ranges", () => {
  const b = engineBackend(lab), s = createSession(b, "SW1", {mode: "config"});
  execute(s, "banner motd #Test  | sign-in#", "enable password enable-pass", "enable secret enable-secret",
    "username student password pass-in", "username operator secret secret-in", "service password-encryption",
    "ip domain-name lab.example", "crypto key generate rsa modulus 3072", "ip ssh version 2", "clock set 01:02:03 10 November 2026",
    "ip access-list 12", "permit host 192.0.2.10", "exit",
    "line console 0", "password line-pass", "login local", "exec-timeout 0", "logging synchronous", "exit",
    "line vty 0 4", "password vty-pass", "login", "transport input telnet", "access-class 12 in", "end",
    "write memory", "configure terminal", "line vty 0 15", "transport input none", "end");
  const running = execute(s, "show running-config");
  assert.doesNotMatch(running.output + JSON.stringify(running.json), /enable-pass|enable-secret|pass-in|secret-in|line-pass|vty-pass/);
  assert.match(running.output, /enable password 7 /);
  assert.match(running.output, /line vty 0 15/);
  assert.match(execute(s, "show startup-config").output, /line vty 0 4/);
  const replay = engineBackend(blankDevice(lab, "SW1")), target = createSession(replay, "SW1", {mode: "config"});
  execute(target, ...running.output.split("\n").filter(l => l !== "end"));
  // the saved copy (startupConfig) is not part of the printed configuration, so a replay does not carry it
  assert.doesNotMatch(running.output, /clock set/);
  assert.equal(b.spec().nodes.find(n => n.name === "SW1").management.clock, "2026-11-10T01:02:03Z");
  assert.equal(b.spec().nodes.find(n => n.name === "SW1").startupConfig.node.management.clock, undefined);
  const noSaved = ({startupConfig, management: {clock, ...management}, ...node}) => ({...node, management});
  assert.deepEqual(noSaved(replay.spec().nodes.find(n => n.name === "SW1")), noSaved(b.spec().nodes.find(n => n.name === "SW1")));
  assert.doesNotMatch(running.output, /startup-config snapshot/);
});

test("copy, write, erase and reload restore the saved node and cable settings", () => {
  const b = engineBackend(lab), s = createSession(b, "R1", {mode: "priv"});
  assert.match(execute(s, "show startup-config").output, /192\.0\.2\.1/);
  execute(s, "configure terminal", "banner motd ^First change^", "end"); reload(s);
  assert.doesNotMatch(execute(s, "enable", "show running-config").output, /First change/);

  execute(s, "configure terminal", "hostname GATEWAY", "banner motd ^Saved banner^", "interface eth0", "delay 8", "end",
    "copy running-config startup-config", "configure terminal", "hostname UNSAVED", "banner motd ^Unsaved banner^",
    "interface eth0", "delay 20", "end");
  assert.match(execute(s, "show startup-config").output, /hostname GATEWAY/);
  assert.match(reload(s), /Reloaded GATEWAY\.\nSaved banner/);
  assert.equal(s.prompt(), "GATEWAY>");
  assert.deepEqual(b.spec().links[1], ["R1:eth0", "SW1:p2", 8]);
  execute(s, "enable", "write", "erase startup-config");
  assert.equal(execute(s, "show startup-config | json").json, null);
  execute(s, "configure terminal", "banner motd ^Still running^", "end");
  assert.equal(reload(s), "Reloaded Router.", "an erased startup configuration boots with no settings: the banner is gone");
  assert.doesNotMatch(execute(s, "enable", "show running-config").output, /Still running|banner/);
  assert.deepEqual(b.spec().nodes.find(n => n.name === "R1").ifaces, {eth0: null}, "the cabled interfaces stay, without addresses");
  assert.deepEqual(b.spec().links[1], ["R1:eth0", "SW1:p2"], "and the cable settings are gone");
});

test("remote sessions honor VTY transport, ACL, passwords and login local", () => {
  const b = engineBackend(lab), pc = createSession(b, "PC1"), target = createSession(b, "SW1", {mode: "config"});
  assert.match(pc.exec("telnet 192.0.2.2").output, /connection failed/);
  execute(target, "banner motd ^Switch login^", "ip domain-name lab.example", "crypto key generate rsa", "ip ssh version 2",
    "username student secret school", "ip access-list VTY", "deny ip 192.0.2.10 any", "permit ip any any", "exit",
    "line vty 0 4", "transport input ssh", "login local", "access-class VTY in", "end");
  assert.match(pc.exec("ssh -l student 192.0.2.2").output, /connection failed/);
  execute(target, "configure terminal", "ip access-list VTY", "no rule 1", "exit", "end");
  execute(pc, "ssh -l student 192.0.2.2"); assert.equal(pc.prompt(), "Password: ");
  for (const wrong of ["one", "two", "three"]) pc.exec(wrong);
  assert.equal(pc.prompt(), "PC1>");
  execute(pc, "ssh -l student 192.0.2.2");
  assert.match(execute(pc, "school").output, /Connected to SW1\.\nSwitch login/);
  assert.equal(pc.prompt(), "SW1>");
  assert.ok(execute(pc, "show users | json").json.some(u => u.line === "vty" && u.username === "student"));
  execute(pc, "exit"); assert.equal(pc.prompt(), "PC1>");
  assert.match(pc.exec("telnet 192.0.2.2").output, /connection failed/);
  execute(target, "configure terminal", "line vty 0 15", "transport input all", "end");
  execute(pc, "telnet 192.0.2.2"); assert.equal(pc.prompt(), "Username: ");
  execute(pc, "student", "school", "exit");
  execute(target, "configure terminal", "line vty 0 15", "transport input telnet", "login", "password shared", "end");
  execute(pc, "telnet 192.0.2.2"); assert.equal(pc.prompt(), "Password: ");
  execute(pc, "shared", "exit");
  execute(target, "configure terminal", "line vty 0 15", "transport input none", "end");
  assert.match(pc.exec("telnet 192.0.2.2").output, /connection failed/);
});

test("management settings can be cleared and domain lookup can be re-enabled", () => {
  const b = engineBackend(lab), s = createSession(b, "SW1", {mode: "config"});
  execute(s, "banner motd ^temporary^", "no banner motd", "service password-encryption", "no service password-encryption",
    "no ip domain-lookup", "ip domain-lookup", "line vty 0 4", "login local", "no login",
    "access-class 9 in", "no access-class", "end");
  assert.deepEqual(b.spec().nodes.find(n => n.name === "SW1").management, {vty: {last: 4}});
  assert.match(s.exec("missing").output, /Unknown command "missing"/);   // lookups are on again: it is asked of the name server (none here), with no fake delay
});

test("reloading a device disconnects its other local and remote sessions", () => {
  const b = engineBackend(lab), pc = createSession(b, "PC1"), sw = createSession(b, "SW1", {mode: "config"});
  execute(sw, "line vty 0 4", "password class", "login", "transport input telnet", "end", "write");
  const observer = createSession(b, "SW1");
  execute(pc, "telnet 192.0.2.2", "class");
  assert.equal(pc.prompt(), "SW1>");
  reload(sw);
  assert.equal(observer.closed, true);
  assert.equal(pc.prompt(), "PC1>");
});

test("opr-cli -c redacts password replies and persists startup on disk", () => {
  const home = mkdtempSync(join(tmpdir(), "opr-management-")), file = join(home, "spec.json");
  try {
    writeFileSync(file, JSON.stringify(lab));
    const run = (...commands) => spawnSync(process.execPath,
      [join(ROOT, "cli/bin/opr-cli.mjs"), file, "R1", "--json", ...commands.flatMap(c => ["-c", c])], {encoding: "utf8"});
    const configured = run("enable", "configure terminal", "banner motd ^Welcome^", "enable secret enable-hidden",
      "line console 0", "password console-hidden", "login", "end", "write memory");
    assert.equal(configured.status, 0, configured.stderr + configured.stdout);
    const signedIn = run("console-hidden", "enable", "enable-hidden", "show users | json");
    assert.equal(signedIn.status, 0, signedIn.stderr + signedIn.stdout);
    assert.doesNotMatch(signedIn.stdout, /console-hidden|enable-hidden/);
    const transcript = JSON.parse(signedIn.stdout);
    assert.equal(transcript[0].output, "Welcome");
    assert.deepEqual(transcript.filter(r => r.prompt === "Password: ").map(r => r.command), [null, null]);
    const refused = run("wrong-one", "wrong-two", "wrong-three", "show clock");
    assert.equal(refused.status, 1);
    assert.doesNotMatch(refused.stdout, /wrong-one|wrong-two|wrong-three|show clock/);
  } finally { rmSync(home, {recursive: true, force: true}); }
});

test("startup: write saves what show running-config shows (descriptions, shutdown, bare VLANs); write erase and copy startup-config running-config", () => {
  const b = engineBackend(lab), s = createSession(b, "R1", {mode: "priv"});
  execute(s, "configure terminal", "interface eth0", "description uplink to the school core", "shutdown", "end");
  const running = execute(s, "show running-config").output;
  assert.match(running, / description uplink to the school core\n shutdown/);
  execute(s, "write");
  assert.equal(b.spec().nodes.find(n => n.name === "R1").startupConfig.node.descriptions.eth0, "uplink to the school core");
  execute(s, "configure terminal", "interface eth0", "no shutdown", "no description", "end");
  assert.doesNotMatch(execute(s, "show running-config").output, /uplink to the school core/);
  assert.match(execute(s, "copy startup-config running-config").output, /replaced/);
  const settings = t => t.split("\n").filter(l => !/^(startup-config snapshot|!$)/.test(l)).join("\n");
  assert.equal(settings(execute(s, "show running-config").output), settings(running), "the saved settings are the running ones again");
  execute(s, "write erase");
  assert.equal(execute(s, "show startup-config | json").json, null);
  assert.match(execute(s, "copy startup-config running-config").output, /No startup configuration is saved/);
  assert.equal(reload(s), "Reloaded Router.");
  const afterErase = execute(s, "enable", "show running-config").output;
  assert.doesNotMatch(afterErase, /uplink/);
  assert.match(afterErase, /interface eth0\n shutdown/, "an erased router boots with its cabled interfaces administratively down");
});

test("SSH accepts local login without an explicit version", () => {
  const b = engineBackend(lab), pc = createSession(b, "PC1");
  execute(createSession(b, "SW1", {mode: "config"}), "ip domain-name lab.example", "crypto key generate rsa",
    "username student secret school", "line vty 0 4", "transport input ssh", "login local", "end");
  execute(pc, "ssh -l student 192.0.2.2");
  assert.equal(pc.prompt(), "Password: ");
  execute(pc, "school");
  assert.equal(pc.prompt(), "SW1>");
});

test("local VTY login permits SSH by default and an explicit transport restriction wins", () => {
  const b = engineBackend(lab), pc = createSession(b, "PC1"), sw = createSession(b, "SW1", {mode:"config"});
  execute(sw, "ip domain-name lab.example", "crypto key generate rsa", "username student secret school",
    "line vty 0 4", "login local", "end");
  execute(pc, "ssh -l student 192.0.2.2");
  assert.equal(pc.prompt(), "Password: ");
  execute(pc, "school", "exit");
  assert.equal(sw.exec("show ip ssh | json").json.version, 2);
  execute(sw, "conf t", "line vty 0 4", "transport input none", "end");
  assert.match(pc.exec("ssh -l student 192.0.2.2").output, /connection failed/);
});

test("SSH prints the exec banner just before the prompt", () => {
  const b = engineBackend(lab), pc = createSession(b, "PC1");
  execute(createSession(b, "SW1", {mode:"config"}), "ip domain-name lab.example", "crypto key generate rsa",
    "username learner secret practice", "banner motd #Welcome#", "banner login #Sign in#", "banner exec #Ready#",
    "line vty 0 4", "transport input ssh", "login local", "end");
  assert.doesNotMatch(pc.exec("ssh -l learner 192.0.2.2").output,/Ready/);
  assert.match(pc.exec("practice").output,/Welcome\nSign in\nReady$/);
  assert.equal(pc.prompt(),"SW1>");
});
