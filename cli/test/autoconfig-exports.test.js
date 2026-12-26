// Running configurations that paste back, and what the exports leave out.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {linuxCommands} from "../src/backends/linux.js";
import {uciCommands} from "../src/backends/openwrt.js";
import {frrConfig} from "../src/backends/frr.js";

const net = () => engineBackend({format: "openpacketrouter.spec/1", name: "subs", nodes: [{name: "R1", kind: "router"}, {name: "S1", kind: "switch"}], links: [["R1:eth0", "S1:p1"]]});
const session = (b, mode = "priv") => { const s = createSession(b, "R1", {mode}); return line => s.exec(line).output; };
const ok = (run, ...lines) => { for (const line of lines) { const out = run(line); assert.ok(!/^\s*(\^\n)?% /m.test(out), `${line} -> ${out}`); } };
const block = (r, name) => r("do show running-config").split(`interface ${name}\n`)[1].split("\n!")[0];
/** Paste the running configuration's interface blocks and routing into a fresh router: everything is accepted and reads back the same. */
function pastes(b) {
  const text = createSession(b, "R1", {mode: "priv"}).exec("show running-config").output;
  const lines = text.split("\n").filter(l => l && !/^(!|end$|Building|Current)/.test(l));
  for (const backend of [net(), engineBackend(structuredClone(b.spec()))]) {
    ok(session(backend, "config"), ...lines.map(l => l.trim()));
    assert.equal(createSession(backend, "R1", {mode: "priv"}).exec("show running-config").output, text);
  }
}

// Only EIGRP timers still hold the address: standby, vrrp and OSPF cost settings stay without one (course4.test.js).
const SETTINGS = [
  ["ip hello-interval eigrp 1 7", "no ip hello-interval eigrp 1"],
  ["ip hold-time eigrp 1 21", "no ip hold-time eigrp 1"],
];
for (const [setting, undo] of SETTINGS) test(`no ip address on a subinterface keeps the address while ${setting} needs it`, () => {
  const b = net(), r = session(b, "config");
  ok(r, "interface eth0.10", "encapsulation dot1q 10", "ip address 10.0.10.1 255.255.255.0", "standby 1 ip 10.0.10.254", setting);
  for (const line of ["no ip address", "no ip address 10.0.10.1 255.255.255.0"]) {
    const out = r(line);
    assert.match(out, /^%/m, line);
    assert.ok(out.includes(undo), out);
  }
  assert.match(block(r, "eth0.10"), /ip address 10\.0\.10\.1/);
  pastes(b);
  ok(r, "ip address 10.0.10.2 255.255.255.0", undo, "no ip address");
  assert.doesNotMatch(block(r, "eth0.10"), /ip address/);
  pastes(b);
});

test("ip ospf cost on an IPv6-only subinterface is kept, reopened and pasted back", () => {
  const b = net(), r = session(b, "config");
  ok(r, "ipv6 unicast-routing", "interface eth0.10", "encapsulation dot1q 10", "ipv6 address 2001:db8:10::1/64", "ip ospf cost 5");
  for (const backend of [b, engineBackend(structuredClone(b.spec()))]) assert.match(block(session(backend, "config"), "eth0.10"), /ip ospf cost 5/);
  pastes(b);
  ok(r, "no ip address");
  assert.match(block(r, "eth0.10"), /ip ospf cost 5/);
  for (const line of ["no ipv6 address", "no ipv6 address 2001:db8:10::1/64"]) {   // the cost stays without any address, and pastes back
    ok(r, "ipv6 address 2001:db8:10::1/64", line);
    assert.doesNotMatch(block(r, "eth0.10"), /ipv6 address/);
    assert.match(block(r, "eth0.10"), /ip ospf cost 5/);
    pastes(b);
  }
  ok(r, "ip address 10.0.10.1 255.255.255.0", "no ipv6 address", "ip ospf cost 6", "ipv6 address 2001:db8:10::1/64", "no ip address");
  pastes(b);
  ok(r, "no ip ospf cost", "no ipv6 address");
  const bare = session(net(), "config");
  ok(bare, "interface eth0.10", "encapsulation dot1q 10");
  ok(bare, "ip ospf cost 5");
  assert.match(block(bare, "eth0.10"), /ip ospf cost 5/);
});

