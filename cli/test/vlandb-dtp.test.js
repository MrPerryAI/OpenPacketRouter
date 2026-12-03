// The VLAN database, DTP, voice VLAN and CDP at the console: commands, show output, the running-config round trip.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {blankDevice} from "./helpers.js";
import {linuxCommands} from "../src/backends/linux.js";
import {uciCommands} from "../src/backends/openwrt.js";
import {validateSpec} from "../../engine/src/spec.js";

const example = name => JSON.parse(fs.readFileSync(new URL(`../../examples/${name}/spec.json`, import.meta.url), "utf8"));
const priv = (b, d) => createSession(b, d, {mode: "priv"});
const conf = (b, d) => createSession(b, d, {mode: "config"});
const apply = (s, ...cmds) => { for (const c of cmds) { const o = s.exec(c).output; assert.ok(!o.startsWith("%"), `${c} -> ${o}`); } };
/** Replay a device's running-config on a blank copy and return its spec node: the round trip. */
function roundTrip(b, spec, d) {
  const text = priv(b, d).exec("show running-config").output, r = engineBackend(blankDevice(spec, d)), s = conf(r, d);
  for (const line of text.split("\n")) if (!/^\s*(!|end$)/.test(line)) assert.ok(!s.exec(line.trim()).output.startsWith("%"), `${d}: ${line}`);
  assert.deepEqual(r.spec().nodes.find(n => n.name === d), b.spec().nodes.find(n => n.name === d), text);
}

// A and C in VLAN 10, one on each switch, joined by one cable t-t.
const twoSwitches = (extra = {}) => ({nodes: [{name: "S1", kind: "switch", ...(extra.s1 || {})}, {name: "S2", kind: "switch", ...(extra.s2 || {})},
  {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "C", kind: "host", ifaces: {eth0: "10.0.0.3/24"}}],
  links: [["A:eth0", "S1:p"], ["C:eth0", "S2:p"], ["S1:t", "S2:t"]]});
const pings = (b, from, to) => /!/.test(priv(b, from).exec(`ping ${to}`).output) || priv(b, from).exec(`ping ${to} | json`).json?.ok === true || priv(b, from).exec(`ping ${to} | json`).json?.[0]?.ok === true;
const vlan10 = {vlans: {p: {access: 10}, t: {trunk: [10]}}};

