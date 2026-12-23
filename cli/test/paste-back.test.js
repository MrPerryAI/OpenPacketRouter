// What `show running-config` prints can be pasted into the same device: nothing changes and no line is refused. Every device of every example and lab.
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {isPlainBox} from "../../engine/src/models.js";
import {allSpecs, canon, ROOT} from "./helpers.js";

/** Paste `text` into the device from configuration mode; returns the refused lines. */
function paste(session, text) {
  const refused = [];
  for (const line of text.split("\n")) {
    if (/^\s*(!|end$)/.test(line) || !line.trim()) continue;
    const out = session.exec(line.trim()).output;
    if (out.startsWith("%") || out.includes("\n%")) refused.push(`${line.trim()} -> ${out}`);
  }
  return refused;
}

/** Where two specs differ, as short paths. */
function changes(a, b, path = "") {
  if (Object.is(a, b)) return [];
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return [`${path}: ${JSON.stringify(a)?.slice(0, 100)} -> ${JSON.stringify(b)?.slice(0, 100)}`];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(k => changes(a[k], b[k], `${path}.${k}`));
}

/** Paste every device's running configuration back into it; returns what went wrong. */
function pasteBack(fresh) {
  const problems = [];
  for (const node of fresh().spec().nodes) {
    if (isPlainBox(node.kind)) continue;   // a hub, a modem or the provider's network has no console to paste into
    const backend = fresh();
    const show = () => createSession(backend, node.name, {mode: "priv"}).exec("show running-config").output;
    const text = show(), before = backend.spec();   // after show: it is what writes down the sticky addresses a port has learned
    for (const refused of paste(createSession(backend, node.name, {mode: "config"}), text)) problems.push(`${node.name}: ${refused}`);
    const after = backend.spec(), same = s => ({...s, nodes: s.nodes.map(canon)});   // an area written 1 or "0.0.0.1" is the same area
    for (const line of changes(same(before), same(after))) problems.push(`${node.name}: changed ${line}`);
    if (show() !== text) problems.push(`${node.name}: the running configuration reads differently`);
  }
  return problems;
}
const none = problems => assert.deepEqual(problems, [], problems.join("\n"));

for (const {file, spec} of allSpecs()) test(`paste back: ${file}`, () => none(pasteBack(() => engineBackend(spec))));

// The course labs as a student leaves them: the start file with the finished configuration typed in.
for (const id of fs.readdirSync(path.join(ROOT, "examples")).filter(id => fs.existsSync(path.join(ROOT, "examples", id, "answer.cfg"))).sort()) {
  test(`paste back, finished lab: ${id}`, () => {
    const dir = path.join(ROOT, "examples", id), {spec} = JSON.parse(fs.readFileSync(path.join(dir, `${id}.opr`), "utf8"));
    const sections = fs.readFileSync(path.join(dir, "answer.cfg"), "utf8").split(/^! ===== (\S+) =====$/m).slice(1);
    none(pasteBack(() => {
      const backend = engineBackend(spec);
      for (let i = 0; i < sections.length; i += 2) paste(createSession(backend, sections[i], {mode: "config"}), sections[i + 1]);
      return backend;
    }));
  });
}

test("pasting an access list entry again changes nothing, with or without its number", () => {
  const lab = {version: 1, name: "acl", nodes: [{name: "R", kind: "router", ifaces: {eth0: "10.0.0.1/24"}}, {name: "H", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}], links: [["R:eth0", "H:eth0", 1]]};
  const backend = engineBackend(lab), s = createSession(backend, "R", {mode: "config"});
  const run = line => s.exec(line).output;
  for (const line of ["ip access-list extended WEB", "permit tcp any any:80", "deny ip any any"]) assert.equal(run(line), "", line);
  const once = backend.spec();
  for (const line of ["permit tcp any any:80", "10 permit tcp any any:80", "50 permit tcp any any:80", "20 deny ip any any"]) assert.equal(run(line), "", line);
  assert.deepEqual(backend.spec(), once);
  assert.match(run("10 permit ip any any"), /already used/);
  for (const line of ["exit", "access-list 10 permit 10.0.0.0 0.0.0.255", "access-list 10 permit 10.0.0.0 0.0.0.255"]) assert.equal(run(line), "", line);
  assert.equal(backend.spec().nodes[0].acl.lists["10"].length, 1);
});

test("every address-server setting the command line accepts is in the running configuration", () => {
  for (const {spec} of allSpecs().filter(x => x.file.startsWith("examples/dhcp"))) for (const node of engineBackend(spec).spec().nodes.filter(n => n.kind === "router")) {
    const backend = engineBackend(spec), s = createSession(backend, node.name, {mode: "config"});
    assert.equal(s.exec("ip dhcp conflict logging").output, "");
    assert.equal(s.exec("ip dhcp ping packets 4").output, "");
    assert.equal(s.exec("ip dhcp excluded-address 192.0.2.1 192.0.2.9").output, "");
    const text = createSession(backend, node.name, {mode: "priv"}).exec("show running-config").output;
    assert.match(text, /^ip dhcp ping packets 4$/m);
    assert.match(text, /^ip dhcp excluded-address 192\.0\.2\.1 192\.0\.2\.9$/m);
    assert.deepEqual(paste(s, text), []);
  }
});
