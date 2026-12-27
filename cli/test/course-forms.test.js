// Command forms from course activities: each is typed the way the activity writes it and must do what it says.
import {test} from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const spec = () => ({nodes: [{name: "R1", kind: "router", model: "R4"}, {name: "R2", kind: "router", model: "R4"}, {name: "S1", kind: "switch", model: "S24"}, {name: "PC1", kind: "host", model: "PC"}],
  links: [["R1:GigabitEthernet0/0", "S1:FastEthernet0/1"], ["PC1:FastEthernet0", "S1:FastEthernet0/2"], ["R2:GigabitEthernet0/0", "S1:FastEthernet0/3"]]});
function lab() {
  const backend = engineBackend(spec()), sessions = {};
  const open = d => sessions[d] ||= createSession(backend, d, {authenticate: false, mode: "priv"});
  const run = (d, ...lines) => lines.map(l => open(d).exec(l).output || "").join("\n");
  const ok = (d, ...lines) => { for (const l of lines) { const out = run(d, l); assert.doesNotMatch(out, /(^|\n)\s*%/, `${d}: ${l}\n${out}`); } };
  return {backend, run, ok, open};
}
const addressed = () => {
  const l = lab();
  l.ok("R1", "conf t", "interface g0/0", "ip address 10.0.0.1 255.255.255.0", "ipv6 address 2001:db8::1/64", "no shutdown", "end");
  l.ok("R2", "conf t", "interface g0/0", "ip address 10.0.0.2 255.255.255.0", "no shutdown", "end");
  l.backend.advance(40);
  return l;
};

test("name and key commands in their spaced spellings", () => {
  const {ok, run} = lab();
  ok("R1", "conf t", "hostname R1", "no ip domain lookup", "ip domain name example.com", "crypto key generate rsa general-keys modulus 1024", "end");
  const text = run("R1", "show running-config");
  assert.match(text, /ip domain.name example\.com/); assert.match(text, /no ip domain.lookup/);
});

test("a shortest password length is enforced", () => {
  const {ok, run} = lab();
  ok("R1", "conf t", "security passwords min-length 10");
  assert.match(run("R1", "enable secret class"), /at least 10 characters/);
  ok("R1", "enable secret class12345", "end");
  assert.match(run("R1", "show running-config"), /security passwords min-length 10/);
});

test("remote sign-in closes after repeated failures", () => {
  const l = addressed();
  l.ok("R1", "conf t", "username ana secret right-word", "line vty 0 4", "login local", "transport input telnet", "exit", "login block-for 120 attempts 2 within 60", "end");
  const pc = l.open("R2");
  for (let i = 0; i < 2; i++) { pc.exec("telnet 10.0.0.1"); pc.exec("ana"); pc.exec("wrong"); while (pc.authenticating) pc.exec("wrong"); }
  assert.match(pc.exec("telnet 10.0.0.1").output, /connection failed/);
  assert.match(l.run("R1", "show login"), /closed for another/);
  l.backend.advance(200);
  assert.doesNotMatch(pc.exec("telnet 10.0.0.1").output, /connection failed/);
});

test("no with the value typed removes that value, and only that value", () => {
  const {ok, run} = addressed();
  ok("R1", "conf t", "interface g0/0");
  assert.match(run("R1", "no ip address 10.9.9.9 255.255.255.0"), /does not have the address/);
  ok("R1", "no ip address 10.0.0.1 255.255.255.0", "no ip address", "no ipv6 address 2001:db8::1/64", "ip ospf cost 5", "no ip ospf cost 5", "end");
  assert.doesNotMatch(run("R1", "show running-config"), /10\.0\.0\.1|2001:db8::1|ospf cost/);
});

