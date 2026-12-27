import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {frrConfig} from "../src/backends/frr.js";
import {linuxCommands} from "../src/backends/linux.js";
import {blankDevice} from "./helpers.js";

const lab = name => JSON.parse(fs.readFileSync(new URL("../../examples/" + name + "/spec.json", import.meta.url), "utf8"));
const router = () => engineBackend({nodes: [{name: "R", kind: "router", ifaces: {lan: "10.0.1.1/24", wan: "192.0.2.1/24"}},
  {name: "A", kind: "host", ifaces: {eth0: "10.0.1.2/24"}},
  {name: "B", kind: "host", ifaces: {eth0: "192.0.2.2/24"}}], links: [["R:lan", "A:eth0"], ["R:wan", "B:eth0"]]});
const config = (b, device = "R") => createSession(b, device, {mode: "config"});
function apply(s, ...commands) {
  for (const line of commands) assert.doesNotMatch(s.exec(line).output, /(?:^|\n)%/, line);
}
function roundTrip(b, name) {
  const before = b.spec(), show = createSession(b, name, {mode: "priv"}).exec("show running-config").output;
  const copy = engineBackend(blankDevice(before, name));
  apply(config(copy, name), ...show.split("\n"));
  assert.deepEqual(copy.spec().nodes.find(n => n.name === name), before.nodes.find(n => n.name === name), show);
  return show;
}

test("classic OSPF network, default origin, cost and process show", () => {
  const b = router(), s = config(b);
  apply(s, "router ospf");
  assert.match(s.exec("network 10.0.1.2 0.255.0.255 area 2").output, /inverse of a contiguous/);
  apply(s, "network 10.0.1.1 0.0.0.0 area 0", "network 192.0.2.19 0.0.0.255 area 2",
    "default-information originate", "auto-cost reference-bandwidth 10000");
  const json = s.exec("do show ip ospf | json").json;
  assert.equal(json.referenceBandwidth, 10000);
  assert.equal(json.defaultOriginate, "conditional");
  const frr = frrConfig(b.getConfig("R"));
  assert.match(frr, /ip ospf area 0 10\.0\.1\.1/);
  assert.match(frr, /auto-cost reference-bandwidth 10000/);
  assert.deepEqual(s.exec("do show ip protocols | json").json.ospf.networks, ["10.0.1.1/32", {network: "192.0.2.0/24", area: "0.0.0.2"}]);
  apply(s, "no network 192.0.2.7 0.0.0.255 area 2", "default-information originate always");
  assert.match(roundTrip(b, "R"), /default-information originate always/);
  apply(s, "no default-information originate", "no auto-cost reference-bandwidth");
  assert.equal(b.spec().nodes[0].ospf.defaultOriginate, undefined);
});

test("classic RIP classful network normalizes and both versions replay", () => {
  const b = router(), s = config(b);
  apply(s, "router rip", "version 1", "network 10.0.1.44", "network 192.0.2.0", "auto-summary");
  assert.match(s.exec("no auto-summary").output, /Select version 2/);
  assert.deepEqual(b.spec().nodes[0].rip, {networks: ["10.0.0.0/8", "192.0.2.0/24"], version: 1});
  assert.equal(s.exec("do show ip protocols | json").json.rip.autoSummary, true);
  assert.match(roundTrip(b, "R"), /version 1/);
  apply(s, "version 2", "no auto-summary", "no network 192.0.2.51");
  assert.match(s.exec("auto-summary").output, /RIPv2 automatic classful summarization is unavailable/);
  assert.equal(s.exec("do show ip protocols | json").json.rip.version, 2);
  assert.match(roundTrip(b, "R"), /version 2/);
});