test("no vlan N leaves its ports assigned but inactive; creating it again brings them back (config kept)", () => {
  const spec = twoSwitches({s1: vlan10, s2: vlan10}), b = engineBackend(spec);
  assert.equal(pings(b, "A", "10.0.0.3"), true);
  const s = conf(b, "S2"); apply(s, "no vlan 10");
  assert.equal(b.spec().nodes.find(n => n.name === "S2").vlans.p.access, 10, "the port keeps VLAN 10");
  assert.deepEqual(Object.keys(b.spec().nodes.find(n => n.name === "S2").vlanDb || {}), [], "the database no longer has VLAN 10");
  assert.equal(pings(b, "A", "10.0.0.3"), false);
  const p = priv(b, "S2");
  assert.match(p.exec("show interfaces switchport p").output, /Access Mode VLAN: 10 \(inactive\)/);
  assert.match(p.exec("show vlan brief").output, /Inactive access ports[^]*p: VLAN 10 is not in the VLAN database/);
  assert.equal(p.exec("show vlan brief | json").json.inactivePorts[0].port, "p");
  assert.match(p.exec("show interfaces status").output, /inactive/);
  apply(conf(b, "S2"), "vlan 10"); assert.equal(pings(b, "A", "10.0.0.3"), true);
});
test("state suspend and shutdown stop forwarding and show as suspend / act/lshut; state active and no shutdown bring it back", () => {
  const spec = twoSwitches({s1: vlan10, s2: vlan10}), b = engineBackend(spec), s = conf(b, "S2");
  apply(s, "vlan 10", "name sales", "state suspend");
  assert.equal(pings(b, "A", "10.0.0.3"), false);
  assert.match(priv(b, "S2").exec("show vlan brief").output, /10\s+sales\s+suspend/);
  apply(s, "state active"); assert.equal(pings(b, "A", "10.0.0.3"), true);
  apply(s, "shutdown"); assert.match(priv(b, "S2").exec("show vlan brief").output, /10\s+sales\s+act\/lshut/);
  assert.equal(pings(b, "A", "10.0.0.3"), false);
  apply(s, "no shutdown"); assert.equal(pings(b, "A", "10.0.0.3"), true);
  assert.match(priv(b, "S2").exec("show vlan id 10").output, /status active/);
  roundTrip(b, spec, "S2");
});
test("an explicit database: switchport access vlan creates the VLAN (and says so); 1006-4094 are accepted; 1 and 1002-1005 are fixed", () => {
  const b = engineBackend(twoSwitches({s1: vlan10})), s = conf(b, "S1");
  apply(s, "vlan 1");   // makes the database explicit
  apply(s, "vlan 2000", "name extended", "exit");
  assert.match(s.exec("interface p").output + s.exec("switchport access vlan 30").output, /Access VLAN 30 does not exist: creating it/);
  assert.ok(b.spec().nodes.find(n => n.name === "S1").vlanDb["30"]);
  const out = priv(b, "S1").exec("show vlan brief").output;
  for (const v of ["default", "fddi-default", "token-ring-default", "fddinet-default", "trnet-default", "extended"]) assert.match(out, new RegExp(v));
  const c = conf(b, "S1");
  for (const v of [1, 1002, 1005]) assert.match(c.exec(`no vlan ${v}`).output, /^% VLAN \d+ is a default VLAN and cannot be deleted/);
  assert.match(c.exec("vlan 1002").output + c.exec("name x").output, /cannot be changed/);
  assert.match(c.exec("no vlan 77").output, /^% VLAN 77 is not defined/);
  roundTrip(b, twoSwitches({s1: vlan10}), "S1");
});
test("a VLAN name must be unique and at most 32 characters", () => {
  const b = engineBackend(twoSwitches({s1: vlan10})), s = conf(b, "S1");
  apply(s, "vlan 10", "name sales", "exit", "vlan 20");
  assert.match(s.exec("name sales").output, /^% VLAN 10 already has the name sales/);
  assert.match(s.exec("name " + "x".repeat(33)).output, /at most 32/);
});
test("a trunk's allowed list alone does not create a VLAN: show interfaces trunk lists allowed vs allowed-and-active", () => {
  const spec = twoSwitches({s1: {vlans: {p: {access: 10}, t: {trunk: [10, 20, 30]}}, vlanDb: {10: {}, 20: {name: "lab"}}}});
  const b = engineBackend(spec), out = priv(b, "S1").exec("show interfaces trunk").output;
  assert.match(out, /Vlans allowed on trunk\s+t\s+10,20,30/); assert.match(out, /allowed and active[^]*t\s+10,20\n/);
  const j = priv(b, "S1").exec("show interfaces trunk | json").json[0]; assert.deepEqual([j.allowed, j.active], [[10, 20, 30], [10, 20]]);
});

