// Features from the four Studio branches working together: hardware models and abbreviations, classic syntax, device management, cables and consoles.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {blankDevice} from "./helpers.js";

const example = name => JSON.parse(readFileSync(new URL(`../../examples/${name}/spec.json`, import.meta.url)));
const run = (s, ...lines) => {
  let r;
  for (const line of lines) { r = s.exec(line); assert.doesNotMatch(r.output, /^%/m, `${line}\n${r.output}`); }
  return r;
};
const node = (b, name) => b.spec().nodes.find(n => n.name === name);
const sorted = x => Array.isArray(x) ? x.map(sorted) : x && typeof x === "object" ? Object.fromEntries(Object.keys(x).sort().map(k => [k, sorted(x[k])])) : x;

test("hostname on the DCE router of a serial line is only a label: cables, dce and console keep the device id", () => {
  const spec = example("serial-wan");
  assert.deepEqual(spec.consoles, [["PC1", "R1"]]);
  const b = engineBackend(spec), s = createSession(b, "R1", {mode: "config"});
  assert.equal(s.exec("hostname EDGE").output, "");
  const now = b.spec();
  assert.ok(now.links.some(l => l[0] === "R1:s0/0/0" && l[3].dce === "R1:s0/0/0"), JSON.stringify(now.links));
  assert.deepEqual(now.consoles, [["PC1", "R1"]]);
  assert.equal(node(b, "R1").hostname, "EDGE");
  assert.equal(s.prompt(), "EDGE(config)#");
  assert.equal(s.device, "R1");
});

test("hostname on the other end of a serial line, and on the PC end of a console cable, leaves the dce and consoles alone", () => {
  const b = engineBackend(example("serial-wan"));
  run(createSession(b, "R2", {mode: "config"}), "hostname FAR");
  assert.ok(b.spec().links.some(l => l[1] === "R2:s0/0/0" && l[3].dce === "R1:s0/0/0"));
  const pc = createSession(b, "PC1", {mode: "config"});
  run(pc, "hostname LAPTOP");
  assert.deepEqual(b.spec().consoles, [["PC1", "R1"]]);
  assert.equal(pc.prompt(), "LAPTOP(config)#");
});

test("a renamed model router keeps its hardware, its cables and what was saved to startup", () => {
  const b = engineBackend(example("switch-hardware")), s = createSession(b, "R1", {mode: "config"});
  run(s, "hostname EDGE", "banner motd #hi#", "end", "write memory");
  assert.equal(node(b, "R1").model, "R2");
  assert.ok(b.spec().links.some(l => l[0].startsWith("R1:") || l[1].startsWith("R1:")), "cables still name the device id");
  assert.match(run(s, "show startup-config").output, /hostname EDGE/);
});

test("interface abbreviations and ranges work with the classic and management commands", () => {
  const b = engineBackend(example("switch-hardware")), s = createSession(b, "SW1", {mode: "config"});
  run(s, "int range fa0/1 - 4", "switchport mode access", "switchport access vlan 10", "speed 100", "duplex full", "exit",
    "line vty 0 4", "password abc", "login", "transport input ssh", "exit",
    "access-list 10 permit 10.0.0.0 0.0.0.255", "no ip routing", "banner motd #hello#", "enable secret x");
  const sw = node(b, "SW1");
  for (const p of ["FastEthernet0/1", "FastEthernet0/2", "FastEthernet0/3", "FastEthernet0/4"]) {
    assert.deepEqual(sw.vlans[p], {mode: "access", access: 10});   // a hardware switch port takes part in DTP, so its entry names the mode assert.deepEqual(sw.ethernet[p], {speed: 100, duplex: "full"});
  }
  assert.equal(sw.vlans["FastEthernet0/5"]?.access, undefined);
  assert.equal(sw.ipRouting, false);
  assert.equal(sw.management.vty.last, 4);
  assert.deepEqual(sw.acl.lists["10"], [{action: "permit", src: "10.0.0.0/24"}]);
  assert.match(s.prompt(), /\(config\)#$/);
});

test("show running-config prints classic and management settings on a model router, and replays into the same device", () => {
  const b = engineBackend(example("switch-hardware")), s = createSession(b, "R1", {mode: "config"});
  run(s, "hostname EDGE", "banner motd #Authorized only#", "enable secret topsecret", "service password-encryption", "username admin secret adminpw",
    "ip domain-name lab.test", "crypto key generate rsa modulus 2048", "ip ssh version 2",
    "interface Gi0/0", "ip address 10.0.12.1 255.255.255.0", "exit",
    "interface Gi0/1", "ip address 192.168.1.1 255.255.255.0", "ip nat inside", "exit",
    "interface Serial0/1/0", "ip address 203.0.113.2 255.255.255.0", "ip nat outside", "exit",
    "router ospf", "network 10.0.12.0 0.0.0.255 area 0", "default-information originate", "exit",
    "access-list 10 permit 192.168.1.0 0.0.0.255", "access-list 101 permit tcp any any eq 80", "access-list 101 remark web only",
    "ip dhcp excluded-address 192.168.1.1 192.168.1.10", "ip nat inside source list 10 interface Serial0/1/0 overload",
    "ip route 0.0.0.0 0.0.0.0 203.0.113.1", "ip route 0.0.0.0 0.0.0.0 10.0.12.2 200",
    "interface Serial0/1/0", "ip access-group 101 in", "exit",
    "line console 0", "password c", "login", "exec-timeout 5", "exit", "line vty 0 4", "login local", "transport input ssh", "end");
  const text = run(s, "show running-config").output;
  assert.doesNotMatch(text, /topsecret|adminpw/);
  assert.match(text, /^hostname EDGE\n! hardware model R2/);
  // hostname and the hardware comment first, then management, then ACLs, routing, interfaces and lines last
  const at = re => { const i = text.search(re); assert.ok(i >= 0, `${re} missing in\n${text}`); return i; };
  assert.ok(at(/^banner motd/m) < at(/^router ospf/m) && at(/^router ospf/m) < at(/^interface GigabitEthernet0\/0/m) && at(/^interface Serial0\/1\/0/m) < at(/^access-list 10/m) && at(/^access-list 10/m) < at(/^line vty 0 4/m));
  assert.match(text, /^access-list 101 remark web only$/m);
  assert.match(text, /^ip nat inside source list 10 interface Serial0\/1\/0 overload$/m);
  assert.match(text, /^ip route 0\.0\.0\.0 0\.0\.0\.0 10\.0\.12\.2 200$/m);
  assert.match(text, /^ip dhcp excluded-address 192\.168\.1\.1 192\.168\.1\.10$/m);
  const replay = engineBackend(blankDevice(b.spec(), "R1")), t = createSession(replay, "R1", {mode: "config"});
  run(t, ...text.split("\n").filter(l => l !== "end"));
  assert.deepEqual(sorted(node(replay, "R1")), sorted(node(b, "R1")));
});
