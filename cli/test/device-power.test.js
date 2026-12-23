// The power switch: a device without power is really off, and routers and switches come back with their saved settings.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {validateSpec} from "../../engine/src/spec.js";

const spec = () => ({version: 1, nodes: [
  {name: "R1", kind: "router", ifaces: {lan: "10.1.0.1/24", wan: "10.9.0.1/24"}},
  {name: "R2", kind: "router", ifaces: {wan: "10.9.0.2/24"}, routes: [["10.1.0.0/24", "10.9.0.1"]]},
  {name: "PC1", kind: "host", ifaces: {eth0: "10.1.0.10/24"}, gw: "10.1.0.1"},
], links: [["R1:wan", "R2:wan"], ["PC1:eth0", "R1:lan"]]});

const reopen = b => engineBackend(JSON.parse(JSON.stringify(b.exportSpec())));
const run = (s, ...lines) => { let r; for (const l of lines) { r = s.exec(l); assert.doesNotMatch(r.output, /^%/m, `${l}\n${r.output}`); } return r; };
const ping = (b, from, dst) => b.run(from, {do: "ping", dst}).ok;
const console_ = (b, name) => createSession(b, name, {mode: "priv", console: true});

test("a device without power has its links down and answers nothing; with power it answers again", () => {
  const b = engineBackend(spec());
  assert.equal(ping(b, "PC1", "10.9.0.2"), true);
  b.power("R1", false);
  assert.equal(b.unpowered("R1"), true);
  assert.equal(ping(b, "PC1", "10.9.0.2"), false);
  assert.equal(ping(b, "R2", "10.9.0.1"), false);
  assert.ok(b.network().linkStatus().every(l => !l.up), "both of R1's cables are down");
  assert.equal(b.exportSpec().nodes[0].powerOff, true);
  const fresh = reopen(b);
  assert.equal(fresh.unpowered("R1"), true);
  assert.equal(ping(fresh, "PC1", "10.9.0.2"), false, "a freshly built network agrees");
  b.power("R1", true);
  b.advance(40);
  assert.equal(ping(b, "PC1", "10.9.0.2"), true);
  assert.equal(b.exportSpec().nodes[0].powerOff, undefined);
});

test("power loss takes unwritten changes with it and keeps written ones", () => {
  const b = engineBackend(spec()), s = console_(b, "R1");
  run(s, "configure terminal", "hostname KEPT", "end", "write memory", "configure terminal", "hostname GONE", "end");
  b.power("R1", false);
  b.power("R1", true);
  assert.equal(b.unsaved("R1"), false);
  assert.match(run(console_(b, "R1"), "show running-config").output, /^hostname KEPT$/m);
  assert.equal(ping(b, "PC1", "10.9.0.2"), true, "the saved addresses are back");
});

test("a project that was never changed, or saved and reopened, loses nothing to the power switch", () => {
  const b = engineBackend(spec());
  b.power("R1", false); b.power("R1", true);
  assert.deepEqual(b.exportSpec().nodes[0].ifaces, spec().nodes[0].ifaces);
  // unwritten changes survive saving and reopening the project, as often as wanted
  const s = console_(b, "R1");
  run(s, "configure terminal", "hostname UNWRITTEN", "end");
  let again = reopen(reopen(b));
  assert.match(run(console_(again, "R1"), "show running-config").output, /^hostname UNWRITTEN$/m);
  assert.equal(again.unsaved("R1"), true);
  // and are only lost by the power cycle
  again.power("R1", false);
  again = reopen(again);
  again.power("R1", true);
  assert.doesNotMatch(run(console_(again, "R1"), "show running-config").output, /UNWRITTEN/);
});