test("DTP at the console: desirable/auto trunks, auto/auto stays access, show interfaces trunk and show dtp say why", () => {
  const spec = twoSwitches({s1: {vlans: {p: {access: 10}, t: {mode: "dynamic-desirable", access: 10, trunk: [10]}}}, s2: {vlans: {p: {access: 10}, t: {mode: "dynamic-auto", access: 10, trunk: [10]}}}});
  const b = engineBackend(spec);
  assert.match(priv(b, "S1").exec("show interfaces trunk").output, /t\s+desirable\s+802\.1q\s+trunking\s+1/);
  assert.match(priv(b, "S2").exec("show interfaces trunk").output, /t\s+auto\s+802\.1q\s+trunking/);
  const sw = priv(b, "S2").exec("show interfaces switchport t").output;
  assert.match(sw, /Administrative Mode: dynamic auto/); assert.match(sw, /Operational Mode: trunk/); assert.match(sw, /Negotiation of Trunking: On/);
  const d = priv(b, "S2").exec("show dtp interface t").output; assert.match(d, /Operational mode: trunk/); assert.match(d, /Neighbour says: desirable/);
  assert.equal(pings(b, "A", "10.0.0.3"), true);
  apply(conf(b, "S1"), "interface t", "switchport mode dynamic auto");
  assert.equal(priv(b, "S1").exec("show interfaces trunk").output, "No trunk ports");
  assert.match(priv(b, "S2").exec("show interfaces switchport t").output, /Operational Mode: static access/);
  roundTrip(b, spec, "S1");
});
test("nonegotiate: the trunk side keeps trunking, a dynamic neighbour hears nothing and stays access; the port says Negotiation Off", () => {
  const spec = twoSwitches({s1: {vlans: {p: {access: 10}, t: {mode: "trunk", trunk: [10], nonegotiate: true}}}, s2: {vlans: {p: {access: 10}, t: {mode: "dynamic-desirable", access: 10, trunk: [10]}}}});
  const b = engineBackend(spec);
  assert.match(priv(b, "S1").exec("show interfaces trunk").output, /t\s+nonegotiate\s+802\.1q\s+trunking/);
  assert.match(priv(b, "S1").exec("show interfaces switchport t").output, /Negotiation of Trunking: Off/);
  assert.equal(priv(b, "S2").exec("show interfaces trunk").output, "No trunk ports");
  assert.match(priv(b, "S2").exec("show dtp").output, /Neighbour says: nothing heard/);
  roundTrip(b, spec, "S1");
});
test("DTP commands: modes in the running configuration, conflicts refused, no switchport mode resets", () => {
  const spec = twoSwitches({s1: {vlans: {p: {access: 10}, t: {access: 10}}}}), b = engineBackend(spec), s = conf(b, "S1");
  apply(s, "interface t", "switchport mode dynamic desirable");
  assert.match(priv(b, "S1").exec("show running-config").output, / switchport mode dynamic desirable/);
  assert.match(s.exec("switchport nonegotiate").output, /^% Conflict: dynamic desirable ports must negotiate/);
  apply(s, "switchport mode trunk", "switchport nonegotiate");
  assert.match(priv(b, "S1").exec("show running-config").output, / switchport nonegotiate/);
  assert.match(s.exec("switchport mode dynamic auto").output, /^% This port has nonegotiate set/);
  apply(s, "no switchport nonegotiate", "switchport mode dynamic auto", "no switchport mode");
  assert.deepEqual(b.spec().nodes.find(n => n.name === "S1").vlans.t, undefined);
  assert.match(s.exec("switchport trunk allowed vlan 10").output, /^% Set switchport mode trunk first/);
});
test("a hardware switch's ports are dynamic auto by default (nothing printed), and the switch starts with an explicit VLAN database", () => {
  const spec = example("switch-hardware"), b = engineBackend(spec), s = priv(b, "SW1");
  assert.match(s.exec("show interfaces switchport Fa0/1").output, /Administrative Mode: dynamic auto/);
  assert.match(s.exec("show interfaces FastEthernet0/1 switchport").output, /Name: Fa0\/1/);
  assert.doesNotMatch(s.exec("show running-config").output, /switchport mode/);
  assert.match(s.exec("show dtp").output, /Administrative mode: dynamic auto/);
  const c = conf(b, "SW1"); apply(c, "interface Fa0/1", "switchport mode access", "switchport access vlan 40");
  assert.match(c.exec("end").output + s.exec("show vlan brief").output, /40\s+VLAN0040\s+active\s+Fa0\/1/);
  roundTrip(b, spec, "SW1");
});
test("a hardware switch's dynamic auto port next to a trunk becomes a trunk", () => {
  const spec = {nodes: [{name: "SW", kind: "switch", model: "S8", stp: {}, vlanDb: {10: {}}, vlans: {"FastEthernet0/1": {mode: "access", access: 10}, "GigabitEthernet0/1": {mode: "dynamic-auto", trunk: [10]}}},
    {name: "T", kind: "switch", vlans: {p: {access: 10}, t: {trunk: [10]}}}, {name: "H", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}], links: [["SW:GigabitEthernet0/1", "T:t"], ["T:p", "H:eth0"]]};
  const s = priv(engineBackend(spec), "SW");
  assert.match(s.exec("show interfaces trunk").output, /Gi0\/1\s+auto\s+802\.1q\s+trunking/);
});

