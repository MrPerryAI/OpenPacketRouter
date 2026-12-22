// The commands for server-checked logins, and what a person sees when they sign in.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {blankDevice} from "./helpers.js";

const spec = () => ({version: 1, name: "aaa", nodes: [
  {name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24"}},
  {name: "S1", kind: "switch"},
  {name: "SRV", kind: "server", ifaces: {eth0: "10.0.0.10/24"}},
  {name: "PC", kind: "host", ifaces: {eth0: "10.0.0.2/24"}},
], links: [["R1:eth0", "S1:p1"], ["SRV:eth0", "S1:p2"], ["PC:eth0", "S1:p3"]]});
const enter = (s, lines) => { for (const line of lines) { const out = s.exec(line).output; assert.ok(!out.startsWith("%") && !out.includes("\n%") && !out.includes("^\n"), `${line} -> ${out}`); } };
function setup(extra = []) {
  const b = engineBackend(spec());
  const srv = createSession(b, "SRV", {mode: "config"});
  enter(srv, ["radius server", "radius client 10.0.0.1 secret sharedkey1", "radius user net password serverpass", "radius user net privilege 15",
    "tacacs service", "tacacs client 10.0.0.1 key sharedkey1", "tacacs user net password serverpass", "tacacs user net privilege 15"]);
  const r = createSession(b, "R1", {mode: "priv"});
  enter(r, ["configure terminal", "hostname Edge", "ip domain-name lab.test", "crypto key generate rsa", "username admin secret localpass",
    "aaa new-model", "tacacs server T1", "address ipv4 10.0.0.10", "key sharedkey1", "exit", "radius server R-ONE", "address ipv4 10.0.0.10 auth-port 1812 acct-port 1813", "key sharedkey1", "exit",
    "aaa authentication login default group tacacs+ local", "aaa authorization exec default group tacacs+ local", "aaa accounting exec default start-stop group tacacs+",
    "line vty 0 4", "transport input all", "end", ...extra]);
  return {b, r, srv};
}
const signIn = (s, ...answers) => { let out; for (const a of answers) out = s.exec(a).output; return out; };

test("running-config shows the lists and servers, and replays on a blank device", () => {
  const {b, r} = setup();
  const text = r.exec("show running-config").output;
  for (const line of ["aaa new-model", "aaa authentication login default group tacacs+ local", "aaa authorization exec default group tacacs+ local",
    "aaa accounting exec default start-stop group tacacs+", "tacacs server T1", " address ipv4 10.0.0.10", " key sharedkey1", "radius server R-ONE"]) assert.ok(text.split("\n").includes(line), `${line}\n${text}`);
  const copy = engineBackend(blankDevice(b.spec(), "R1"));
  const s = createSession(copy, "R1", {mode: "config"});
  for (const line of text.split("\n")) if (!/^\s*(!|end$)/.test(line)) assert.doesNotMatch(s.exec(line.trim()).output, /^%/, line);
  assert.equal(createSession(copy, "R1", {mode: "priv"}).exec("show running-config").output, text);
});

test("the older one-line server commands, and password encryption hides the keys", () => {
  const {r} = setup(["configure terminal", "radius-server host 10.0.0.20 auth-port 1645 acct-port 1646 key oldstyle1", "tacacs-server host 10.0.0.21", "tacacs-server key globalkey1",
    "radius-server timeout 2", "radius-server retransmit 1", "ip tacacs source-interface eth0", "service password-encryption", "end"]);
  const text = r.exec("show running-config").output;
  for (const pattern of [/^radius-server host 10\.0\.0\.20 auth-port 1645 acct-port 1646 key 7 [0-9a-f]+$/m, /^tacacs-server host 10\.0\.0\.21$/m, /^tacacs-server key 7 /m,
    /^radius-server timeout 2$/m, /^radius-server retransmit 1$/m, /^ip tacacs source-interface eth0$/m, /^ key 7 /m]) assert.match(text, pattern);
  for (const shown of [text, r.exec("show running-config | json").output]) assert.doesNotMatch(shown, /sharedkey1|oldstyle1|globalkey1/);
  enter(r, ["configure terminal", "no radius-server host 10.0.0.20", "no tacacs-server host 10.0.0.21", "no tacacs-server key", "no radius server R-ONE", "no tacacs server T1", "end"]);
  assert.doesNotMatch(r.exec("show running-config").output, /(radius|tacacs)(-server host| server)/);
});

test("bad lines are refused, and keys are not kept in the history", () => {
  const {r} = setup(["configure terminal"]);
  assert.match(r.exec("aaa authentication login default group ldap").output, /^%|\^/);
  assert.match(r.exec("aaa authentication login default").output, /^%/);
  assert.match(r.exec("no aaa authentication login NOPE").output, /^%/);
  enter(r, ["radius-server key secretkey9", "tacacs server T1", "key secretkey8", "end"]);
  assert.doesNotMatch(r.exec("show history").output, /secretkey/);
});

test("SSH from a PC asks the server, then the local account once the server is unplugged", () => {
  const {b, srv} = setup();
  const pc = () => createSession(b, "PC", {mode: "priv"});
  let s = pc();
  assert.equal(s.exec("ssh -l net 10.0.0.1").output, "");
  assert.match(signIn(s, "serverpass"), /Connected to R1/);
  assert.match(s.prompt(), /#$/, "the server gave privilege 15");
  assert.match(srv.exec("do show accounting log").output, /start.*net.*10\.0\.0\.1/);
  s.exec("exit");
  assert.match(srv.exec("do show accounting log").output, /stop.*net/);
  s = pc(); s.exec("ssh -l admin 10.0.0.1");
  assert.match(signIn(s, "localpass"), /did not match/, "the server refuses a name it does not know: no fallback");
  b.network().setLink("SRV:eth0", false);
  s = pc(); s.exec("ssh -l admin 10.0.0.1");
  assert.match(signIn(s, "localpass"), /Connected to R1/);
  s = pc(); s.exec("telnet 10.0.0.1");
  assert.match(s.prompt(), /^Username:/);
  assert.match(signIn(s, "admin", "localpass"), /Connected to R1/);
});

test("console and enable logins use the lists, and a lockout is real", () => {
  const {b} = setup(["configure terminal", "enable secret en", "aaa authentication login CON group radius", "aaa authentication enable default group radius enable",
    "line console 0", "login authentication CON", "end"]);
  let s = createSession(b, "R1");
  assert.match(s.prompt(), /^Username:/);
  signIn(s, "net", "serverpass");
  assert.match(s.prompt(), /^Edge>$/, "the console is not authorized");
  s.exec("enable");
  assert.match(signIn(s, "serverpass"), /did not match/, "no $enab15$ account on the server: refused, not passed on");
  s = createSession(b, "R1", {mode: "priv"});
  enter(s, ["configure terminal", "line console 0", "login authentication MISSING", "end"]);
  const locked = createSession(b, "R1");
  assert.match(signIn(locked, "admin", "localpass"), /did not match/);
  assert.match(signIn(locked, "admin", "localpass", "admin", "localpass"), /Sign-in stopped/);
});

test("none lets the console straight in; show commands and debug report what happened", () => {
  const {b, r} = setup(["debug aaa authentication", "configure terminal", "aaa authentication login default none", "end"]);
  assert.match(createSession(b, "R1").prompt(), />$/);
  const seen = [];
  r.onMessage(m => seen.push(m.text));
  enter(r, ["configure terminal", "aaa authentication login default group tacacs+ local", "end"]);
  const s = createSession(b, "R1");
  signIn(s, "net", "serverpass");
  assert.match(seen.join("\n"), /trying method tacacs\+/);
  assert.doesNotMatch(seen.join("\n"), /serverpass|sharedkey1/);
  assert.match(r.exec("show tacacs").output, /10\.0\.0\.10/);
  assert.match(r.exec("show tacacs").output, /Accepted +1/);
  const servers = r.exec("show aaa servers").output;
  assert.match(servers, /R-ONE/);
  assert.doesNotMatch(servers, /sharedkey1/);
});

test("username privilege 15 works without a server, and undo removes it", () => {
  const b = engineBackend(spec());
  const r = createSession(b, "R1", {mode: "config"});
  enter(r, ["username admin privilege 15 secret localpass", "line console 0", "login local", "end"]);
  const s = createSession(b, "R1");
  signIn(s, "admin", "localpass");
  assert.match(s.prompt(), /#$/);
  assert.match(createSession(b, "R1", {mode: "priv"}).exec("show running-config").output, /^username admin privilege 15 secret digest /m);
  enter(createSession(b, "R1", {mode: "config"}), ["no username admin"]);
  assert.doesNotMatch(createSession(b, "R1", {mode: "priv"}).exec("show running-config").output, /privilege|admin/);
});
