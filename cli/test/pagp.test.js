// PAgP channels on the command line: modes, one protocol per channel, running configuration, show commands and export.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {linuxCommands} from "../src/backends/linux.js";
import {uciCommands, uciNotRendered, linuxNotRendered} from "../src/backends/openwrt.js";
import {ROOT} from "./helpers.js";

const spec = () => JSON.parse(fs.readFileSync(path.join(ROOT, "examples/lacp-channel/spec.json"), "utf8"));
const node = (b, n) => b.spec().nodes.find(x => x.name === n);
const PORTS = ["p3", "p4", "p5"];
/** The LACP example with both switches rebuilt as a PAgP channel. */
function pagp(one = "desirable", two = "auto") {
  const b = engineBackend(spec());
  for (const [sw, mode] of [["SW1", one], ["SW2", two]]) {
    const s = createSession(b, sw, {mode: "config"});
    for (const p of PORTS) { s.exec("interface " + p); s.exec("no channel-group"); }
    for (const p of PORTS) { s.exec("interface " + p); assert.equal(s.exec("channel-group 1 mode " + mode).output, ""); }
  }
  return b;
}
const priv = (b, sw = "SW1") => createSession(b, sw, {mode: "priv"});
const summary = (b, sw) => priv(b, sw).exec("show etherchannel summary").output;

test("desirable and auto: the channel forms, and the spec, running configuration and show commands say PAgP", () => {
  const b = pagp("desirable non-silent", "auto");
  assert.deepEqual(node(b, "SW1").channels, {Po1: {ports: PORTS, mode: "desirable", nonSilent: true}});
  assert.match(summary(b, "SW1"), /Po1\(SU\)\s+PAgP\s+desirable non-silent\s+-\s+p3\(P\) p4\(P\) p5\(P\)/);
  assert.match(summary(b, "SW2"), /Po1\(SU\)\s+PAgP\s+auto\s+-\s+p3\(P\)/);
  assert.match(priv(b).exec("show running-config").output, /interface p3\n channel-group 1 mode desirable non-silent/);
  assert.match(priv(b).exec("show pagp neighbor").output, /p3\s+SW2\s+\S+\s+p3\s+\d+s\s+SAC\s+0x10001/);
  assert.match(priv(b).exec("show pagp internal").output, /p3\s+SC\s+bundled\s+30s/);
  assert.match(priv(b).exec("show lacp neighbor").output, /No LACP/);
  assert.equal(JSON.parse(priv(b).exec("show pagp neighbor | json").output).length, 3);
});

test("auto and auto: no channel, and the ports are shown suspended", () => {
  const b = pagp("auto", "auto");
  assert.match(summary(b), /Po1\(SD\)\s+PAgP\s+auto\s+-\s+p3\(s\) p4\(s\) p5\(s\)/);
  assert.match(priv(b).exec("show pagp neighbor").output, /no neighbor heard/);
});

test("one protocol per channel, and channel-protocol holds a port to it", () => {
  const b = pagp(), s = createSession(b, "SW1", {mode: "config"});
  s.exec("interface p3"); s.exec("no channel-group");
  assert.match(s.exec("channel-group 1 mode active").output, /one protocol/);
  assert.match(s.exec("channel-group 1 mode on").output, /one protocol/);
  assert.match(s.exec("channel-group 1 mode auto").output, /same mode/);
  assert.equal(s.exec("channel-protocol pagp").output, "");
  assert.match(s.exec("channel-group 2 mode active").output, /channel-protocol pagp/);
  assert.equal(s.exec("channel-group 1 mode desirable").output, "");
  assert.match(s.exec("channel-protocol lacp").output, /%/);
  assert.equal(node(b, "SW1").channelProtocol.p3, "pagp");
  assert.match(priv(b).exec("show running-config").output, /interface p3\n channel-protocol pagp\n channel-group 1 mode desirable/);
  s.exec("no channel-protocol");
  assert.equal(node(b, "SW1").channelProtocol, undefined);
  s.exec("interface Po1"); assert.match(s.exec("lacp rate fast").output, /PAgP/);
});

