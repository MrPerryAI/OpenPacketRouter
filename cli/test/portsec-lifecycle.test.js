// Port security lifecycle at the CLI: the feature must be on before limits apply, violation modes, err-disable and its two recoveries
// (shutdown / no shutdown, and errdisable recovery with an interval), static and sticky addresses, and the show commands.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

// A and B share the HUB switch, whose uplink plugs into SW1:p1; C is alone on SW1:p2.
const spec = () => ({version: 1, name: "ps", nodes: [
  {name: "SW1", kind: "switch"}, {name: "HUB", kind: "switch"},
  {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}, {name: "C", kind: "host", ifaces: {eth0: "10.0.0.3/24"}}],
  links: [["A:eth0", "HUB:p1"], ["B:eth0", "HUB:p2"], ["HUB:p3", "SW1:p1"], ["C:eth0", "SW1:p2"]]});
const make = () => {
  const b = engineBackend(spec());
  const sess = name => createSession(b, name, {mode: name === "SW1" ? "config" : "priv"});
  return {b, sw: sess("SW1"), a: sess("A"), bb: sess("B"), c: sess("C"), run: (s, ...cmds) => cmds.map(c => s.exec(c).output)};
};
const priv = (b, name = "SW1") => createSession(b, name, {mode: "priv"});
const status = (b, port) => JSON.parse(priv(b).exec("show port-security interface " + port + " | json").output);

test("limits only apply once `switchport port-security` is on", () => {
  const t = make();
  t.run(t.sw, "interface p1", "switchport port-security maximum 1", "switchport port-security violation restrict");
  t.a.exec("ping 10.0.0.3"); t.bb.exec("ping 10.0.0.3");
  assert.equal(priv(t.b).exec("show port-security").output, "Port security is not on for any port (switchport port-security, on a switch port).");
  assert.match(priv(t.b).exec("show port-security interface p1").output, /configured but off/);
  assert.equal(t.bb.exec("ping 10.0.0.3").output.includes("Reply"), true, "B still gets through while the feature is off");
  t.run(t.sw, "switchport port-security");
  t.a.exec("ping 10.0.0.3"); t.bb.exec("ping 10.0.0.3");
  const p = status(t.b, "p1");
  assert.equal(p.enabled, true); assert.equal(p.secured.length, 1); assert.ok(p.violations >= 1);
  assert.equal(p.last.mac.length, 17);
});

test("shutdown violation err-disables the port; shutdown then no shutdown recovers it", () => {
  const t = make();
  t.run(t.sw, "interface p1", "switchport port-security", "switchport port-security violation shutdown");
  t.a.exec("ping 10.0.0.3"); t.bb.exec("ping 10.0.0.3");
  assert.match(priv(t.b).exec("show port-security").output, /secure-shutdown/);
  assert.match(priv(t.b).exec("show interfaces status err-disabled").output, /p1\s+err-disabled\s+psecure-violation\s+manual/);
  assert.match(priv(t.b).exec("show interfaces status").output, /p1\s+err-disabled/);
  assert.match(t.a.exec("ping 10.0.0.3").output, /No answer|timeout/i, "the port is down");
  t.run(t.sw, "no shutdown");   // not shut by hand: still err-disabled
  assert.match(priv(t.b).exec("show interfaces status err-disabled").output, /p1/);
  t.run(t.sw, "shutdown");
  assert.match(priv(t.b).exec("show interfaces status").output, /p1\s+disabled/);
  assert.equal(priv(t.b).exec("show interfaces status err-disabled").output, "No port is err-disabled.");
  t.run(t.sw, "no shutdown");
  assert.match(t.a.exec("ping 10.0.0.3").output, /Reply/, "A is the first host heard after recovery and is secured");
  assert.equal(status(t.b, "p1").secured.length, 1);
});

test("without errdisable recovery the port stays down however long we wait", () => {
  const t = make();
  t.run(t.sw, "interface p1", "switchport port-security");
  t.a.exec("ping 10.0.0.3"); t.bb.exec("ping 10.0.0.3");
  assert.match(priv(t.b).exec("show errdisable recovery").output, /psecure-violation\s+disabled/);
  priv(t.b).exec("wait 400");
  assert.match(priv(t.b).exec("show interfaces status err-disabled").output, /p1/);
});

