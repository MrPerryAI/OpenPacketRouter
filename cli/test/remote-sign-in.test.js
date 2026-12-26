// What `telnet` and `ssh` keep of a typed password, and what happens to the lines behind a connection that did not happen.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const spec = {version: 1, nodes: [
  {name: "PC", kind: "host", ifaces: {eth0: "10.0.0.1/24"}},
  {name: "R", kind: "router", ifaces: {eth0: "10.0.0.2/24"}}], links: [["PC:eth0", "R:eth0"]]};
function lab(line = ["password s3cretword", "login"]) {
  const backend = engineBackend(spec), actions = [], run = backend.run.bind(backend);
  backend.run = (device, action) => { actions.push({src: device, ...action}); return run(device, action); };
  const router = createSession(backend, "R", {mode: "priv"});
  for (const l of ["configure terminal", "username bob password s3cretword", "line vty 0 4", ...line, "transport input telnet", "end"]) router.exec(l);
  return {backend, actions, pc: createSession(backend, "PC")};
}

test("the action of a Telnet sign-in holds the password in its saved form", () => {
  for (const [line, typed] of [[["password s3cretword", "login"], ["s3cretword"]], [["login local"], ["bob", "s3cretword"]]]) {
    const {pc, actions} = lab(line);
    pc.exec("telnet 10.0.0.2");
    for (const l of typed) pc.exec(l);
    assert.equal(pc.device, "R");
    assert.doesNotMatch(JSON.stringify(actions), /s3cretword/);
  }
});

for (const [line, lines] of [["telnet 10.0.0.99", 2], ["do telnet 10.0.0.99", 2], ["PC> telnet 10.0.0.99", 2], ["telnet 10.0.0.99 23", 2],
  ["telnet nobody.test", 2], ["teln 10.0.0.99", 2], ["telnet", 2], ["ssh -l bob 10.0.0.99", 1], ["ssh -l bob 10.0.0.2", 1], ["ssh bob@10.0.0.99", 1]]) {
  test(`a connection that did not happen says how many sign-in lines may follow: ${line}`, () => {
    const {pc} = lab();
    const r = pc.exec(line);
    assert.equal(pc.device, "PC", r.output);
    assert.equal(r.signInFailed, lines, r.output);
  });
}

test("a refused password says the sign-in failed; a connection that opens says nothing", () => {
  const {pc, backend} = lab();
  assert.equal(pc.exec("telnet 10.0.0.2").signInFailed, undefined);
  assert.equal(pc.exec("wrong").signInFailed, 0);
  assert.equal(pc.exec("s3cretword").signInFailed, undefined);
  assert.equal(pc.device, "R");
  assert.equal(createSession(backend, "PC").exec("show ip interface brief").signInFailed, undefined);
});

test("configuration lines that are not a connection say nothing", () => {
  const {backend} = lab(), r = createSession(backend, "R", {mode: "priv"});
  r.exec("configure terminal");
  for (const l of ["ip ssh version 2", "ip ssh time-out 60", "line vty 0 4", "transport input telnet", "transport input ssh", "exit"])
    assert.equal(r.exec(l).signInFailed, undefined, l);
});

test("opr-cli -c skips the lines behind a telnet that did not connect", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opr-"));
  try {
    const file = path.join(dir, "spec.json");
    fs.writeFileSync(file, JSON.stringify(spec));
    const bin = fileURLToPath(new URL("../bin/opr-cli.mjs", import.meta.url));
    const r = spawnSync(process.execPath, [bin, file, "PC", "-c", "telnet 10.0.0.99", "-c", "bob", "-c", "s3cretword", "-c", "show ip interface brief"], {encoding: "utf8"});
    assert.doesNotMatch(r.stdout + r.stderr, /s3cretword|Unknown command/);
    assert.match(r.stdout, /10\.0\.0\.1/);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

function script(...lines) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opr-"));
  try {
    const file = path.join(dir, "spec.json");
    fs.writeFileSync(file, JSON.stringify(spec));
    const bin = fileURLToPath(new URL("../bin/opr-cli.mjs", import.meta.url));
    const r = spawnSync(process.execPath, [bin, file, ...lines], {encoding: "utf8"});
    return r.stdout + r.stderr;
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
}

test("opr-cli -c runs the commands behind a telnet or ssh that did not connect", () => {
  for (const line of ["telnet 10.0.0.99", "ssh -l bob 10.0.0.99"]) {
    const out = script("PC", "-c", line, "-c", "ipconfig", "-c", "arp -a", "-c", "ping 10.0.0.2");
    for (const shown of [/>\s*ipconfig/, />\s*arp -a/, />\s*ping 10\.0\.0\.2/]) assert.match(out, shown);
    assert.doesNotMatch(out, /not run/);
  }
  const out = script("R", "-c", "enable", "-c", "telnet 10.0.0.99", "-c", "show ip route | include 10", "-c", "configure terminal", "-c", "do telnet 10.0.0.99", "-c", "do show clock", "-c", "hostname R9");
  for (const shown of [/#\s*show ip route \| include 10/, /#\s*do show clock/, /#\s*hostname R9/]) assert.match(out, shown);
  assert.doesNotMatch(out, /not run/);
});

test("opr-cli -c says that it skipped sign-in lines, and only then", () => {
  const out = script("PC", "-c", "telnet 10.0.0.99", "-c", "s3cretword", "-c", "ipconfig", "-c", "arp -a");
  assert.doesNotMatch(out, /s3cretword|rest of the paste/);
  assert.match(out, /The sign-in lines after it were not run\./);
  assert.match(out, />\s*ipconfig/);
  assert.match(out, />\s*arp -a/);
});

test("opr-cli -c keeps help, comments and long dashes behind a telnet that did not connect", () => {
  assert.doesNotMatch(script("PC", "-c", "telnet 10.0.0.99", "-c", "arp \u2013a", "-c", "ping ?"), /not run/);
  assert.doesNotMatch(script("R", "-c", "enable", "-c", "telnet 10.0.0.99", "-c", "! next part", "-c", "show ?"), /not run/);
});

test("opr-cli -c hides a password with ! or ? behind a telnet that did not connect", () => {
  for (const password of ["!s3cret", "s3cret?"]) assert.doesNotMatch(script("R", "-c", "enable", "-c", "telnet 10.0.0.99", "-c", password), /s3cret/);
});