test("numbered ACLs replay hosts, wildcards, operators, remarks and bindings", () => {
  const b = router(), s = config(b);
  apply(s, "access-list 10 remark Campus guests | review?", "access-list 10 deny host 10.0.1.10",
    "access-list 10 permit 10.0.1.7 0.0.0.255", "access-list 10 deny 192.0.2.25",
    "access-list 101 permit tcp any gt 1023 host 192.0.2.2 eq 443",
    "access-list 101 deny udp 10.0.1.0 0.0.0.255 range 100 200 any lt 53",
    "access-list 101 permit icmp any any", "interface lan", "ip access-group 10 in", "ip access-group 101 out");
  for (const cmd of ["access-list 10 deny 10.0.1.1 0.255.0.255", "access-list 101 deny ip any 10.0.1.0 0.0.255.0"]) {
    assert.match(s.exec(cmd).output, /inverse of a contiguous/);
  }
  assert.match(s.exec("access-list 101 deny icmp any any eq 80").output, /require TCP or UDP/);
  assert.match(s.exec("access-list 101 permit udp any any range 8 2").output, /matches no ports/);
  const std = s.exec("do show access-lists 10 | json").json.accessLists[0];
  assert.equal(std.rules[0].remark, "Campus guests | review?");
  assert.equal(std.rules[2].src, "10.0.1.0/24");
  const ext = b.spec().nodes[0].acl.lists["101"];
  assert.equal(ext[0].sport, "1024-65535");
  assert.equal(ext[0].dport, 443);
  assert.equal(ext[1].dport, "0-52");
  assert.match(roundTrip(b, "R"), /^access-list 101 permit tcp/m);
});

test("DHCP exclusions can precede DHCP pool configuration", () => {
  const b = router(), s = config(b);
  apply(s, "ip dhcp excluded-address 10.0.1.1 10.0.1.9", "ip dhcp excluded-address 10.0.1.255",
    "ip dhcp pool LAN", "network 10.0.1.7 255.255.255.0", "default-router 10.0.1.1");
  const service = b.spec().nodes[0].services;
  assert.deepEqual(service.dhcp.range, ["10.0.1.1", "10.0.1.254"]);
  assert.deepEqual(service.dhcpExcluded, [["10.0.1.1", "10.0.1.9"], ["10.0.1.255", "10.0.1.255"]]);
  assert.ok(linuxCommands(b.getConfig("R"), {kind: "router"}).some(line => line.includes("--dhcp-range=set:pool1,10.0.1.10,10.0.1.254")));
  assert.match(s.exec("ip dhcp excluded-address 10.0.1.30 10.0.1.10").output, /at or above/);
  assert.match(roundTrip(b, "R"), /ip dhcp excluded-address 10.0.1.1 10.0.1.9/);
  apply(s, "no ip dhcp excluded-address 10.0.1.255");
  assert.equal(b.spec().nodes[0].services.dhcpExcluded.length, 1);
});

