// `ftp rights` on a server, and delete and rename from a PC's prompt.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {validateSpec} from "../../engine/src/spec.js";

function lab() {
  const backend = engineBackend({version: 1, nodes: [{name: "PC", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "S", kind: "server", ifaces: {eth0: "10.0.0.2/24"}}],
    links: [["PC:eth0", "S:eth0"]]});
  const server = createSession(backend, "S", {mode: "config"}), pc = createSession(backend, "PC");
  const ok = line => { const out = server.exec(line).output; assert.doesNotMatch(out, /^%/m, line); return out; };
  ok("ftp user ana Secret1");
  ok("ftp file a.txt %22one%22");
  return {backend, server, ok, ftp: what => pc.exec(`ftp 10.0.0.2 passive ana Secret1 ${what}`).output};
}
const ftpOf = backend => backend.spec().nodes.find(n => n.name === "S").services.ftp;

test("rights are set, shown in the configuration, obeyed and removed", () => {
  const {backend, server, ok, ftp} = lab();
  ok("ftp rights ana read,list");
  assert.deepEqual(ftpOf(backend).rights, {ana: ["read", "list"]});
  assert.match(server.exec("do show running-config").output, /^ftp rights ana read,list$/m);
  assert.equal(ftp("ls"), "a.txt");
  assert.equal(ftp("get a.txt"), "one");
  assert.equal(ftp("delete a.txt"), "% 550 Permission denied");
  assert.equal(ftp("rename a.txt b.txt"), "% 550 Permission denied");
  ok("ftp rights ana all");
  assert.equal(ftpOf(backend).rights, undefined);
  assert.equal(ftp("rename a.txt b.txt"), "Renamed a.txt to b.txt");
  assert.equal(ftp("delete b.txt"), "Deleted b.txt");
  ok("ftp rights ana none");
  assert.equal(ftp("ls"), "% 550 Permission denied");
  ok("no ftp rights ana");
  assert.equal(ftp("ls"), "No files");
  assert.deepEqual(validateSpec(backend.spec()).errors, []);
});

test("an unknown account or right is refused, and removing an account forgets its rights", () => {
  const {backend, server, ok} = lab();
  assert.match(server.exec("ftp rights bob read").output, /^% There is no account called bob/);
  assert.match(server.exec("ftp rights ana read,fly").output, /% Invalid/);
  ok("ftp rights ana list");
  ok("ftp user ana Other2");
  assert.deepEqual(ftpOf(backend).rights, {ana: ["list"]}, "a new password keeps the rights");
  ok("no ftp user ana");
  assert.equal(ftpOf(backend).rights, undefined);
});

test("interactive FTP keeps one control connection, retries login and transfers files", () => {
  const {backend, ok} = lab();
  ok("ftp rights ana read,list,write,rename");
  const pc = createSession(backend, "PC"), other = createSession(backend, "PC");
  const send = line => pc.exec(line).output;
  send("ftp 10.0.0.2");
  assert.match(pc.prompt(), /Username/);
  assert.match(other.exec("netstat").output, /:21.*ESTABLISHED/);
  send("ana");
  assert.ok(pc.hiddenInput);
  assert.match(send("wrong"), /530/);
  send("ana");
  send("Secret1");
  assert.equal(pc.prompt().trim(), "ftp>");
  assert.equal(send("dir"), "a.txt");
  assert.equal(send("get a.txt"), "one");
  assert.match(send("rename a.txt b.txt"), /Renamed/);
  assert.match(send("get a.txt"), /550/);
  assert.match(send("put a.txt"), /Uploaded/);
  assert.match(send("delete b.txt"), /denied/);
  assert.equal(send("ls"), "a.txt\nb.txt");
  send("bye");
  assert.equal(pc.prompt(), "PC>");
  assert.doesNotMatch(other.exec("netstat").output, /:21.*ESTABLISHED/);
  assert.doesNotMatch(pc.history.join(" "), /Secret1|wrong/);
});

test("nslookup without a default server explains how to proceed and can be cancelled", () => {
  const pc = createSession(lab().backend, "PC");
  assert.match(pc.exec("nslookup").output, /no .*server/i);
  assert.equal(pc.prompt().trim(), ">");
  assert.ok(pc.abort());
  assert.equal(pc.prompt(), "PC>");
});

for (const exit of ["quit", "bye", "abort", "close"]) test("FTP at Username leaves with " + exit, () => {
  const {backend, server} = lab(), pc = createSession(backend, "PC");
  pc.exec("ftp 10.0.0.2");
  if (exit === "abort" || exit === "close") pc[exit]();
  else pc.exec(exit);
  assert.equal(pc.toolActive, false);
  assert.doesNotMatch(server.exec("do netstat").output, /:21.*ESTABLISHED/);
});

test("FTP greeting, recall and file hints", () => {
  const pc = createSession(lab().backend, "PC");
  assert.match(pc.exec("ftp 10.0.0.2").output, /Ctrl\+C/);
  pc.exec("ana"); pc.exec("Secret1");
  assert.equal(pc.exec("").output, "");
  assert.match(pc.exec("get ../x").output, /file name/i);
  assert.deepEqual(pc.history, ["ftp 10.0.0.2"]);
});

test("a failed do ftp protects both login fields", () => {
  const pc = createSession(lab().backend, "PC", {mode: "config"});
  assert.equal(pc.exec("do ftp 10.0.0.99").discardLogin, 2);
  assert.equal(pc.mode, "config");
});
