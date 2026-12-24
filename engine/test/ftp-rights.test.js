// What each FTP account may do, and the reply a refused command gets (as vsftpd words its codes).
import test from "node:test";
import assert from "node:assert/strict";
import {Network} from "../src/network.js";
import {ftpAction} from "../src/ftp.js";
import {validateSpec} from "../src/spec.js";

const spec = (rights, extra = {}) => ({
  version: 1,
  nodes: [
    {name: "PC", kind: "host", ifaces: {eth0: "192.0.2.1/24"}, ...extra},
    {name: "S", kind: "server", ifaces: {eth0: "192.0.2.2/24"},
      services: {ftp: {users: {student: "class"}, files: {"a.txt": "one"}, ...(rights ? {rights} : {})}}},
  ],
  links: [["PC:eth0", "S:eth0"]],
});
const run = (net, operation, more = {}, mode = "passive") => ftpAction(net, {src: "PC", dst: "192.0.2.2", user: "student", password: "class", mode, operation, ...more});
const names = net => run(net, "ls").names;

test("an account with no rights listed keeps every right", () => {
  const net = Network.fromSpec(spec());
  assert.deepEqual(names(net), ["a.txt"]);
  assert.equal(run(net, "get", {name: "a.txt"}).file, "one");
  assert.equal(run(net, "put", {name: "b.txt", file: "two"}).ok, true);
  const renamed = run(net, "rename", {name: "b.txt", to: "c.txt"});
  assert.equal(renamed.ok, true);
  assert.deepEqual(renamed.codes.filter(c => c === 350 || c === 250), [350, 250]);
  assert.deepEqual(names(net), ["a.txt", "c.txt"]);
  const gone = run(net, "delete", {name: "c.txt"});
  assert.equal(gone.ok, true);
  assert.ok(gone.codes.includes(250));
  assert.deepEqual(names(net), ["a.txt"]);
});

test("each right refuses only its own commands, with 550 Permission denied", () => {
  const all = ["read", "write", "delete", "rename", "list"];
  const attempts = {list: ["ls", {}], read: ["get", {name: "a.txt"}], write: ["put", {name: "n.txt", file: "x"}], delete: ["delete", {name: "a.txt"}], rename: ["rename", {name: "a.txt", to: "z.txt"}]};
  for (const missing of all) {
    for (const [right, [operation, more]] of Object.entries(attempts)) {
      for (const mode of ["passive", "active"]) {
        const net = Network.fromSpec(spec({student: all.filter(r => r !== missing)}));
        const result = run(net, operation, more, mode);
        if (right === missing) {
          assert.equal(result.ok, false, `${operation} without ${missing}`);
          assert.match(result.error, /^550 Permission denied/);
          assert.deepEqual([...net.node("S").ftpFiles.keys()], ["a.txt"], "nothing changed");
        } else assert.equal(result.ok, true, `${operation} with everything but ${missing}: ${result.error}`);
      }
    }
  }
});

test("a missing file gets a 550 from delete and rename, and the connection is closed", () => {
  const net = Network.fromSpec(spec());
  assert.match(run(net, "delete", {name: "nope"}).error, /^550 /);
  assert.match(run(net, "rename", {name: "nope", to: "x"}).error, /^550 /);
  assert.equal(run(net, "rename", {name: "a.txt"}).ok, false, "a rename needs the new name");
  net.run(net.time + 90);   // past TIME_WAIT
  assert.deepEqual([...net.node("S").tcpConns.values()].map(c => c.state), []);
});

test("the project format checks rights", () => {
  assert.deepEqual(validateSpec(spec({student: []})).errors, []);
  assert.deepEqual(validateSpec(spec({student: ["read", "list"]})).errors, []);
  for (const bad of [{nobody: ["read"]}, {student: ["fly"]}, {student: ["read", "read"]}, {student: "read"}, []])
    assert.notDeepEqual(validateSpec(spec(bad)).errors, [], JSON.stringify(bad));
});

test("put without contents sends a file the PC has saved", () => {
  const net = Network.fromSpec(spec(null, {pcFiles: {"notes.txt": "from the editor"}}));
  assert.equal(run(net, "put", {name: "notes.txt"}).ok, true);
  assert.equal(run(net, "get", {name: "notes.txt"}).file, "from the editor");
});
