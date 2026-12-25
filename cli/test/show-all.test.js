// `show ip interface` and `show controllers` without a name, and VLAN 1 before anyone configured it.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const net = () => engineBackend({nodes: [{name: "R", kind: "router", ifaces: {eth0: "10.0.0.1/24", eth1: "10.0.1.1/24"}}, {name: "S", kind: "switch"}],
  links: [["R:eth0", "S:p1"]]});

test("show ip interface without a name lists every interface", () => {
  const s = createSession(net(), "R", {mode: "priv"}), out = s.exec("show ip interface").output;
  assert.match(out, /eth0 is up/);
  assert.match(out, /eth1 is down/);
  assert.equal(s.exec("show ip interface | json").json.length, 2);
  assert.match(s.exec("show ip interface brief").output, /Method/);
});

test("show controllers without a name", () => {
  assert.equal(createSession(net(), "R", {mode: "priv"}).exec("show controllers").output, "R has no serial interfaces");
});

test("VLAN 1 is there on a switch before anyone configured it", () => {
  const s = createSession(net(), "S", {mode: "priv"});
  assert.match(s.exec("show interfaces vlan 1").output, /vlan1 is administratively down/);
  assert.match(s.exec("show ip interface vlan 1").output, /vlan1 is administratively down, line protocol is down/);
  assert.match(s.exec("show ip interface vlan 1").output, /No IPv4 address/);
  assert.match(s.exec("show ip interface vlan 2").output, /has no interface/);
});
