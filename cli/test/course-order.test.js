// Commands typed in the order a lab sheet lists them: a setting is kept when typed and takes effect once what it needs exists.
import {test} from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const spec = () => ({nodes: [
  {name: "R", kind: "router", model: "R2"},
  {name: "S", kind: "switch", model: "S24"},
  {name: "A", kind: "host", ifaces: {eth0: "dhcp"}},
], links: [["R:GigabitEthernet0/0", "S:FastEthernet0/1"], ["A:eth0", "S:FastEthernet0/2"]]});
const open = (device = "R", net = spec()) => {
  const backend = engineBackend(net), s = createSession(backend, device, {authenticate: false, mode: "priv"});
  const out = l => s.exec(l).output || "";
  const ok = (...lines) => { for (const l of lines) { const o = out(l); assert.ok(!o.startsWith("%") && !o.includes("^\n%"), `${l} -> ${o}`); } };
  const config = () => out("do show running-config").replace(/^/, "");
  return {backend, s, out, ok, config, running: () => { s.exec("end"); const t = out("show running-config"); s.exec("configure terminal"); return t; }};
};

test("a DHCP pool network typed before the interface has its address", () => {
  const {ok, running} = open();
  ok("conf t", "ip dhcp excluded-address 192.168.10.1 192.168.10.9", "ip dhcp pool P", "network 192.168.10.0 255.255.255.0", "default-router 192.168.10.1", "exit",
    "ip dhcp pool FAR", "network 192.168.20.0 255.255.255.0", "exit",
    "interface g0/0", "ip address 192.168.10.1 255.255.255.0", "no shutdown");
  assert.match(running(), /ip dhcp pool P\n(?: .*\n)*? range 192\.168\.10\.1 192\.168\.10\.254/);
});

test("DHCP snooping settings typed before snooping is turned on", () => {
  const {ok, running, out, backend} = open("S");
  ok("conf t", "ip dhcp snooping vlan 1", "interface f0/1", "ip dhcp snooping trust", "exit", "interface f0/2", "ip dhcp snooping limit rate 6", "exit");
  assert.match(running(), / ip dhcp snooping trust/);
  assert.match(running(), /^ip dhcp snooping vlan 1$/m);
  assert.doesNotMatch(running(), /^ip dhcp snooping$/m);
  assert.match(out("do show ip dhcp snooping"), /disabled|not enabled|off/i);
  assert.ok(!backend.state("S").dhcpSnooping);
  ok("ip dhcp snooping");
  assert.match(running(), /^ip dhcp snooping$/m);
  assert.match(running(), / ip dhcp snooping trust/);
});

test("ip ospf area on an interface before router ospf", () => {
  const {ok, running, backend} = open();
  ok("conf t", "interface g0/0", "ip ospf 10 area 0", "ip address 10.0.0.1 255.255.255.0", "no shutdown", "exit", "router ospf 10", "router-id 1.1.1.1");
  assert.match(running(), /network interface GigabitEthernet0\/0/);
  assert.equal(backend.spec().nodes[0].ospf.processId, 10);
});

test("static routes out of a port or to a prefix that is not there yet", () => {
  const {ok, running, out} = open();
  ok("conf t", "ip route 0.0.0.0 0.0.0.0 s0/1/0", "ipv6 route ::/0 2001:db8::1", "ip route 10.9.0.0 255.255.0.0 g0/1 10.8.0.1");
  assert.match(running(), /ip route 0\.0\.0\.0 0\.0\.0\.0 Serial0\/1\/0/);
  assert.match(running(), /ipv6 route ::\/0 2001:db8::1/);
  assert.doesNotMatch(out("do show ip route"), /10\.9\.0\.0/);
});

test("an IPv6 route with a port and a next hop before the port has an address", () => {
  const {ok, running, out} = open();
  ok("conf t", "ipv6 route ::/0 g0/1 2001:db8:5::2");
  assert.match(running(), /ipv6 route ::\/0 GigabitEthernet0\/1 2001:db8:5::2/);
  assert.match(out("do show ipv6 static"), /not in the table/);
  ok("interface g0/1", "ipv6 address 2001:db8:5::1/64", "no shutdown");
  assert.match(running(), /ipv6 route ::\/0 GigabitEthernet0\/1 2001:db8:5::2/);
});

