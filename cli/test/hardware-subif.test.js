import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {blankDevice} from "./helpers.js";

const topology = {
  nodes: [
    {name: "R1", kind: "router", model: "R2"},
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "PC1", kind: "host", model: "PC"},
    {name: "PC2", kind: "host", model: "PC"},
  ],
  links: [
    ["R1:GigabitEthernet0/0", "SW1:GigabitEthernet0/1"],
    ["PC1:FastEthernet0", "SW1:FastEthernet0/1"],
    ["PC2:FastEthernet0", "SW1:FastEthernet0/2"],
  ],
};

function configure(backend, device, commands) {
  const s = createSession(backend, device, {mode: "config"});
  for (const cmd of commands) {
    const {output} = s.exec(cmd);
    assert.doesNotMatch(output, /^%/m, cmd);
  }
  assert.equal(s.exec("end").output, "");
  return s;
}

test("a hardware router routes between VLANs on one trunk and its config replays", () => {
  const b = engineBackend(topology);
  configure(b, "SW1", [
    "interface fa0/1", "switchport mode access", "switchport access vlan 10",
    "interface fa0/2", "switchport mode access", "switchport access vlan 20",
    "interface gi0/1", "switchport mode trunk", "switchport trunk allowed vlan 10,20",
  ]);
  const pc1 = configure(b, "PC1", ["interface FastEthernet0", "ip address 10.0.10.11/24", "ip default-gateway 10.0.10.1"]);
  configure(b, "PC2", ["interface FastEthernet0", "ip address 10.0.20.12/24", "ip default-gateway 10.0.20.1"]);
  const r = configure(b, "R1", [
    "interface GigabitEthernet0/0.10", "encapsulation dot1q 10", "ip address 10.0.10.1 255.255.255.0",
    "interface g0/0.20", "encapsulation dot1q 20", "ip address 10.0.20.1/24",
    "interface gi0/0", "no shutdown",
  ]);

  const brief = r.exec("show ip interface brief").output;
  assert.match(brief, /^Gi0\/0\s+-\s+none\s+up\s+up/m);
  assert.match(brief, /^Gi0\/0\.10\s+10\.0\.10\.1\/24\s+manual\s+up\s+up/m);
  assert.match(brief, /^Gi0\/0\.20\s+10\.0\.20\.1\/24\s+manual\s+up\s+up/m);
  const routes = r.exec("show ip route").output;
  assert.match(routes, /^C\s+10\.0\.10\.0\/24 on GigabitEthernet0\/0\.10 /m);
  assert.match(routes, /^C\s+10\.0\.20\.0\/24 on GigabitEthernet0\/0\.20 /m);
  const interfaces = r.exec("show interfaces").output;
  assert.match(interfaces, /^GigabitEthernet0\/0\.10 is up$/m);
  assert.match(interfaces, /^GigabitEthernet0\/0\.20 is up$/m);
  assert.match(r.exec("show interfaces gi0/0.10").output, /^GigabitEthernet0\/0\.10 is up\n/);
  assert.match(pc1.exec("ping 10.0.20.12").output, /1 sent, 1 answered/);

  const config = r.exec("show running-config").output;
  assert.match(config, /^interface GigabitEthernet0\/0\.10\n encapsulation dot1q 10\n ip address 10\.0\.10\.1 255\.255\.255\.0$/m);
  assert.match(config, /^interface GigabitEthernet0\/0\.20\n encapsulation dot1q 20\n ip address 10\.0\.20\.1 255\.255\.255\.0$/m);
  const rebuilt = engineBackend(blankDevice(b.spec(), "R1"));
  const replay = config.split("\n").filter(line => !/^\s*(!|end$)/.test(line)).map(line => line.trim());
  assert.equal(configure(rebuilt, "R1", replay).exec("show running-config").output, config);
  assert.deepEqual(rebuilt.spec(), b.spec());
  assert.match(createSession(rebuilt, "PC1", {mode: "priv"}).exec("ping 10.0.20.12").output, /1 sent, 1 answered/);

  configure(b, "R1", ["no interface g0/0.10"]);
  assert.doesNotMatch(r.exec("show running-config").output, /GigabitEthernet0\/0\.10/);
  assert.doesNotMatch(r.exec("show ip route").output, /10\.0\.10\.0/);
  assert.match(pc1.exec("ping 10.0.20.12").output, /1 sent, 0 answered/);
});

test("R4 subinterfaces require an existing Ethernet parent and a VLAN from 1 to 4094", () => {
  const b = engineBackend({nodes: [{name: "R", kind: "router", model: "R4"}], links: []});
  const r = createSession(b, "R", {mode: "config"});
  for (const cmd of ["interface gi0/4.10", "interface gi0/3.0", "interface gi0/3.4095", "interface se0/1/0.10", "interface eth0.10"])
    assert.match(r.exec(cmd).output, /^%/m, cmd);
  assert.equal(b.spec().nodes[0].ifaces, undefined);
  configure(b, "R", ["interface gi0/3.10", "encapsulation dot1q 10", "interface g0/3.1", "encapsulation dot1q 1",
    "interface GigabitEthernet0/3.4094", "encapsulation dot1q 4094"]);
  const fresh = createSession(engineBackend(b.spec()), "R", {mode: "priv"});
  assert.deepEqual(fresh.exec("show ip interface brief | json").json.filter(i => i.name.includes(".")).map(i => [i.name, i.address]),
    [["GigabitEthernet0/3.10", null], ["GigabitEthernet0/3.1", null], ["GigabitEthernet0/3.4094", null]]);
});
