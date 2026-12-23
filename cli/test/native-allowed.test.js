// The native VLAN and the allowed list: the order the two lines are typed in does not matter, and the simulator, the shows,
// the running configuration and the Linux and OpenWrt exports agree.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {linuxCommands} from "../src/backends/linux.js";
import {uciCommands} from "../src/backends/openwrt.js";

const spec = () => ({nodes: [{name: "S1", kind: "switch", vlans: {p1: {access: 99}, t: {trunk: "all"}}}, {name: "S2", kind: "switch", vlans: {p1: {access: 99}, t: {trunk: "all"}}},
  {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}],
  links: [["A:eth0", "S1:p1"], ["B:eth0", "S2:p1"], ["S1:t", "S2:t"]]});
const pings = b => { const s = createSession(b, "A", {mode: "priv"}); s.exec("ping 10.0.0.2"); return s.exec("ping 10.0.0.2 | json").json?.ok === true; };
const LINES = {allowed: "switchport trunk allowed vlan 10,20", native: "switchport trunk native vlan 99"};

for (const order of [["allowed", "native"], ["native", "allowed"], ["allowed", "native", "allowed"]]) test(`typed as ${order.join(", ")}`, () => {
  const b = engineBackend(spec());
  for (const name of ["S1", "S2"]) {
    const s = createSession(b, name, {mode: "config"});
    for (const line of ["interface t", "switchport mode trunk", ...order.map(k => LINES[k])]) assert.ok(!s.exec(line).output.startsWith("%"), line);
  }
  const s = createSession(b, "S1", {mode: "priv"}), show = s.exec("show interfaces trunk").output;
  assert.match(show, /t\s+10,20\n/);
  assert.match(show, /allowed and active[^\n]*\nt\s+10,20\n/);
  assert.match(s.exec("show running-config").output, /switchport trunk allowed vlan 10,20\n switchport trunk native vlan 99\n/);
  assert.equal(pings(b), false, "the simulator does not carry VLAN 99");
  assert.doesNotMatch(linuxCommands(b.getConfig("S1"), {kind: "switch", ports: b.ports("S1")}).join("\n"), /dev t vid 99/);
  assert.doesNotMatch(uciCommands(b.getConfig("S1"), {ports: b.ports("S1")}).join("\n"), /t:u\*/);
});

test("adding the native VLAN to the list carries it again, untagged in both exports", () => {
  const b = engineBackend(spec());
  for (const name of ["S1", "S2"]) {
    const s = createSession(b, name, {mode: "config"});
    for (const line of ["interface t", "switchport mode trunk", LINES.allowed, LINES.native, "switchport trunk allowed vlan add 99"]) s.exec(line);
  }
  assert.equal(pings(b), true);
  assert.match(linuxCommands(b.getConfig("S1"), {kind: "switch", ports: b.ports("S1")}).join("\n"), /dev t vid 99 pvid untagged/);
  assert.match(uciCommands(b.getConfig("S1"), {ports: b.ports("S1")}).join("\n"), /bvlan99\.ports='t:u\*'/);
});

test("a list with VLAN 1 and no native setting: VLAN 1 is untagged in both exports", () => {
  const b = engineBackend(spec()), s = createSession(b, "S1", {mode: "config"});
  for (const line of ["interface t", "switchport mode trunk", "switchport trunk allowed vlan 1,10"]) s.exec(line);
  assert.match(uciCommands(b.getConfig("S1"), {ports: b.ports("S1")}).join("\n"), /bvlan1\.ports='t:u\*'/);
  assert.match(linuxCommands(b.getConfig("S1"), {kind: "switch", ports: b.ports("S1")}).join("\n"), /dev t vid 1 pvid untagged/);
});

test("show spanning-tree lists a trunk under the VLANs it carries only, so not under a VLAN 1 it has pruned", () => {
  const node = (n, priority) => ({name: `S${n}`, kind: "switch", stp: {mode: "rapid-pvst", priority, mac: `02:00:00:00:00:0${n}`}, vlans: {p1: {access: 1}, t1: {mode: "trunk", trunk: [10]}, t2: {access: 1}}});
  const b = engineBackend({nodes: [node(1, 4096), node(2, 32768), ...spec().nodes.slice(2)], links: [["A:eth0", "S1:p1"], ["B:eth0", "S2:p1"], ["S1:t1", "S2:t1"], ["S1:t2", "S2:t2"]]});
  const show = vlan => createSession(b, "S2", {mode: "priv"}).exec(`show spanning-tree vlan ${vlan}`).output;
  assert.doesNotMatch(show(1), /^t1\b/m);
  assert.match(show(1), /^t2\s+Root\s+FWD/m);
  assert.match(show(10), /^t1\s+Root\s+FWD/m);
});
