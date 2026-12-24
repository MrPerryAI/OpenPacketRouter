// Commands typed in the order a lab sheet lists them: a setting is kept when typed and takes effect once what it needs exists.
import {test} from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

import lab from "../../tools/ccna-labs/srwe-21-dhcpv6.mjs";
import {runPracticeChecks} from "../src/checks.js";
import {readFileSync} from "node:fs";

const spec = () => ({nodes: [
  {name: "R", kind: "router", model: "R2"},
  {name: "S", kind: "switch", model: "S24"},
  {name: "A", kind: "host", ifaces: {eth0: "dhcp"}},
], links: [["R:GigabitEthernet0/0", "S:FastEthernet0/1"], ["A:eth0", "S:FastEthernet0/2"]]});
const open = (device = "R", net = spec()) => {
  const backend = engineBackend(net), s = createSession(backend, device, {authenticate: false, mode: "priv"});
  const out = l => s.exec(l).output || "";
  const ok = (...lines) => { for (const l of lines) { const o = out(l); assert.ok(!o.startsWith("%") && !o.includes("^\n%"), `${l} -> ${o}`); } };
  return {backend, out, ok, running: () => { s.exec("end"); const t = out("show running-config"); s.exec("configure terminal"); return t; }};
};

for (const fault of ["", "managed", "prefix"]) test("SRWE-21 guide " + fault, () => {
  const {spec} = JSON.parse(readFileSync(new URL("../../examples/srwe-21-dhcpv6/srwe-21-dhcpv6.opr", import.meta.url)));
  const backend = engineBackend(spec);
  // Follow the task order independently of the answer file.
  const configure = (name, ...lines) => {
    const s = createSession(backend, name, {authenticate: false, mode: "priv"});
    for (const line of ["conf t", ...lines, "end"]) assert.doesNotMatch(s.exec(line).output || "", /%/, line);
  };
  for (const name of ["R1", "R2"]) {
    assert.ok(lab.tasks[0].text.includes("hostname " + name));
    const ports = lab.plan.rows.filter(([router]) => router === name)
      .flatMap(([, port, address]) => ["interface " + port, "ipv6 address " + address, "no shutdown", "exit"]);
    configure(name, "hostname " + name, "ipv6 unicast-routing", ...ports, name === "R1"
      ? "ipv6 route 2001:db8:21:2::/64 2001:db8:21:12::2" : "ipv6 route 2001:db8:21:1::/64 2001:db8:21:12::1");
  }
  configure("R1", "ipv6 dhcp pool OFFICE", "dns-server 2001:db8:21::53", "domain-name shop.example",
    ...(fault === "prefix" ? ["address prefix 2001:db8:21:1::/64"] : []), "exit",
    "interface g0/0", "ipv6 dhcp server OFFICE", "ipv6 nd other-config-flag",
    ...(fault === "managed" ? ["ipv6 nd managed-config-flag"] : []));
  configure("R1", "ipv6 dhcp pool PRESS", "address prefix 2001:db8:21:2::/64", "dns-server 2001:db8:21::53",
    "exit", "interface g0/1", "ipv6 dhcp server PRESS");
  configure("R2", "interface g0/0", "ipv6 nd managed-config-flag", "ipv6 dhcp relay destination 2001:db8:21:12::1");
  for (const pc of ["OFFICE", "PRESS"]) configure(pc, "interface fa0", "ipv6 address autoconfig", "ipv6 dhcp client");
  backend.advance(120);
  const failed = runPracticeChecks({...backend.spec(), checks: spec.checks}).filter(x => x.status !== "done");
  assert.equal(failed.length, fault ? 1 : 0, JSON.stringify(failed));
});

