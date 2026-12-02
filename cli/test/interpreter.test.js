// CLI interpreter fidelity: abbreviations, the three error kinds, submode fallback, do, end, filters, terminal, history, paging.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {spawnSync} from "node:child_process";
import {createSession} from "../src/index.js";
import {paged, wrapText} from "../src/pager.js";
import {engineBackend} from "../src/backends/engine.js";
import {ROOT} from "./helpers.js";

const load = name => JSON.parse(fs.readFileSync(path.join(ROOT, "examples", name, "spec.json"), "utf8"));
const R1 = () => createSession(engineBackend(load("routed-lan-dns")), "R1", {mode: "priv"});
const out = (s, ...lines) => lines.map(l => s.exec(l).output);

test("show int fa0/1 style abbreviations resolve word by word", () => {
  const s = R1();
  assert.match(s.exec("show int eth0").output, /^eth0 is up/);
  assert.match(s.exec("sh interfaces eth0").output, /^eth0 is up/);
  assert.match(s.exec("show interface brief").output, /^Interface/);
  assert.match(s.exec("show ip int br").output, /^Interface/);
  assert.match(s.exec("show s").output, /^% Ambiguous command at "s" \(/);
});

test("invalid, ambiguous and incomplete are different errors, and the caret sits under the bad word", () => {
  const s = R1();
  const bad = s.exec("show ipp").output.split("\n");
  assert.equal(bad[0], " ".repeat("R1#".length + "show ".length) + "^");
  assert.match(bad[1], /^% Invalid input/);
  assert.match(s.exec("sh ip r").output, /^% Ambiguous command at "r"/);
  assert.match(s.exec("show ip").output, /^% Incomplete command/);
  assert.match(s.exec("show").output, /^% Incomplete command/);
  s.exec("configure terminal");
  const deep = s.exec("do show ipp").output.split("\n");
  assert.equal(deep[0], " ".repeat("R1(config)#".length + "do show ".length) + "^");
  assert.match(s.exec("  bogus").output.split("\n")[0], /^ {13}\^$/, "leading spaces count");
});

test("a global command typed in a submode runs there and moves to global config; a failed one leaves the mode alone", () => {
  const s = R1();
  out(s, "configure terminal", "interface eth0");
  assert.equal(s.prompt(), "R1(config-if)#");
  assert.equal(s.exec("ip route 9.9.9.0/24 10.1.0.9").output, "");
  assert.equal(s.prompt(), "R1(config)#");
  out(s, "interface eth0");
  assert.match(s.exec("interface eth9").output, /Invalid input: No interface eth9/);
  assert.equal(s.prompt(), "R1(config-if)#", "a refused fallback must not change the mode");
  assert.match(s.exec("ip route 9.9.9.0/24 300.1.1.1").output, /^%|Invalid input/);
  assert.equal(s.prompt(), "R1(config-if)#");
  out(s, "router ospf 1");
  assert.equal(s.prompt(), "R1(config-router)#");
  out(s, "interface eth1");
  assert.equal(s.prompt(), "R1(config-if)#");
  assert.match(s.exec("ip route 1.1.1.0/24").output, /^% Incomplete command/);
  assert.equal(s.prompt(), "R1(config-if)#");
});

test("do runs exec commands from any config mode, with abbreviations, filters and errors, without changing mode", () => {
  const s = R1();
  out(s, "configure terminal", "interface eth0");
  assert.match(s.exec("do sh int eth0 | include IPv4").output, /IPv4 address 10\.0\.0\.1\/24/);
  assert.equal(s.prompt(), "R1(config-if)#");
  assert.match(s.exec("do bogus").output, /Invalid input/);
  assert.match(s.exec("do").output, /^% Incomplete command/);
  assert.match(s.exec("do show").output, /^% Incomplete command/);
  assert.equal(s.prompt(), "R1(config-if)#");
  assert.match(s.exec("do disable").output, /^%/, "mode changes are not allowed through do");
  assert.equal(s.prompt(), "R1(config-if)#");
});

test("end leaves any config submode", () => {
  const s = R1();
  out(s, "configure terminal", "router ospf 1", "end");
  assert.equal(s.prompt(), "R1#");
  out(s, "conf t", "interface eth0");
  s.endConfig();
  assert.equal(s.prompt(), "R1#");
  assert.equal(s.endConfig(), false, "nothing to leave in exec mode");
});

test("output filters: include, exclude, begin, section, chained, regular expressions, case sensitive", () => {
  const s = R1();
  const run = l => s.exec(l).output;
  assert.deepEqual(run("show running-config | include ^interface").split("\n"), ["interface eth0", "interface eth1"]);
  assert.ok(!/interface/.test(run("show running-config | exclude interface")));
  assert.match(run("show running-config | begin interface eth1"), /^interface eth1/);
  assert.equal(run("show running-config | include (ETH|Eth)"), "", "case sensitive");
  assert.equal(run("show running-config | include (eth0|eth1)").split("\n").length >= 2, true);
  assert.deepEqual(run("show running-config | section ^interface eth0").split("\n"), ["interface eth0", " ip address 10.0.0.1 255.255.255.0"]);
  assert.deepEqual(run("show running-config | include ^interface | exclude eth1").split("\n"), ["interface eth0"]);
  assert.match(run("show running-config | include ["), /^% Invalid regular expression/);
  assert.match(run("show running-config | include"), /^% Incomplete command/);
  assert.match(run("show running-config | nonsense x"), /^% Invalid input/);
  assert.match(run("show running-config | json"), /^\{/);
});

test("terminal length/width, show terminal, show history and terminal history size", () => {
  const s = R1();
  assert.equal(s.terminal.length, 0, "batch sessions are not paged");
  const live = createSession(engineBackend(load("routed-lan-dns")), "R1", {mode: "priv", interactive: true});
  assert.equal(live.terminal.length, 24);
  assert.equal(live.exec("terminal length 0").output, "");
  assert.equal(live.terminal.length, 0);
  assert.equal(live.exec("terminal length 40").output, "");
  assert.equal(live.exec("terminal width 100").output, "");
  assert.match(live.exec("show terminal").output, /Length: 40 lines, width: 100 columns/);
  assert.match(live.exec("terminal length 9999").output, /Invalid input|%/);
  assert.equal(live.terminal.length, 40);
  for (const c of ["show clock", "show version"]) live.exec(c);
  assert.match(live.exec("show history").output, /show clock\nshow version/);
  live.exec("terminal history size 2");
  assert.deepEqual(live.exec("show history").output.split("\n"), ["terminal history size 2", "show history"].slice(-2));
  live.exec("terminal history size 0");
  assert.equal(live.exec("show history").output, "");
  assert.equal(live.history.length, 0);
});

test("pager: pages of length-1 lines with --More--, width wraps", async () => {
  const text = Array.from({length: 10}, (_, i) => "line " + i).join("\n"), got = [], keys = ["page", "line"];
  await paged(text, {length: 5, width: 80}, w => got.push(w), async () => keys.shift());
  assert.equal(got.join("").replaceAll("\r         \r", "|"), "line 0\nline 1\nline 2\nline 3\n --More-- |line 4\nline 5\nline 6\nline 7\n --More-- |line 8\n --More-- |line 9\n");
  const quit = []; await paged(text, {length: 5, width: 80}, w => quit.push(w), async () => "quit");
  assert.equal(quit.join("").includes("line 4"), false);
  const all = []; await paged(text, {length: 0, width: 80}, w => all.push(w), async () => { throw new Error("no prompt expected"); });
  assert.equal(all.join(""), text + "\n");
  assert.equal(wrapText("abcdefgh\nab", 3), "abc\ndef\ngh\nab");
});

// A real pseudo-terminal: Ctrl-Z after a pending command runs it, then leaves config; --More-- pages. Needs python3 (pty module).
const python = spawnSync("python3", ["-c", "import pty"]).status === 0;
test("PTY CLI: Ctrl-Z submits the pending command then leaves config; paging with --More--", {skip: !python && "python3 with pty is not installed"}, () => {
  const driver = `
import pty, os, sys, time, select
pid, fd = pty.fork()
if pid == 0: os.execvp("node", ["node", sys.argv[1], sys.argv[2], "R1"])
def drain(t=0.7):
    o = b""; end = time.time() + t
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], 0.1)
        if r:
            try: d = os.read(fd, 65536)
            except OSError: break
            if not d: break
            o += d
    return o.decode(errors="replace")
res = drain(1.5)
for st in sys.argv[3:]:
    os.write(fd, st.encode().decode("unicode_escape").encode()); res += drain()
try: os.write(fd, b"\\x03\\x04")
except OSError: pass
print(res)
`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opr-pty-")), f = path.join(dir, "d.py");
  fs.writeFileSync(f, driver);
  const r = spawnSync("python3", [f, path.join(ROOT, "cli/bin/opr-cli.mjs"), path.join(ROOT, "examples/routed-lan-dns/spec.json"),
    "enable\\r", "terminal length 4\\r", "show running-config\\r", " ", "q", "conf t\\r", "hostname ZZ", "\\x1a", "terminal length 0\\r", "show history\\r"], {encoding: "utf8"});
  fs.rmSync(dir, {recursive: true});
  const text = r.stdout.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").replace(/\r/g, "");
  assert.match(text, /--More--/);
  assert.match(text, /ZZ#/, "the pending hostname command ran and the prompt is exec mode");
  assert.ok(!/ZZ\(config\)#/.test(text.split("hostname ZZ").at(-1)), "Ctrl-Z left config mode");
  assert.match(text, /hostname ZZ\n/);
});
