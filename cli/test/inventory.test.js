// show version, show flash:/dir, show inventory, show startup-config when nothing is saved, and the running-config address style.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {ROOT, reload} from "./helpers.js";

const load = name => JSON.parse(fs.readFileSync(path.join(ROOT, "examples", name, "spec.json"), "utf8"));

test("show version names the platform, uptime, interfaces and config register", () => {
  let t = 1_000_000;
  const backend = engineBackend(load("switch-hardware"), {now: () => t});
  const s = createSession(backend, "SW1", {mode: "priv"});
  const first = s.exec("show version");
  assert.match(first.output, /Platform: S24 access switch \(model S24/);
  assert.match(first.output, /SW1 uptime is 0 seconds/);
  assert.match(first.output, /24 FastEthernet interfaces\n2 GigabitEthernet interfaces/);
  assert.match(first.output, /Configuration register is 0x2102/);
  t += 3 * 60_000 + 5_000;
  assert.match(s.exec("show version").output, /uptime is 3 minutes, 5 seconds/);
  reload(s);
  assert.match(s.exec("enable").output + s.exec("show version").output, /uptime is 0 seconds/, "reload restarts the uptime");
  assert.equal(s.exec("show version | json").json.configRegister, "0x2102");
});

test("show flash:, dir and show inventory reflect the device", () => {
  const s = createSession(engineBackend(load("switch-hardware")), "SW1", {mode: "priv"});
  assert.match(s.exec("show flash:").output, /c2960-lanbasek9-mz\.150-2\.SE4\.bin/);
  assert.match(s.exec("show flash").output, /bytes free/);
  assert.equal(s.exec("dir").output, s.exec("dir flash:").output);
  assert.match(s.exec("dir nvram:").output, /startup-config/);
  const inv = s.exec("show inventory").output;
  assert.match(inv, /NAME: "Chassis SW1"/);
  assert.match(inv, /24 copper Ethernet ports rated 100 Mb\/s/);
  assert.match(inv, /2 fiber \(SFP\) ports/);
  const r = createSession(engineBackend(load("routed-lan-dns")), "R1", {mode: "priv"});
  assert.match(r.exec("show inventory").output, /Chassis R1/);
});

test("show startup-config says when nothing is saved", () => {
  const s = createSession(engineBackend(load("routed-lan-dns")), "R1", {mode: "priv"});
  s.exec("erase startup-config");
  assert.match(s.exec("show startup-config").output, /^startup-config is not present/);
  assert.match(s.exec("dir nvram:").output, /\(no files\)/);
  s.exec("write");
  assert.match(s.exec("show startup-config").output, /^hostname R1/);
  assert.match(s.exec("dir nvram:").output, /startup-config/);
});

test("running-config writes addresses and static routes as address and mask", () => {
  const s = createSession(engineBackend(load("routed-lan-dns")), "R1", {mode: "priv"});
  s.exec("configure terminal"); s.exec("ip route 9.9.9.0/24 10.1.0.9"); s.exec("end");
  const text = s.exec("show running-config").output;
  assert.match(text, / ip address 10\.0\.0\.1 255\.255\.255\.0/);
  assert.match(text, /^ip route 9\.9\.9\.0 255\.255\.255\.0 10\.1\.0\.9$/m);
});

test("the first version query includes time before the console opened", () => {
  let t = 100000;
  const backend = engineBackend(load("switch-hardware"), {now: () => t});
  t += 21000;
  assert.equal(createSession(backend, "SW1", {mode:"priv"}).exec("show version | json").json.uptimeSeconds, 21);
});

test("hosted uptime uses simulation time and the individual device boot time", async () => {
  const {Network, applySpec} = await import("../../engine/src/index.js");
  const network = Network.fromSpec(load("switch-hardware"));
  network.run(20);
  const spec = structuredClone(network.spec);
  spec.nodes.push({kind:"switch", name:"New"});
  assert.ok(applySpec(network, spec).ok);
  network.run(26);
  const backend = engineBackend({spec: () => network.spec, network: () => network});
  const uptime = name => createSession(backend, name, {mode:"priv"}).exec("show version | json").json.uptimeSeconds;
  assert.equal(uptime("SW1"), 26);
  assert.equal(uptime("New"), 6);
});
