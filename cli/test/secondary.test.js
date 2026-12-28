// `ip address A M secondary`: more than one IPv4 address on a router or Layer 3 switch interface.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {linuxCommands} from "../src/backends/linux.js";
import {frrConfig} from "../src/backends/frr.js";
import {uciCommands} from "../src/backends/openwrt.js";
import {validateSpec} from "../../engine/src/spec.js";

const lab = () => ({nodes: [
  {name: "R", kind: "router", ifaces: {eth0: "10.1.1.1/24", eth1: "10.9.0.1/24"}},
  {name: "SW", kind: "switch"},
  {name: "A", kind: "host", ifaces: {eth0: "10.1.1.10/24"}, gw: "10.1.1.1"},
  {name: "B", kind: "host", ifaces: {eth0: "10.1.2.10/24"}, gw: "10.1.2.1"}],
  links: [["R:eth0", "SW:p1"], ["A:eth0", "SW:p2"], ["B:eth0", "SW:p3"]]});
const config = (b, device = "R") => createSession(b, device, {mode: "config"});
const say = (s, line) => s.exec(line).output;
const apply = (s, ...lines) => { for (const l of lines) { const out = say(s, l); assert.ok(!out.startsWith("%"), `${l}: ${out}`); } };
const node = (b, name = "R") => b.spec().nodes.find(n => n.name === name);
const show = (b, line = "show running-config", device = "R") => createSession(b, device, {mode: "priv"}).exec(line).output;
const add = "ip address 10.1.2.1 255.255.255.0 secondary";
const two = () => { const b = engineBackend(lab()), s = config(b); apply(s, "interface eth0", add); return {b, s}; };

test("the command adds a further address; both answer, and removing it takes the key away again", () => {
  const b = engineBackend(lab()), before = JSON.stringify(b.spec()), s = config(b);
  apply(s, "interface eth0", add);
  assert.deepEqual(node(b).secondary, {eth0: ["10.1.2.1/24"]});
  assert.ok(validateSpec(b.spec()).ok);
  assert.match(say(createSession(b, "B", {mode: "priv"}), "ping 10.1.1.10"), /Reply|!|0% loss|success/i);
  apply(s, add);   // the same line again changes nothing
  assert.deepEqual(node(b).secondary, {eth0: ["10.1.2.1/24"]});
  apply(s, "no ip address 10.1.2.1 255.255.255.0 secondary");
  assert.equal(JSON.stringify(b.spec()), before);
});

test("a file without the key saves byte for byte, and one with it comes back the same", () => {
  const plain = engineBackend(lab());
  apply(config(plain), "interface eth1", "description up");
  assert.equal(JSON.stringify(plain.spec()).includes("secondary"), false);
  const s = lab(); s.nodes[0].secondary = {eth0: ["10.1.2.1/24"]};
  const b = engineBackend(s);
  apply(config(b), "interface eth1", "description up", "no description");
  assert.deepEqual(node(b).secondary, {eth0: ["10.1.2.1/24"]});
});

test("running configuration lists further addresses first and pastes back, also onto a bare interface", () => {
  const {b} = two(), text = show(b);
  assert.match(text, /interface eth0\n ip address 10\.1\.2\.1 255\.255\.255\.0 secondary\n ip address 10\.1\.1\.1 255\.255\.255\.0\n/);
  const s = lab(); s.nodes[0].ifaces.eth0 = null;
  const blank = engineBackend(s), c = config(blank);
  for (const line of text.split("\n")) if (line.trim() && !/^\s*(!|end$)/.test(line)) assert.ok(!say(c, line.trim()).startsWith("%"), line);
  assert.deepEqual(node(blank).secondary, {eth0: ["10.1.2.1/24"]});
  assert.equal(node(blank).ifaces.eth0, "10.1.1.1/24");
  assert.equal(show(blank), text);
});

test("no ip address without a value takes every address off the interface", () => {
  const {b, s} = two();
  assert.ok(!say(s, "no ip address").startsWith("%"));
  assert.equal(node(b).secondary, undefined);
  assert.equal(node(b).ifaces.eth0, null);
});

