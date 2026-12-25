// Commands the course teaches that used to be refused: show running-config interface, VRRP in the taught form, SSH sign-in limits,
// ARP inspection validation, the RSA key listing, serial controllers typed as two words and no encapsulation dot1q.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const spec = () => ({format: "openpacketrouter.spec/1", name: "course3", nodes: [
  {name: "R1", kind: "router", model: "R4321"}, {name: "R2", kind: "router", ifaces: {eth0: "10.0.0.2/24"}},
  {name: "S1", kind: "switch", model: "S2960"}, {name: "L3", kind: "switch", model: "L3-24"}],
  links: [["R1:GigabitEthernet0/0/0", "S1:FastEthernet0/1"], ["R2:eth0", "S1:FastEthernet0/2"], ["L3:GigabitEthernet1/0/1", "S1:FastEthernet0/3"]]});
const open = (b, device) => { const s = createSession(b, device, {mode: "priv"}); return line => s.exec(line).output; };
const ok = (run, ...lines) => { for (const line of lines) { const out = run(line); assert.ok(!/^\s*(\^\n)?% /m.test(out), `${line} -> ${out}`); } };
const net = () => engineBackend(spec());

test("show running-config interface prints one interface, in every spelling", () => {
  const b = net(), r = open(b, "R1");
  ok(r, "configure terminal", "interface g0/0/0", "ip address 10.0.0.1 255.255.255.0", "description to S1", "no shutdown",
    "interface g0/0/0.10", "encapsulation dot1q 10", "ip address 10.0.10.1 255.255.255.0", "interface loopback 0", "ip address 1.1.1.1 255.255.255.255", "end");
  const full = r("show running-config");
  const block = name => { const at = full.indexOf(`interface ${name}\n`); return full.slice(at, full.indexOf("\n!", at)) + "\nend"; };
  const real = full.match(/^interface \S*0\/0\/0$/m)[0].slice(10);
  for (const line of ["show running-config interface g0/0/0", "show run int g0/0/0", "sh run interface gigabitEthernet 0/0/0", "show run int gig 0/0/0"])
    assert.equal(r(line), block(real), line);
  assert.equal(r("show run int g0/0/0.10"), block(`${real}.10`));
  for (const line of ["show run int lo0", "show run int loopback 0", "show run interface lo 0"]) assert.equal(r(line), block("Loopback0"), line);
  assert.match(r("show run int g0/0/0 | include address"), /^ ip address 10\.0\.0\.1 255\.255\.255\.0$/);
  assert.match(r("show run int g9/9"), /% /);
  assert.match(r("show run int ?"), /IFNAME|g.*0/i);
});

test("show running-config interface on switches: VLAN interfaces, port-channels and untouched VLAN 1", () => {
  const b = net(), s = open(b, "S1"), l = open(b, "L3");
  assert.equal(s("show run int vlan 1"), "interface vlan1\n shutdown\nend");
  ok(s, "configure terminal", "interface vlan 1", "ip address 10.0.0.3 255.255.255.0", "interface range fa0/4 - 5", "channel-group 1 mode active", "interface port-channel 1", "switchport mode trunk", "end");
  assert.match(s("show run int vlan1"), /^interface vlan1\n ip address 10\.0\.0\.3 255\.255\.255\.0\n[^]*end$/);
  for (const line of ["show run int port-channel 1", "show run int po1"]) assert.equal(s(line), "interface Port-channel1\n switchport mode trunk\nend", line);
  assert.match(s("show run int fa0/4"), /^interface \S+\n[^]*channel-group 1 mode active\nend$/);
  assert.match(s("show run int vlan 99"), /% /);
  ok(l, "configure terminal", "interface vlan 20", "ip address 10.0.20.1 255.255.255.0", "end");
  assert.match(l("show run int vlan 20"), /^interface vlan20\n ip address 10\.0\.20\.1/);
});

const pair = () => engineBackend({format: "openpacketrouter.spec/1", name: "vrrp", nodes: [
  {name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24"}}, {name: "R2", kind: "router", ifaces: {eth0: "10.0.0.2/24"}}, {name: "S1", kind: "switch"}],
  links: [["R1:eth0", "S1:p1"], ["R2:eth0", "S1:p2"]]});

test("vrrp GROUP ip, priority and preempt work as the course types them", () => {
  const b = pair(), r1 = open(b, "R1"), r2 = open(b, "R2");
  ok(r1, "configure terminal", "interface eth0", "vrrp 1 ip 10.0.0.254", "vrrp 1 priority 150", "vrrp 1 preempt", "end");
  ok(r2, "configure terminal", "interface eth0", "vrr 1 ip 10.0.0.254", "end", "write");
  assert.deepEqual(b.spec().nodes[0].vrrp, [{iface: "eth0", vrid: 1, ip: "10.0.0.254", priority: 150}]);
  assert.match(r1("show run int eth0"), /\n vrrp 1 address 10\.0\.0\.254\n vrrp 1 priority 150\n/);
  b.advance?.(10);
  const brief = r2("show vrrp brief");
  assert.match(brief, /^Interface\s+Grp\s+Pri\s+Preempt\s+State\s+Master\s+Virtual IP\n/);
  assert.match(brief, /eth0\s+1\s+100\s+yes\s+backup\s+10\.0\.0\.1\s+10\.0\.0\.254/);
  assert.equal(r2("sh vrrp br"), brief);
  assert.deepEqual(JSON.parse(r2("show vrrp brief | json")), JSON.parse(r2("show vrrp | json")));
  assert.match(open(b, "R1")("show vrrp ?"), /brief/);
});

test("vrrp: no forms, settings typed before the address, and abbreviations", () => {
  const b = pair(), r = open(b, "R1");
  ok(r, "configure terminal", "interface eth0", "vrrp 1 ip 10.0.0.254", "vrrp 1 priority 150", "vrrp 1 i 2", "no vrrp 1 priority", "no vrrp 1 interval");
  assert.deepEqual(b.spec().nodes[0].vrrp, [{iface: "eth0", vrid: 1, ip: "10.0.0.254"}]);
  assert.match(r("no vrrp 1 ip 10.0.0.9"), /% /);
  ok(r, "no vrrp 1 ip 10.0.0.254");
  assert.equal(b.spec().nodes[0].vrrp, undefined);
  ok(r, "vrrp 1 ip 10.0.0.254", "no vrrp 1 ip");
  assert.equal(b.spec().nodes[0].vrrp, undefined);
  assert.match(r("vrrp 1 ?"), /\bip\b[^]*priority/);
});
