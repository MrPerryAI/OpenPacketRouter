// Port security: the commands, show port-security (text and | json), running-config, and the spec they build.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {ROOT} from "./helpers.js";

const spec = () => JSON.parse(fs.readFileSync(path.join(ROOT, "examples/port-security/spec.json"), "utf8"));

test("port security commands build the spec and print in running-config", () => {
  const b = engineBackend(spec()), s = createSession(b, "SW1", {mode: "config"});
  const portSec = () => b.spec().nodes.find(n => n.name === "SW1").portSecurity;
  s.exec("interface p2");
  assert.equal(s.exec("switchport port-security maximum 3").output, "");
  assert.equal(s.exec("switchport port-security violation shutdown").output, "");
  // typed before the feature is on: kept, but switched off (real gear: nothing is limited until `switchport port-security`)
  assert.deepEqual(portSec(), {p1: {max: 1, violation: "restrict"}, p2: {max: 3, violation: "shutdown", enabled: false}});
  assert.equal(s.exec("switchport port-security").output, "");
  assert.deepEqual(portSec().p2, {max: 3, violation: "shutdown"});
  const text = createSession(b, "SW1", {mode: "priv"}).exec("show running-config").output;
  assert.match(text, /^ switchport port-security$/m);
  assert.match(text, /^ switchport port-security maximum 3$/m);
  assert.doesNotMatch(text.split("interface p2")[1].split("!")[0], /violation/, "shutdown is the default and is not printed");
  s.exec("no switchport port-security");
  assert.equal(portSec().p2, undefined);
  assert.equal(s.exec("switchport port-security violation protect").output, "", "settings can come before the feature");
  assert.equal(portSec().p2.enabled, false);
});

test("show port-security: a table, and data with | json", () => {
  const b = engineBackend(spec()), sw = createSession(b, "SW1", {mode: "priv"});
  createSession(b, "A", {mode: "priv"}).exec("ping 10.0.0.3");
  assert.match(sw.exec("show port-security").output, /restrict/);
  const rows = JSON.parse(sw.exec("show port-security | json").output);
  assert.equal(rows.length, 1); assert.equal(rows[0].secured.length, 1); assert.equal(rows[0].violations, 0); assert.equal(rows[0].max, 1);
  assert.match(createSession(b, "A", {mode: "priv"}).exec("show port-security").output, /%/);
});
