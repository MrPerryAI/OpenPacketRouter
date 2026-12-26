// The prompts `ftp HOST` and `nslookup` open, and what happens to the lines typed for a sign-in that does not happen.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {startsClient} from "../src/client-lines.js";

function lab() {
  const backend = engineBackend({version: 1, nodes: [
    {name: "PC", kind: "host", ifaces: {eth0: "10.0.0.1/24"}, nameServer: "10.0.0.2"},
    {name: "S", kind: "server", ifaces: {eth0: "10.0.0.2/24"},
      services: {dns: {"files.test": "10.0.0.2"}, ftp: {users: {ann: "demo"}, files: {"a.txt": "sample"}}}},
    {name: "T", kind: "server", ifaces: {eth0: "10.0.0.3/24"}},
    {name: "SW", kind: "switch"}],
  links: [["PC:eth0", "SW:p1"], ["S:eth0", "SW:p2"], ["T:eth0", "SW:p3"]]});
  return {backend, pc: createSession(backend, "PC"), server: createSession(backend, "S")};
}
const connected = server => /:21\b.*ESTABLISHED/.test(server.exec("netstat").output);

test("going back to the PC's own prompt ends a remote session, so ftp and nslookup run on the PC", () => {
  const backend = engineBackend({version: 1, nodes: [
    {name: "PC", kind: "host", ifaces: {eth0: "10.0.0.1/24"}},
    {name: "R", kind: "router", ifaces: {eth0: "10.0.0.2/24"}}], links: [["PC:eth0", "R:eth0"]]});
  const router = createSession(backend, "R", {mode: "priv"}), pc = createSession(backend, "PC");
  for (const line of ["configure terminal", "line vty 0 4", "password cisco", "login", "transport input telnet", "end"]) router.exec(line);
  pc.exec("telnet 10.0.0.2");
  assert.equal(pc.prompt(), "Password: ");
  assert.equal(pc.toUserPrompt(), "");
  assert.equal(pc.prompt(), "PC>");
  pc.exec("telnet 10.0.0.2"); pc.exec("cisco");
  assert.equal(pc.device, "R");
  assert.equal(pc.toUserPrompt(), "Returned from R.");
  assert.equal(pc.device, "PC");
  pc.exec("nslookup");
  assert.equal(pc.prompt(), "> ");
});
const signIn = pc => { pc.exec("ftp 10.0.0.2"); pc.exec("ann"); pc.exec("demo"); assert.equal(pc.prompt(), "ftp> "); };

for (const line of ["ft 10.0.0.3", "ftp 10.0.0.3", "  FTP   10.0.0.3  ", "ftp 10.0.0.3 > x", "ftp 10.0.0.99", "ftp nobody.test",
  "ftp ann@10.0.0.2", "ftp 10.0.0.2 21", "f 10.0.0.3", "F nobody.test", "ftp", "ftp 10.0.0.3 | include x"]) {
  test(`a try at FTP that opens no prompt says two sign-in lines may follow: ${line}`, () => {
    const {pc} = lab();
    const r = pc.exec(line);
    assert.equal(pc.toolActive, false, r.output);
    assert.equal(r.signInFailed, 2, r.output);
  });
}

test("the same for do ftp, ftp typed in configuration mode, and a PC that is off", () => {
  const {backend} = lab(), config = createSession(backend, "PC", {mode: "config"});
  assert.equal(config.exec("do ftp 10.0.0.3").signInFailed, 2);
  assert.equal(config.exec("ftp 10.0.0.3").signInFailed, 2);
  assert.equal(config.mode, "config");
  backend.power("PC", false);
  assert.equal(createSession(backend, "PC").exec("ftp 10.0.0.2").signInFailed, 2);
});

test("lines that are not a try to sign in are not marked", () => {
  const {backend, pc} = lab(), server = createSession(backend, "S", {mode: "config"});
  for (const line of ["ftp user bo Secret1", "ftp user bo", "ftp rights bo read", "ftp file b.txt %22two%22", "ftp", "no ftp user bo"])
    assert.equal(server.exec(line).signInFailed, undefined, line);
  for (const line of ["ftp 10.0.0.2 passive ann demo ls", "ftp 10.0.0.3 passive ann demo ls", "ftp 10.0.0.2 active ann", "ipconfig", "nslookup files.test"])
    assert.equal(pc.exec(line).signInFailed, undefined, line);
  const unready = createSession(backend, "S");   // the server's commands typed before `conf t`
  for (const line of ["ftp user bo Secret1", "ftp rights bo read", "ftp file b.txt %22two%22"])
    assert.equal(unready.exec(line).signInFailed, undefined, line);
  assert.equal(pc.exec("ftp 10.0.0.2").signInFailed, undefined);
  assert.equal(pc.exec("ann").signInFailed, undefined);
});

