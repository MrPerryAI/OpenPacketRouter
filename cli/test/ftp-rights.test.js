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
