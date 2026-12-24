// The command forms students type on real equipment, and refusals written for them.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const net = () => engineBackend({nodes: [{name: "R", kind: "router", ifaces: {eth0: null, eth1: null}}, {name: "R2", kind: "router", ifaces: {eth0: null}}, {name: "SW", kind: "switch"}, {name: "M", kind: "switch", model: "S8"}, {name: "P", kind: "host", ifaces: {eth0: null}}],
  links: [["R:eth0", "SW:p1"], ["P:eth0", "SW:p2"], ["M:FastEthernet0/1", "SW:p3"], ["R:eth1", "R2:eth0"]]});
/** A console on one device; `t(line)` runs a line that must be accepted and returns its output. */
function console_(b, device) {
  const s = createSession(b, device, {mode: "priv"});
  const t = (...lines) => lines.map(line => { const out = s.exec(line).output; assert.doesNotMatch(out, /^%|\n%|\^\n|undefined/, `${device}: ${line}\n${out}`); return out; }).at(-1);
  return {s, t, refused: line => { const out = s.exec(line).output; assert.match(out, /%/, `${device}: ${line} should be refused`); return out; }};
}
const running = c => { c.t("end"); return c.s.exec("show running-config").output; };

test("ip ospf interface commands work and are what the running configuration prints", () => {
  const b = net(), r = console_(b, "R");
  r.t("conf t", "router ospf", "exit", "interface eth1", "ip address 10.0.12.1/30", "ip ospf cost 5", "ip ospf priority 2", "ip ospf hello-interval 2", "ip ospf dead-interval 8", "ip ospf retransmit-interval 6", "ip ospf network point-to-point");
  assert.match(running(r), / ip ospf network point-to-point\n ip ospf cost 5\n ip ospf priority 2\n ip ospf hello-interval 2\n ip ospf dead-interval 8\n ip ospf retransmit-interval 6\n/);
  r.t("conf t", "interface eth1", "no ip ospf cost", "no ip ospf priority", "no ip ospf hello-interval", "no ip ospf dead-interval", "no ip ospf retransmit-interval", "no ip ospf network");
  assert.doesNotMatch(running(r), /ip ospf/);
  r.t("conf t", "interface eth1", "ospf cost 7");   // the short form stays
  assert.match(running(r), /^ ip ospf cost 7$/m);
});

test("vlan takes a list, and a name needs a single VLAN", () => {
  const c = console_(net(), "M");
  c.t("conf t", "vlan 10,20,30-31");
  assert.match(c.refused("name Sales"), /one VLAN/);
  c.t("state suspend", "end");
  const brief = c.t("show vlan brief");
  for (const id of [10, 20, 30, 31]) assert.match(brief, new RegExp(`^${id}\\s+VLAN0*${id}\\s+suspend`, "m"));
  c.t("conf t", "vlan 40", "name Voice", "end");
});

test("interface vlan 1 with a space, and an address on it, on either kind of switch; int fa 0/1", () => {
  for (const device of ["M", "SW"]) {
    const c = console_(net(), device);
    c.t("conf t", "interface vlan 1", "ip address 10.0.0.9/24", "no shutdown", "exit", "ip default-gateway 10.0.0.1", "end");
    assert.match(c.t("show ip interface brief"), /10\.0\.0\.9/);
  }
  const m = console_(net(), "M");
  m.t("conf t", "int fa 0/1", "description up", "end");
  assert.match(m.t("show running-config"), /interface FastEthernet0\/1\n description up/);
});

test("ipv6 unicast-routing is accepted and printed on a router with IPv6", () => {
  const r = console_(net(), "R");
  r.t("conf t", "ipv6 unicast-routing", "interface eth0", "ipv6 address 2001:db8:1::1/64");
  assert.match(running(r), /^ipv6 unicast-routing$/m);
  r.t("conf t");
  assert.match(r.t("no ipv6 unicast-routing"), /still forwards IPv6/);
  assert.doesNotMatch(running(r), /^ipv6 unicast-routing$/m);
});