test("every shortening the parser takes for ftp is known as a try, so none can slip by", () => {
  const spellings = ["f", "ft", "ftp"].flatMap(p => [p, p.toUpperCase()]);
  let taken = 0;
  for (const word of spellings) {
    for (const [mode, line] of [["user", word], ["priv", word], ["config", "do " + word], ["config", word]]) {
      const {backend} = lab(), at = createSession(backend, "PC", {mode});
      at.exec(`${line} 10.0.0.2`);
      const accepted = at.toolActive;
      at.abort();
      const r = at.exec(`${line} 10.0.0.3`);
      if (accepted) { taken++; assert.equal(r.signInFailed, 2, `${mode}: ${line}\n${r.output}`); }
      else assert.equal(at.toolActive, false);
    }
  }
  assert.ok(taken >= spellings.length * 3, "one letter is enough for the parser: " + taken);
});

test("a line pasted with a prompt in front of it is a try too", () => {
  for (const line of ["PC> ftp 10.0.0.3", "PC>ftp 10.0.0.3", "C:\\>ftp 10.0.0.3", "C:\\Users\\a> ftp 10.0.0.3", "PC# f 10.0.0.3", "PC(config)#do ftp 10.0.0.3", "$ ftp 10.0.0.3"]) {
    const {pc} = lab();
    assert.equal(pc.exec(line).signInFailed, 2, line);
  }
  for (const line of ["PC> ipconfig", "ipconfig > x", "echo ftp > x"]) assert.equal(lab().pc.exec(line).signInFailed, undefined, line);
});

test("ftp HOST typed at a prompt that does not open it is a failed try", () => {
  for (const open of [pc => pc.exec("nslookup"), signIn]) {
    const {pc} = lab();
    open(pc);
    const prompt = pc.prompt();
    for (const line of ["ftp 10.0.0.2", "f files.test"]) assert.equal(pc.exec(line).signInFailed, 2, prompt + line);
    assert.equal(pc.prompt(), prompt);
    assert.equal(pc.exec("ftp").signInFailed, undefined, "a lone word may be a name to look up");
  }
});

test("a wrong password says the lines behind it are not to run; an empty line at Username: just asks again", () => {
  const {pc} = lab();
  pc.exec("ftp 10.0.0.2");
  for (const line of ["", "   "]) {
    const r = pc.exec(line);
    assert.deepEqual([r.output, r.signInFailed, pc.prompt()], ["", undefined, "Username: "]);
  }
  pc.exec("ann");
  const r = pc.exec("wrong");
  assert.match(r.output, /530/);
  assert.equal(r.signInFailed, 2);
  assert.equal(pc.prompt(), "Username: ");
  pc.exec("ann");
  assert.equal(pc.exec("demo").signInFailed, undefined);
  assert.equal(pc.prompt(), "ftp> ");
});

test("a mistyped one-line ftp keeps no password", () => {
  const {backend, pc} = lab(), server = createSession(backend, "S", {mode: "config"});
  for (const line of ["ftp 10.0.0.2 passive ann Sekr3t lss", "f 10.0.0.2 passive ann Sekr3t", "ftp 10.0.0.2 ann Sekr3t", "ftp 10.0.0.2 pasive ann Sekr3t ls",
    "do ftp 10.0.0.2 passive ann Sekr3t ls", "ftp ann:Sekr3t@10.0.0.2", "ftp 10.0.0.2 passive ann Sekr3t get ../x", "PC> ftp 10.0.0.2 passive ann Sekr3t ls"]) {
    const r = pc.exec(line);
    assert.doesNotMatch(pc.history.join("\n") + JSON.stringify(r.json ?? ""), /Sekr3t/, line);
  }
  for (const line of ["ftp usr ann Sekr3t", "ftp user ann Sekr3t more", "ftp user ann Sekr3t"]) {
    server.exec(line);
    assert.doesNotMatch(server.history.join("\n"), /Sekr3t/, line);
  }
  pc.exec("ftp 10.0.0.2 21");
  pc.exec("ftp 10.0.0.2");
  assert.deepEqual(pc.history.slice(-1), ["ftp 10.0.0.2"]);
});

