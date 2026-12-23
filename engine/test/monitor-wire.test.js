// Every protocol the simulator puts on a cable is written to a capture as its real packet: tcpdump decodes each one, with no
// complaint about a field, a length or a checksum, and the interface counters count the same lengths the file holds.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {execFileSync, spawnSync} from "node:child_process";
import {Network} from "../src/network.js";
import {validateSpec, ACTIONS} from "../src/spec.js";
import {pcapFile, encodeFrame, wireLength} from "../src/pcap.js";
import {portStats} from "../src/counters.js";
import {lab, start, act} from "./monitor-helpers.js";

const tcpdump = spawnSync("tcpdump", ["--version"]).status === 0;
const example = name => JSON.parse(fs.readFileSync(new URL(`../../examples/${name}/spec.json`, import.meta.url)));

function record(spec, {seconds = 90, actions = [], during} = {}) {
  assert.deepEqual(validateSpec(spec).errors, []);
  const net = Network.fromSpec(spec), frames = [];
  (net.taps ||= new Set()).add((node, ifname, f) => frames.push({t: net.time, frame: JSON.parse(JSON.stringify(f, (_, v) => typeof v === "bigint" ? String(v) : v))}));
  net.run(net.time + seconds);
  for (const a of actions) { ACTIONS[a.do].run(net, a); net.settle(a.settle ?? 2); }
  during?.(net);
  return frames;
}
function decode(frames) {
  const {bytes} = pcapFile(frames);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wire-")), file = path.join(dir, "a.pcap");
  fs.writeFileSync(file, bytes);
  const text = execFileSync("tcpdump", ["-nn", "-vv", "-e", "-r", file], {encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"]});
  fs.rmSync(dir, {recursive: true});
  return text;
}
function clean(frames, ...expected) {
  const text = decode(frames);
  const bad = text.split("\n").filter(l => /invalid|\bbad\b|unknown|truncated|\[\||proto 253|0x88b5|incorrect|Bogus/i.test(l));
  assert.deepEqual(bad.slice(0, 5), []);
  for (const e of expected) assert.match(text, e);
  for (const {frame} of frames) if (frame.type !== "802.11") assert.equal(wireLength(frame), encodeFrame(frame).length, JSON.stringify(frame).slice(0, 300));
}

const CASES = {
  "RIP": [() => record(example("rip-chain")), /RIPv2, Response/, /RIPv2, Request/],
  "RIPng": [() => record(example("ripng-chain")), /ripng-resp/],
  "OSPF": [() => record(example("ospf-areas")), /OSPFv2, Hello/, /OSPFv2, Database Description/, /OSPFv2, LS-Request/, /OSPFv2, LS-Update/, /OSPFv2, LS-Ack/],
  "OSPF with external routes": [() => record(example("ospf-external")), /External LSA/],
  "EIGRP": [() => record(example("eigrp-ospf-border")), /EIGRP .*Hello/, /EIGRP .*Update/],
  "HSRP": [() => record(example("hsrp-gateway")), /HSRPv0-hello/],
  "HSRP version 2": [() => record(hsrp2()), /\.1985: /],
  "VRRP": [() => record(example("vrrp-gateway")), /VRRPv2, Advertisement/],
  "BGP": [() => record(example("bgp-paths")), /BGP.*\n?[\s\S]*Open Message/, /Update Message/, /Keepalive Message/],
  "OSPFv3": [() => record(ospf3()), /OSPFv3, Hello/, /OSPFv3, Database Description/, /OSPFv3, LS-Request/, /OSPFv3, LS-Update/, /OSPFv3, LS-Ack/],
  "DHCPv6 and router advertisements": [() => record(dhcp6()), /dhcp6 solicit/, /dhcp6 advertise/, /dhcp6 reply/, /router advertisement/],
  "Neighbor discovery": [() => record(example("ipv6-basics"), {actions: JSON.parse(fs.readFileSync(new URL("../../examples/ipv6-basics/actions.json", import.meta.url)))}), /neighbor solicitation/, /neighbor advertisement/, /echo request/],
  "LACP": [() => record(example("lacp-channel")), /LACPv1/],
  "LLDP": [() => record(example("lldp-neighbors")), /LLDP, length/],
  "CDP and DTP": [() => record(trunked()), /CDPv2/, /DTPv1/],
  "802.1X": [() => record(dot1x()), /EAP.*Request/i],
  "DHCP and DNS": [() => record(example("dhcp-dns-web"), {actions: JSON.parse(fs.readFileSync(new URL("../../examples/dhcp-dns-web/actions.json", import.meta.url)))}), /BOOTP\/DHCP/],
  "NTP": [() => record(ntp()), /NTPv4, .*Server/i],
};
function hsrp2() { const s = example("hsrp-gateway"); for (const n of s.nodes) for (const g of n.hsrp || []) g.version = 2; return s; }
function ospf3() {
  const r = (name, id, a, b) => ({name, kind: "router", ifaces6: {eth0: a, eth1: b}, ospf6: {routerId: id, interfaces: {eth0: {hello: 2, dead: 8}, eth1: {hello: 2, dead: 8}}}});
  return {nodes: [r("R1", "1.1.1.1", "2001:db8:12::1/64", "2001:db8:1::1/64"), r("R2", "2.2.2.2", "2001:db8:12::2/64", "2001:db8:2::1/64")], links: [["R1:eth0", "R2:eth0"]]};
}
function dhcp6() {
  return {nodes: [{name: "R", kind: "router", ifaces6: {eth0: "2001:db8:1::1/64"}, ra: {eth0: {prefix: "2001:db8:1::/64", managed: true, other: true, interval: 10}},
    dhcp6: {eth0: {mode: "address", start: "2001:db8:1::100", end: "2001:db8:1::1ff", dns: "2001:db8:1::53"}}},
  {name: "PC", kind: "host", slaac: ["eth0"], dhcp6: {eth0: {mode: "client"}}}], links: [["R:eth0", "PC:eth0"]]};
}
function trunked() {
  return {nodes: [{name: "A", kind: "switch", model: "S8", vlans: {"FastEthernet0/1": {mode: "dynamic-desirable"}}}, {name: "B", kind: "switch", model: "S8", vlans: {"FastEthernet0/1": {mode: "dynamic-auto"}}}], links: [["A:FastEthernet0/1", "B:FastEthernet0/1"]]};
}
function dot1x() {
  return {nodes: [{name: "SW", kind: "switch", ifaces: {vlan99: "10.0.99.2/24"}, vlans: {p1: {access: 10}, p24: {access: 99}},
    management: {aaa: {newModel: true, dot1x: {default: ["radius"]}}, radius: {timeout: 1, retransmit: 0, servers: [{name: "S", address: "10.0.99.10", key: "Shared1Key"}]}},
    dot1x: {system: true, ports: {p1: {control: "auto", pae: "authenticator", txPeriod: 2}}}},
  {name: "SRV", kind: "server", ifaces: {eth0: "10.0.99.10/24"}, services: {radius: {clients: {"10.0.99.2": "Shared1Key"}, users: {alice: "Alice1Pass"}}}},
  {name: "PC", kind: "host", ifaces: {eth0: "10.0.10.11/24"}, supplicant: {username: "alice", password: "Alice1Pass"}}],
  links: [["SRV:eth0", "SW:p24"], ["PC:eth0", "SW:p1"]]};
}
function ntp() {
  return {nodes: [{name: "S", kind: "server", ifaces: {eth0: "10.0.0.10/24"}, services: {ntp: 2}},
    {name: "R", kind: "router", ifaces: {eth0: "10.0.0.1/24"}, management: {ntp: {servers: ["10.0.0.10"]}}}], links: [["S:eth0", "R:eth0"]]};
}

for (const [name, [frames, ...expected]] of Object.entries(CASES))
  test(`${name} packets in a capture decode cleanly`, {skip: !tcpdump}, () => clean(frames(), ...expected));

test("the counters count the frames as the capture writes them", () => {
  const net = start(lab()), frames = [];
  (net.taps ||= new Set()).add((n, port, f) => { if (n.name === "PC") frames.push({t: net.time, frame: structuredClone(f)}); });
  const before = portStats(net, "PC", "eth0").outOctets;
  act(net, {do: "ping", src: "PC", dst: "10.0.1.20"});
  act(net, {do: "snmp", src: "PC", dst: "10.0.0.1", community: "netops", oid: "sysName", walk: false});
  const {bytes, written} = pcapFile(frames);
  assert.equal(portStats(net, "PC", "eth0").outOctets - before, bytes.length - 24 - 16 * written + 4 * written);
});