test("NAT rules typed before their pool, list and interface address", () => {
  const {ok, running} = open();
  ok("conf t", "ip nat inside source list 1 pool P", "ip nat inside source list 2 interface g0/1 overload");
  assert.match(running(), /ip nat inside source list 1 pool P/);
  assert.match(running(), /ip nat inside source list 2 interface GigabitEthernet0\/1 overload/);
  ok("ip nat pool P 203.0.113.5 203.0.113.9 netmask 255.255.255.0", "access-list 1 permit any", "access-list 2 permit any", "interface g0/1", "ip address 203.0.113.1 255.255.255.0", "no shutdown");
});

test("a tunnel source without an address", () => {
  const {ok, running, out} = open();
  ok("conf t", "interface tunnel 0", "tunnel source g0/0", "tunnel destination 198.51.100.2");
  assert.match(running(), /tunnel source GigabitEthernet0\/0/);
  assert.match(out("do show interfaces tunnel 0"), /down because .*address/is);
});

test("router advertisement flags typed before the advertised prefix", () => {
  const {ok, running} = open();
  ok("conf t", "interface g0/0", "ipv6 nd other-config-flag", "ipv6 nd managed-config-flag", "ipv6 address 2001:db8:1::1/64", "no shutdown");
  assert.match(running(), / ipv6 nd other-config-flag/);
});

test("the OSPF neighbor comes up when the area was typed before the address", () => {
  const net = {nodes: [{name: "R1", kind: "router", model: "R2"}, {name: "R2", kind: "router", model: "R2"}], links: [["R1:GigabitEthernet0/0", "R2:GigabitEthernet0/0"]]};
  const backend = engineBackend(net);
  for (const [name, n] of [["R1", 1], ["R2", 2]]) {
    const s = createSession(backend, name, {authenticate: false, mode: "priv"});
    for (const l of ["conf t", "interface g0/0", "ip ospf 1 area 0", `ip address 10.0.0.${n} 255.255.255.0`, "no shutdown", "end"]) assert.doesNotMatch(s.exec(l).output || "", /%/, l);
  }
  const s = createSession(backend, "R1", {authenticate: false, mode: "priv"});
  backend.tick?.(60);
  assert.match(s.exec("show ip ospf neighbor").output, /10\.0\.0\.2/);
});

test("a static route with a next hop that is not connected is installed once another route reaches it", () => {
  const {ok, out} = open();
  ok("conf t", "ip route 10.9.0.0 255.255.0.0 10.8.0.1", "ip route 10.8.0.0 255.255.0.0 10.0.0.2", "interface g0/0", "no shutdown");
  assert.doesNotMatch(out("do show ip route"), /10\.9\.0\.0/);
  ok("ip address 10.0.0.1 255.255.255.0");
  assert.match(out("do show ip route"), /10\.9\.0\.0\/16 .*via 10\.0\.0\.2/);
});

test("a NAT rule typed first translates once its pool and list exist", () => {
  const net = {nodes: [{name: "R", kind: "router", ifaces: {in: "10.0.0.1/24", out: "203.0.113.1/24"}}, {name: "A", kind: "host", ifaces: {eth0: "10.0.0.10/24"}, gw: "10.0.0.1"},
    {name: "B", kind: "server", ifaces: {eth0: "203.0.113.100/24"}}], links: [["R:in", "A:eth0"], ["R:out", "B:eth0"]]};
  const {ok, backend, out} = open("R", net);
  ok("conf t", "ip nat inside source list 1 pool P", "interface in", "ip nat inside", "exit", "interface out", "ip nat outside", "exit");
  assert.match(out("do show ip nat statistics"), /pool P is not defined/);
  ok("ip nat pool P 203.0.113.5 203.0.113.9 netmask 255.255.255.0", "access-list 1 permit any");
  assert.equal(backend.application("A", {do: "ping", dst: "203.0.113.100"}).ok, true);
  assert.match(out("do show ip nat translations"), /203\.0\.113\.5/);
});