test("which lines a Command Prompt hands to the console", () => {
  for (const line of ["ftp h", "f h", "do ftp h", "ftp h > x", "ftp ann@h", "ftp", "nslookup", "nsl", "nslookup > x", "PC> ftp h", "PC> nslookup"])
    assert.ok(startsClient(line), line);
  for (const line of ["ftp h passive ann demo ls", "nslookup files.test", "ipconfig", "dir", "", "firewall", "ping 10.0.0.1"])
    assert.ok(!startsClient(line), line);
});

test("leaving the sign-in on purpose is not a failure", () => {
  const {pc} = lab();
  for (const line of ["quit", "bye", "\x03"]) {
    pc.exec("ftp 10.0.0.2");
    assert.equal(pc.exec(line).signInFailed, undefined, JSON.stringify(line));
    assert.equal(pc.toolActive, false);
  }
});

test("a sign-in cut off part way says how many of its lines may still follow", () => {
  for (const [typed, left] of [[[], 1], [["ann"], 0]]) {
    const {backend, pc} = lab();
    pc.exec("ftp 10.0.0.2");
    for (const line of typed) pc.exec(line);
    const shut = createSession(backend, "S", {mode: "config"});
    shut.exec("interface eth0"); shut.exec("shutdown");
    const r = pc.exec("demo");
    assert.equal(pc.toolActive, false, r.output);
    assert.equal(r.signInFailed, left);
  }
});

for (const [step, typed, left] of [["Username", [], 1], ["Password", ["ann"], 0]]) {
  test(`a restart while at ${step}: keeps the typed line away from the PC`, () => {
    const {backend, pc} = lab();
    pc.exec("ftp 10.0.0.2");
    for (const line of typed) pc.exec(line);
    backend.power("PC", false); backend.power("PC", true);
    assert.equal(pc.prompt(), "PC>");
    assert.equal(pc.hiddenInput, true);
    const r = pc.exec("restartInput");
    assert.match(r.output, /restarted/);
    assert.doesNotMatch(r.output, /restartInput/);
    assert.equal(r.changed, null);
    assert.equal(r.signInFailed, left);
    assert.ok(!pc.history.includes("restartInput"));
    assert.equal(pc.hiddenInput, false);
  });
}

test("only the password is hidden, and ftp HOST alone is recalled", () => {
  const {pc} = lab();
  const greeting = pc.exec("ftp 10.0.0.2").output.split("\n");
  assert.deepEqual(greeting, ["220 FTP ready", "To leave, type quit or press Ctrl+C."]);
  assert.equal(pc.hiddenInput, false);
  pc.exec("ann");
  assert.equal(pc.hiddenInput, true);
  pc.exec("demo");
  assert.equal(pc.hiddenInput, false);
  for (const line of ["ls", "get a.txt", "?", "quit"]) pc.exec(line);
  assert.deepEqual(pc.history, ["ftp 10.0.0.2"]);
});

for (const [name, leave] of [["Ctrl+C", pc => pc.abort()], ["closing the console", pc => pc.close()], ["quit", pc => pc.exec("quit")]]) {
  for (const [at, open] of [["ftp>", signIn], ["Username:", pc => pc.exec("ftp 10.0.0.2")]]) {
    test(`${name} at ${at} closes the connection with the clock stopped`, () => {
      const {pc, server} = lab();
      open(pc);
      assert.ok(connected(server));
      leave(pc);
      assert.ok(!connected(server), server.exec("netstat").output);
    });
  }
}

test("an empty line at ftp> prints nothing and a bad file name gets a sentence", () => {
  const {pc} = lab();
  signIn(pc);
  assert.equal(pc.exec("").output, "");
  assert.equal(pc.exec("   ").output, "");
  for (const line of ["get ../x", "delete a/b", "rename a.txt ../b", "put ../x"])
    assert.equal(pc.exec(line).output, "% Use a file name with letters, numbers, dots, dashes or underscores.", line);
  assert.equal(pc.prompt(), "ftp> ");
});