test("NAT interface overload keeps its ordered ACL selector; a pool may be named before it exists", () => {
  const b = router(), s = config(b);
  apply(s, "access-list 10 deny host 10.0.1.5", "access-list 10 permit any", "interface lan", "ip nat inside",
    "interface wan", "ip nat outside", "ip nat inside source list 10 interface wan overload");
  assert.deepEqual(s.exec("do show ip nat statistics | json").json.overload, {acl: "10", interface: "wan"});
  assert.match(roundTrip(b, "R"), /ip nat inside source list 10 interface wan overload/);
  assert.equal(s.exec("ip nat inside source list 10 pool NOPE").output, "");
  assert.match(s.exec("do show ip nat statistics").output, /Waiting: .*NOPE/);
  apply(s, "no ip nat inside source list 10 pool NOPE");
  apply(s, "ip nat pool PUBLIC 192.0.2.8 192.0.2.9 netmask 255.255.255.0");
  assert.match(roundTrip(b, "R"), /ip nat pool PUBLIC 192.0.2.8 192.0.2.9 netmask 255.255.255.0/);
  assert.match(s.exec("ip nat pool BAD 192.0.2.9 192.0.2.8 prefix-length 24").output, /cannot be above/);
  assert.match(s.exec("ip nat pool BAD 192.0.2.9 192.0.3.8 prefix-length 24").output, /not in one/);
  assert.equal(s.exec("ip nat pool PUBLIC2 192.0.2.20 192.0.2.21 prefix-length 24").output, "");
  apply(s, "ip nat inside source list 10 pool PUBLIC");
  assert.match(s.exec("ip nat inside source list 10 pool PUBLIC2").output, /already selects hosts/);
  assert.match(roundTrip(b, "R"), /ip nat inside source list 10 pool PUBLIC\n/);
  assert.equal(s.exec("no access-list 10").output, "");   // a rule that names a missing list waits for it
  apply(s, "access-list 10 deny host 10.0.1.5", "access-list 10 permit any");
  apply(s, "no ip nat inside source list 10 pool PUBLIC");
  assert.equal(s.exec("ip nat inside source list 11 pool PUBLIC2").output, "");
  assert.match(s.exec("do show ip nat statistics").output, /Waiting: .*11/);
  apply(s, "no ip nat inside source list 11 pool PUBLIC2", "no ip nat pool PUBLIC2", "no ip nat pool PUBLIC");
  apply(s, "no access-list 10", "no ip nat inside source list 10 interface wan overload");
});

test("classic static exits, defaults and distances show only the best installed route", () => {
  const b = router(), s = config(b);
  apply(s, "ip route 198.51.100.0 255.255.255.0 wan", "ip route 198.51.100.0 255.255.255.0 10.0.1.2 200",
    "ip route 0.0.0.0 0.0.0.0 192.0.2.2", "ip route 0.0.0.0 0.0.0.0 10.0.1.3 200");
  const rows = () => s.exec("do show ip route | json").json;
  assert.equal(rows().find(r => r.prefix === "198.51.100.0/24").interface, "wan");
  assert.equal(rows().filter(r => r.prefix === "0.0.0.0/0").length, 1);
  assert.match(roundTrip(b, "R"), /ip route 198.51.100.0 255.255.255.0 10.0.1.2 200/);
  apply(s, "no ip route 198.51.100.0 255.255.255.0 wan");
  assert.equal(rows().find(r => r.prefix === "198.51.100.0/24").distance, 200);
});

test("trunk edits and show, VLAN names, and forwarding on the existing L3 switch", () => {
  const spec = lab("l3-switch"), device = spec.nodes.find(n => n.kind === "switch").name;
  const b = engineBackend(spec), s = config(b, device);
  const p = "tr0";
  apply(s, "no ip routing", "vlan 123", "name LAB", "interface " + p, "switchport mode trunk", "switchport trunk native vlan 10",
    "switchport trunk allowed vlan 10,20", "switchport trunk allowed vlan add 20,30-31",
    "switchport trunk allowed vlan remove 10,30", "switchport trunk allowed vlan 20,31");
  const row = s.exec("do show interfaces trunk | json").json.find(r => r.port === p);
  assert.deepEqual(row.allowed, [20,31]);
  assert.equal(row.nativeAllowed, false);
  assert.deepEqual(s.exec("do show interfaces switchport " + p + " | json").json.map(r => [r.administrativeMode, r.operationalMode]), [["trunk", "trunk"]]);
  assert.equal(b.spec().nodes.find(n => n.name === device).ipRouting, false);
  assert.match(roundTrip(b, device), /no ip routing/);
  apply(s, "switchport trunk allowed vlan all");
  assert.equal(s.exec("do show interfaces trunk | json").json.find(r => r.port === p).allowed.length, 4094);
  apply(s, "switchport trunk allowed vlan none", "ip routing");
  assert.equal(b.spec().nodes.find(n => n.name === device).ipRouting, undefined);
  assert.deepEqual(s.exec("do show interfaces trunk | json").json.find(r => r.port === p).allowed, []);
  assert.match(roundTrip(b, device), /switchport trunk allowed vlan none/);
});

