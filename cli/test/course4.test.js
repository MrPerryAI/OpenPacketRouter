// Course command lines, fourth round (gaps-4): accepted, acted on, shown, saved and pasted back.
import test from "node:test";
import assert from "node:assert/strict";
import {scryptSync} from "node:crypto";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {applySpec} from "../../engine/src/live.js";
import {Network} from "../../engine/src/network.js";
import {linuxCommands} from "../src/backends/linux.js";
import {uciCommands} from "../src/backends/openwrt.js";
import {runPracticeChecks} from "../src/checks.js";
import {credentialDigest} from "../../engine/src/management.js";

const net = () => engineBackend({format: "openpacketrouter.spec/1", name: "subs", nodes: [{name: "R1", kind: "router"}, {name: "S1", kind: "switch"}], links: [["R1:eth0", "S1:p1"]]});
const session = (b, mode = "priv", device = "R1") => { const s = createSession(b, device, {mode}); return line => s.exec(line).output; };
const ok = (run, ...lines) => { for (const line of lines) { const out = run(line); assert.ok(!/^\s*(\^\n)?% /m.test(out), `${line} -> ${out}`); } };
const config = (b, device = "R1") => createSession(b, device, {mode: "priv"}).exec("show running-config").output;
const reopen = b => engineBackend(structuredClone(b.spec()));
const block = (b, name) => config(b).split(`interface ${name}\n`)[1].split("\n!")[0];
/** The running configuration, typed into a fresh device and reopened from the file, is accepted and reads back the same. */
function pastes(b, device = "R1", make = net) {
  const text = config(b, device);
  const lines = text.split("\n").filter(l => l && !/^(!|end$|Building|Current)/.test(l));
  const fresh = make(), typed = session(fresh, "config", device);
  ok(typed, ...lines.map(l => l.trim()));
  assert.equal(config(fresh, device), text);
  assert.equal(config(reopen(b), device), text);
}

// ----- 1. ip default-gateway outside the subnet -----
const lan = () => engineBackend({format: "openpacketrouter.spec/1", name: "gw", nodes: [
  {name: "R", kind: "router", ifaces: {eth0: "10.0.0.1/24", eth1: "10.0.1.1/24"}}, {name: "S", kind: "switch"}, {name: "H", kind: "host", ifaces: {eth0: "10.0.1.10/24"}, gw: "10.0.1.1"}],
  links: [["R:eth0", "S:p1"], ["R:eth1", "H:eth0"]]});

test("a wrong default gateway is taken and does not work; typing the right one replaces it", () => {
  const b = lan(), s = session(b, "config", "S");
  ok(s, "interface vlan 1", "ip address 10.0.0.2 255.255.255.0", "no shutdown", "exit", "ip default-gateway 192.0.2.1");
  assert.match(config(b, "S"), /192\.0\.2\.1/);
  assert.match(config(reopen(b), "S"), /192\.0\.2\.1/);
  b.advance?.(40);
  assert.doesNotMatch(session(b, "priv", "S")("ping 10.0.1.10"), /100% success/);
  pastes(b, "S", lan);
  ok(s, "ip default-gateway 10.0.0.1");
  assert.doesNotMatch(config(b, "S"), /192\.0\.2\.1/);
  assert.match(session(b, "priv", "S")("ping 10.0.1.10"), /100% success/);
  const linux = linuxCommands(b.getConfig("S"), {kind: "switch", ports: b.ports("S")}).join("\n");
  assert.match(linux, /10\.0\.0\.1/);
});