test("nslookup: reverse lookups whatever the type, server by name, quit", () => {
  const {pc} = lab();
  pc.exec("nslookup");
  for (const type of ["a", "aaaa", "mx"]) {
    pc.exec("set type=" + type);
    assert.match(pc.exec("10.0.0.2").output, /files\.test/, type);
  }
  assert.match(pc.exec("server files.test").output, /^Server: 10\.0\.0\.2$/);
  assert.match(pc.exec("server nobody.test").output, /\*\*\*/);
  pc.exec("set type=a");
  assert.match(pc.exec("files.test").output, /Server: +10\.0\.0\.2/, "a name that does not resolve keeps the server");
  assert.match(pc.exec("server 2001:db8::53").output, /^Server: 2001:db8::53$/);
  assert.equal(pc.exec("quit").output, "");
  assert.equal(pc.prompt(), "PC>");
});

const BIN = fileURLToPath(new URL("../bin/opr-cli.mjs", import.meta.url));
const SPEC = fileURLToPath(new URL("../../examples/routed-lan-dns/spec.json", import.meta.url));

// A terminal of its own, so that the command line sees keys and pastes as it does at a keyboard.
const TERMINAL = `
import os, pty, sys, time, select, json
steps = json.loads(sys.argv[1])
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[2], sys.argv[2:])
out = b""
def wait(pattern, limit):
    global out
    start, end = len(out), time.time() + limit
    quiet = time.time()
    while time.time() < end:
        r = select.select([fd], [], [], 0.05)[0]
        if r:
            try: data = os.read(fd, 4096)
            except OSError: return
            if not data: return
            out += data
            quiet = time.time()
        elif len(out) > start and time.time() - quiet > 0.6: return
wait(None, 20)
for keys in steps:
    os.write(fd, keys.encode())
    wait(None, 8)
os.kill(pid, 9)
os.waitpid(pid, 0)
sys.stdout.buffer.write(out)
`;
// Two hosts, one of them with an FTP account, for the sign-ins that get as far as a password.
const SERVED = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "opr-ftp-")), "spec.json");
fs.writeFileSync(SERVED, JSON.stringify({version: 1, nodes: [{name: "PC1", kind: "host", ifaces: {eth0: "10.0.0.1/24"}},
  {name: "S", kind: "server", ifaces: {eth0: "10.0.0.2/24"}, services: {ftp: {users: {ann: "demo"}}}}], links: [["PC1:eth0", "S:eth0"]]}));
