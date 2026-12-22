// The IPv6 part of a PC's IP Configuration: what it reads from the device, the commands it runs, and that they survive save and reload.
import test from "node:test";
import assert from "node:assert/strict";
import {configureDevice, fileToProject, getState, load, projectToFile, setMode, specJson} from "../../studio/src/store.js";
import {ipv6Commands, ipv6Settings} from "../../studio/src/ipv6-settings.js";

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
