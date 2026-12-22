// Practice checks (cli/src/checks.js): what each kind says when it passes and fails, that running them never changes the network,
// and that a broken or hostile check gets a plain message.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {runPracticeChecks, checkProblem, CHECK_KINDS, MAX_CHECKS} from "../src/checks.js";
import {validateSpec} from "../../engine/src/spec.js";

const CLI = fileURLToPath(new URL("../bin/opr-cli.mjs", import.meta.url));
const lan = () => ({version: 1, name: "LAN", nodes: [
  {name: "PC1", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.1/24"}},
  {name: "PC2", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.2/24"}},
  {name: "SRV", kind: "server", ifaces: {eth0: "10.0.0.10/24"}, services: {tcp: {"80": "http"}, http: {"/": "hi\n"}, dns: {"files.lab": "10.0.0.10"}}},
  {name: "SW1", kind: "switch", model: "S8", vlanDb: {"10": {name: "Sales"}, "20": {}}, vlans: {"FastEthernet0/1": {mode: "access", access: 10}, "FastEthernet0/2": {mode: "access", access: 10}, "FastEthernet0/3": {mode: "access", access: 10}, "FastEthernet0/8": {mode: "trunk", trunk: [10, 20]}}},
], links: [["PC1:FastEthernet0", "SW1:FastEthernet0/1"], ["PC2:FastEthernet0", "SW1:FastEthernet0/2"], ["SRV:eth0", "SW1:FastEthernet0/3"]]});

const one = (check, spec = lan(), opts) => runPracticeChecks({...spec, checks: [check]}, opts)[0];
const done = (check, spec) => { const r = one(check, spec); assert.equal(r.status, "done", `${JSON.stringify(check)}: ${r.seen}`); return r; };
const notYet = (check, seen, spec) => { const r = one(check, spec); assert.equal(r.status, "no", `${JSON.stringify(check)}: ${r.status} ${r.seen}`); assert.match(r.seen, seen); return r; };

test("a ping that must work, by address, device name and DNS name", () => {
  done({type: "ping", text: "PC1 reaches PC2", from: "PC1", to: "10.0.0.2"});
  done({type: "ping", text: "x", from: "PC1", to: "PC2"});
  const spec = lan(); spec.nodes[0].nameServer = "10.0.0.10";
  done({type: "ping", text: "x", from: "PC1", to: "files.lab"}, spec);
  notYet({type: "ping", text: "x", from: "PC1", to: "10.0.0.99"}, /No reply from 10\.0\.0\.99/);
});

test("a ping that must fail needs a real address to fail against", () => {
  notYet({type: "ping", text: "x", from: "PC1", to: "10.0.0.2", reach: false}, /10\.0\.0\.2 replied/);
  notYet({type: "ping", text: "x", from: "PC1", to: "10.0.0.99", reach: false}, /No device has 10\.0\.0\.99/);
  const split = lan(); split.nodes[3].vlans["FastEthernet0/2"].access = 20;
  done({type: "ping", text: "x", from: "PC1", to: "10.0.0.2", reach: false}, split);
  const bare = lan(); delete bare.nodes[0].ifaces.FastEthernet0;
  bare.nodes[0].ifaces = {FastEthernet0: null};
  notYet({type: "ping", text: "x", from: "PC1", to: "10.0.0.2", reach: false}, /PC1 has no IP address/, bare);
});

test("a device with no address is told so before anything is sent", () => {
  const bare = lan(); bare.nodes[0].ifaces = {FastEthernet0: null};
  notYet({type: "ping", text: "x", from: "PC1", to: "10.0.0.2"}, /PC1 has no IP address yet/, bare);
  notYet({type: "connect", text: "x", from: "PC1", to: "10.0.0.10", port: 80}, /PC1 has no IP address yet/, bare);
});

test("a connection that must work or must not", () => {
  done({type: "connect", text: "x", from: "PC1", to: "10.0.0.10", port: 80});
  notYet({type: "connect", text: "x", from: "PC1", to: "10.0.0.10", port: 22}, /refused the connection on port 22/);
  done({type: "connect", text: "x", from: "PC1", to: "SRV", port: 22, reach: false});
  notYet({type: "connect", text: "x", from: "PC1", to: "10.0.0.10", port: 80, reach: false}, /accepted the connection on port 80/);
});

test("a name lookup", () => {
  const spec = lan(); spec.nodes[0].nameServer = "10.0.0.10";
  done({type: "lookup", text: "x", from: "PC1", name: "files.lab"}, spec);
  notYet({type: "lookup", text: "x", from: "PC1", name: "nope.lab"}, /nope\.lab/, spec);
  notYet({type: "lookup", text: "x", from: "PC1", name: "files.lab", address: "10.0.0.77"}, /is 10\.0\.0\.10/, spec);
});

test("addresses, VLANs and trunks in the running state", () => {
  done({type: "address", text: "x", device: "PC1", address: "10.0.0.1/24"});
  done({type: "address", text: "x", device: "PC1"});
  notYet({type: "address", text: "x", device: "PC1", address: "10.0.0.5"}, /PC1 has 10\.0\.0\.1\/24/);
  notYet({type: "address", text: "x", device: "PC1", dhcp: true}, /was typed in|not.*DHCP/);
  done({type: "vlan", text: "x", device: "SW1", vlan: 10, name: "sales"});
  notYet({type: "vlan", text: "x", device: "SW1", vlan: 30}, /no VLAN 30/);
  notYet({type: "vlan", text: "x", device: "SW1", vlan: 10, name: "Office"}, /named Sales/);
  done({type: "access", text: "x", device: "SW1", port: "fa0/1", vlan: 10});
  notYet({type: "access", text: "x", device: "SW1", port: "Fa0/4", vlan: 10}, /FastEthernet0\/4 is in VLAN 1/);
  notYet({type: "access", text: "x", device: "SW1", port: "Fa0/8", vlan: 10}, /is a trunk/);
  done({type: "trunk", text: "x", device: "SW1", port: "Fa0/8", vlans: "10,20"}, {...lan(), links: [...lan().links, ["SW1:FastEthernet0/8", "SW2:p1"]], nodes: [...lan().nodes, {name: "SW2", kind: "switch", vlans: {p1: {mode: "trunk"}}}]});
  notYet({type: "trunk", text: "x", device: "SW1", port: "Fa0/1"}, /not a trunk/);
});

test("ports, routes, neighbors and configuration lines", () => {
  done({type: "port", text: "x", device: "SW1", port: "Fa0/1", state: "up"});
  notYet({type: "port", text: "x", device: "SW1", port: "Fa0/4", state: "up"}, /FastEthernet0\/4 is down/);
  const routed = {version: 1, nodes: [
    {name: "R1", kind: "router", ifaces: {a: "10.0.0.1/24"}, ospf: {routerId: "1.1.1.1", networks: ["a"]}, routes: [["192.168.9.0/24", "10.0.0.2"]]},
    {name: "R2", kind: "router", ifaces: {a: "10.0.0.2/24"}, ospf: {routerId: "2.2.2.2", networks: ["a"]}},
  ], links: [["R1:a", "R2:a"]]};
  done({type: "route", text: "x", device: "R1", prefix: "192.168.9.0/24", protocol: "static", via: "10.0.0.2"}, routed);
  notYet({type: "route", text: "x", device: "R2", prefix: "192.168.9.0/24"}, /R2 has no route to 192\.168\.9\.0\/24/, routed);
  done({type: "neighbor", text: "x", device: "R1", protocol: "ospf", neighbor: "R2"}, routed);
  notYet({type: "neighbor", text: "x", device: "R1", protocol: "eigrp", neighbor: "R2"}, /no EIGRP neighbor/, routed);
  done({type: "config", text: "x", device: "SW1", under: "interface fa0/1", line: "switchport access vlan 10"});
  done({type: "config", text: "x", device: "SW1", line: "vlan 10"});
  notYet({type: "config", text: "x", device: "SW1", under: "interface fa0/4", line: "switchport access vlan 10"}, /not in SW1's configuration/);
  notYet({type: "config", text: "x", device: "PC1", line: "service password-encryption"}, /PC1's configuration/);
});

test("running checks leaves the project as it was", () => {
  const spec = {...lan(), checks: [{type: "ping", text: "x", from: "PC1", to: "10.0.0.2"}]};
  const before = JSON.stringify(spec), cut = new Set();
  runPracticeChecks(spec, {cut});
  assert.equal(JSON.stringify(spec), before);
  assert.equal(cut.size, 0);
});

test("saving from the console keeps the checks, and printed text carries no control characters", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opr-check-"));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const file = path.join(dir, "n.json"), checks = [{type: "ping", text: "one\u001b[2Jtwo", from: "PC1", to: "a\u001bb"}];
  fs.writeFileSync(file, JSON.stringify({...lan(), checks}));
  const saved = spawnSync("node", [CLI, file, "PC1", "-c", "enable", "-c", "configure terminal", "-c", "hostname LEFT", "-c", "end", "-c", "write"], {encoding: "utf8"});
  assert.equal(saved.status, 0, saved.stdout + saved.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).checks, checks);
  const r = spawnSync("node", [CLI, file, "--check"], {encoding: "utf8"});
  assert.doesNotMatch(r.stdout, /\u001b/);
});

test("an unplugged cable is unplugged on the copy too", () => {
  const r = one({type: "ping", text: "x", from: "PC1", to: "10.0.0.2"}, lan(), {cut: new Set([1])});
  assert.equal(r.status, "no");
});

test("a network that has not finished settling is reported as settling, not as failed", () => {
  const spec = lan();
  spec.nodes[3].stp = {};
  const r = one({type: "ping", text: "x", from: "PC1", to: "10.0.0.2"}, spec, {settleSeconds: 2, extra: []});
  assert.equal(r.status, "wait");
  assert.match(r.seen, /still settling/);
  assert.equal(one({type: "ping", text: "x", from: "PC1", to: "10.0.0.2"}, spec).status, "done");
});

test("broken and hostile checks get a plain message, not a crash", () => {
  const bad = [null, 7, "ping", [], {}, {type: "constructor"}, {type: "__proto__", text: "x"}, {type: "ping"}, {type: "ping", text: "x", from: "NOBODY", to: "10.0.0.2"},
    {type: "ping", text: "x", from: "__proto__", to: "10.0.0.2"}, {type: "ping", text: "x", from: "PC1", to: "y".repeat(5000)}, {type: "connect", text: "x", from: "PC1", to: "PC2", port: 999999},
    {type: "access", text: "x", device: "SW1", port: "nope9", vlan: 1}, {type: "access", text: "x", device: "PC1", port: "Fa0", vlan: 1}, {type: "route", text: "x", device: "PC1", prefix: "banana"},
    {type: "vlan", text: "x", device: "SW1", vlan: "ten"}, {type: "ping", text: {a: 1}, from: "PC1", to: "PC2"}, {type: "ping", text: "x", from: "SW1", to: "PC2"}];
  const results = runPracticeChecks({...lan(), checks: bad});
  assert.equal(results.length, bad.length);
  for (const [i, r] of results.entries()) {
    assert.equal(r.status, "broken", `${JSON.stringify(bad[i])?.slice(0, 80)} -> ${r.status} ${r.seen}`);
    assert.ok(typeof r.text === "string" && r.text.length <= 200);
    assert.doesNotMatch(r.seen, /TypeError|undefined|\[object|node "/);
  }
});

test("a list that is not a list, or far too long", () => {
  for (const checks of [{}, "x", 3]) {
    const [r, ...rest] = runPracticeChecks({...lan(), checks});
    assert.equal(rest.length, 0);
    assert.equal(r.status, "broken");
  }
  const many = runPracticeChecks({...lan(), checks: Array(5000).fill({type: "address", text: "x", device: "PC1"})});
  assert.equal(many.length, MAX_CHECKS + 1);
  assert.equal(many.at(-1).status, "broken");
});

test("a loop that floods forever ends with a message", () => {
  const spec = {version: 1, nodes: [{name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "S1", kind: "switch"}, {name: "S2", kind: "switch"}, {name: "S3", kind: "switch"}],
    links: [["A:eth0", "S1:p1"], ["S1:p2", "S2:p1"], ["S1:p3", "S2:p2"], ["S1:p4", "S3:p1"], ["S2:p3", "S3:p2"], ["S1:p5", "S2:p4"]]};
  const started = Date.now();
  const results = runPracticeChecks({...spec, checks: [{type: "ping", text: "x", from: "A", to: "10.0.0.9"}, {type: "address", text: "y", device: "A"}]});
  assert.ok(Date.now() - started < 30000, "the run must end quickly");
  assert.equal(results[0].status, "no");
  assert.match(results[0].seen, /loop/i);
});

test("every kind says what it needs, and a saved project with checks still loads", () => {
  for (const [name, kind] of Object.entries(CHECK_KINDS)) {
    assert.ok(kind.label && kind.fields.length, name);
    assert.equal(typeof checkProblem({type: name, text: "x"}, lan()), "string", `${name} with nothing filled in`);
  }
  const v = validateSpec({...lan(), checks: [{type: "ping"}]});
  assert.ok(v.ok);
  assert.deepEqual(v.warnings.filter(w => w.path === "$.checks"), []);
});

test("opr-cli --check runs the checks of a network or project file and sets the exit status", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opr-check-"));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const spec = {...lan(), checks: [{type: "ping", text: "PC1 can reach PC2", from: "PC1", to: "10.0.0.2", hint: "Look at the cables."}]};
  const run = (name, value, ...args) => { const file = path.join(dir, name); fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value)); return spawnSync("node", [CLI, file, "--check", ...args], {encoding: "utf8"}); };
  let r = run("a.json", spec);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Done\s+PC1 can reach PC2/);
  const layout = Object.fromEntries(spec.nodes.map((n, i) => [n.name, {x: i * 100, y: 0}]));
  r = run("b.opr", {format: "opr-project", version: 1, spec: {...spec, checks: [{...spec.checks[0], to: "10.0.0.99"}]}, actions: [], layout});
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /Not yet\s+PC1 can reach PC2/);
  assert.match(r.stdout, /No reply from 10\.0\.0\.99/);
  assert.doesNotMatch(r.stdout, /Look at the cables/);
  r = run("b2.json", {...spec, checks: [{...spec.checks[0], to: "10.0.0.99"}]}, "--hints");
  assert.match(r.stdout, /Look at the cables/);
  r = run("c.json", lan());
  assert.equal(r.status, 2);
  assert.match(r.stderr, /has no checks/);
  assert.equal(run("d.json", "{nonsense").status, 2);
  assert.equal(run("e.json", {nodes: 4}).status, 2);
});

test("a file in a device's storage or on its TFTP server", () => {
  const spec = {version: 1, nodes: [{name: "R1", kind: "router", flash: {"image.bin": {size: 2048}}}, {name: "S", kind: "server", services: {tftp: {files: {"r1-confg": "hostname R1\n"}}}}], links: []};
  done({type: "file", text: "x", device: "R1", name: "image.bin"}, spec);
  done({type: "file", text: "x", device: "S", name: "r1-confg"}, spec);
  notYet({type: "file", text: "x", device: "R1", name: "other.bin"}, /R1 has no file called other\.bin/, spec);
  notYet({type: "file", text: "x", device: "S", name: "__proto__"}, /no file/, spec);
});

test("a name lookup can ask a particular server", () => {
  done({type: "lookup", text: "x", from: "PC1", name: "files.lab", server: "10.0.0.10"});
  notYet({type: "lookup", text: "x", from: "PC1", name: "files.lab"}, /could not look up/);
});