for (const [device, commands] of [
  ["R", "router ospf 1;area 0 range 10.0.0.0 255.0.0.0;passive-interface g0/1;exit;ip dhcp pool N;default-router 10.0.0.1;domain-name a.test;exit"],
  ["R", "ip nat inside source list 1 pool P;ip nat inside source list 2 interface g0/1 overload;ip route 10.0.0.0 255.0.0.0 192.0.2.1;interface tunnel 0;tunnel source g0/0;tunnel destination 198.51.100.2;interface g0/0;ip ospf cost 5;ipv6 dhcp server X;ip access-group 1 in"],
  ["R", "interface g0/0;ip ospf 10 area 0;ipv6 nd managed-config-flag;ipv6 nd other-config-flag;ip nat inside;interface g0/1;ip nat outside"],
  ["R", "ip route 0.0.0.0 0.0.0.0 g0/1;ipv6 route ::/0 g0/1 2001:db8:5::2;router rip;network 10.0.0.0;passive-interface g0/1;router eigrp 1;network 10.0.0.0;passive-interface g0/1;exit;interface g0/1;ip helper-address 10.1.1.1;standby 1 ip 10.0.0.254"],
  ["R", "ip dhcp pool FIRST;dns-server 192.0.2.1;lease 3600;option 150 ip 192.0.2.2;exit;ip dhcp pool SECOND;network 192.0.2.0 255.255.255.0;exit;ipv6 dhcp pool NEXT;dns-server 2001:db8::53;exit;int g0/1;ipv6 dhcp relay destination 2001:db8::2"],
  ["S", "ip dhcp snooping information option allow-untrusted;ip arp inspection vlan 10;ip dhcp snooping vlan 10;interface f0/1;ip arp inspection trust;ip dhcp snooping trust;interface f0/2;ip verify source;ip arp inspection limit rate 9;ip dhcp snooping limit rate 6"]
]) test("pending settings survive reopen and paste " + commands, () => {
  const a = open(device);
  a.ok("conf t", ...commands.split(";"));
  const run = a.running(), pasted = open(device);
  pasted.ok("conf t", ...run.split("\n").map(l => l.trim()).filter(l => l && l !== "!" && l !== "end"));
  assert.equal(pasted.running(), run);
  assert.equal(open(device, JSON.parse(JSON.stringify(a.backend.spec()))).out("show run"), run);
});

for (const [setup, command, expected] of [
  ["conf t;ntp master 3;ntp master", "do show run", /ntp master 8/],
  ["conf t;ip access-list extended E", "permit ip 10.0.0.0 255.255.255.0", /wildcard/i],
  ["conf t;ip access-list extended E", "permit ip any 10.0.0.0 255.255.255.0", /wildcard/i],
  ["conf t;int g0/0;ipv6 address 2001:db8::1/64;no shut;end", "show ipv6 route 2001:db8::10", /2001:db8::\/64/],
  ...["ipv6 dhcp relay destination 2001:db8::2","ipv6 dhcp server X"].map(c => ["conf t;int g0/0;ipv6 dhcp relay destination 2001:db8::1", c, /relay/i]),
  ...["ipv6 dhcp client","ipv6 address dhcp"].map(c => ["conf t;int g0/0", c, /PC|host/]),
  ["conf t;ipv6 dhcp pool P","address prefix 2001:db8::/120", /112/],
  ["conf t;int g0/0;ip ospf cost 5","no ip ospf cost 7", /5/],
]) test(command, () => {
  const {ok,out} = open();
  ok(...setup.split(";"));
  assert.match(out(command), expected);
});

for (const name of ["vlan.dat","config.text","c2960-lanbasek9-mz.150-2.SE4.bin"]) test("protect " + name, () => {
  assert.match(open("S").out("copy running-config flash:" + name), /reserved|protected/i);
});
test("default flash name and existing passwords", () => {
  const {ok,out} = open();
  ok("conf t","enable password small","security passwords min-length 10","end","copy running-config flash:","");
  assert.match(out("dir"), /running-config/);
  ok("copy flash:running-config running-config", "conf t");
  assert.match(out("enable password tiny"), /too short/);
});
for (const type of ["standard","extended"]) test("remove " + type, () => {
  open().ok("conf t","ip access-list "+type+" X","exit","no ip access-list "+type+" X");
});
test("remove by value", () => {
  open().ok("conf t","ntp master 3","no ntp master 3","ip domain name a.test","no ip domain name a.test","snmp-server host 192.0.2.1 abc","no snmp-server host 192.0.2.1 abc","router ospf 1","area 1 range 10.0.0.0 255.0.0.0","no area 1 range 10.0.0.0 255.0.0.0");
});

test("a PC keeps redirected output in its project", () => {
  const a = open("A");
  a.ok("ipconfig > settings.txt");
  const text = a.out("more settings.txt");
  assert.doesNotMatch(text, /%/);
  assert.equal(open("A", JSON.parse(JSON.stringify(a.backend.spec()))).out("more settings.txt"), text);
});

test("reopened settings take effect when their prerequisites appear", () => {
  const a = open();
  a.ok("conf t", "router ospf 1", "passive-interface g0/1", "exit", "ip dhcp pool EARLY", "default-router 192.0.2.1", "end");
  const b = open("R", JSON.parse(JSON.stringify(a.backend.spec())));
  b.ok("conf t", "router ospf 1", "network 192.0.2.0/24 area 0", "exit", "ip dhcp pool EARLY", "network 192.0.2.0 255.255.255.0");
  const router = b.backend.spec().nodes[0];
  assert.deepEqual(router.ospf.passive, ["GigabitEthernet0/1"]);
  assert.equal(router.services.dhcp.router, "192.0.2.1");
  assert.equal(router.pendingPools, undefined);
  assert.equal(router.pendingOspf, undefined);
});
