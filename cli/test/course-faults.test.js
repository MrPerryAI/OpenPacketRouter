// Small faults met while typing course commands (parity report, faults C, D, G and H).
import {test} from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const open = device => {
  const backend = engineBackend({nodes: [{name: "S", kind: "switch", model: "S24"}, {name: "T", kind: "switch", model: "S24"}], links: [["S:FastEthernet0/1", "T:FastEthernet0/1"]]});
  const s = createSession(backend, device, {authenticate: false, mode: "priv"});
  return {backend, s, out: l => s.exec(l).output || ""};
};

test("a factory switch says what ping needs in the student's words", () => {
  const {out} = open("S");
  for (const line of ["ping 10.0.0.1", "traceroute 10.0.0.1"]) { const text = out(line); assert.match(text, /interface vlan 1/); assert.doesNotMatch(text, /SVI|ifaces|\{/); }
});

test("enable in privileged mode does nothing", () => {
  const {out, s} = open("S");
  assert.equal(out("enable"), ""); assert.match(s.prompt(), /#$/);
});

test("show lldp neighbors puts the port name under Neighbor port", () => {
  const {backend, out} = open("S");
  const other = createSession(backend, "T", {authenticate: false, mode: "priv"});
  for (const l of ["conf t", "lldp run", "end"]) { out(l); other.exec(l); }
  backend.advance(60);
  const [header, ...rows] = out("show lldp neighbors").split("\n"), row = rows.find(l => /^Fa|^FastEthernet/.test(l));
  assert.ok(row, out("show lldp neighbors"));
  const at = header.indexOf("Neighbor port");
  assert.match(row.slice(at), /^FastEthernet0\/1/);
});

test("the running configuration names a port-channel as typed on a switch", () => {
  const {out} = open("S");
  for (const l of ["conf t", "interface range f0/1 - 2", "channel-group 1 mode active", "exit", "interface port-channel 1", "switchport mode trunk", "end"]) out(l);
  assert.match(out("show running-config | section interface Port-channel"), /^interface Port-channel1\n switchport mode trunk/);
});