function terminal(steps, spec = SPEC) {
  const r = spawnSync("python3", ["-I", "-c", TERMINAL, JSON.stringify(steps), process.execPath, BIN, spec, "PC1", "--no-clock"], {encoding: "utf8", timeout: 90000});
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.replace(/\x1b\[[0-9;?]*[A-Za-z~]/g, "").replaceAll("\r", "");
}
const UP = "\x1b[A", noPty = process.platform === "win32" && "needs a Unix terminal";

test("terminal: a wrong password or a blank line in a paste never puts the password on the screen", {skip: noPty}, () => {
  for (const block of ["ftp 10.0.0.2\rann\rwrong\rprivateInput\r", "ftp 10.0.0.2\r\rann\rprivateInput\r"]) {
    const out = terminal([`\x1b[200~${block}\x1b[201~`, UP + UP], SERVED);
    assert.match(out, /530/);
    assert.doesNotMatch(out, /privateInput/, out);
  }
});

for (const [name, open, close] of [["bracketed", "\x1b[200~", "\x1b[201~"], ["plain", "", ""]]) {
  test(`terminal, ${name} paste: the rest is not run after a failed sign-in`, {skip: noPty}, () => {
    for (const line of ["ft 10.1.0.53", "ftp 10.1.0.53 > x"]) {
      const out = terminal([`${open}${line}\rprivateUser\rprivateInput\ripconfig\r${close}`, UP + UP + UP, "\x15netstat\r"]);
      assert.doesNotMatch(out, /privateUser|privateInput/);
      assert.equal(out.split("The rest of the paste was not run.").length, 2, out);
      assert.doesNotMatch(out, /IPv4|inet /, "ipconfig was not run");
      assert.match(out, /Proto/, "a line typed afterwards runs");
    }
  });
}

test("terminal: a paste split over several reads is still dropped to its end", {skip: noPty}, () => {
  const out = terminal(["\x1b[200~ftp 10.1.0.53\rann", "\rprivateInput\r", "ipconfig\r\x1b[201~", "netstat\r"]);
  assert.doesNotMatch(out, /privateInput/);
  assert.match(out, /Proto/);
});

test("terminal: typed lines after a failed ftp work, and a paste that ends with ftp says nothing extra", {skip: noPty}, () => {
  const out = terminal(["ftp 10.1.0.53\r", "netstat\r", "\x1b[200~ftp 10.1.0.53\r\n\x1b[201~", "netstat\r"]);
  assert.doesNotMatch(out, /rest of the paste/);
  assert.equal(out.split("Proto").length, 3, out);
});

function batch(lines, ...args) {
  const r = spawnSync(process.execPath, [BIN, SPEC, "PC1", "--json", ...args], {input: lines.join("\n") + "\n", encoding: "utf8", timeout: 60000});
  return {...r, results: JSON.parse(r.stdout)};
}

test("batch input does not count blank lines among the two it skips", () => {
  const r = batch(["ftp 10.1.0.53", "", "privateUser", "  ", "privateInput", "ipconfig"]);
  assert.doesNotMatch(r.stdout, /privateUser|privateInput/);
  assert.deepEqual(r.results.map(x => x.command).filter(Boolean), ["ftp 10.1.0.53", "ipconfig"]);
});

test("batch input ends a sign-in that had a wrong password, so a later line is not printed as a user name", () => {
  const r = spawnSync(process.execPath, [BIN, SERVED, "PC1", "--json"], {input: "ftp 10.0.0.2\nann\nwrong\nprivateUser\n\nprivateInput\nipconfig\n", encoding: "utf8", timeout: 60000});
  assert.doesNotMatch(r.stdout, /privateUser|privateInput/);
  assert.equal(JSON.parse(r.stdout).at(-1).command, "ipconfig");
  assert.equal(r.status, 1);
});

test("batch input skips up to two lines after a failed ftp, then goes on", () => {
  const r = batch(["ft 10.1.0.53", "privateUser", "privateInput", "ipconfig"]);
  assert.doesNotMatch(r.stdout, /privateUser|privateInput/);
  assert.deepEqual(r.results.map(x => x.command).filter(Boolean), ["ft 10.1.0.53", "ipconfig"]);
  assert.equal(r.results.filter(x => x.output === "The rest of the paste was not run.").length, 1);
  assert.equal(r.status, 1);
  const last = batch(["ftp 10.1.0.53"]);
  assert.doesNotMatch(last.stdout, /rest of the paste/);
});


test("a blocked FTP data connection is explained in a sentence, at the prompt and for a one-line command", () => {
  const b = engineBackend({version: 1, nodes: [
    {name: "PC", kind: "host", ifaces: {eth0: "10.0.0.2/24"}, gw: "10.0.0.1"},
    {name: "R", kind: "router", ifaces: {eth0: "10.0.0.1/24", eth1: "10.0.1.1/24"},
      acl: {lists: {CTRL: [{action: "permit", proto: "tcp", dport: 21}, {action: "deny"}]}, bind: {eth0: {in: "CTRL"}}}},
    {name: "S", kind: "server", ifaces: {eth0: "10.0.1.2/24"}, gw: "10.0.1.1", services: {ftp: {users: {ann: "demo"}}}}
  ], links: [["PC:eth0", "R:eth0"], ["R:eth1", "S:eth0"]]});
  const why = "% The FTP data connection failed: a firewall or an access list on the way may be blocking it.";
  const pc = createSession(b, "PC");
  for (const line of ["ftp 10.0.1.2", "ann", "demo"]) pc.exec(line);
  assert.equal(pc.prompt(), "ftp> ");
  assert.equal(pc.exec("ls").output, why + " You are still signed in.");
  assert.equal(pc.prompt(), "ftp> ");
  pc.exec("quit");
  assert.equal(pc.exec("ftp 10.0.1.2 passive ann demo ls").output, why);
  // Active mode: the server opens the data connection from port 20, and says 425 when it cannot.
  const active = engineBackend({...b.spec(), nodes: b.spec().nodes.map(n => n.name === "R" ? {...n,
    acl: {lists: {DATA: [{action: "deny", proto: "tcp", sport: 20}, {action: "permit"}]}, bind: {eth1: {in: "DATA"}}}} : n)});
  assert.equal(createSession(active, "PC").exec("ftp 10.0.1.2 active ann demo ls").output, why);
});