test("interfaces report Ethernet settings and deterministic duplex mismatch", () => {
  const b = engineBackend({nodes: [{name: "R", kind: "router", ifaces: {lan: "10.0.1.1/24"}},
    {name: "H", kind: "host", ifaces: {eth0: "10.0.1.2/24"}}], links: [["R:lan", "H:eth0"]]});
  const s = config(b);
  apply(s, "interface lan", "speed 100", "duplex half");
  assert.match(s.exec("do show interfaces lan").output, /Warning: duplex mismatch/);
  const row = s.exec("do show interfaces lan | json").json;
  assert.equal(row.speed, 100);
  assert.equal(row.duplex, "half");
  assert.equal(row.operationalSpeed, 100);
  assert.equal(row.duplexMismatch, true);
  assert.match(s.exec("ip address 10.0.1.3 255.255.255.0 secondary").output, /a further address needs a network of its own/);
  assert.match(roundTrip(b, "R"), / speed 100/);
  apply(s, "duplex auto", "speed auto");
  assert.equal(s.exec("do show interfaces lan | json").json.duplexMismatch, false);
});

test("switchport nonegotiate: on an access or trunk port only (a dynamic port has to negotiate), and a dynamic mode refuses it", () => {
  const spec = lab("l3-switch"), device = spec.nodes.find(n => n.kind === "switch").name;
  const s = config(engineBackend(spec), device);
  apply(s, "interface tr0", "switchport mode dynamic desirable");
  assert.match(s.exec("switchport nonegotiate").output, /^% Conflict: dynamic desirable ports must negotiate/);
  apply(s, "switchport mode trunk", "switchport nonegotiate");
  assert.match(s.exec("switchport mode dynamic auto").output, /^% This port has nonegotiate set/);
  apply(s, "no switchport nonegotiate", "switchport mode dynamic auto");
});

test("shape, delay and loss on a subinterface or an SVI are refused and say where to set them", () => {
  const b = engineBackend(lab("intervlan-roas")), s = config(b, "R");
  s.exec("interface eth0.10");
  assert.match(s.exec("delay 5").output, /^% eth0\.10 is a subinterface: it shares the cable of eth0/);
  assert.match(s.exec("shape rate 1mbit burst 3000 limit 4000").output, /subinterface/);
  assert.match(s.exec("loss pattern 1 0 1 0").output, /subinterface/);
  s.exec("exit"); s.exec("interface eth0"); assert.equal(s.exec("delay 5").output, "");
  const sw = config(engineBackend(lab("l3-switch")), "SW1");
  sw.exec("interface vlan10"); assert.match(sw.exec("delay 5").output, /^% vlan10 is a logical interface/);
});

test("FRR rendering gives zebra each OSPF interface's bandwidth unless the cost is fixed", () => {
  const spec = (ospf, bandwidth) => ({nodes: [{name: "R", kind: "router", ifaces: {lan: "10.0.1.1/24"}, ospf: {routerId: "1.1.1.1", networks: ["10.0.0.0/8"], ...ospf}, ...(bandwidth ? {bandwidth} : {})}], links: []});
  const frr = (ospf, bandwidth) => frrConfig(engineBackend(spec(ospf, bandwidth)).getConfig("R"));
  assert.match(frr({}), /interface lan[\s\S]*? bandwidth 100000\n/);              // no reference set: the 100 Mb/s default still needs a link speed
  assert.match(frr({referenceBandwidth: 10000}), / bandwidth 100000\n/);
  assert.doesNotMatch(frr({referenceBandwidth: 0}), / bandwidth /);            // fixed cost: no bandwidth involved
  assert.match(frr({}, {lan: 64}), / bandwidth 64\n/);                      // the bandwidth setting wins; kbit/s in FRR too
});
