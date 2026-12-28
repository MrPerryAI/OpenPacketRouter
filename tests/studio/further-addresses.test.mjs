// Further IPv4 addresses on an interface in the Studio: what the device window sends, and that the addresses stay readable.
import test from "node:test";
import assert from "node:assert/strict";
import {addHomeRouter, addressesOf, configureDevice, edit, getState, load, setHomeRouterSetup, setMode} from "../../studio/src/store.js";
import {readSetup} from "../../studio/src/homeRouter.js";
import {addressText, furtherCommand, furtherOf, takesFurther, withoutAddress} from "../../studio/src/further-address.js";
import {setAddress} from "../../studio/src/editor.js";

setMode("sim");
const spec = () => ({version: 1, nodes: [
  {name: "R", kind: "router", ifaces: {eth0: "10.1.1.1/24", eth1: "10.9.0.1/24"}},
  {name: "A", kind: "host", ifaces: {eth0: "10.1.1.10/24"}, gw: "10.1.1.1"},
], links: [["R:eth0", "A:eth0"]]});
const router = () => getState().spec.nodes.find(n => n.name === "R");
const send = (text, remove) => configureDevice("R", ["interface eth0", furtherCommand(text, remove).command]).error;

test("add and remove from the form, and the addresses are listed wherever the interface's address is", () => {
  assert.equal(load(spec(), [], "", {keepHash: true}), true);
  assert.equal(send("10.1.2.1/24"), "");
  assert.deepEqual(furtherOf(router(), "eth0"), ["10.1.2.1/24"]);
  assert.equal(addressText(router(), "eth0"), "10.1.1.1/24, 10.1.2.1/24");
  assert.equal(addressText(router(), "eth1"), "10.9.0.1/24");
  assert.ok(addressesOf("R").some(a => a.iface === "eth0" && a.ip === "10.1.2.1"));
  assert.ok(getState().sim.routes.R.some(r => r.dst === "10.1.2.0/24" && r.via === "connected" && r.iface === "eth0"));
  assert.equal(send("10.1.2.1/24", true), "");
  assert.deepEqual(furtherOf(router(), "eth0"), []);
  assert.equal(getState().sim.routes.R.some(r => r.dst === "10.1.2.0/24"), false);
});

test("what is typed is checked, and only routers and switches offer it", () => {
  assert.equal(furtherCommand("10.1.2.1/24").command, "ip address 10.1.2.1 255.255.255.0 secondary");
  assert.equal(furtherCommand("10.1.2.1/30", true).command, "no ip address 10.1.2.1 255.255.255.252 secondary");
  for (const bad of ["", "10.1.2.1", "10.1.2.300/24", "10.1.2.1/33", "dhcp"]) assert.match(furtherCommand(bad).problem, /prefix/, bad);
  assert.equal(takesFurther({kind: "router"}, "eth0"), true);
  assert.equal(takesFurther({kind: "switch"}, "vlan10"), true);
  assert.equal(takesFurther({kind: "host"}, "eth0"), false);
  assert.equal(takesFurther({kind: "router"}, "Loopback0"), false);
});

test("the first address cannot be cleared while further ones remain", () => {
  const s = spec(); s.nodes[0].secondary = {eth0: ["10.1.2.1/24"]};
  assert.throws(() => setAddress(s, "R", "eth0", ""), /further address/);
  assert.equal(setAddress(s, "R", "eth0", "10.1.1.2/24").nodes[0].ifaces.eth0, "10.1.1.2/24");
});

test("emptying the address field asks the device to remove the first address only", () => {
  const n = {ifaces: {eth0: "10.1.1.1/24", eth1: "dhcp"}, secondary: {eth0: ["10.1.2.1/24"]}};
  assert.equal(withoutAddress(n, "eth0"), "no ip address 10.1.1.1 255.255.255.0");
  assert.equal(withoutAddress(n, "eth1"), "no ip address");
});

test("an address that overlaps a further one is refused in the same words as at the console, with no file path", () => {
  assert.equal(load(spec(), [], "", {keepHash: true}), true);
  assert.equal(send("10.1.2.1/24"), "");
  const s = getState().spec;
  assert.throws(() => setAddress(s, "R", "eth0", "10.1.2.50/24"), {message: "10.1.2.50/24 overlaps the further address 10.1.2.1/24 of this interface"});
  assert.throws(() => setAddress(s, "R", "eth1", "10.1.2.50/24"), {message: "10.1.2.50/24 overlaps the network on eth0"});
});

test("an edit on screen that the network cannot hold names the device, not a place in a file", () => {
  assert.equal(load(spec(), [], "", {keepHash: true}), true);
  const next = structuredClone(getState().spec);
  next.nodes[0].secondary = {eth0: ["10.9.0.2/24"]};
  assert.equal(edit(next), false);
  assert.equal(getState().errors[0], "R: 10.9.0.2/24 on eth0 overlaps 10.9.0.0/24 on eth1");
});

test("adding the interface's own address again says so", () => {
  assert.equal(load(spec(), [], "", {keepHash: true}), true);
  assert.match(send("10.1.1.1/24"), /% 10\.1\.1\.1\/24 is already this interface's address/);
});

test("a warning after a change on screen names the device, not a place in a file", () => {
  const s = spec(); s.nodes[0].nat = {inside: ["eth0"], outside: ["eth1"], overload: {acl: "7", interface: "eth1"}};
  assert.equal(load(s, [], "", {keepHash: true}), true);
  assert.equal(edit(setAddress(getState().spec, "R", "eth1", "10.9.0.2/24")), true);
  const said = getState().errors.join("\n");
  assert.match(said, /^Warning: R: .*ACL/); assert.doesNotMatch(said, /\$\.|network file/);
});

test("a home router's setup page answers a setting it cannot take in plain words", () => {
  assert.equal(load(spec(), [], "", {keepHash: true}), true);
  const name = addHomeRouter(), now = readSetup(getState().spec, name);
  const said = setHomeRouterSetup(name, {...now, lanAddress: "192.168.1.1/33"});
  assert.ok(said.includes("192.168.1.1/33"), said); assert.doesNotMatch(said, /\$\.|network file|node "/);
  assert.equal(setHomeRouterSetup(name, {...now, ssid: "Family"}), "");
});