test("errdisable recovery timer", () => {
  const t = make();
  t.run(t.sw, "errdisable recovery cause psecure-violation", "errdisable recovery interval 60", "interface p1", "switchport port-security");
  assert.match(priv(t.b).exec("show running-config").output, /errdisable recovery cause psecure-violation\nerrdisable recovery interval 60/);
  t.a.exec("ping 10.0.0.3"); t.bb.exec("ping 10.0.0.3");
  const listed = priv(t.b).exec("show interfaces status err-disabled").output;
  assert.match(listed, /p1\s+err-disabled\s+psecure-violation\s+\d+ s/);
  priv(t.b).exec("wait 30");
  assert.match(priv(t.b).exec("show interfaces status err-disabled").output, /p1/, "30 s is not enough");
  priv(t.b).exec("wait 40");
  assert.equal(priv(t.b).exec("show interfaces status err-disabled").output, "No port is err-disabled.");
  assert.match(t.a.exec("ping 10.0.0.3").output + t.bb.exec("ping 10.0.0.3").output, /Reply/);
  t.run(t.sw, "no errdisable recovery cause psecure-violation", "no errdisable recovery interval");
  assert.ok(!/errdisable/.test(priv(t.b).exec("show running-config").output));
});

test("static and sticky addresses: counted toward the maximum, shown, saved", () => {
  const t = make(), macOfA = JSON.parse(priv(t.b, "A").exec("show interfaces eth0 | json").output);
  const mac = (Array.isArray(macOfA) ? macOfA[0] : macOfA).mac;
  assert.match(mac, /^02:/);
  t.run(t.sw, "interface p1", "switchport port-security", "switchport port-security maximum 2", `switchport port-security mac-address ${mac}`, "switchport port-security mac-address sticky");
  assert.match(t.sw.exec("switchport port-security mac-address 02:00:00:00:00:77").output, /^$/, "the second slot is free");
  assert.match(t.sw.exec("switchport port-security mac-address 02:00:00:00:00:78").output, /maximum of 2/);
  assert.match(t.sw.exec("no switchport port-security mac-address 02:00:00:00:00:77").output, /^$/);
  t.a.exec("ping 10.0.0.3"); t.bb.exec("ping 10.0.0.3");
  const text = priv(t.b).exec("show running-config").output;
  assert.match(text, new RegExp(`switchport port-security mac-address ${mac}\\n`));
  assert.match(text, /switchport port-security mac-address sticky\n/);
  assert.match(text, /switchport port-security mac-address sticky 02:/, "the address B (or HUB) learned is in running-config");
  const addresses = priv(t.b).exec("show port-security address").output;
  assert.match(addresses, /configured/); assert.match(addresses, /sticky/);
  priv(t.b).exec("write");
  assert.match(priv(t.b).exec("show startup-config").output, /switchport port-security mac-address sticky 02:/);
});

test("without sticky, learned addresses are dynamic and are forgotten when the port recovers", () => {
  const t = make();
  t.run(t.sw, "interface p1", "switchport port-security", "switchport port-security maximum 1");
  t.a.exec("ping 10.0.0.3");
  assert.match(priv(t.b).exec("show port-security address").output, /dynamic/);
  assert.ok(!/ mac-address sticky/.test(priv(t.b).exec("show running-config").output));
  t.run(t.sw, "shutdown", "no shutdown");
  assert.equal(status(t.b, "p1").secured.length, 0, "shutdown cleared the dynamic address");
});

test("show port-security interface and address for a port with nothing yet; trunk ports and VLAN interfaces refuse", () => {
  const t = make();
  assert.match(priv(t.b).exec("show port-security interface p2").output, /not set up/);
  t.run(t.sw, "interface p2", "switchport port-security");
  assert.match(priv(t.b).exec("show port-security interface p2").output, /Port status: secure-up/);
  assert.match(priv(t.b).exec("show port-security interface p2").output, /Aging: not modelled/);
  assert.equal(priv(t.b).exec("show port-security address").output, "No secure addresses yet.");
  t.run(t.sw, "exit", "interface vlan10");
  assert.match(t.sw.exec("switchport port-security").output, /physical ports/);
});
