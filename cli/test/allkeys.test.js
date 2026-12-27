// Every node key of the spec format has a CLI command: the fixture uses each key at least once, and its running-config round-trips.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {blankDevice, allSpecs} from "./helpers.js";
import {nodeKeys} from "../../engine/src/spec.js";
import {Network} from "../../engine/src/network.js";

const spec = JSON.parse(fs.readFileSync(new URL("./fixtures/all-keys.json", import.meta.url), "utf8"));

test("the fixture is a valid spec", () => assert.doesNotThrow(() => Network.fromSpec(spec)));

for (const node of spec.nodes) test(`all keys round trip: ${node.name}`, () => {
  const text = createSession(engineBackend(spec), node.name, {mode: "priv"}).exec("show running-config").output;
  const b = engineBackend(blankDevice(spec, node.name));
  const r = createSession(b, node.name, {mode: "config"});
  for (const line of text.split("\n")) {
    if (/^\s*(!|end$)/.test(line)) continue;
    const out = r.exec(line.trim());
    assert.ok(!out.output.startsWith("%") && !out.output.includes("\n%"), `${node.name}: "${line.trim()}" -> ${out.output}`);
  }
  // startupConfig is the saved copy (write memory), kept in the project beside the running settings; it is not part of the printed configuration
  const {startupConfig, flash, ...expected} = node;
  assert.ok(!/startup-config snapshot/.test(text), "the printed configuration does not carry the saved copy");
  if (node.management?.clock) {
    // The clock is operational state. Set it at the privileged prompt after replay.
    assert.doesNotMatch(text, /clock set/);
    const pc = createSession(b, node.name, {mode: "priv"});
    assert.equal(pc.exec("clock set 12:00:00 1 Dec 2026").output, "");
  }
  if (node.pcFiles) {
    const pc = createSession(b, node.name, {mode: "priv"});
    assert.equal(pc.exec("dir > listing.txt").output, "");
  }
  assert.deepEqual(b.spec().nodes.find(n => n.name === node.name), expected, `${node.name}: node differs\n${text}`);
});

test("the links of the fixture round trip too: delay, loss and shaping", () => {
  const dev = "R", text = createSession(engineBackend(spec), dev, {mode: "priv"}).exec("show running-config").output;
  assert.match(text, /interface e0\n[^!]*\n delay 5\n/);
  assert.match(text, / loss pattern 1 0 1 0/);
  const b = engineBackend(blankDevice(spec, dev)), r = createSession(b, dev, {mode: "config"});
  for (const line of text.split("\n")) if (!/^\s*(!|end$)/.test(line)) assert.ok(!r.exec(line.trim()).output.startsWith("%"), line);
  assert.deepEqual(b.spec().links[0], spec.links[0]);
});

test("show interfaces says the delay and loss pattern, and gives them with | json", () => {
  const s = createSession(engineBackend(spec), "R", {mode: "priv"});
  assert.match(s.exec("show interfaces e0").output, /Cable delay 5 ms/);
  const row = JSON.parse(s.exec("show interfaces e0 | json").output);
  const e0 = Array.isArray(row) ? row[0] : row;
  assert.equal(e0.delay, 5); assert.deepEqual(e0.loss, {toBad: 1, toGood: 0, inBad: 1, inGood: 0});
});

// The guard: a new spec key must come with a CLI command, or this fails. Add the key to test/fixtures/all-keys.json
// (so the round-trip test above has to print it and read it back), or list it here with the reason it has no command.
const NO_COMMAND = {"host.mac": "the address an IP phone is made with (engine/src/macs.js); it is hardware, not a setting",
  ...Object.fromEntries(["switch", "router", "host", "server"].map(kind => [`${kind}.macs`, "the MAC addresses the device's ports were made with (engine/src/macs.js); hardware, not a setting"])),
  "switch.unplugged": "settings Studio keeps for a port that has no cable; on the device that port does not exist",
  // The power switch and the boot monitor are what the device is doing, not settings: `power off` sets them, running-config never prints them.
  ...Object.fromEntries(["switch", "router", "host", "server"].flatMap(kind => ["powerOff", "bootMonitor", "configRegister", "configOld", "vlanDatDeleted"].map(key => [`${kind}.${key}`, "state of the device or a file it keeps, not a line of its configuration"])))};
test("every node key of the spec format is used by the fixture, so it has a CLI command", () => {
  for (const kind of ["switch", "router", "host", "server"]) {
    const used = new Set(spec.nodes.filter(n => n.kind === kind).flatMap(n => Object.keys(n)));
    for (const k of nodeKeys(kind)) assert.ok(used.has(k) || NO_COMMAND[`${kind}.${k}`], `${kind} key "${k}" has no CLI command: add it to the CLI and to cli/test/fixtures/all-keys.json`);
  }
});

test("every key of a stp/vlan/etc. block that the CLI keeps is covered by the other round-trip specs", () => {
  const seen = new Set();
  for (const {spec: s} of allSpecs()) for (const n of s.nodes) for (const k of Object.keys(n)) seen.add(`${n.kind}.${k}`);
  for (const kind of ["switch", "router"]) for (const k of nodeKeys(kind)) assert.ok(seen.has(`${kind}.${k}`) || NO_COMMAND[`${kind}.${k}`] || spec.nodes.some(n => n.kind === kind && k in n), `${kind}.${k} is in no spec`);
});