test("the configuration pasted into the other switch and a saved spec give the same channel", () => {
  const b = pagp("desirable", "desirable");
  const reloaded = engineBackend(JSON.parse(JSON.stringify(b.spec())));
  assert.match(summary(reloaded), /Po1\(SU\)\s+PAgP/);
  const lines = priv(b).exec("show running-config").output.split("\n");
  const s = createSession(b, "SW1", {mode: "config"});
  for (const p of PORTS) { s.exec("interface " + p); s.exec("no channel-group"); }
  for (const l of lines.slice(lines.findIndex(x => x.startsWith("interface ")))) if (/^(interface | channel-)/.test(l)) assert.equal(s.exec(l.trim()).output, "", l);
  assert.match(summary(b), /Po1\(SU\)\s+PAgP/);
});

test("Linux and OpenWrt leave a PAgP channel out and say so; no LACP bond is written", () => {
  const b = pagp(), opts = {kind: "switch", ports: b.ports("SW1")};
  const text = linuxCommands(b.getConfig("SW1"), opts).join("\n");
  assert.doesNotMatch(text, /bond|master Po1/);
  for (const p of PORTS) assert.doesNotMatch(text, new RegExp(`ip link set ${p} master`));
  assert.match(linuxNotRendered(b.getConfig("SW1"), opts).map(x => x.what).join(), /PAgP/);
  const uci = uciNotRendered(b.getConfig("SW1"), opts).map(x => x.what).join();
  assert.match(uci, /PAgP/); assert.doesNotMatch(uci, /LACP/);
});

/** Two switches with two cables between them, and a way to type on each. */
function pair() {
  const b = engineBackend({nodes: ["A", "B"].map(name => ({name, kind: "switch", model: "S24"})),
    links: [23, 24].map(i => ["A", "B"].map(n => n + ":FastEthernet0/" + i))});
  const on = name => { const s = createSession(b, name, {mode: "priv"}); return (...lines) => lines.map(line => s.exec(line).output).at(-1); };
  return {b, a: on("A"), z: on("B")};
}
const join = mode => ["conf t", "int range fa0/23-24", "channel-group 1 mode " + mode, "end"];

test("a PAgP channel is one port to spanning tree, VLANs and trunks; cables, shutdown and port security act as with LACP", () => {
  const {b, a, z} = pair();
  a(...join("desirable")); z(...join("auto"));
  for (const s of [a, z]) s("conf t", "vlan 10", "exit", "int po1", "switchport mode trunk", "end");
  assert.match(a("wait 60", "show etherchannel summary"), /Po1\(SU\)\s+PAgP.*23\(P\).*24\(P\)/);
  assert.match(a("show interfaces trunk"), /Po1.*trunking/);
  assert.match(a("show spanning-tree"), /Po1/); assert.doesNotMatch(a("show spanning-tree"), /0\/2[34]/);
  assert.match(a("show vlan brief"), /10/);
  assert.match(a("conf t", "int fa0/23", "switchport port-security"), /%/);
  a("end", "conf t", "int fa0/23", "shutdown", "end");
  assert.match(a("wait 10", "show etherchannel summary"), /Po1\(SU\).*23\(D\).*24\(P\)/);
  a("conf t", "int fa0/24", "shutdown", "end");
  assert.match(a("wait 10", "show etherchannel summary"), /Po1\(SD\).*23\(D\).*24\(D\)/);
  a("conf t", "int range fa0/23-24", "no shutdown", "end");
  assert.match(a("wait 60", "show etherchannel summary"), /Po1\(SU\).*23\(P\).*24\(P\)/);
  a("conf t", "int fa0/24", "no channel-group", "end");
  assert.doesNotMatch(a("show running-config").split("interface FastEthernet0/24")[1].split("!")[0], /channel/);
  assert.ok(b.spec());
});