test("what is refused, in plain words", () => {
  const {b, s} = two();
  const no = (line, why) => { const out = say(s, line); assert.match(out, /^%/, line); assert.match(out, why, `${line}: ${out}`); };
  no("no ip address 10.1.1.1 255.255.255.0", /no ip address 10\.1\.2\.1 255\.255\.255\.0 secondary/);
  no("no ip address 10.1.2.1 255.255.255.0", /secondary/);
  no("no ip address 10.1.3.1 255.255.255.0 secondary", /does not have/);
  no("ip address dhcp", /secondary/);
  no("ip address 10.9.0.7 255.255.255.0 secondary", /overlaps the network on eth1/);
  no("ip address 10.1.1.7 255.255.255.0 secondary", /overlaps/);
  no("ip address 10.1.1.1 255.255.255.0 secondary", /10\.1\.1\.1\/24 is already this interface.s address/);
  no("ip address 10.1.3.0 255.255.255.0 secondary", /network itself/);
  no("ip address 10.1.2.5 255.255.255.0", /overlaps/);
  apply(s, "interface eth1");
  no("ip address 10.1.2.9 255.255.255.0", /overlaps the network on eth0/);
  apply(s, "interface Loopback0");
  no("ip address 172.16.0.1 255.255.255.0 secondary", /loopback/i);
  assert.deepEqual(node(b).secondary, {eth0: ["10.1.2.1/24"]});
  apply(s, "interface eth0", "ip address 10.1.4.1 255.255.255.0");   // the first address may change; the further one stays
  assert.equal(node(b).ifaces.eth0, "10.1.4.1/24");
  assert.deepEqual(node(b).secondary, {eth0: ["10.1.2.1/24"]});
  assert.match(say(config(engineBackend(lab()), "A"), "ip address 10.1.3.1 255.255.255.0 secondary"), /%/);
});

test("show ip route, show ip interface and the brief list", () => {
  const {b} = two();
  assert.match(show(b, "show ip route"), /C\s+10\.1\.1\.0\/24 on eth0[\s\S]*C\s+10\.1\.2\.0\/24 on eth0|C\s+10\.1\.2\.0\/24 on eth0[\s\S]*C\s+10\.1\.1\.0\/24 on eth0/);
  assert.match(show(b, "show ip interface eth0"), /IPv4 address 10\.1\.1\.1\/24\n\s+Secondary address 10\.1\.2\.1\/24/);
  assert.match(show(b, "show interfaces eth0"), /Secondary address 10\.1\.2\.1\/24/);
  const brief = show(b, "show ip interface brief");
  assert.ok(brief.includes("10.1.1.1/24") && !brief.includes("10.1.2.1"), brief);
});

test("Layer 3 switch: VLAN interface and routed port; turning the port back into a switch port drops them", () => {
  const b = engineBackend({nodes: [{name: "S", kind: "switch", vlans: {p1: {access: 10}}, ifaces: {vlan10: "10.1.1.1/24", p3: "10.3.1.1/24"}},
    {name: "A", kind: "host", ifaces: {eth0: "10.1.1.10/24"}}, {name: "C", kind: "host", ifaces: {eth0: "10.3.1.10/24"}}], links: [["A:eth0", "S:p1"], ["C:eth0", "S:p3"]]});
  const s = config(b, "S");
  apply(s, "interface vlan10", "ip address 10.1.2.1 255.255.255.0 secondary", "interface p3", "ip address 10.3.2.1 255.255.255.0 secondary");
  assert.deepEqual(node(b, "S").secondary, {vlan10: ["10.1.2.1/24"], p3: ["10.3.2.1/24"]});
  assert.ok(validateSpec(b.spec()).ok, JSON.stringify(validateSpec(b.spec()).errors));
  assert.match(say(s, "interface p1") + say(s, "ip address 10.4.1.1 255.255.255.0 secondary"), /%.*switch port/);
  apply(s, "interface p3", "switchport");
  assert.deepEqual(node(b, "S").secondary, {vlan10: ["10.1.2.1/24"]});
});

test("exports write the further addresses", () => {
  const {b} = two(), model = b.getConfig("R"), opts = {kind: "router", ports: b.ports("R")};
  assert.match(linuxCommands(model, opts).join("\n"), /ip addr add 10\.1\.1\.1\/24 dev eth0\nip addr add 10\.1\.2\.1\/24 dev eth0/);
  assert.match([frrConfig(model, opts)].flat().join("\n"), /ip address 10\.1\.1\.1\/24\n ip address 10\.1\.2\.1\/24/);
  const uci = uciCommands(model, opts).join("\n");
  assert.match(uci, /add_list network\.\w+\.ipaddr='10\.1\.1\.1\/24'\nadd_list network\.\w+\.ipaddr='10\.1\.2\.1\/24'/);
});

test("adding the interface's own address as a further one says it is already there", () => {
  const b = engineBackend(lab()), s = config(b);
  apply(s, "interface eth0");
  assert.equal(say(s, "ip address 10.1.1.1 255.255.255.0 secondary"), "% 10.1.1.1/24 is already this interface's address");
});