test("a subinterface may carry a VLAN other than the number in its name", () => {
  const {ok, run, backend} = lab();
  ok("S1", "conf t", "vlan 30", "interface f0/1", "switchport mode trunk", "interface f0/2", "switchport mode access", "switchport access vlan 30", "end");
  ok("R1", "conf t", "interface g0/0", "no shutdown", "interface g0/0.5", "encapsulation dot1q 30", "ip address 192.168.30.1 255.255.255.0", "end");
  ok("PC1", "conf t", "interface FastEthernet0", "ip address 192.168.30.10 255.255.255.0", "exit", "ip route 0.0.0.0 0.0.0.0 192.168.30.1", "end");
  backend.advance(5);
  assert.match(run("R1", "ping 192.168.30.10"), /[45] answered/);
  assert.match(run("R1", "show running-config"), /interface GigabitEthernet0\/0\.5\n encapsulation dot1q 30\n/);
  assert.match(run("R1", "conf t", "interface g0/0.6", "encapsulation dot1q 30"), /already carries VLAN 30/);
});

test("clear commands", () => {
  const {ok} = addressed();
  ok("R1", "conf t", "router ospf 1", "network 10.0.0.0 0.0.0.255 area 0", "end", "clear ip ospf process", "clear ipv6 neighbors");
  ok("R1", "conf t", "access-list 1 permit any", "interface g0/0", "ip nat inside", "exit", "ip nat inside source list 1 interface g0/0 overload", "end", "clear ip nat statistics");
});

test("show forms", () => {
  const l = addressed();
  l.ok("R1", "conf t", "cdp run", "lldp run", "router ospf 1", "network 10.0.0.0 0.0.0.255 area 0", "exit", "ip route 192.168.4.0 255.255.255.0 10.0.0.2", "ipv6 route 2001:db8:4::/64 2001:db8::2", "end");
  l.ok("R2", "conf t", "hostname R2", "lldp run", "end");
  l.backend.advance(90);
  const has = (d, line, re) => assert.match(l.run(d, line), re, line);
  has("R1", "show ip interface g0/0", /IPv4 address 10\.0\.0\.1\/24/);
  has("R1", "show ipv6 interface g0/0", /2001:db8::1/);
  has("R1", "show ip ospf interface g0/0", /GigabitEthernet0\/0/);
  has("R1", "show ip route 192.168.4.9", /192\.168\.4\.0\/24: static route via 10\.0\.0\.2/);
  has("R1", "show ipv6 route static", /2001:db8:4::\/64/);
  has("R1", "show ipv6 route 2001:DB8:4::/64", /2001:db8:4::\/64/);
  has("R1", "show clock detail", /Time source/);
  const known = l.run("R1", "show cdp neighbors detail").match(/Device ID: (\S+)/)[1];
  has("R1", `show cdp entry ${known}`, new RegExp(`Device ID: ${known}`)); has("R1", "show cdp entry *", /Device ID/);
  has("R1", "show lldp entry R2", /R2/);
  has("S1", "show etherchannel", /./); has("S1", "show spanning-tree active", /Root/); has("S1", "show mac-address-table", /MAC/);
  has("S1", "show mac address-table dynamic", /MAC/); has("S1", "show spanning-tree summary totals", /forwarding|Blocking|pvst/i);
  has("S1", "show spanning-tree interface f0/1 detail", /FastEthernet0\/1/);
  has("S1", "show sdm prefer", /IPv4 and IPv6/);
  has("R1", "show file systems", /flash:/); has("R1", "show boot", /\.bin/); has("R1", "show ip nat translations verbose", /./);
});

test("copies to and from flash", () => {
  const {ok, run} = addressed();
  ok("R1", "copy running-config flash:backup.cfg", "conf t", "hostname Changed", "end");
  assert.match(run("R1", "more flash:backup.cfg"), /interface GigabitEthernet0\/0/);
  ok("R1", "copy flash:backup.cfg running-config");
  assert.match(run("R1", "show running-config"), /hostname (Router|R1)/);
  assert.match(run("R1", "copy running-config usb0:"), /no USB drive/);
});

