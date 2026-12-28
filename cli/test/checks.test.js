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
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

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
  const withDefault = structuredClone(routed);
  withDefault.nodes[1].routes = [["0.0.0.0/0", "10.0.0.1"]];
  notYet({type: "route", text: "x", device: "R2", prefix: "192.168.9.0/24"}, /no route to 192\.168\.9\.0\/24\. Its default route does not count here/, withDefault);
  notYet({type: "route", text: "x", device: "R2", prefix: "192.168.9.0/24", protocol: "ospf"}, /^R2 has no route to 192\.168\.9\.0\/24\.$/, withDefault);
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
  const activity = run("activity.opr", {format: "opr-project", version: 1, spec: {...spec, instructions: "# Try a ping"}, actions: [], layout});
  assert.equal(activity.status, 0, activity.stderr);
  assert.match(activity.stdout, /Done\s+PC1 can reach PC2/);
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

// ---------------------------------------------------------------- must-fail checks count only when something blocks the traffic
const cannot = (check, seen, spec) => { const r = one(check, spec); assert.equal(r.status, "broken", `${JSON.stringify(check)}: ${r.status} ${r.seen}`); assert.match(r.seen, seen); };
const routed = () => ({version: 1, name: "R", nodes: [
  {name: "PC1", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.1.10/24"}, gw: "10.0.1.1"},
  {name: "SRV", kind: "server", ifaces: {eth0: "10.0.2.10/24"}, gw: "10.0.2.1", services: {tcp: {"80": "http"}, http: {"/": "hi\n"}}},
  {name: "R1", kind: "router", ifaces: {eth0: "10.0.1.1/24", eth1: "10.0.2.1/24"}},
], links: [["PC1:FastEthernet0", "R1:eth0"], ["SRV:eth0", "R1:eth1"]]});
const filtered = () => { const s = routed(); s.nodes[2].acl = {lists: {BLOCK: [{action: "deny", proto: "ip", src: "10.0.1.0/24"}, {action: "permit", proto: "ip"}]}, bind: {eth0: {in: "BLOCK"}}}; return s; };

test("a must-fail target that is no device, no address and no known name cannot run", () => {
  for (const to of ["pc2", "PC3", "server.example.com", "10.999.0.1"]) cannot({type: "ping", text: "x", from: "PC1", to, reach: false}, new RegExp(`could not look up ${to.replaceAll(".", "\\.")}`));
  cannot({type: "connect", text: "x", from: "PC1", to: "nosuchname", port: 80, reach: false}, /nosuchname/);
});

test("a must-fail name that resolves is tried like its address", () => {
  const spec = lan(); spec.nodes[0].nameServer = "10.0.0.10";
  notYet({type: "ping", text: "x", from: "PC1", to: "files.lab", reach: false}, /10\.0\.0\.10 replied/, spec);
});

test("a must-fail check counts when a rule stops the traffic", () => {
  done({type: "ping", text: "x", from: "PC1", to: "10.0.2.10", reach: false}, filtered());
  done({type: "connect", text: "x", from: "PC1", to: "10.0.2.10", port: 80, reach: false}, filtered());
});

test("a must-fail check does not count when the path is broken anyway", () => {
  const shut = routed(); shut.nodes[2].shutdown = ["eth1"];
  const unaddressed = routed(); unaddressed.nodes[2].ifaces.eth1 = null;
  const noGateway = routed(); delete noGateway.nodes[0].gw;
  const unplugged = routed(); unplugged.links.pop();
  for (const spec of [shut, unaddressed, noGateway, unplugged]) for (const to of ["10.0.2.10", "SRV"]) {
    notYet({type: "ping", text: "x", from: "PC1", to, reach: false}, /could not be reached/, spec);
    notYet({type: "connect", text: "x", from: "PC1", to, port: 80, reach: false}, /could not be reached/, spec);
  }
  const both = filtered(); both.nodes[2].shutdown = ["eth1"];
  notYet({type: "ping", text: "x", from: "PC1", to: "10.0.2.10", reach: false}, /could not be reached/, both);
});

test("addresses and prefixes are compared by value", () => {
  const spec = routed();
  spec.nodes[2].ifaces6 = {eth0: "2001:db8:60:1::1/64"};
  spec.nodes[2].routes6 = [["2001:db8:60:2::/64", "2001:db8:60:1::2"]];
  assert.ok(validateSpec(spec).ok, JSON.stringify(validateSpec(spec).errors));
  for (const address of ["2001:DB8:60:1:0:0:0:1/64", "2001:0db8:0060:0001::1"]) done({type: "address", text: "x", device: "R1", address}, spec);
  for (const prefix of ["2001:0db8:60:2:0::/64", "2001:db8:60:2::99/64"]) done({type: "route", text: "x", device: "R1", prefix, via: "2001:DB8:60:1:0::2"}, spec);
  done({type: "route", text: "x", device: "R1", prefix: "10.0.2.99/24"}, spec);
  done({type: "address", text: "x", device: "R1", address: "10.0.1.1/24"}, spec);
});

test("a configuration line may be written the other usual ways", () => {
  const spec = routed();
  spec.nodes[2].ifaces6 = {eth0: "2001:db8:60:1::1/64"};
  spec.nodes.push({name: "SW1", kind: "switch", model: "S8", gw: "10.0.1.1", ifaces: {vlan1: "10.0.1.2/24"}});
  const names = runPracticeChecks({...spec, checks: [{type: "config", text: "x", device: "SW1", line: "ip default-gateway 10.0.1.1"}]});
  assert.equal(names[0].status, "done", names[0].seen);
  notYet({type: "config", text: "x", device: "SW1", line: "ip default-gateway 10.0.1.9"}, /not in SW1/, spec);
  for (const under of ["int eth0", "inter eth0", "interface eth0"]) done({type: "config", text: "x", device: "R1", under, line: "ipv6 address 2001:DB8:60:1:0::1/64"}, spec);
});

test("one configuration check can name several ports, and can ask for a line to be gone", () => {
  const spec = lan();
  done({type: "config", text: "x", device: "SW1", under: "interface fa0/1, fa0/2", line: "switchport access vlan 10"}, spec);
  notYet({type: "config", text: "x", device: "SW1", under: "interface fa0/1, fa0/8", line: "switchport access vlan 10"}, /fa0\/8/i, spec);
  done({type: "config", text: "x", device: "SW1", line: "hostname Other", absent: true}, spec);
  notYet({type: "config", text: "x", device: "SW1", under: "int fa0/1", line: "switchport mode access", absent: true}, /still/, spec);
});

test("an access port can be required to be set as one", () => {
  const spec = lan(); spec.nodes[3].vlans["FastEthernet0/1"] = {access: 10};
  done({type: "access", text: "x", device: "SW1", port: "fa0/1", vlan: 10}, spec);
  notYet({type: "access", text: "x", device: "SW1", port: "fa0/1", vlan: 10, set: true}, /switchport mode access/, spec);
  done({type: "access", text: "x", device: "SW1", port: "fa0/2", vlan: 10, set: true}, spec);
});

test("the configuration is saved", () => {
  const spec = routed();
  notYet({type: "saved", text: "x", device: "R1"}, /not saved/, spec);   // nothing has been saved yet
  const backend = engineBackend(spec), s = createSession(backend, "R1");
  for (const line of ["enable", "configure terminal", "hostname Edge", "end"]) s.exec(line);
  notYet({type: "saved", text: "x", device: "R1"}, /not saved/, backend.exportSpec());
  s.exec("copy running-config startup-config"); s.exec("");
  done({type: "saved", text: "x", device: "R1"}, backend.exportSpec());
});

test("a configuration line can be asked for whole", () => {
  const spec = lan(); spec.nodes[3].portSecurity = {"FastEthernet0/1": {max: 2}};
  const check = {type: "config", text: "x", device: "SW1", under: "interface fa0/1", line: "switchport port-security maximum"};
  done(check, spec);
  notYet({...check, exact: true}, /not in SW1/, spec);
  done({...check, line: "switchport port-security", exact: true}, spec);
});

test("other ways a teacher may write an address, a gateway or the remote lines", () => {
  const spec = routed();
  spec.nodes[0].ifaces6 = {FastEthernet0: "2001:db8:1::10/64"}; spec.nodes[0].gw6 = "2001:db8:1::1";
  spec.nodes[1].ifaces6 = {eth0: "2001:db8:2::10/64"}; spec.nodes[1].gw6 = "2001:db8:2::1";
  spec.nodes[2].ifaces6 = {eth0: "2001:db8:1::1/64", eth1: "2001:db8:2::1/64"};
  done({type: "ping", text: "x", from: "PC1", to: "2001:0DB8:2:0::10"}, spec);
  done({type: "config", text: "x", device: "PC1", line: "ip default-gateway"}, spec);
  const backend = engineBackend(routed()), s = createSession(backend, "R1");
  for (const line of ["enable", "configure terminal", "line vty 0 15", "transport input ssh", "end"]) s.exec(line);
  done({type: "config", text: "x", device: "R1", under: "line vty 0 4", line: "transport input ssh"}, backend.exportSpec());
});

test("a VLAN interface that does not exist yet is not done; it is not a broken check", () => {
  const spec = {version: 1, nodes: [{name: "D1", kind: "switch", model: "L3-24"}, {name: "PC", kind: "host", model: "PC"}], links: [["PC:FastEthernet0", "D1:GigabitEthernet1/0/1"]]};
  const run = (nodes, port) => runPracticeChecks({...spec, nodes, checks: [{type: "address", text: "D1 has its address in VLAN 10", device: "D1", port, address: "10.0.10.2/24"}]}, {})[0];
  assert.equal(run(spec.nodes, "vlan10").status, "no");
  const done = [{...spec.nodes[0], ifaces: {vlan10: "10.0.10.2/24"}}, spec.nodes[1]];
  for (const port of ["vlan10", "Vlan 10", "VLAN10"]) assert.equal(run(done, port).status, "done", port);
  assert.equal(run(spec.nodes, "vlan5000").status, "broken");
});

test("a line under router ospf counts whatever process number was chosen", () => {
  for (const processId of [undefined, 1, 10]) {
    const spec = {version: 1, nodes: [{name: "R1", kind: "router", ifaces: {g0: "10.0.0.1/24"}, ospf: {...(processId ? {processId} : {}), routerId: "1.1.1.1", networks: ["10.0.0.0/24"]}}], links: [],
      checks: [{type: "config", text: "R1 uses router ID 1.1.1.1", device: "R1", under: "router ospf", line: "router-id 1.1.1.1"}]};
    assert.equal(runPracticeChecks(spec, {})[0].status, "done", String(processId));
  }
});

test("a tunnel that does not exist yet is not done; it is not a broken check", () => {
  const spec = {version: 1, nodes: [{name: "R1", kind: "router", ifaces: {g0: "10.0.0.1/24"}}], links: []};
  for (const port of ["Tunnel0", "tunnel 0", "TUNNEL0"]) assert.equal(one({type: "address", text: "x", device: "R1", port, address: "172.16.0.1/30"}, spec).status, "no", port);
  const built = {...spec, nodes: [{...spec.nodes[0], ifaces: {g0: "10.0.0.1/24", Tunnel0: "172.16.0.1/30"}, tunnels: {Tunnel0: {source: "g0", destination: "10.0.0.2"}}}]};
  done({type: "address", text: "x", device: "R1", port: "tunnel 0", address: "172.16.0.1/30"}, built);
});

test("a line can be asked for under a line inside a section, and alone there", () => {
  const spec = {version: 1, nodes: [{name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24"}, qos: {
    classMaps: {A: {match: "any", rules: [{protocol: "icmp"}]}, B: {match: "all", rules: [{dscp: [46]}, {protocol: "dns"}]}},
    policyMaps: {P: {classes: [{name: "A", bandwidth: 16}, {name: "B", priority: 32}]}}}}], links: []};
  const check = more => ({type: "config", text: "x", device: "R1", ...more});
  done(check({under: "policy-map P > class A", line: "bandwidth 16"}), spec);
  notYet(check({under: "policy-map P > class A", line: "priority 32"}), /not in R1's configuration under class A in policy-map P\./, spec);
  notYet(check({under: "policy-map P > class C", line: "priority 32"}), /"class C in policy-map P" is not in R1's configuration/, spec);
  notYet(check({under: "policy-map Q > class A", line: "priority 32"}), /not in R1's configuration/, spec);
  done(check({under: "policy-map P > class A", line: "priority 32", absent: true}), spec);
  done(check({under: "class-map A", line: "match protocol icmp", only: true}), spec);
  notYet(check({under: "class-map B", line: "match ip dscp ef", only: true}), /class-map B on R1 has another line besides the one it needs/, spec);
  notYet(check({under: "class-map A", line: "match ip dscp ef", only: true}), /not in R1's configuration/, spec);
  for (const [more, why] of [[{line: "class-map match-any A", only: true}, /needs the line it is under/], [{under: "class-map A", line: "match protocol icmp", only: true, absent: true}, /cannot go with/]]) {
    const r = one(check(more), spec);
    assert.equal(r.status, "broken"); assert.match(r.seen, why);
  }
});