test("ipv6 address ... link-local sets the link-local address", () => {
  const b = net(), r = console_(b, "R"), r2 = console_(b, "R2");
  r2.t("conf t", "interface eth0", "ipv6 address 2001:db8:12::2/64", "end");
  r.t("conf t", "interface eth0", "ipv6 address 2001:db8:1::1/64", "exit", "interface eth1", "ipv6 address 2001:db8:12::1/64", "ipv6 address fe80::1 link-local");
  assert.match(running(r), / ipv6 address 2001:db8:12::1\/64\n ipv6 address fe80::1 link-local/);
  assert.match(r.t("show ipv6 interface brief"), /link-local fe80::1\n/);
  r2.t("conf t", "ipv6 route 2001:db8:1::/64 eth0 fe80::1", "end");
  assert.match(r2.t("ping 2001:db8:1::1"), /100% success/);
  r.t("conf t", "interface eth1");
  assert.match(r.refused("ipv6 address 2001:db8::5 link-local"), /fe80/);
  r.t("no ipv6 address fe80::1 link-local", "end");
  assert.match(r.t("show ipv6 interface brief"), /link-local fe80::[0-9a-f]*:/);
});

test("login banner, and a banner over several lines", () => {
  const b = net(), r = console_(b, "R");
  r.t("conf t", "banner login ^Staff only^", "banner motd #", "Line one", "  Line two", "#");
  const cfg = running(r);
  assert.match(cfg, /^banner motd \^\nLine one\n  Line two\n\^$/m);
  assert.match(cfg, /banner login \^Staff only\^/);
  const other = createSession(b, "R", {mode: "user"});
  assert.equal(other.greeting, "Line one\n  Line two\nStaff only");
  r.t("write", "reload", "yes");
  r.s.exec("");
  r.t("enable");
  assert.equal(r.s.exec("show running-config").output, cfg);
  r.t("conf t", "no banner login", "no banner motd");
  assert.doesNotMatch(running(r), /banner/);
});

test("the show commands", () => {
  const b = net(), r = console_(b, "R"), r2 = console_(b, "R2");
  r2.t("conf t", "interface eth0", "ip address 10.0.12.2/30", "exit", "router ospf", "network interface eth0", "end");
  r.t("conf t", "interface eth0", "description To the access switch", "ip address 10.0.0.1/24", "exit", "interface eth1", "ip address 10.0.12.1/30", "exit",
    "ip route 192.168.9.0 255.255.255.0 10.0.12.2", "router ospf", "network interface eth1", "end", "wait 60");
  assert.match(r.t("show ip route static"), /^S  192\.168\.9\.0\/24/m);
  assert.doesNotMatch(r.t("show ip route static"), /^C /m);
  assert.match(r.t("show ip route connected"), /^C  10\.0\.0\.0\/24/m);
  assert.doesNotMatch(r.t("show ip route ospf"), /^[CS] /m);
  assert.match(r.t("show ip ospf interface brief"), /eth1\s+0\.0\.0\.0\s+10\.0\.12\.1\/30\s+\d+\s+\S+\s+1\/1/);
  assert.match(r.t("show ip ospf neighbor detail"), /Neighbor 10\.0\.12\.2, interface address 10\.0\.12\.2\n\s+In area 0\.0\.0\.0 via interface eth1\n\s+State is Full/i);
  assert.match(r.t("show interfaces description"), /eth0\s+up\s+up\s+To the access switch/);
  assert.match(r.t("show protocols"), /Internet Protocol routing is enabled\neth0 is up, line protocol is up\n  Internet address is 10\.0\.0\.1\/24/);
  assert.match(r.t("show privilege"), /level is 15/);
  r.t("disable");
  assert.match(r.t("show privilege"), /level is 1$/);
});

test("refusals are written for the person typing", () => {
  const b = net(), sw = console_(b, "SW");
  const lines = ["conf t", "ip default-gateway 10.0.0.1", "ip route 0.0.0.0/0 10.0.0.1", "ipv6 route ::/0 2001:db8::1", "interface p1", "ip address 1.1.1.1/24"];
  sw.t(lines[0]);
  for (const line of lines.slice(1)) {
    const out = sw.s.exec(line).output;
    assert.doesNotMatch(out, /node "|"vlans"|\bgw6?\b|\bSVI|ifaces|routes6|\bspec\b/, `${line}: ${out}`);
  }
});

test("debug ip icmp names every packet", () => {
  const b = net(), r = console_(b, "R"), p = console_(b, "P"), seen = [];
  r.s.onMessage(m => seen.push(m.text));
  p.t("conf t", "interface eth0", "ip address 10.0.0.2/24", "end");
  r.t("conf t", "interface eth0", "ip address 10.0.0.1/24", "end", "debug ip icmp", "ping 10.0.0.2");
  assert.ok(seen.some(x => /ICMP/.test(x)), "debug messages arrive");
  assert.doesNotMatch(seen.join("\n"), /undefined/);
});