test("the exports name an off-subnet gateway instead of a command Linux would refuse", () => {
  const b = lan(), s = session(b, "config", "S");
  ok(s, "interface vlan 1", "ip address 10.0.0.2 255.255.255.0", "exit", "ip default-gateway 192.0.2.1");
  const options = {kind: "switch", ports: b.ports("S")};
  for (const text of [linuxCommands(b.getConfig("S"), options).join("\n"), uciCommands(b.getConfig("S"), options).join("\n")]) {
    assert.doesNotMatch(text, /^ip route add default via 192\.0\.2\.1/m);
    assert.match(text, /^# .*192\.0\.2\.1.*not on/m);
  }
});

// ----- 2. subinterface settings before the address -----
const SUB = ["interface eth0.10", "encapsulation dot1q 10"];
for (const [name, lines, want] of [
  ["ip ospf cost", ["ip ospf cost 50"], /ip ospf cost 50/],
  ["standby priority", ["standby 1 priority 150"], /standby 1 priority 150/],
  ["standby preempt", ["standby 1 preempt"], /standby 1 preempt/],
  ["standby timers", ["standby 1 timers 2 7"], /standby 1 timers 2 7/],
  ["vrrp priority", ["vrrp 2 priority 120"], /vrrp 2 priority 120/],
  ["vrrp preempt off", ["no vrrp 2 preempt"], /no vrrp 2 preempt/],
  ["vrrp interval", ["vrrp 2 interval 3"], /vrrp 2 interval 3/],
]) test(`${name} is kept on a subinterface that has no address yet`, () => {
  const b = net();
  ok(session(b, "config"), ...SUB, ...lines);
  assert.match(block(b, "eth0.10"), want);
  assert.match(block(reopen(b), "eth0.10"), want);
  pastes(b);
});

test("settings typed before the address act once it is there", () => {
  const b = net(), r = session(b, "config");
  ok(r, ...SUB, "ip ospf cost 50", "standby 1 priority 150", "vrrp 2 priority 120",
    "ip address 10.0.10.1 255.255.255.0", "standby 1 ip 10.0.10.254", "vrrp 2 ip 10.0.10.253", "exit", "router ospf 1", "network 10.0.10.0 0.0.0.255 area 0", "end");
  b.advance(30);
  const show = session(b);
  assert.match(show("show standby"), /150/);
  assert.match(show("show vrrp"), /120/);
  assert.match(show("show ip ospf interface eth0.10"), /broadcast\s+50\b/);
  pastes(b);
});

test("removing a subinterface address keeps its settings, and the result pastes back", () => {
  const b = net(), r = session(b, "config");
  ok(r, ...SUB, "ip address 10.0.10.1 255.255.255.0", "standby 1 ip 10.0.10.254", "standby 1 priority 110", "vrrp 2 priority 110", "ip ospf cost 5", "no ip address");
  for (const want of [/standby 1 priority 110/, /vrrp 2 priority 110/, /ip ospf cost 5/]) assert.match(block(b, "eth0.10"), want);
  assert.doesNotMatch(block(b, "eth0.10"), /ip address/);
  pastes(b);
});

// ----- 3. SSH over IPv6 -----
const six = () => engineBackend({format: "openpacketrouter.spec/1", name: "ssh", nodes: [{name: "PC", kind: "host", ifaces6: {eth0: "2001:db8::2/64"}}, {name: "R1", kind: "router", ifaces6: {eth0: "2001:db8::1/64"}}], links: [["PC:eth0", "R1:eth0"]]});
const sshd = (b, ...more) => ok(session(b, "config"), "hostname Edge", "ip domain-name example.test", "username test secret sample", "crypto key generate rsa modulus 1024", "line vty 0 4", "login local", "transport input ssh", ...more);

test("a PC signs in by SSH to an IPv6 address, and show ssh lists the session on the server only", () => {
  const b = six(); sshd(b);
  const s = createSession(b, "PC");
  assert.match(s.exec("show ssh").output, /No SSH/);
  assert.doesNotMatch(s.exec("ssh -l test 2001:DB8::1").output, /^%/);
  assert.doesNotMatch(s.exec("sample").output, /^%/);
  assert.match(s.prompt(), /Edge/);
  assert.match(s.exec("show ssh").output, /2001:db8::2/);
});

for (const kind of ["host", "router"]) test(`SSH to an IPv6 address also works from a ${kind} that has an IPv4 address`, () => {
  const b = engineBackend({format: "openpacketrouter.spec/1", name: "dual", nodes: [
    {name: "PC", kind, ifaces: {eth0: "10.0.0.2/24"}, ifaces6: {eth0: "2001:db8::2/64"}},
    {name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24"}, ifaces6: {eth0: "2001:db8::1/64"}}], links: [["PC:eth0", "R1:eth0"]]});
  sshd(b);
  for (const to of ["2001:db8::1", "10.0.0.1"]) {
    const s = createSession(b, "PC");
    if (kind === "router") s.exec("enable");
    assert.doesNotMatch(s.exec(`ssh -l test ${to}`).output, /^%/);
    assert.doesNotMatch(s.exec("sample").output, /^%/);
    assert.match(s.prompt(), /Edge/);
  }
});

test("show ssh does not list the sessions a device itself opened", () => {
  const b = six(); sshd(b);
  const s = createSession(b, "PC");
  s.exec("ssh -l test 2001:db8::1"); s.exec("sample");
  assert.match(createSession(b, "PC").exec("show ssh").output, /No SSH/);
});

test("an IPv4 access-class does not filter an IPv6 SSH session", () => {
  const b = six(); sshd(b, "exit", "access-list 5 deny any", "line vty 0 4", "access-class 5 in");
  const s = createSession(b, "PC");
  assert.doesNotMatch(s.exec("ssh -l test 2001:db8::1").output, /^%/);
});

// ----- 4. OSPFv3 default-information originate -----
const two = () => engineBackend({format: "openpacketrouter.spec/1", name: "o6", nodes: [{name: "R1", kind: "router"}, {name: "R2", kind: "router"}], links: [["R1:eth0", "R2:eth0"]]});
function ospf6Pair() {
  const b = two();
  for (const [n, i] of [["R1", 1], ["R2", 2]]) ok(session(b, "config", n), "ipv6 unicast-routing", "ipv6 router ospf 1", `router-id ${i}.${i}.${i}.${i}`, "exit",
    "interface eth0", `ipv6 address 2001:db8:12::${i}/64`, "ipv6 ospf 1 area 0", "exit");
  b.advance(60);
  return b;
}
/** The metric R2 has for the default: 10 when it follows R1's own route, 1 with `always`, as ospf6d sends it; null when there is none. */
const learned = b => { b.advance(20); return Number(/^O\s+::\/0 via .*\[metric (\d+)\]/m.exec(session(b, "priv", "R2")("show ipv6 route"))?.[1]) || null; };

test("OSPFv3 default-information originate follows the router's own default route", () => {
  const b = ospf6Pair(), r = session(b, "config");
  ok(r, "ipv6 router ospf 1", "default-information originate", "exit");
  assert.equal(learned(b), null);
  ok(r, "ipv6 route ::/0 eth0 2001:db8:12::2");
  assert.equal(learned(b), 10);
  ok(r, "no ipv6 route ::/0 eth0 2001:db8:12::2");
  assert.equal(learned(b), null);
  ok(r, "ipv6 router ospf 1", "default-information originate always");
  assert.equal(learned(b), 1);
  assert.match(config(b), /^ default-information originate always$/m);
  assert.match(config(reopen(b)), /^ default-information originate always$/m);
  ok(r, "no default-information originate");
  assert.equal(learned(b), null);
});

// ----- 5. quiet "no" -----
test("no of an interface setting that was never made says nothing", () => {
  const r = session(net(), "config");
  for (const line of ["no ip default-gateway", "no access-list 5", "no ip access-list standard NONE", "no enable secret", "no enable password", "no router rip"]) assert.equal(r(line), "", line);
  ok(r, "interface eth0");
  for (const line of ["no ip ospf cost", "no ip ospf cost 7", "no ip access-group 1 in", "no standby 1 priority", "no standby 1 preempt", "no standby 1 timers", "no standby 1 ip",
    "no vrrp 1 priority", "no vrrp 1 ip", "no ip helper-address 10.0.0.1", "no ipv6 traffic-filter NONE in"]) assert.equal(r(line), "", line);
});

test("removing a route or a translation that does not exist still says so", () => {
  const r = session(net(), "config");
  for (const line of ["no ip route 10.0.0.0 255.0.0.0 192.0.2.1", "no ip nat inside source static 10.0.0.1 203.0.113.1", "no ip nat inside source list 1 interface eth0 overload"])
    assert.match(r(line), /^%/m, line);
});

// ----- 6. ip route ... name -----
test("a route name is shown in the running configuration, pasted back and removed with the route", () => {
  const b = net(), r = session(b, "config");
  ok(r, "interface eth0", "ip address 10.0.0.1 255.255.255.0", "exit", "ip route 10.9.0.0 255.255.0.0 10.0.0.3 5 name Lab", "ip route 0.0.0.0 0.0.0.0 10.0.0.2 name Backup");
  assert.match(config(b), /^ip route 0\.0\.0\.0 0\.0\.0\.0 10\.0\.0\.2 name Backup$/m);
  assert.match(config(b), /^ip route 10\.9\.0\.0 255\.255\.0\.0 10\.0\.0\.3 5 name Lab$/m);
  pastes(b);
  assert.match(linuxCommands(b.getConfig("R1"), {kind: "router", ports: b.ports("R1")}).join("\n"), /ip route add default via 10\.0\.0\.2/);
  ok(r, "no ip route 0.0.0.0 0.0.0.0 10.0.0.2 name Backup", "no ip route 10.9.0.0 255.255.0.0 10.0.0.3");
  assert.doesNotMatch(config(b), /^ip route/m);
});

// ----- 7. algorithm-type scrypt -----
const type9 = (password, salt) => `$9$${salt}$${crypt64(scryptSync(password, salt, 32, {N: 16384, r: 1, p: 1}))}`;
const HASH = /\$9\$([./0-9A-Za-z]{14})\$([./0-9A-Za-z]{43})/;
const ITOA = "./0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const crypt64 = bytes => { let bits = 0, n = 0, out = ""; for (const x of bytes) { bits = ((bits << 8) | x) & 0xffffff; n += 8; while (n >= 6) { n -= 6; out += ITOA[(bits >> n) & 63]; } } return n ? out + ITOA[(bits << (6 - n)) & 63] : out; };

for (const [name, typed, shown] of [
  ["enable secret", "enable algorithm-type scrypt secret Sample-pass1", /^enable secret 9 \$9\$/m],
  ["username", "username amy algorithm-type scrypt secret Sample-pass1", /^username amy secret 9 \$9\$/m],
  ["username with a level", "username amy privilege 15 algorithm-type scrypt secret Sample-pass1", /^username amy privilege 15 secret 9 \$9\$/m],
]) test(`${name} with scrypt keeps only a salted scrypt hash`, () => {
  const b = net();
  ok(session(b, "config"), typed);
  assert.match(config(b), shown);
  assert.doesNotMatch(JSON.stringify(b.spec()), /Sample-pass1/);
  assert.ok(!JSON.stringify(b.spec()).includes(credentialDigest("Sample-pass1")), "no unsalted digest beside it");
  const [, salt, hash] = HASH.exec(config(b));
  assert.equal(hash, type9("Sample-pass1", salt).split("$")[3]);
  pastes(b);
});

test("a scrypt secret opens enable mode, the console and SSH; a wrong password does not", () => {
  const b = six();
  ok(session(b, "config"), "hostname Edge", "ip domain-name example.test", "enable algorithm-type scrypt secret Enable-pass1", "username test algorithm-type scrypt secret Sample-pass1",
    "crypto key generate rsa modulus 1024", "line vty 0 4", "login local", "transport input ssh", "exit", "line console 0", "login local");
  const s = createSession(b, "PC");
  s.exec("ssh -l test 2001:db8::1");
  assert.match(s.exec("wrong").output, /did not match/);
  assert.doesNotMatch(s.exec("Sample-pass1").output, /^%/);
  assert.match(s.prompt(), /Edge>/);
  s.exec("enable");
  assert.match(s.exec("nope").output, /did not match/);
  s.exec("Enable-pass1");
  assert.match(s.prompt(), /Edge#/);
  const c = createSession(b, "R1", {console: true});
  c.exec(""); if (!/[Uu]sername/.test(c.prompt())) c.exec("");
  c.exec("test"); c.exec("Sample-pass1");
  assert.match(c.prompt(), /Edge>/);
});

test("lab checks accept a scrypt account for a line that asks for that password", () => {
  const b = net();
  ok(session(b, "config"), "interface eth0", "ip address 10.0.0.1 255.255.255.0", "exit", "username amy privilege 15 algorithm-type scrypt secret Sample-pass1");
  const results = runPracticeChecks({...b.spec(), checks: ["Sample-pass1", "Other-pass1"].map(p => ({type: "config", text: p, device: "R1", line: `username amy privilege 15 secret ${p}`, exact: true}))});
  assert.deepEqual(results.map(r => r.status === "done"), [true, false]);
});

// ----- 8. show ssh, EtherChannel -----
const pair = () => engineBackend({format: "openpacketrouter.spec/1", name: "po", nodes: [{name: "S1", kind: "switch"}, {name: "S2", kind: "switch"}], links: [["S1:p1", "S2:p1"], ["S1:p2", "S2:p2"]]});

test("port-channel load-balance is shown, saved, pasted back, removed, and named in the Linux export", () => {
  const b = pair();
  for (const n of ["S1", "S2"]) ok(session(b, "config", n), "interface range p1 - 2", "channel-group 1 mode active");
  const s = session(b, "config", "S1"), show = session(b, "priv", "S1");
  assert.match(show("show etherchannel load-balance"), /src-dst-mac/);
  ok(s, "port-channel load-balance src-ip");
  assert.match(show("show etherchannel load-balance"), /src-ip/);
  assert.match(config(b, "S1"), /^port-channel load-balance src-ip$/m);
  assert.match(config(reopen(b), "S1"), /^port-channel load-balance src-ip$/m);
  assert.equal(b.network().node("S1").channels.get("Po1").balance, "src-ip");
  assert.match(linuxCommands(b.getConfig("S1"), {kind: "switch", ports: b.ports("S1")}).join("\n"), /^# .*load-balance src-ip/m);
  ok(s, "no port-channel load-balance");
  assert.doesNotMatch(config(b, "S1"), /load-balance/);
  assert.equal(b.network().node("S1").channels.get("Po1").balance, undefined);
});

test("show etherchannel port-channel lists each bundle and its ports", () => {
  const b = pair();
  for (const n of ["S1", "S2"]) ok(session(b, "config", n), "interface range p1 - 2", "channel-group 1 mode active");
  b.advance(40);
  const out = session(b, "priv", "S1")("show etherchannel port-channel");
  assert.match(out, /Po1/); assert.match(out, /Protocol:? LACP/); assert.match(out, /p1\s+active\s+bundled/); assert.match(out, /p2\s+active\s+bundled/);
});

// ----- 9. clock rate on the DTE end -----
test("clock rate on the DTE end is refused and not kept", () => {
  const b = engineBackend({format: "openpacketrouter.spec/1", name: "s", nodes: [{name: "A", kind: "router", media: {eth0: "serial"}, ifaces: {eth0: null}, clockRate: {eth0: 64000}}, {name: "B", kind: "router", media: {eth0: "serial"}, ifaces: {eth0: null}}],
    links: [["A:eth0", "B:eth0", 1, {cable: "serial", dce: "A:eth0"}]]});
  const r = session(b, "config", "B");
  ok(r, "interface eth0");
  assert.match(r("clock rate 128000"), /^% .*DTE.*DCE/);
  assert.doesNotMatch(config(b, "B"), /clock rate/);
  assert.equal(r("no clock rate"), "");
  ok(session(b, "config", "A"), "interface eth0", "clock rate 128000");
});

// ----- review 82 -----
const l3 = () => engineBackend({format: "openpacketrouter.spec/1", name: "l3", nodes: [
  {name: "S", kind: "switch", model: "L3-24"}, {name: "R", kind: "router", ifaces: {eth0: "10.0.0.1/24"}}], links: [["R:eth0", "S:GigabitEthernet1/0/1"]]});
const vlan1 = (b, ...more) => ok(session(b, "config", "S"), "interface vlan 1", "ip address 10.0.0.2 255.255.255.0", "no shutdown", "exit", "ip routing", ...more);

test("ip default-gateway on a routing switch leaves the ip route lines alone", () => {
  for (const gateway of ["192.0.2.1", "10.0.0.7"]) {
    const b = l3();
    vlan1(b, "ip route 0.0.0.0 0.0.0.0 10.0.0.1", "ip route 0.0.0.0 0.0.0.0 10.0.0.9 200");
    const before = config(b, "S"), out = session(b, "config", "S")(`ip default-gateway ${gateway}`);
    assert.match(out, /routing is on.*not used/i);
    assert.equal(config(b, "S"), before);
    const again = reopen(b), reopened = config(again, "S");   // the file may list the two default routes in the other order
    assert.deepEqual(reopened.split("\n").sort(), before.split("\n").sort());
    session(again, "config", "S")(`ip default-gateway ${gateway}`);
    assert.equal(config(again, "S"), reopened);
    ok(session(again, "config", "S"), "no ip default-gateway");
    assert.equal(config(again, "S"), reopened);
  }
});

test("on a routing switch with no ip route line, a gateway typed again replaces the first one", () => {
  const b = l3();
  vlan1(b, "ip default-gateway 192.0.2.1");
  const again = reopen(b);
  ok(session(again, "config", "S"), "ip default-gateway 10.0.0.1");
  assert.deepEqual(config(again, "S").match(/^ip route 0.*$/mg), ["ip route 0.0.0.0 0.0.0.0 10.0.0.1"]);
  ok(session(b, "config", "S"), "ip default-gateway 10.0.0.1");
  assert.deepEqual(config(b, "S").match(/^ip route 0.*$/mg), ["ip route 0.0.0.0 0.0.0.0 10.0.0.1"]);
  ok(session(b, "config", "S"), "no ip default-gateway");
  assert.doesNotMatch(config(b, "S"), /^ip route/m);
});

test("on a routing switch, an ip route default ends the use of an earlier ip default-gateway", () => {
  for (const [gateway, distance] of [["192.0.2.1", ""], ["10.0.0.99", " 200"]]) {
    const b = l3();
    vlan1(b, `ip default-gateway ${gateway}`);
    const out = session(b, "config", "S")(`ip route 0.0.0.0 0.0.0.0 10.0.0.1${distance}`);
    assert.match(out, /default-gateway.*removed/i);
    const again = reopen(b);
    for (const x of [b, again]) assert.deepEqual(config(x, "S").match(/^ip (route 0|default).*$/mg), [`ip route 0.0.0.0 0.0.0.0 10.0.0.1${distance}`]);
    ok(session(again, "config", "S"), "vlan 30", "exit", "interface vlan 1", "description office", "exit");
  }
  const b = l3();   // a route to somewhere else leaves the gateway alone
  vlan1(b, "ip default-gateway 10.0.0.7");
  assert.equal(session(b, "config", "S")("ip route 172.16.0.0 255.255.0.0 10.0.0.1"), "");
  assert.match(config(b, "S"), /10\.0\.0\.7/);
});

test("a gateway and a default route typed while routing is off survive reopening, and ip routing keeps the route", () => {
  const b = l3();
  vlan1(b, "no ip routing", "ip default-gateway 192.0.2.1", "ip route 0.0.0.0 0.0.0.0 10.0.0.1");
  const again = reopen(b);
  ok(session(again, "config", "S"), "vlan 30", "exit");
  for (const x of [b, again]) {
    ok(session(x, "config", "S"), "ip routing");
    assert.deepEqual(config(x, "S").match(/^ip (route 0|default).*$/mg), ["ip route 0.0.0.0 0.0.0.0 10.0.0.1"]);
    ok(session(reopen(x), "config", "S"), "vlan 31", "exit");
  }
});

test("a routing switch keeps an ip route whose next hop is out of reach, does not use it, and still takes commands after reopening", () => {
  for (const model of ["L3-24", undefined]) for (const prefix of ["0.0.0.0 0.0.0.0", "172.16.0.0 255.255.0.0"]) {
    const spec = l3().spec(); if (!model) { delete spec.nodes[0].model; spec.links = [["R:eth0", "S:p1"]]; }
    const b = engineBackend(spec);
    vlan1(b, `ip route ${prefix} 192.0.2.1`, `ip route ${prefix} 10.0.0.1`);
    const again = reopen(b);
    for (const x of [b, again]) {
      ok(session(x, "config", "S"), "vlan 30", "exit", "interface vlan 1", "description office", "exit");
      x.advance?.(5);
      const table = createSession(x, "S", {mode: "priv"}).exec("show ip route").output;
      assert.match(table, /via 10\.0\.0\.1/); assert.doesNotMatch(table, /192\.0\.2\.1/);
      assert.equal(config(x, "S").match(/^ip route .*$/mg).length, 2);
    }
    ok(session(again, "config", "S"), `no ip route ${prefix} 192.0.2.1`);
  }
});

/** Apply typed lines to the network that is already running, the way Studio and opr-cli do. */
function live(b, device, lines) {
  const before = structuredClone(b.spec()), net = Network.fromSpec(before);
  net.run(5);
  ok(session(b, "config", device), ...lines);
  const result = applySpec(net, structuredClone(b.spec()));
  assert.ok(result.ok, result.reason);
  assert.deepEqual(result.swapped, [], lines.join("; "));
  return net;
}

test("a route name, a waiting vrrp setting and a load-balance method restart nothing", () => {
  const b = lan();
  live(b, "R", ["ip route 10.9.0.0 255.255.0.0 10.0.0.9 name Lab"]);
  live(b, "R", ["no ip route 10.9.0.0 255.255.0.0 10.0.0.9"]);
  live(b, "R", ["interface eth0.10", "encapsulation dot1q 10"]);
  live(b, "R", ["interface eth0.10", "vrrp 1 priority 120"]);
  live(b, "R", ["interface eth0.10", "no vrrp 1 priority"]);
  const p = pair();
  for (const n of ["S1", "S2"]) ok(session(p, "config", n), "interface range p1 - 2", "channel-group 1 mode active");
  assert.equal(live(p, "S1", ["port-channel load-balance dst-ip"]).node("S1").channels.get("Po1").balance, "dst-ip");
  assert.equal(live(p, "S1", ["no port-channel load-balance"]).node("S1").channels.get("Po1").balance, undefined);
});

for (const [where, make, device, port] of [
  ["a router port", () => engineBackend({format: "openpacketrouter.spec/1", name: "v", nodes: [{name: "R1", kind: "router"}, {name: "S1", kind: "switch"}], links: [["R1:eth0", "S1:p1"]]}), "R1", "eth0"],
  ["a VLAN interface", () => engineBackend({format: "openpacketrouter.spec/1", name: "v", nodes: [{name: "S", kind: "switch", model: "L3-24"}], links: []}), "S", "vlan 1"],
]) test(`vrrp priority is kept on ${where} that has no address yet`, () => {
  const b = make(), name = port.replace(" ", "");
  ok(session(b, "config", device), `interface ${port}`, "vrrp 3 priority 90");
  assert.match(config(b, device), /vrrp 3 priority 90/);
  assert.match(config(reopen(b), device), /vrrp 3 priority 90/);
  pastes(b, device, make);
  ok(session(b, "config", device), `interface ${port}`, "ip address 10.3.0.1 255.255.255.0", "vrrp 3 ip 10.3.0.254");
  assert.match(config(b, device).split(`interface ${name}\n`)[1].split("\n!")[0], /vrrp 3 priority 90/);
});

test("a secret 9 hash made elsewhere signs in by console, Telnet and SSH, and SSH records no password", () => {
  const hash = type9("Real-pass9", "nhEmQVczB7dqsO");
  const b = six();
  ok(session(b, "config"), "hostname Edge", "ip domain-name example.test", `enable secret 9 ${hash}`, `username bob secret 9 ${hash}`,
    "crypto key generate rsa modulus 1024", "line vty 0 4", "login local", "transport input all", "exit", "line console 0", "login local", "exit",
    "interface eth0", "ip address 10.0.0.1 255.255.255.0");
  for (const command of ["ssh -l bob 2001:db8::1", "telnet 10.0.0.1"]) {
    const telnet = command.startsWith("telnet");
    // The PC gets its IPv4 address after the SSH sign-in: a host that has one cannot yet open a session to an IPv6 address.
    if (telnet) ok(session(b, "config", "PC"), "interface eth0", "ip address 10.0.0.2 255.255.255.0");
    const s = createSession(b, "PC");
    s.exec(command);
    if (telnet) s.exec("bob");
    assert.match(s.exec("wrong").output, /did not match/, command);
    if (telnet) s.exec("bob");
    s.exec("Real-pass9");
    assert.match(s.prompt(), /Edge>/, command);
    s.exec("enable"); s.exec("Real-pass9");
    assert.match(s.prompt(), /Edge#/, command);
    if (!telnet) assert.doesNotMatch(JSON.stringify([b.spec(), b.actions?.()]), /Real-pass9/);
  }
  const c = createSession(b, "R1", {console: true});
  c.exec(""); if (!/[Uu]sername/.test(c.prompt())) c.exec("");
  c.exec("bob"); c.exec("Real-pass9");
  assert.match(c.prompt(), /Edge>/);
});

test("2960 and 3560 switches balance by source MAC until told otherwise", () => {
  for (const model of ["S2960", "L3-24", "L3-24-PoE"]) {
    const port = model === "S2960" ? "FastEthernet0/1" : "GigabitEthernet1/0/1";
    const make = () => engineBackend({format: "openpacketrouter.spec/1", name: "m", nodes: [{name: "S1", kind: "switch", model}, {name: "S2", kind: "switch", model}],
      links: [[`S1:${port}`, `S2:${port}`]]});
    const b = make(), s = session(b, "config", "S1"), show = session(b, "priv", "S1");
    ok(s, `interface ${port}`, "channel-group 1 mode on", "exit");
    assert.match(show("show etherchannel load-balance"), /src-mac \(default\)/, model);
    assert.equal(b.network().node("S1").channels.get("Po1").balance, "src-mac");
    ok(s, "port-channel load-balance dst-ip");
    assert.equal(b.network().node("S1").channels.get("Po1").balance, "dst-ip");
    ok(s, "no port-channel load-balance");
    assert.equal(b.network().node("S1").channels.get("Po1").balance, "src-mac");
  }
});

test("the exports leave out any route of a switch whose next hop is on no subnet, and say so", () => {
  const b = l3();
  vlan1(b, "ip route 172.16.0.0 255.255.0.0 192.0.2.1", "ip route 172.17.0.0 255.255.0.0 10.0.0.1");
  const options = {kind: "switch", ports: b.ports("S")};
  const linux = linuxCommands(b.getConfig("S"), options).join("\n"), uci = uciCommands(b.getConfig("S"), options).join("\n");
  assert.match(linux, /^ip route add 172\.17\.0\.0\/16 via 10\.0\.0\.1/m);
  assert.doesNotMatch(linux, /^ip route add 172\.16/m); assert.doesNotMatch(uci, /gateway='192\.0\.2\.1'/);
  for (const text of [linux, uci]) assert.match(text, /^# the next hop 192\.0\.2\.1 of 172\.16\.0\.0\/16 is not on any subnet/m);
});

test("a switch with an address from DHCP keeps its routes in the exports: the subnet is not known yet", () => {
  const b = l3();
  ok(session(b, "config", "S"), "interface vlan 1", "ip address dhcp", "no shutdown", "exit", "vlan 20", "exit", "interface vlan 20", "ip address 10.0.20.1 255.255.255.0", "exit", "ip route 172.16.0.0 255.255.0.0 10.0.0.1");
  const options = {kind: "switch", ports: b.ports("S")};
  for (const make of [linuxCommands, uciCommands]) assert.doesNotMatch(make(b.getConfig("S"), options).join("\n"), /is not on any subnet/);
});

test("a recursive default route on a routing switch is exported, not called a stray gateway", () => {
  const b = l3();
  vlan1(b, "ip route 172.16.0.0 255.255.0.0 10.0.0.1", "ip route 0.0.0.0 0.0.0.0 172.16.0.1");
  const options = {kind: "switch", ports: b.ports("S")};
  assert.match(linuxCommands(b.getConfig("S"), options).join("\n"), /^ip route add default via 172\.16\.0\.1/m);
  assert.match(uciCommands(b.getConfig("S"), options).join("\n"), /gateway='172\.16\.0\.1'/);
});