test("a DHCP pool with a domain name and a lease in days, hours and minutes", () => {
  const {ok, run, backend} = addressed();
  ok("R1", "conf t", "ip dhcp pool LAN", "network 10.0.0.0 255.255.255.0", "default-router 10.0.0.1", "domain-name example.com", "lease 1 2 30", "end");
  assert.match(run("R1", "show running-config"), /domain-name example\.com\n/);
  ok("PC1", "conf t", "interface FastEthernet0", "ip address dhcp", "end", "ipconfig /renew");
  backend.advance(5);
  assert.match(run("PC1", "ipconfig"), /DNS suffix[ .]+ example\.com/);
  assert.match(run("R1", "show ip dhcp pool"), /lease 95400 s/);
});

test("PC command prompt forms", () => {
  const {run, ok, open, backend} = addressed();
  ok("PC1", "conf t", "interface FastEthernet0", "ip address 10.0.0.50 255.255.255.0", "end");
  assert.match(run("PC1", "ping -n 2 10.0.0.1"), /2 sent/);
  assert.match(run("PC1", "ping -4 10.0.0.1"), /4 sent/);
  assert.match(run("PC1", "ping -t 10.0.0.1"), /until you stop/);
  assert.match(run("PC1", "ping –n 1 10.0.0.1"), /1 sent/);
  assert.match(run("PC1", "tracert -d 10.0.0.1"), /reached/);
  assert.match(run("PC1", "arp -a"), /10\.0\.0\.1/);
  ok("PC1", "arp -d", "ipconfig /flushdns", "ipv6config /all");
  assert.equal(run("PC1", "ping -n 3 10.0.0.1 > lan.txt"), "");
  assert.match(run("PC1", "dir *.txt"), /lan\.txt/);
  assert.match(run("PC1", "more lan.txt"), /3 sent/);
});

