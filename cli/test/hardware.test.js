// CLI side of hardware models (engine/src/models.js): interface names and abbreviations, `interface range`, `show interfaces status`.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend, stateOf} from "../src/backends/engine.js";
import {loadSpec, ping} from "../../engine/src/index.js";
import {factoryNode} from "../../engine/src/management.js";

const lab = () => ({name: "hw", nodes: [
  {name: "SW1", kind: "switch", model: "S24", hostname: "SW1"},
  {name: "SW2", kind: "switch", model: "S8", hostname: "SW2"},
  {name: "L3", kind: "switch", model: "L3-24"},
  {name: "R1", kind: "router", model: "R2", ifaces: {"GigabitEthernet0/1": "10.0.0.254/24"}},
  {name: "PC1", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.1/24"}, gw: "10.0.0.254"},
  {name: "PC2", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.2/24"}}],
  links: [["PC1:FastEthernet0", "SW1:FastEthernet0/1"], ["PC2:FastEthernet0", "SW1:FastEthernet0/2"], ["R1:GigabitEthernet0/1", "SW1:FastEthernet0/24"]]});
const sess = (dev, mode = "config", spec = lab()) => { const b = engineBackend(spec); return {b, s: createSession(b, dev, {mode})}; };
const vlans = (b, dev) => b.spec().nodes.find(n => n.name === dev).vlans || {};

test("abbreviations resolve to the full names, in any case", () => {
  for (const [dev, word, want] of [["SW1", "fa0/1", "FastEthernet0/1"], ["SW1", "Fa0/24", "FastEthernet0/24"], ["SW1", "f0/3", "FastEthernet0/3"], ["SW1", "gi0/2", "GigabitEthernet0/2"], ["SW1", "G0/1", "GigabitEthernet0/1"],
    ["L3", "g1/0/24", "GigabitEthernet1/0/24"], ["L3", "gi1/1/4", "GigabitEthernet1/1/4"], ["R1", "s0/1/0", "Serial0/1/0"], ["R1", "se0/1/1", "Serial0/1/1"], ["R1", "gi0/0", "GigabitEthernet0/0"], ["PC1", "fa0", "FastEthernet0"]]) {
    const {s} = sess(dev);
    assert.equal(s.exec(`int ${word}`).output, "", `${dev} ${word}`);
    assert.equal(s.mode, "config-if");
    assert.equal(s.selection.iface, want);
  }
});

test("an interface the device does not have is refused, and a long port list is summarised", () => {
  assert.match(sess("SW2").s.exec("interface fa0/9").output, /Invalid input: No interface fa0\/9 on SW2 \(it has FastEthernet0\/1, .*, GigabitEthernet0\/1\)/);
  assert.match(sess("SW1").s.exec("interface fa0/25").output, /Invalid input: No interface fa0\/25 on SW1 \(it has 26 ports, FastEthernet0\/1 to GigabitEthernet0\/2\)/);
  assert.match(sess("R1").s.exec("interface fa0/1").output, /Invalid input: No interface fa0\/1 on R1 \(it has GigabitEthernet0\/0, GigabitEthernet0\/1, Serial0\/1\/0, Serial0\/1\/1\)/);
});

test("interface range: fa0/1 - 12, with spaces or without, applies each command to every port", () => {
  for (const line of ["interface range fa0/1 - 12", "int range fa0/1-12", "interface range Fa0/1 -12", "int ra f0/1- 12"]) {
    const {b, s} = sess("SW1");
    assert.equal(s.exec(line).output, "", line);
    assert.equal(s.mode, "config-if");
    assert.equal(s.prompt(), "SW1(config-if-range)#");
    for (const c of ["switchport mode access", "switchport access vlan 20"]) assert.equal(s.exec(c).output, "", c);
    const v = vlans(b, "SW1");
    assert.deepEqual(Object.keys(v), Array.from({length: 12}, (_, i) => `FastEthernet0/${i + 1}`), line);
    assert.ok(Object.values(v).every(c => c.access === 20));
  }
});

test("interface range with a list: g0/1 - 2, fa0/5", () => {
  const {b, s} = sess("SW1");
  assert.equal(s.exec("interface range g0/1 - 2, fa0/5").output, "");
  assert.deepEqual(s.selection.range, ["GigabitEthernet0/1", "GigabitEthernet0/2", "FastEthernet0/5"]);
  s.exec("switchport mode trunk"); s.exec("switchport trunk allowed vlan 10,20");
  assert.deepEqual(Object.keys(vlans(b, "SW1")).sort(), ["FastEthernet0/5", "GigabitEthernet0/1", "GigabitEthernet0/2"]);
  assert.deepEqual(vlans(b, "SW1")["FastEthernet0/5"].trunk, [10, 20]);
  s.exec("exit"); assert.equal(s.mode, "config"); assert.equal(s.selection.range, null);
  s.exec("interface fa0/1"); assert.equal(s.prompt(), "SW1(config-if)#", "a single interface leaves range mode");
});

test("interface range: shutdown and description reach every port; a bad range is refused as a whole", () => {
  const {b, s} = sess("SW1");
  s.exec("interface range fa0/10 - 12");
  assert.equal(s.exec("shutdown").output, "");
  assert.deepEqual(b.spec().nodes.find(n => n.name === "SW1").blocked, ["FastEthernet0/10", "FastEthernet0/11", "FastEthernet0/12"]);
  assert.equal(s.exec("no shutdown").output, "");
  assert.equal(b.spec().nodes.find(n => n.name === "SW1").blocked, undefined);
  for (const bad of ["interface range fa0/20 - 30", "interface range fa0/5 - 2", "interface range fa0/1 - 3, bogus", "interface range fa0/1 - 3,"])
    assert.match(sess("SW1").s.exec(bad).output, /Invalid input: Not a range of interfaces on SW1/, bad);
  assert.match(sess("SW1").s.exec("interface range fa0/20 - 30").output, /no interface FastEthernet0\/25/);
  const r = sess("R1"); r.s.exec("interface range g0/0 - 1");
  assert.equal(r.s.exec("shutdown").output, "", "an administrative shutdown needs no cable");
  assert.deepEqual(r.b.spec().nodes.find(n => n.name === "R1").shutdown, ["GigabitEthernet0/0", "GigabitEthernet0/1"]);
});

test("show interfaces status: connected, notconnect, disabled, with VLAN, speed and type", () => {
  const {s} = sess("SW1", "config");
  s.exec("interface fa0/3"); s.exec("shutdown"); s.exec("exit");
  s.exec("interface fa0/2"); s.exec("switchport mode access"); s.exec("switchport access vlan 30"); s.exec("description printer"); s.exec("end");
  const out = s.exec("show interfaces status").output;
  const lines = out.split("\n");
  assert.match(lines[0], /^Port\s+Name\s+Status\s+VLAN\s+Duplex\s+Speed\s+Type$/);
  assert.equal(lines.length, 27, "a header and 26 ports");
  assert.match(lines[1], /^Fa0\/1\s+connected\s+1\s+a-full\s+a-100\s+copper$/);
  assert.match(lines[2], /^Fa0\/2\s+printer\s+connected\s+30\s+a-full\s+a-100\s+copper$/);
  assert.match(lines[3], /^Fa0\/3\s+disabled\s+1\s+auto\s+auto\s+copper$/);
  assert.match(lines[4], /^Fa0\/4\s+notconnect\s+1\s+auto\s+auto\s+copper$/);
  assert.match(lines[24], /^Fa0\/24\s+connected\s+1\s+a-full\s+a-100\s+copper$/, "Fa0/24 to a Gigabit router port runs at the slower speed");
  assert.match(lines[25], /^Gi0\/1\s+notconnect\s+1\s+auto\s+auto\s+fiber$/);
  const rows = JSON.parse(s.exec("show interfaces status | json").output);
  assert.equal(rows.length, 26);
  assert.deepEqual(rows[1], {port: "FastEthernet0/2", short: "Fa0/2", description: "printer", status: "connected", vlan: "30", speed: 100, autoSpeed: true, duplex: "a-full", type: "copper"});
  assert.equal(rows[25].type, "fiber");
  assert.equal(s.exec("sh interfaces stat").output, out, "abbreviated");
});

test("show interfaces status on a router and a trunk", () => {
  const r = sess("R1", "priv").s.exec("show interfaces status").output.split("\n");
  assert.match(r[1], /^Gi0\/0\s+notconnect\s+routed\s+auto\s+auto\s+copper$/);
  assert.match(r[2], /^Gi0\/1\s+connected\s+routed\s+a-full\s+a-100\s+copper$/);
  assert.match(r[3], /^Se0\/1\/0\s+notconnect\s+routed\s+-\s+-\s+serial$/);
  const {s} = sess("SW1", "config"); s.exec("interface g0/1"); s.exec("switchport mode trunk"); s.exec("switchport trunk allowed vlan 10,20"); s.exec("end");
  assert.match(s.exec("show interfaces status").output, /^Gi0\/1\s+notconnect\s+trunk\s+auto\s+auto\s+fiber$/m);
});

test("err-disabled: a port-security shutdown shows in the status", () => {
  const spec = {nodes: [{name: "SW1", kind: "switch", model: "S8", hostname: "SW1", portSecurity: {"FastEthernet0/1": {max: 1, violation: "shutdown"}}}, {name: "SW2", kind: "switch", model: "S8", hostname: "SW2"},
    {name: "PC1", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.1/24"}}, {name: "PC2", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.2/24"}}, {name: "PC3", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.3/24"}}],
    links: [["SW1:FastEthernet0/1", "SW2:FastEthernet0/1"], ["PC1:FastEthernet0", "SW2:FastEthernet0/2"], ["PC2:FastEthernet0", "SW2:FastEthernet0/3"], ["PC3:FastEthernet0", "SW1:FastEthernet0/2"]]};
  const net = loadSpec(spec);
  ping(net, "PC1", "10.0.0.3"); net.settle();   // PC1's MAC is secured on SW1 Fa0/1 ...
  ping(net, "PC2", "10.0.0.3"); net.settle();   // ... and PC2's is a second one: the port shuts down
  const b = engineBackend({spec: () => spec, state: dev => stateOf(net, dev, spec)});
  const out = createSession(b, "SW1", {mode: "priv"}).exec("show interfaces status").output;
  assert.match(out, /^Fa0\/1\s+err-disabled\s+/m);
});

test("a wrong cable shows as notconnect with its reason", () => {
  const spec = {nodes: [{name: "PC1", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.1/24"}}, {name: "PC2", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.2/24"}}],
    links: [["PC1:FastEthernet0", "PC2:FastEthernet0", 1, {cable: "straight"}]]};
  const out = createSession(engineBackend(spec), "PC1", {mode: "priv"}).exec("show interfaces status").output;
  assert.match(out, /^Fa0\s+notconnect\s+routed/m);
  assert.match(out, /Fa0 is notconnect: wrong cable/);
});

test("show running-config names the hardware in a comment, and mdix prints only when it differs from the model's default", () => {
  const {b, s} = sess("SW1", "priv");
  let text = s.exec("show running-config").output;
  assert.match(text, /^hostname SW1\n! hardware model S24 \(fixed ports; not a command\)\n/);
  assert.doesNotMatch(text, /mdix/, "S24 senses the cable by default");
  const c = createSession(b, "SW1", {mode: "config"});
  assert.equal(c.exec("no mdix auto").output, "");
  assert.equal(b.spec().nodes.find(n => n.name === "SW1").autoMdix, false);
  text = s.exec("show running-config").output;
  assert.match(text, /^no mdix auto$/m);
  assert.equal(c.exec("mdix auto").output, "");
  assert.equal(b.spec().nodes.find(n => n.name === "SW1").autoMdix, undefined, "back at the model's default: no key");
  const pc = sess("PC1", "config"); assert.equal(pc.s.exec("mdix auto").output, "");
  assert.equal(pc.b.spec().nodes.find(n => n.name === "PC1").autoMdix, true);
  assert.match(createSession(pc.b, "PC1", {mode: "priv"}).exec("show running-config").output, /^mdix auto$/m);
});

test("the interface command set works on model ports: description, ip address, serial settings", () => {
  const {b, s} = sess("R1");
  for (const c of ["interface gi0/0", "ip address 10.1.1.1/24", "exit", "interface s0/1/0", "ip address 10.9.9.1/30", "clock rate 64000", "encapsulation ppp", "end"]) assert.equal(s.exec(c).output, "", c);
  const n = b.spec().nodes.find(x => x.name === "R1");
  assert.equal(n.ifaces["GigabitEthernet0/0"], "10.1.1.1/24"); assert.deepEqual(n.clockRate, {"Serial0/1/0": 64000}); assert.equal(n.media, undefined, "the media comes from the model, not from the spec");
  assert.match(s.exec("show interfaces s0/1/0").output, /^Serial0\/1\/0 is /);
  assert.match(s.exec("show ip interface brief").output, /^Gi0\/0\s+10\.1\.1\.1\/24/m);
});

for (const dev of ["SW1", "SW2", "L3"]) for (const first of [true, false]) test(dev + " management before port settings, gateway first " + first, () => {
  const {s,b} = sess(dev);
  const gateway = "ip default-gateway 10.0.0.254";
  const lines = [first ? "interface vlan 1" : "interface vlan1", "ip address 10.0.0.3 255.255.255.0", "exit"];
  if (first) lines.unshift(gateway); else lines.push(gateway);
  for (const line of [...lines, "interface vlan99", "ip address 10.1.0.3 255.255.255.0", "end"])
    assert.equal(s.exec(line).output, "", line);
  assert.match(s.exec("show ip interface brief").output, /vlan99.*down/i);
  assert.equal(engineBackend(b.spec()).spec().nodes.find(n => n.name === dev).gw, "10.0.0.254");
  assert.match(createSession(engineBackend(b.spec()), dev, {mode:"priv"}).exec("show run").output, dev === "L3" ? /^ip route 0\.0\.0\.0 0\.0\.0\.0 10\.0\.0\.254$/m : /^ip default-gateway 10\.0\.0\.254$/m);
  if (dev === "SW1") assert.match(createSession(b,"PC1",{mode:"priv"}).exec("ping 10.0.0.3").output, /100 percent|Reply from/i);
});

for (const dev of ["SW1", "L3"]) test(dev + " stores a gateway before any SVI across write and reload", () => {
  const {s,b} = sess(dev);
  for (const line of ["ip default-gateway 10.0.0.254", "end", "write memory", "reload"])
    assert.doesNotMatch(s.exec(line).output, /^%/m);
  const node = b.spec().nodes.find(n => n.name === dev);
  assert.equal(node.startupConfig.node.gw, "10.0.0.254");
  assert.equal(node.gw, "10.0.0.254");
});

for (const model of ["S8", "S24", "L3-24"]) test(model + " VLAN 99 comes up only after a port carries it", () => {
  const port = model === "L3-24" ? "GigabitEthernet1/0/1" : "FastEthernet0/1";
  const links = [["PC:FastEthernet0", "SW:" + port]];
  const sw = factoryNode({model, name: "SW", kind: "switch"}, links);
  const pc = {name: "PC", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.1/24"}};
  const {b, s} = sess("SW", "config", {nodes: [sw, pc], links});
  const configure = (...lines) => {
    for (const line of lines) assert.equal(s.exec(line).output, "", line);
  };
  configure("interface vlan 99", "ip address 10.0.0.2 255.255.255.0", "no shutdown", "exit", "vlan 99", "exit");
  assert.match(s.exec("do show ip interface brief").output, /vlan99 .*up +down/i);
  configure("interface " + port, "switchport mode access", "switchport access vlan 99", "end");
  assert.match(s.exec("show ip interface brief").output, /vlan99 .*up +up/i);
  assert.match(createSession(b, "PC", {mode: "priv"}).exec("ping 10.0.0.2").output, /4 answered/);
});
