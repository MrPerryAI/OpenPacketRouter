// service ntp: the command, the spec key, running-config, and show ntp.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {ROOT} from "./helpers.js";

const lab = () => JSON.parse(fs.readFileSync(path.join(ROOT, "validate/services/syslog-lan.json"), "utf8"));

test("service ntp STRATUM turns the server on and off; show ntp says what it has", () => {
  const b = engineBackend(lab()), s = createSession(b, "S", {mode: "config"});
  assert.match(createSession(b, "S", {mode: "priv"}).exec("show ntp").output, /not running/);
  s.exec("service ntp 3"); assert.equal(b.spec().nodes.find(n => n.name === "S").services.ntp, 3);
  assert.match(createSession(b, "S", {mode: "priv"}).exec("show running-config").output, /\nservice ntp 3\n/);
  assert.match(createSession(b, "S", {mode: "priv"}).exec("show ntp").output, /stratum 3; 0 client queries/);
  assert.notEqual(s.exec("service ntp 16").ok, true);
  s.exec("no service ntp"); assert.equal(b.spec().nodes.find(n => n.name === "S").services, undefined);
  assert.match(s.exec("no service ntp").output, /not running/);
});

test("ntp query: a console asks an NTP server for the time and the server counts it", async () => {
  const {createSession} = await import("../src/index.js");
  const {engineBackend} = await import("../src/backends/engine.js");
  const b = engineBackend({version: 1, nodes: [{name: "C", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}, {name: "S", kind: "server", ifaces: {eth0: "10.0.0.1/24"}, services: {ntp: 3}}], links: [["C:eth0", "S:eth0"]]});
  const c = createSession(b, "C"), s = createSession(b, "S"); s.exec("enable");
  assert.equal(c.exec("ntp query 10.0.0.1").output, "NTP server 10.0.0.1 answered: stratum 3, version 4");
  assert.match(s.exec("show ntp").output, /1 client quer/);
  assert.match(c.exec("ntp query 10.0.0.9").output, /^No NTP answer from 10\.0\.0\.9/);
});