test("ping alone asks for the address and the options", () => {
  const {open} = addressed();
  const s = open("R1");
  const answers = ["ip", "10.0.0.2", "3", "", "", "y", "", "", "", "", "", "", ""];
  s.exec("ping");
  assert.match(s.prompt(), /Protocol/);
  let out = "";
  for (const a of answers) out = s.exec(a).output;
  assert.match(out, /3 sent, 3 answered/);
  assert.match(s.prompt(), /#$/);
  assert.match(s.exec("ping 10.0.0.2 repeat 500").output, /500 sent/);
});

test("further spellings", () => {
  const {ok, run} = addressed();
  ok("R1", "conf t", "ntp master 4", "ntp update-calendar", "router ospf 1", "area 1 range 192.168.0.0 255.255.0.0", "exit", "radius server ONE", "address ipv4 10.0.0.9 auth-port 1812", "exit",
    "snmp-server host 10.0.0.9 public", "interface g0/0", "no ip proxy-arp", "exit", "no ip http server", "end", "debug ip nat", "undebug ip nat");
  assert.match(run("R1", "show running-config"), /range 192\.168\.0\.0\/16/);
  ok("S1", "conf t", "interface f0/5", "switchport mode access", "switchport port-security", "switchport port-security mac-address 0010.11e8.3cbb", "end");
  assert.match(run("S1", "show running-config"), /00:10:11:e8:3c:bb/);
});

test("what is not simulated is refused with the reason", () => {
  const {run} = addressed();
  const refused = (d, lines, why) => assert.match(run(d, ...lines), why, lines.at(-1));
  refused("R1", ["conf t", "boot system flash c2900.bin"], /boot system/);
  refused("R1", ["ipv6 route 2001:db8:9::/64 GigabitEthernet0/0"], /next-hop/);   // an Ethernet exit needs the neighbor's address
  assert.equal(run("R1", "ipv6 route 2001:db8:9::/64 Serial0/1/0"), "");   // a serial line has one neighbor: the exit is enough
  refused("R1", ["ip http server", "end"], /web management/);
  refused("R1", ["setup"], /guided setup/);
});

test("service timestamps with msec, for log and for debug messages", () => {
  const {ok, run} = lab();
  ok("R1", "conf t", "service timestamps debug datetime msec", "end");
  assert.match(run("R1", "show running-config"), /service timestamps debug datetime msec\n/);
  assert.doesNotMatch(run("R1", "show running-config"), /service timestamps log/);
  ok("R1", "conf t", "service timestamps log datetime msec", "end");
  assert.match(run("R1", "show running-config"), /service timestamps log datetime\n/);
  ok("R1", "conf t", "no service timestamps debug", "end");
  assert.doesNotMatch(run("R1", "show running-config"), /timestamps debug/);
});

test("an interface range pasted with long dashes", () => {
  const {ok} = lab();
  ok("S1", "conf t", "interface range f0/1 – 4, f0/7–8", "shutdown", "end");
});

test("protocols a list cannot match are refused with the reason", () => {
  const {run} = lab();
  assert.match(run("R1", "conf t", "access-list 100 permit ospf any any"), /ip, icmp, tcp, udp, gre or esp/);
});

test("clock set in either order, and USB or web lines refused with the reason", () => {
  const {ok, run} = lab();
  ok("R1", "clock set 15:28:00 Nov 11 2020");
  assert.match(run("R1", "show clock"), /2020-11-11T15:28/);
  ok("R1", "clock set 15:08:00 26 Oct 2022");
  assert.match(run("R1", "show clock"), /2022-10-26T15:08/);
  assert.match(run("R1", "copy usb0:backup.txt running-config"), /no USB drive/);
  assert.match(run("R1", "conf t", "ip http authentication local"), /web management/);
});

test("a switch recognizes Vlan1 and takes both static MAC commands", () => {
  const {run, ok} = lab();
  ok("S1", "conf t", "interface Vlan1", "exit");
  ok("S1", "mac address-table static 0050.56be.6c89 vlan 99 interface fastethernet 0/6", "no mac address-table static 0050.56be.6c89 vlan 99 interface fastethernet 0/6");
});

test("VLAN 1 of a switch nobody has configured is in show ip interface and the brief list", () => {
  const b = engineBackend({nodes: [{name: "S1", kind: "switch", model: "S8"}], links: []}), s = createSession(b, "S1", {mode: "priv"});
  const vlan1 = s.exec("show ip interface brief | json").json.filter(r => r.name === "vlan1");
  assert.deepEqual(vlan1, [{name: "vlan1", address: null, method: "none", admin: "down", link: "down"}]);
  assert.match(s.exec("show ip interface brief").output, /Vlan1\s+-\s+none\s+down\s+down/i);
  assert.match(s.exec("show ip interface").output, /vlan1 is administratively down, line protocol is down\n  No IPv4 address/);
  // once configured it is listed once
  for (const l of ["conf t", "interface vlan 1", "ip address 10.0.0.2 255.255.255.0", "no shutdown", "end"]) assert.doesNotMatch(s.exec(l).output, /%/, l);
  assert.equal(s.exec("show ip interface brief | json").json.filter(r => r.name === "vlan1").length, 1);
  assert.equal((s.exec("show ip interface").output.match(/^vlan1 is/gm) || []).length, 1);
});

test("successful sign-in shows the exec banner last and the device logs both outcomes", () => {
  const l = addressed();
  l.ok("R1", "conf t", "banner motd #Welcome#", "banner login #Enter your account#", "banner exec #Ready#",
    "login delay 4", "login on-success log", "login on-failure log", "username lab secret practice",
    "line console 0", "login local", "line vty 0 4", "login local", "transport input all", "end");
  const consoleSession = createSession(l.backend, "R1");
  assert.equal(consoleSession.greeting, "Welcome\nEnter your account");
  consoleSession.exec("lab");
  assert.equal(consoleSession.exec("practice").output, "Ready");
  const pc = l.open("R2");
  pc.exec("telnet 10.0.0.1"); pc.exec("lab");
  assert.match(pc.exec("wrong").output, /match|refused/);
  assert.match(l.run("R1","show logging"), /Remote sign-in failed/);
  const other = createSession(l.backend,"R2",{mode:"priv"});
  assert.doesNotMatch(other.exec("telnet 10.0.0.1").output,/connection failed/);   // the delay makes the next try wait; it refuses nobody
  other.exec("lab");
  assert.match(other.exec("practice").output,/Welcome\nEnter your account\nReady/);
  assert.match(l.run("R1","show logging"), /Remote sign-in succeeded/);
});
