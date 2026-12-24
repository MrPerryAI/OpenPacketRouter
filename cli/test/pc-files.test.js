// A PC's files at the prompt: echo, type, dir, ren, del, and the files FTP fetches and sends.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {validateSpec} from "../../engine/src/spec.js";

function lab(pcFiles) {
  const backend = engineBackend({version: 1, nodes: [{name: "PC", kind: "host", ifaces: {eth0: "10.0.0.1/24"}, ...(pcFiles ? {pcFiles} : {})}, {name: "S", kind: "server", ifaces: {eth0: "10.0.0.2/24"},
    services: {ftp: {users: {ana: "Secret1"}, files: {"menu.txt": "soup\n", "logo.bin": {hex: "ff00fe"}}}}}], links: [["PC:eth0", "S:eth0"]]});
  const pc = createSession(backend, "PC");
  return {backend, run: line => pc.exec(line).output, files: () => backend.spec().nodes.find(n => n.name === "PC").pcFiles,
    ftp: what => pc.exec(`ftp 10.0.0.2 passive ana Secret1 ${what}`).output};
}

test("echo writes a file, type and dir show it, ren and del change it", () => {
  const {run, files, backend} = lab();
  assert.equal(run("echo Meet in Room 12 > note.txt"), "");
  assert.deepEqual(files(), {"note.txt": "Meet in Room 12"});
  assert.equal(run("type note.txt"), "Meet in Room 12");
  assert.equal(run("ren note.txt room.txt"), "");
  assert.equal(run("dir"), "room.txt");
  assert.equal(run("del room.txt"), "");
  assert.equal(files(), undefined);
  assert.match(run("del room.txt"), /There is no file called room\.txt/);
  assert.match(run("ren room.txt x.txt"), /There is no file/);
  assert.deepEqual(validateSpec(backend.spec()).errors, []);
});

test("a file written at the prompt is one FTP can send", () => {
  const {run, ftp} = lab({"old.txt": "kept with the project"});
  run("echo from the PC > up.txt");
  assert.equal(ftp("put up.txt"), "Uploaded 11 bytes");
  assert.equal(ftp("get up.txt"), "from the PC");
  assert.equal(ftp("put old.txt"), "Uploaded 21 bytes");
});

test("fetched files are listed with the rest, and editing one keeps the new text", () => {
  const {run, ftp, files} = lab();
  ftp("get menu.txt"); ftp("get logo.bin");
  assert.equal(run("dir"), "logo.bin\nmenu.txt");
  assert.equal(run("type menu.txt"), "soup\n");
  assert.match(run("type logo.bin"), /logo\.bin is not a text file/);
  assert.equal(files(), undefined, "fetching does not change the project");
  run("echo bread > menu.txt");
  assert.equal(run("type menu.txt"), "bread");
  ftp("put menu.txt");
  assert.equal(ftp("get menu.txt"), "bread");
  run("ren logo.bin pic.bin");
  assert.equal(run("dir"), "menu.txt\npic.bin");
  run("del pic.bin"); run("del menu.txt");
  assert.match(run("dir"), /^No files/);
});

test("ren will not take the name of another file, as on Windows", () => {
  const {run, ftp} = lab({"a.txt": "first", "b.txt": "second"});
  assert.match(run("ren a.txt b.txt"), /There is already a file called b\.txt/);
  assert.equal(run("type a.txt"), "first");
  assert.equal(run("type b.txt"), "second");
  ftp("get menu.txt");
  assert.match(run("ren a.txt menu.txt"), /already a file called menu\.txt/);
  assert.match(run("ren menu.txt b.txt"), /already a file called b\.txt/);
  assert.equal(run("dir"), "a.txt\nb.txt\nmenu.txt");
});

test("a file may have a name that JavaScript objects also use", () => {
  const {run} = lab({"a.txt": "first"});
  assert.equal(run("ren a.txt constructor"), "");
  assert.equal(run("type constructor"), "first");
  assert.match(run("ren toString b.txt"), /There is no file/);
  assert.match(run("del valueOf"), /There is no file/);
  assert.match(run("ren constructor __proto__"), /Choose a file name/);
  assert.match(run("echo x > __proto__"), /Choose a file name/);
  assert.equal(run("dir"), "constructor");
  assert.equal(run("type constructor"), "first");
});

test("a file name with a space is refused when saving, and so is a file that is too long", () => {
  const {run, backend, files} = lab();
  assert.match(run("echo hi > my file.txt"), /^% A file name .*no spaces/);
  assert.match(run("echo hi >"), /^% /);
  assert.equal(files(), undefined);
  assert.equal(run("echo 3 is more than 2"), "3 is more than 2");
  assert.throws(() => backend.writePcFile("PC", "big.txt", "x".repeat(100001)), /100,000 characters/);
  backend.writePcFile("PC", "ok.txt", "x".repeat(100000));
});