const exported = b => ({linux: linuxCommands(b.getConfig("R1"), {kind: "router", ports: b.ports("R1")}).join("\n"),
  openwrt: uciCommands(b.getConfig("R1"), {ports: b.ports("R1")}).join("\n"), frr: frrConfig(b.getConfig("R1"), {ports: b.ports("R1")})});
const twoVlans = () => {
  const b = net(), r = session(b, "config");
  ok(r, "interface eth0.10", "encapsulation dot1q 10", "ip address 10.10.0.1 255.255.255.0", "interface eth0.20", "encapsulation dot1q 20", "ip address 10.20.0.1 255.255.255.0", "exit");
  return [b, r];
};

test("the Linux DHCP server drops the pool of a left-out subinterface and gives the other pool its own gateway", () => {
  const [b, r] = twoVlans();
  for (const n of [10, 20]) ok(r, `ip dhcp pool P${n}`, `network 10.${n}.0.0 255.255.255.0`, `default-router 10.${n}.0.1`, "exit");
  const local = exported(b).linux.split("\n").find(l => l.startsWith("dnsmasq"));
  assert.match(local, /--interface=eth0\.10 --interface=eth0\.20 .*--dhcp-range=set:pool2,10\.20\.0\./);
  ok(r, "ip dhcp pool FAR", "network 10.99.0.0 255.255.255.0", "exit");   // served through a relay: on none of the router's networks
  ok(r, "interface eth0.10", "no encapsulation dot1q");
  const {linux} = exported(b), line = linux.split("\n").find(l => l.startsWith("dnsmasq"));
  assert.doesNotMatch(line, /10\.10\.0\./);
  assert.doesNotMatch(line, /--interface=/);
  assert.match(line, /--dhcp-range=set:pool1,10\.20\.0\..*--dhcp-option=tag:pool1,3,10\.20\.0\.1/);
  assert.match(line, /--dhcp-range=set:pool2,10\.99\.0\./);
  assert.match(block(r, "eth0.10"), /no encapsulation dot1q/);
  assert.equal(Object.keys(b.getConfig("R1")["openpacketrouter:services"]["dhcp-server"].pools).length, 3);
  ok(r, "exit", "no ip dhcp pool FAR");
  const localOnly = exported(b).linux.split("\n").find(l => l.startsWith("dnsmasq"));
  assert.match(localOnly, /--interface=eth0\.20 .*--dhcp-range=set:pool1,10\.20\.0\..*--dhcp-option=tag:pool1,3,10\.20\.0\.1/);
});

test("FRR output names no left-out subinterface under RIP, RIPng or BGP", () => {
  const [b, r] = twoVlans();
  ok(r, "ipv6 unicast-routing", "interface eth0.10", "ipv6 address 2001:db8:10::1/64", "interface eth0.20", "ipv6 address 2001:db8:20::1/64", "exit",
    "router rip", "network eth0.10", "network eth0.20", "exit", "router ripng", "network eth0.10", "network eth0.20", "exit",
    "router bgp 65000", "neighbor 10.20.0.2 remote-as 65000", "neighbor 10.20.0.2 update-source eth0.10", "exit", "interface eth0.10", "no encapsulation dot1q");
  const frr = exported(b).frr.split("\n").filter(l => !l.startsWith("!"));
  assert.deepEqual(frr.filter(l => l.includes("eth0.10")), []);
  assert.equal(frr.filter(l => l === " network eth0.20").length, 2);
  assert.ok(frr.includes(" neighbor 10.20.0.2 remote-as 65000"));
});

test("a native subinterface goes to OpenWrt untagged", () => {
  const [b, r] = twoVlans();
  ok(r, "interface eth0.10", "encapsulation dot1q 99 native");
  const {openwrt} = exported(b);
  assert.match(openwrt, /set network\.eth0_10\.device='eth0'$/m);
  assert.match(openwrt, /set network\.eth0_20\.device='eth0\.20'$/m);
});

test("sh v br ? offers what follows the command sh v br runs", () => {
  const b = net();
  for (const mode of ["user", "priv"]) {
    const s = createSession(b, "S1", {mode});
    assert.equal(s.exec("sh v br ?").output, s.exec("show vlan brief ?").output, mode);
  }
  const s = createSession(b, "S1", {mode: "config"});
  assert.equal(s.exec("do sh v br ?").output, s.exec("do show vlan brief ?").output);
});