test("changing a channel from LACP to PAgP, one end at a time, ends with a PAgP channel", () => {
  const {a, z} = pair();
  a(...join("active")); z(...join("active"));
  assert.match(a("wait 30", "show etherchannel summary"), /LACP.*23\(P\)/);
  a("conf t", "int range fa0/23-24", "no channel-group", "channel-group 1 mode desirable", "end");
  assert.match(a("wait 30", "show etherchannel summary"), /PAgP.*23\(s\).*24\(s\)/);
  z("conf t", "int range fa0/23-24", "no channel-group", "channel-group 1 mode desirable", "end");
  assert.match(a("wait 60", "show etherchannel summary"), /Po1\(SU\)\s+PAgP.*23\(P\).*24\(P\)/);
});

test("the exports name nothing they do not make, never bridge PAgP member ports, and say what was left out", () => {
  const b = pagp(), s = createSession(b, "SW1", {mode: "config"});
  for (const l of ["interface Po1", "switchport mode trunk", "exit", "monitor session 1 source interface Po1", "monitor session 1 destination interface p1"]) assert.doesNotMatch(s.exec(l).output, /%/, l);
  const opts = {kind: "switch", ports: b.ports("SW1")};
  for (const text of [linuxCommands(b.getConfig("SW1"), opts).join("\n"), uciCommands(b.getConfig("SW1"), opts).join("\n")]) {
    assert.doesNotMatch(text, /Po1/);
    assert.doesNotMatch(text, /(master br0|ports=')[^\n]*p[345]|ip link set p[345] master|'p[345](:[^']*)?'/);
  }
  for (const list of [linuxNotRendered(b.getConfig("SW1"), opts), uciNotRendered(b.getConfig("SW1"), opts)])
    assert.match(list.find(x => x.what === "PAgP port-channels").via, /member ports/);
});

test("the Linux and OpenWrt exports name no PAgP or empty port-channel, and no member, on any line", () => {
  const switches = () => engineBackend({nodes: [{name: "S", kind: "switch", vlans: {p1: {access: 1}}}, {name: "T", kind: "switch", vlans: {}}, {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}],
    links: [["S:p3", "T:p3"], ["S:p4", "T:p4"], ["A:eth0", "S:p1"], ["B:eth0", "S:p5"]]});
  const b = switches(), s = createSession(b, "S", {mode: "config"});
  const run = (...lines) => { for (const l of lines) assert.doesNotMatch(s.exec(l).output, /%/, l); };
  run("spanning-tree mode pvst", "lldp run", "ipv6 unicast-routing", "interface p3", "channel-group 1 mode desirable", "no lldp transmit", "exit",
    "interface p4", "channel-group 1 mode desirable", "exit", "interface Po1", "spanning-tree guard loop", "exit", "interface port-channel 2", "exit",
    "interface vlan 1", "ipv6 address 2001:db8::1/64", "exit",
    "mac address-table static 02:00:00:00:00:95 vlan 1 interface Po1", "mac address-table static 02:00:00:00:00:96 vlan 1 interface Po2",
    "mac address-table static 02:00:00:00:00:97 vlan 1 interface p1",
    "monitor session 1 source interface Po1", "monitor session 1 source interface p3", "monitor session 1 source interface p1", "monitor session 1 destination interface p5");
  const options = {kind: "switch", ports: b.ports("S")};
  const outputs = [linuxCommands(b.getConfig("S"), options), linuxCommands(b.getConfig("S"), {...options, labParity: true}), uciCommands(b.getConfig("S"), options)];
  for (const out of outputs) assert.deepEqual([out].flat().join("\n").split("\n").filter(l => /\b(Po\d+|p3|p4)\b/.test(l)), []);
  assert.ok(outputs[0].some(l => l.startsWith("bridge fdb replace 02:00:00:00:00:97 dev p1 ")));
});

test("channel-protocol pagp with no channel-group is not reported as a channel left out", () => {
  const b = engineBackend(spec()), s = createSession(b, "SW1", {mode: "config"});
  for (const l of ["interface p1", "channel-protocol pagp"]) assert.equal(s.exec(l).output, "", l);
  const options = {kind: "switch", ports: b.ports("SW1")};
  for (const rows of [linuxNotRendered(b.getConfig("SW1"), options), uciNotRendered(b.getConfig("SW1"), options)]) assert.ok(!rows.some(r => r.what === "PAgP port-channels"));
});