test("voice VLAN: the command, the show line, the round trip, and the conflicts", () => {
  const spec = twoSwitches({s1: {vlans: {p: {access: 10}, t: {trunk: [10, 20]}}}}), b = engineBackend(spec), s = conf(b, "S1");
  apply(s, "interface p", "switchport voice vlan 20");
  assert.equal(b.spec().nodes.find(n => n.name === "S1").vlans.p.voice, 20);
  assert.match(priv(b, "S1").exec("show interfaces switchport p").output, /Voice VLAN: 20/);
  assert.match(priv(b, "S1").exec("show running-config").output, / switchport voice vlan 20/);
  assert.match(s.exec("switchport voice vlan 10").output, /^% VLAN 10 is this port's access VLAN/);
  assert.match(s.exec("switchport access vlan 20").output, /^% VLAN 20 is this port's voice VLAN/);
  roundTrip(b, spec, "S1");
  apply(s, "no switchport voice vlan"); assert.equal(b.spec().nodes.find(n => n.name === "S1").vlans.p.voice, undefined);
  apply(s, "exit", "interface t", "switchport mode trunk");
  assert.match(s.exec("switchport voice vlan 30").output, /^% A voice VLAN belongs to an access port/);
});
test("voice VLAN: a tagged voice frame reaches the voice VLAN, data stays untagged", () => {
  const spec = {nodes: [{name: "S1", kind: "switch", vlans: {p: {access: 10, voice: 20}, t: {trunk: [10, 20]}}, vlanDb: {10: {}, 20: {}}}, {name: "S2", kind: "switch", vlans: {t: {trunk: [10, 20]}, q: {access: 20}}, vlanDb: {10: {}, 20: {}}},
    {name: "PH", kind: "host", ifaces: {"eth0.20": "10.0.20.5/24"}}, {name: "V", kind: "host", ifaces: {eth0: "10.0.20.9/24"}}], links: [["PH:eth0", "S1:p"], ["S1:t", "S2:t"], ["V:eth0", "S2:q"]]};
  assert.equal(pings(engineBackend(spec), "PH", "10.0.20.9"), true);
});

test("VTP and PAgP are not implemented: their commands are unknown, like any unsupported command", () => {
  const s = conf(engineBackend(twoSwitches()), "S1");
  for (const c of ["vtp mode transparent", "vtp domain lab", "channel-group 1 mode desirable", "channel-protocol pagp"]) assert.match(s.exec(c).output, /% Invalid input/, c);
});

// ---------------------------------------------------------------- CDP

const cdpNet = () => ({nodes: [{name: "R1", kind: "router", ifaces: {e0: "10.0.0.1/24"}, cdp: true}, {name: "SW", kind: "switch", vlans: {p1: {access: 1}, p2: {access: 1}}, cdp: true},
  {name: "R2", kind: "router", ifaces: {e0: "10.0.0.2/24"}}, {name: "H", kind: "host", ifaces: {eth0: "10.0.0.9/24"}}], links: [["R1:e0", "SW:p1"], ["R2:e0", "SW:p2"], ["H:eth0", "SW:p3"]]});
test("CDP: show cdp, neighbors, detail, interface, traffic", () => {
  const b = engineBackend(cdpNet()), s = priv(b, "SW");
  assert.match(s.exec("show cdp").output, /Sending CDP packets every 60 seconds[^]*holdtime value of 180 seconds/);
  const n = s.exec("show cdp neighbors").output; assert.match(n, /Device ID\s+Local interface\s+Holdtime\s+Capability\s+Platform\s+Port ID/); assert.match(n, /R1\s+p1\s+\d+\s+R\s/);
  assert.doesNotMatch(n, /R2/, "R2 does not run CDP, so it is not heard");
  const d = s.exec("show cdp neighbors detail").output; assert.match(d, /Device ID: R1/); assert.match(d, /Entry address: 10\.0\.0\.1/); assert.match(d, /Port ID \(outgoing port\): e0/); assert.match(d, /advertisement version: 2/);
  assert.match(s.exec("show cdp interface").output, /p1 is up[^]*every 60 seconds[^]*Holdtime is 180 seconds/);
  assert.match(s.exec("show cdp traffic").output, /Total packets output: \d+, input: [1-9]/);
  assert.equal(s.exec("show cdp neighbors | json").json[0].deviceId, "R1");
});
test("CDP: cdp run on a generic device, no cdp enable on an interface, timer and holdtime, no cdp run, clear cdp table; roundtrip", () => {
  const spec = cdpNet(), b = engineBackend(spec), r2 = conf(b, "R2");
  assert.match(priv(b, "R2").exec("show cdp").output, /CDP is not running/);
  apply(r2, "cdp run", "cdp timer 20", "cdp holdtime 60", "interface e0", "no cdp enable");
  const rc = priv(b, "R2").exec("show running-config").output; assert.match(rc, /cdp run\ncdp timer 20\ncdp holdtime 60/); assert.match(rc, / no cdp enable/);
  assert.deepEqual(b.spec().nodes.find(n => n.name === "R2").cdp, {timer: 20, holdtime: 60, disabled: ["e0"]});
  roundTrip(b, spec, "R2");
  assert.doesNotMatch(priv(b, "SW").exec("show cdp neighbors").output, /R2/);
  apply(r2, "cdp enable");
  assert.match(priv(b, "SW").exec("show cdp neighbors").output, /R2/);
  assert.match(priv(b, "SW").exec("clear cdp table").output, /^Cleared \d+ CDP neighbors\./);
  assert.match(r2.exec("cdp timer 3").output, /%/); assert.match(r2.exec("cdp holdtime 300").output, /%/);
  apply(conf(b, "SW"), "no cdp run"); assert.match(priv(b, "SW").exec("show cdp neighbors").output, /CDP is not running/);
  assert.equal(b.spec().nodes.find(n => n.name === "SW").cdp, undefined);
});
test("CDP: a hardware-model device runs it by default, no cdp run says false, hosts have no cdp commands", () => {
  const spec = example("switch-hardware"), b = engineBackend(spec), s = priv(b, "SW1");
  assert.match(s.exec("show cdp neighbors").output, /R1\s+Gi0\/1\s+\d+\s+R\s+R2 branch router\s+GigabitEthernet0\/1/);
  assert.doesNotMatch(s.exec("show running-config").output, /cdp/);
  apply(conf(b, "SW1"), "no cdp run");
  assert.match(priv(b, "SW1").exec("show running-config").output, /^no cdp run$/m); assert.equal(b.spec().nodes.find(n => n.name === "SW1").cdp, false);
  roundTrip(b, spec, "SW1");
  assert.match(conf(engineBackend(spec), "PC1").exec("cdp run").output, /% Invalid input/);
  assert.match(priv(engineBackend(spec), "PC1").exec("show cdp").output, /% Invalid input/);
});

test("a static trunk with no allowed list carries every VLAN, native VLAN 1 (not just VLAN 1); the default line is not printed", () => {
  const spec = twoSwitches({s1: {vlans: {p: {access: 10}}}, s2: {vlans: {p: {access: 10}}}}), b = engineBackend(spec);
  assert.equal(pings(b, "A", "10.0.0.3"), false);
  for (const d of ["S1", "S2"]) apply(conf(b, d), "interface t", "switchport mode trunk");
  assert.equal(pings(b, "A", "10.0.0.3"), true, "VLAN 10 crosses a trunk nobody limited");
  const rc = priv(b, "S1").exec("show running-config").output; assert.match(rc, /switchport mode trunk/); assert.doesNotMatch(rc, /allowed vlan|native vlan/);
  const t = b.spec().nodes.find(n => n.name === "S1").vlans.t; assert.equal(t.trunk, "all", "the spec says all, not a 4094-element array"); assert.equal(t.native, undefined);
  assert.match(priv(b, "S1").exec("show interfaces trunk").output, /trunking\s+1\b/);
  assert.match(priv(b, "S1").exec("show interfaces trunk").output, /1-4094/);
  roundTrip(b, spec, "S1");
  apply(conf(b, "S1"), "interface t", "switchport trunk allowed vlan 10,20");
  const rc2 = priv(b, "S1").exec("show running-config").output; assert.match(rc2, /switchport trunk allowed vlan 10,20\n/); assert.doesNotMatch(rc2, /native vlan/);
});
test("CDP: show cdp neighbors detail on the router next to a switch shows the voice VLAN of that port", () => {
  const spec = {nodes: [{name: "SW", kind: "switch", cdp: true, vlans: {p1: {access: 10, voice: 20}}}, {name: "R1", kind: "router", ifaces: {e0: "10.0.0.1/24"}, cdp: true}], links: [["R1:e0", "SW:p1"]]};
  const b = engineBackend(spec), d = priv(b, "R1").exec("show cdp neighbors detail").output;
  assert.match(d, /Device ID: SW[^]*Voice VLAN: 20/); assert.equal(priv(b, "R1").exec("show cdp neighbors | json").json[0].voiceVlan, 20);
});
test("no cdp run on a switch: the routers behind it hear each other's CDP (forwarded like any multicast)", () => {
  const spec = {nodes: [{name: "SW", kind: "switch", cdp: true, vlans: {p1: {access: 10}, p2: {access: 10}}}, {name: "R1", kind: "router", ifaces: {e0: "10.0.0.1/24"}, cdp: true}, {name: "R2", kind: "router", ifaces: {e0: "10.0.0.2/24"}, cdp: true}],
    links: [["R1:e0", "SW:p1"], ["R2:e0", "SW:p2"]]};
  const b = engineBackend(spec); assert.doesNotMatch(priv(b, "R1").exec("show cdp neighbors").output, /R2/);
  apply(conf(b, "SW"), "no cdp run"); assert.match(priv(b, "R1").exec("show cdp neighbors").output, /R2/);
});
test("IP phone at the console: show phone says the voice VLAN, address and switch; the switch lists it; the lab runs", () => {
  const spec = example("voice-vlan"), b = engineBackend(spec);
  const p = priv(b, "PHONE1").exec("show phone").output; assert.match(p, /State: ready/); assert.match(p, /Voice VLAN: 20/); assert.match(p, /10\.0\.20\.100\/24/); assert.match(p, /Switch: SW1, port p1/);
  assert.equal(priv(b, "PHONE1").exec("show phone | json").json.voiceVlan, 20);
  assert.match(priv(b, "SW1").exec("show cdp neighbors").output, /PHONE1\s+p1\s+\d+\s+H P/);
  assert.match(priv(b, "PC1").exec("show phone").output, /not an IP phone/);
  assert.equal(pings(b, "PC1", "10.0.10.1"), true);
  assert.equal(b.spec().nodes.find(n => n.name === "PHONE1").ifaces, undefined, "a phone's spec gains no interfaces from the CLI");
});

test('trunk "all": the compact spec form works like the explicit list, in the engine and both renderers, and an explicit 4094 list still works', () => {
  for (const trunk of ["all", Array.from({length: 4094}, (_, i) => i + 1)]) {
    const spec = twoSwitches({s1: {vlans: {p: {access: 10}, t: {trunk}}}, s2: {vlans: {p: {access: 10}, t: {trunk}}}}), b = engineBackend(spec);
    assert.equal(pings(b, "A", "10.0.0.3"), true, "VLAN 10 crosses the trunk");
    assert.doesNotMatch(priv(b, "S1").exec("show running-config").output, /allowed vlan/);
    if (trunk === "all") assert.equal(b.spec().nodes.find(n => n.name === "S1").vlans.t.trunk, "all");   // (an untouched explicit list is returned as written)
    assert.match(priv(b, "S1").exec("show interfaces trunk").output, /1-4094/);
    const linux = linuxCommands(b.getConfig("S1"), {kind: "switch", ports: b.ports("S1")}).join("\n"), owrt = uciCommands(b.getConfig("S1"), {ports: b.ports("S1")}).join("\n");
    assert.match(linux, /bridge vlan add dev t vid 1/);
    assert.match(owrt, /bvlan4094[\s\S]*t:t/);
  }
  const v = validateSpec(twoSwitches({s1: {vlans: {t: {trunk: "some"}}}})); assert.match(JSON.stringify(v), /trunk is a list/);
  assert.equal(JSON.stringify(validateSpec(twoSwitches({s1: {vlans: {t: {trunk: "all", strictAllowed: true}}}}))).includes("strictAllowed"), false, "strictAllowed goes with an all trunk");
});