test("show says what a stored setting is waiting for", () => {
  const {ok, out} = open();
  ok("conf t", "ip route 0.0.0.0 0.0.0.0 s0/1/0", "ip dhcp pool P", "network 192.168.10.0 255.255.255.0", "exit");
  assert.match(out("do show ip static route"), /0\.0\.0\.0\/0.*Serial0\/1\/0.*(down|no address)/);
  assert.match(out("do show ip dhcp pool"), /192\.168\.10\.0\/24 \(reached through a relay\)/);
});

test("interface settings typed before the port has an address", () => {
  const {ok, running, out} = open();
  ok("conf t", "access-list 1 permit any", "router rip", "network 10.0.0.0", "passive-interface g0/1", "router eigrp 1", "network 10.0.0.0", "passive-interface g0/1", "exit",
    "interface g0/1", "ip access-group 1 in", "ip helper-address 10.1.1.1", "standby 1 ip 10.0.0.254");
  assert.match(running(), /interface GigabitEthernet0\/1\n(?: .*\n)*? ip access-group 1 in/);
  assert.match(running(), / ip helper-address 10\.1\.1\.1/);
  assert.match(running(), / standby 1 ip 10\.0\.0\.254/);
  assert.match(running(), / passive-interface GigabitEthernet0\/1/);
  assert.match(out("do show ip interface g0/1"), /Access list in: 1/);
  ok("interface g0/1", "ip address 10.0.0.1 255.255.255.0", "no shutdown", "no ip access-group 1 in");
  assert.doesNotMatch(running(), /ip access-group/);
});

test("a relayed DHCP pool typed first does not block addressing other interfaces", () => {
  const {ok, running} = open();
  ok("conf t", "ip dhcp pool FAR", "network 192.168.50.0 255.255.255.0", "default-router 192.168.50.1", "exit",
    "interface g0/0", "ip address 10.0.0.1 255.255.255.0", "no shutdown", "interface tunnel 0", "ip address 10.9.9.1 255.255.255.0");
  assert.match(running(), /ip dhcp pool FAR/);
  assert.match(running(), /ip address 10\.0\.0\.1 255\.255\.255\.0/);
});

test("a relayed pool typed first is printed so it pastes back, and leases through the relay", () => {
  const net = {nodes: [{name: "SRV", kind: "router", model: "R2"}, {name: "GW", kind: "router", model: "R2"}, {name: "PC", kind: "host", model: "PC"}],
    links: [["SRV:GigabitEthernet0/0", "GW:GigabitEthernet0/0"], ["GW:GigabitEthernet0/1", "PC:FastEthernet0"]]};
  const {ok, backend, running} = open("SRV", net);
  ok("conf t", "ip dhcp pool FAR", "network 192.168.20.0 255.255.255.0", "default-router 192.168.20.1", "exit",
    "interface g0/0", "ip address 10.0.0.1 255.255.255.0", "no shutdown", "exit", "ip route 192.168.20.0 255.255.255.0 10.0.0.2");
  const text = running();
  assert.match(text, / netmask 255\.255\.255\.0\n range 192\.168\.20\.1 192\.168\.20\.254/);
  const again = open("SRV", net);
  again.ok("conf t", ...text.split("\n").map(l => l.trim()).filter(l => l && l !== "!" && l !== "end"));
  assert.equal(again.running(), text);
  const gw = createSession(backend, "GW", {authenticate: false, mode: "priv"}), pc = createSession(backend, "PC", {authenticate: false, mode: "priv"});
  for (const l of ["conf t", "interface g0/0", "ip address 10.0.0.2 255.255.255.0", "no shutdown", "interface g0/1", "ip address 192.168.20.1 255.255.255.0", "ip helper-address 10.0.0.1", "no shutdown", "end"]) assert.doesNotMatch(gw.exec(l).output || "", /%/, l);
  for (const l of ["conf t", "interface FastEthernet0", "ip address dhcp", "end"]) pc.exec(l);
  backend.advance(10);
  pc.exec("ipconfig /renew");
  assert.match(pc.exec("ipconfig").output, /192\.168\.20\.\d+/);
});
