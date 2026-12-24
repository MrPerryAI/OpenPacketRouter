// Replaying show running-config must preserve behaviour, including the nested values the other round-trip tests do not reach:
// the resulting engine SPEC is compared (not just that every line parses), and a blank device built from the text must also run the same.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {blankDevice, dotted} from "./helpers.js";

function replay(spec, device) {
  const text = createSession(engineBackend(spec), device, {mode: "priv"}).exec("show running-config").output;
  const b = engineBackend(blankDevice(spec, device)), r = createSession(b, device, {mode: "config"});
  for (const line of text.split("\n")) {
    if (/^\s*(!|end$)/.test(line)) continue;
    const out = r.exec(line.trim());
    assert.ok(!out.output.startsWith("%") && !out.output.includes("\n%"), `"${line.trim()}" -> ${out.output}\n${text}`);
  }
  return {text, node: b.spec().nodes.find(n => n.name === device)};
}
const two = (extra, r2 = {}) => ({version: 1, name: "nested", nodes: [{name: "R", kind: "router", ifaces: {eth0: "10.0.0.1/24", eth1: "10.0.1.1/24"}, ...extra}, {name: "R2", kind: "router", ifaces: {eth0: "10.0.0.2/24"}, ...r2}, {name: "H", kind: "host", ifaces: {eth0: "10.0.1.9/24"}}],
  links: [["R:eth0", "R2:eth0"], ["R:eth1", "H:eth0"]]});

test("OSPF areas: 256 prints as a number on network lines, replays to the same area, and the area stays what the engine sees", () => {
  const spec = two({ospf: {networks: ["10.0.0.0/24", {network: "10.0.1.0/24", area: 256}], ranges: [{area: 256, network: "10.0.1.0/24"}]}});
  const {text, node} = replay(spec, "R");
  assert.match(text, /network 10\.0\.1\.0 0\.0\.0\.255 area 256\n/);
  assert.doesNotMatch(text, /0\.0\.0\.256/);
  assert.equal(dotted(node.ospf.networks[1].area), "0.0.1.0");
  assert.equal(dotted(node.ospf.ranges[0].area), "0.0.1.0");
  const a = engineBackend(spec).network().node("R").ospf.areaOf("eth1"), b = engineBackend({...spec, nodes: spec.nodes.map(n => n.name === "R" ? node : n)}).network().node("R").ospf.areaOf("eth1");
  assert.equal(a, b);
});

test("RIP and RIPng: split horizon simple, poisoned and off replay exactly; partial timers and holdoff have no 'undefined'", () => {
  for (const proto of ["rip", "ripng"]) for (const split of ["simple", "poisoned", "off"]) {
    const cfg = {networks: proto === "rip" ? ["10.0.0.0/8"] : ["2001:db8::/32"], splitHorizon: split, timers: {update: 5, holdoff: 2.5}};
    const spec = proto === "rip" ? two({rip: cfg}) : two({ifaces6: {eth0: "2001:db8:1::1/64"}, ripng: cfg}, {ifaces6: {eth0: "2001:db8:1::2/64"}});
    const {text, node} = replay(spec, "R");
    assert.doesNotMatch(text, /undefined/, `${proto} ${split}`);
    assert.deepEqual(node[proto].timers, {update: 5, holdoff: 2.5}, `${proto} ${split}: timers`);
    assert.equal(node[proto].splitHorizon, split === "simple" ? undefined : split, `${proto}: "simple" is the default, so it is not printed`);
  }
  const all = two({rip: {networks: ["10.0.0.0/8"], timers: {update: 10, timeout: 60, garbage: 40, holdoff: 1}}});
  assert.deepEqual(replay(all, "R").node.rip.timers, {update: 10, timeout: 60, garbage: 40, holdoff: 1});
});

test("the effective RIP split horizon is the same after replay (a poisoned-reverse router really poisons)", () => {
  for (const split of ["simple", "poisoned", "off"]) {
    const spec = two({rip: {networks: ["10.0.0.0/8"], splitHorizon: split}});
    const {node} = replay(spec, "R");
    const eff = s => engineBackend(s).network().node("R").rip.split;
    assert.equal(eff({...spec, nodes: spec.nodes.map(n => n.name === "R" ? node : n)}), eff(spec), split);
  }
});

test("RSTP auto-edge off, a fractional VRRP interval, LLDP text and VLAN names with spaces replay", () => {
  const sw = {version: 1, nodes: [{name: "SW", kind: "switch", stp: {mode: "rstp", autoEdge: false, edge: {p1: true}}, vlanNames: {10: "Sales Team", 20: "lab 2 (north)"}, vlans: {p1: {access: 10}, p2: {access: 20}}},
    {name: "H", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "H2", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}], links: [["H:eth0", "SW:p1"], ["H2:eth0", "SW:p2"]]};
  const {node} = replay(sw, "SW");
  assert.equal(node.stp.autoEdge, false);
  assert.deepEqual(node.vlanNames, sw.nodes[0].vlanNames);
  assert.equal(engineBackend({...sw, nodes: sw.nodes.map(n => n.name === "SW" ? node : n)}).network().node("SW").stp.autoEdge, false);
  const v = two({vrrp: [{iface: "eth0", vrid: 1, ip: "10.0.0.254", interval: 0.5, priority: 120}], lldp: {description: "Core router, room 4 (north wing)", txInterval: 10}});
  const r = replay(v, "R").node;
  assert.equal(r.vrrp[0].interval, 0.5);
  assert.equal(r.lldp.description, "Core router, room 4 (north wing)");
  assert.deepEqual(r.lldp, v.nodes[0].lldp);
});

test("NAT: an overload selector of any or one host, an empty overload, and a protocol mapping with no ports replay", () => {
  for (const overload of [{src: "any"}, {src: "10.0.1.9"}, {src: "10.0.1.0/24"}, true]) {
    const spec = two({nat: {inside: ["eth1"], outside: ["eth0"], overload, static: [{proto: "tcp", inside: "10.0.1.9", outside: "10.0.0.50"}, {proto: "udp", inside: "10.0.1.9", insidePort: 53, outside: "10.0.0.50", outsidePort: 5353}, {inside: "10.0.1.8", outside: "10.0.0.51"}]}});
    const {node} = replay(spec, "R");
    assert.deepEqual(node.nat, spec.nodes[0].nat, JSON.stringify(overload));
  }
  const empty = two({nat: {inside: ["eth1"], outside: ["eth0"], overload: {}}});
  const {node} = replay(empty, "R");
  assert.equal(node.nat.overload, true, "an empty overload object is the same as true (every inside host)");
  const stats = createSession(engineBackend(empty), "R", {mode: "priv"}).exec("show ip nat statistics | json").json;
  assert.equal(stats.overload, "any", "and the statistics do not call it off");
});

test("bare VLANs, shutdown and multi-word descriptions replay", () => {
  const sw = {version: 1, nodes: [{name: "SW", kind: "switch", vlanIds: [30], vlanNames: {10: "x"}, vlans: {p1: {access: 10}}, shutdown: ["vlan10"], ifaces: {vlan10: "10.0.10.1/24"}, descriptions: {p1: "the front desk PC", vlan10: "gateway for desk | lab"}},
    {name: "H", kind: "host", ifaces: {eth0: "10.0.10.2/24"}}], links: [["H:eth0", "SW:p1"]]};
  const {node} = replay(sw, "SW");
  assert.deepEqual(node.descriptions, sw.nodes[0].descriptions);
  assert.deepEqual(node.vlanIds, [30]);
  assert.deepEqual(node.shutdown, ["vlan10"]);
});