test("power off at the console offers to save first", () => {
  for (const [answer, kept] of [["yes", true], ["no", false]]) {
    const b = engineBackend(spec()), s = console_(b, "R1");
    run(s, "configure terminal", "hostname NEWNAME", "end");
    assert.equal(s.exec("power off").output, "System configuration has been modified.");
    assert.equal(s.prompt(), "Save? [yes/no]: ");
    s.exec(answer);
    assert.equal(s.prompt(), "Turn the power off? [confirm]");
    assert.equal(b.unpowered("R1"), false);
    s.exec("");
    assert.equal(b.unpowered("R1"), true);
    assert.match(s.exec("show version").output, /R1 is turned off|NEWNAME is turned off/);
    assert.match(createSession(b, "R1", {mode: "priv"}).exec("show ip route").output, /turned off/);
    run(s, "power on");
    assert.equal(s.mode, "user", "a restarted console starts again at the first prompt");
    assert.equal(s.prompt(), kept ? "NEWNAME>" : "R1>");
  }
});

test("power off at the console can be cancelled, and is only for the console", () => {
  const b = engineBackend(spec()), s = console_(b, "R1");
  run(s, "configure terminal", "hostname NEWNAME", "end");
  s.exec("power off"); s.exec("no");
  assert.equal(s.exec("n").output, "The power stays on.");
  assert.equal(b.unpowered("R1"), false);
  assert.match(createSession(b, "R1", {mode: "priv"}).exec("power off").output, /^% .*console/);
  assert.match(s.help("power "), /off[\s\S]*on/);
});

test("a console that is open when the device is switched off and on starts again", () => {
  const b = engineBackend(spec()), s = console_(b, "R1");
  run(s, "configure terminal");
  b.power("R1", false); b.power("R1", true);
  assert.equal(s.prompt(), "R1>");
  assert.equal(s.mode, "user");
});

test("a switch without power passes nothing and stops powering its phone", () => {
  const b = engineBackend({version: 1, nodes: [
    {name: "SW", kind: "switch", model: "S8-PoE"},
    {name: "Phone", kind: "host", model: "IP-PHONE", powerAdapter: false},
    {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}},
    {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}},
  ], links: [["Phone:FastEthernet0", "SW:FastEthernet0/1"], ["A:eth0", "SW:FastEthernet0/2"], ["B:eth0", "SW:FastEthernet0/3"]]});
  b.advance(60);
  assert.equal(b.unpowered("Phone"), false);
  assert.equal(ping(b, "A", "10.0.0.2"), true);
  b.power("SW", false);
  assert.equal(b.unpowered("Phone"), true);
  assert.equal(ping(b, "A", "10.0.0.2"), false);
  b.power("SW", true);
  b.advance(60);
  assert.equal(b.unpowered("Phone"), false);
  assert.equal(ping(b, "A", "10.0.0.2"), true);
});

test("PCs, servers and hubs have a switch too and keep their settings", () => {
  const b = engineBackend({version: 1, nodes: [
    {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "H", kind: "hub", model: "HUB"},
    {name: "S", kind: "server", ifaces: {eth0: "10.0.0.2/24"}},
  ], links: [["A:eth0", "H:Ethernet0/1"], ["S:eth0", "H:Ethernet0/2"]]});
  for (const name of ["H", "S", "A"]) {
    assert.equal(ping(b, "A", "10.0.0.2"), true);
    b.power(name, false);
    assert.equal(ping(b, "A", "10.0.0.2"), false, name);
    b.power(name, true);
    b.advance(5);
  }
  assert.equal(ping(b, "A", "10.0.0.2"), true);
});

test("a project file with a wrong power setting is refused in plain words", () => {
  const s = spec(); s.nodes[0].powerOff = "yes";
  assert.match(validateSpec(s).errors[0].message, /powerOff is true or false/);
});

test("only a router or switch offers to interrupt its start, and break anywhere else is an ordinary unknown command", () => {
  const b = engineBackend(spec()), pc = console_(b, "PC1");
  const start = pc.exec("reload").output + pc.exec("").output;
  assert.doesNotMatch(start, /type break/);
  assert.doesNotThrow(() => pc.exec("break"));
  const r = console_(b, "R1"); r.exec("write memory");
  assert.match(r.exec("reload").output + r.exec("").output, /type break now/);
});
