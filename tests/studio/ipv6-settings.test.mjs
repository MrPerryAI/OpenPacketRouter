// The IPv6 part of a PC's IP Configuration: what it reads from the device, the commands it runs, and that they survive save and reload.
import test from "node:test";
import assert from "node:assert/strict";
import {configureDevice, fileToProject, getState, load, projectToFile, setMode, specJson} from "../../studio/src/store.js";
import {ipv6Commands, ipv6Problem, ipv6Settings} from "../../studio/src/ipv6-settings.js";

setMode("sim");
const spec = {version: 1, nodes: [
  {name: "PC", kind: "host", ifaces: {eth0: "10.0.0.10/24"}},
  {name: "S", kind: "server", ifaces: {eth0: "10.0.0.20/24"}},
], links: [["PC:eth0", "S:eth0"]]};
const pc = () => getState().spec.nodes.find(n => n.name === "PC");
const apply = settings => assert.equal(configureDevice("PC", ipv6Commands(pc(), "eth0", settings)).error, "", JSON.stringify(settings));
const reload = () => {
  const file = projectToFile({spec: JSON.parse(specJson()), actions: [], layout: getState().pos});
  assert.equal(load(fileToProject(file).spec, [], "", {keepHash: true}), true);
};

test("static, automatic and off are applied, read back, and kept by the project file", () => {
  assert.equal(load(spec, [], "", {keepHash: true}), true);
  assert.deepEqual(ipv6Settings(pc(), "eth0"), {mode: "off", address: "", gateway: ""});
  for (const settings of [
    {mode: "static", address: "2001:db8::10/64", gateway: "2001:db8::1"},
    {mode: "static", address: "2001:db8::11/64", gateway: "fe80::1"},
    {mode: "static", address: "2001:db8::12/64", gateway: ""},
    {mode: "auto", address: "", gateway: ""},
    {mode: "static", address: "2001:db8::13/64", gateway: "2001:db8::1"},
    {mode: "off", address: "", gateway: ""},
  ]) {
    apply(settings);
    assert.deepEqual(ipv6Settings(pc(), "eth0"), settings);
    reload();
    assert.deepEqual(ipv6Settings(pc(), "eth0"), settings, "after save and reload");
  }
});

test("a bad address changes nothing", () => {
  assert.equal(load(spec, [], "", {keepHash: true}), true);
  const before = specJson();
  assert.notEqual(configureDevice("PC", ipv6Commands(pc(), "eth0", {mode: "static", address: "hello", gateway: ""})).error, "");
  assert.equal(specJson(), before);
});

// The lab shape: a computer with IPv6 only, cabled.
const only6 = {version: 1, nodes: [
  {name: "PC", kind: "host", ifaces6: {eth0: "2001:db8:1::a/64"}, gw6: "2001:db8:1::1"},
  {name: "S", kind: "server", ifaces6: {eth0: "2001:db8:1::1/64"}},
], links: [["PC:eth0", "S:eth0"]]};

test("an IPv6-only computer takes Automatic, Off and a new static address, in any order", () => {
  const states = [
    {mode: "auto", address: "", gateway: ""},
    {mode: "off", address: "", gateway: ""},
    {mode: "static", address: "2001:db8:5::a/64", gateway: "2001:db8:5::1"},
    {mode: "off", address: "", gateway: ""},
    {mode: "auto", address: "", gateway: ""},
    {mode: "static", address: "2001:db8:1::b/64", gateway: "fe80::1"},
  ];
  assert.equal(load(only6, [], "", {keepHash: true}), true);
  for (const settings of states) {
    apply(settings);
    assert.deepEqual(ipv6Settings(pc(), "eth0"), settings);
    reload();
  }
});

test("routes that only work with the old address go with it", () => {
  assert.equal(load({version: 1, nodes: [
    {name: "PC", kind: "host", ifaces6: {eth0: "2001:db8:2::c/64"}, routes6: [["2001:db8:1::/64", "2001:db8:2::1"]]},
    {name: "S", kind: "server", ifaces6: {eth0: "2001:db8:2::1/64"}},
  ], links: [["PC:eth0", "S:eth0"]]}, [], "", {keepHash: true}), true);
  apply({mode: "auto", address: "", gateway: ""});
  assert.equal(pc().routes6, undefined);
});

test("each port shows and removes only its own gateway", () => {
  assert.equal(load({version: 1, nodes: [
    {name: "PC", kind: "host", ifaces6: {eth0: "2001:db8:1::10/64", eth1: "2001:db8:2::10/64"}, gw6: "2001:db8:1::1"},
    {name: "B", kind: "host", ifaces6: {eth0: "2001:db8:1::1/64"}}, {name: "C", kind: "host", ifaces6: {eth0: "2001:db8:2::1/64"}},
  ], links: [["PC:eth0", "B:eth0"], ["PC:eth1", "C:eth0"]]}, [], "", {keepHash: true}), true);
  assert.equal(ipv6Settings(pc(), "eth1").gateway, "");
  assert.equal(ipv6Settings(pc(), "eth0").gateway, "2001:db8:1::1");
  assert.equal(configureDevice("PC", ipv6Commands(pc(), "eth1", {mode: "off", address: "", gateway: ""})).error, "");
  assert.equal(pc().gw6, "2001:db8:1::1");
});

test("a refused setting is explained in plain words, never with command line text", () => {
  assert.equal(load(only6, [], "", {keepHash: true}), true);
  const say = s => ipv6Problem(pc(), "eth0", s);
  assert.match(say({mode: "static", address: "hello", gateway: ""}), /address.*2001:db8/i);
  assert.match(say({mode: "static", address: "2001:db8:1::a/64", gateway: "nope"}), /gateway/i);
  assert.match(say({mode: "static", address: "2001:db8:1::a", gateway: "2001:db8:1::1"}), /prefix length/);
  assert.match(say({mode: "static", address: "2001:db8:1::a/64", gateway: "2001:db8:9::1"}), /gateway.*same network/i);
  assert.equal(say({mode: "static", address: "2001:db8:1::a/64", gateway: "fe80::1"}), "");
  assert.equal(say({mode: "off", address: "", gateway: ""}), "");
});
