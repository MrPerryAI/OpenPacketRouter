// CLI side of cable types (teaching model): media, clock rate, encapsulation, mdix; show output; renderers say what they skip.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {spawnSync} from "node:child_process";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {ROOT} from "./helpers.js";

const load = lab => JSON.parse(fs.readFileSync(`${ROOT}/examples/${lab}/spec.json`, "utf8"));
const sess = (lab, dev, mode = "priv") => { const b = engineBackend(load(lab)); return {b, s: createSession(b, dev, {mode})}; };

test("config commands set media, clock rate, encapsulation and mdix in the spec; running-config prints them", () => {
  const {b, s} = sess("serial-wan", "R2", "config");
  for (const c of ["interface s0/0/0", "encapsulation ppp", "no encapsulation", "exit", "mdix auto"]) assert.ok(!s.exec(c).output.startsWith("%"), c);
  const n = b.spec().nodes.find(x => x.name === "R2");
  assert.equal(n.autoMdix, true); assert.equal(n.clockRate, undefined); assert.equal(n.encapsulation, undefined);
  s.exec("interface s0/0/0"); s.exec("encapsulation ppp"); s.exec("end");
  const text = createSession(b, "R2", {mode: "priv"}).exec("show running-config").output;
  assert.match(text, /^mdix auto$/m); assert.match(text, / media serial\n encapsulation ppp/);
  const dce = sess("serial-wan", "R1", "config");
  for (const c of ["interface s0/0/0", "clock rate 128000"]) assert.ok(!dce.s.exec(c).output.startsWith("%"), c);
  assert.match(createSession(dce.b, "R1", {mode: "priv"}).exec("show running-config").output, / media serial\n clock rate 128000\n/);
  assert.match(createSession(b, "R2", {mode: "config"}).exec("no mdix auto").output, /^$/);
});

test("clock rate and encapsulation need a serial port; serial is for routers", () => {
  const {s} = sess("serial-wan", "R1", "config");
  s.exec("interface eth0");
  assert.match(s.exec("clock rate 64000").output, /not a serial port/);
  assert.match(s.exec("encapsulation ppp").output, /not a serial port/);
  const h = sess("serial-wan", "PC1", "config").s; h.exec("interface eth0");
  assert.match(h.exec("media serial").output, /%/);
  assert.match(sess("serial-wan", "R1", "config").s.exec("interface s0/0/0").output + sess("serial-wan", "R1", "config").s.exec("encapsulation ppp").output, /%/);
});

test("show interfaces and show ip interface brief give the serial line protocol, encapsulation, clock rate and the reason", () => {
  let {s} = sess("serial-wan", "R1");
  let out = s.exec("show interfaces s0/0/0").output;
  assert.match(out, /s0\/0\/0 is up, line protocol is up/); assert.match(out, /Encapsulation HDLC, clock rate 64000 bit\/s \(this end is the DCE/);
  assert.doesNotMatch(out, /MAC address [0-9a-f]/);
  assert.deepEqual(JSON.parse(s.exec("show interfaces s0/0/0 | json").output).serial, {line: "up", protocol: "up", encapsulation: "hdlc", clockRate: 64000, dce: true});
  assert.match(s.exec("show ip interface brief").output, /Protocol/);
  const spec = load("serial-wan"); spec.nodes[2].encapsulation = {"s0/0/0": "ppp"};
  s = createSession(engineBackend(spec), "R1", {mode: "priv"});
  out = s.exec("show interfaces s0/0/0").output;
  assert.match(out, /line protocol is down/); assert.match(out, /Down because: line protocol down: encapsulation mismatch/);
  assert.match(s.exec("show ip interface brief").output, /s0\/0\/0 +10\.0\.0\.1\/30 +manual +up +up +down/);
  const j = JSON.parse(s.exec("show ip interface brief | json").output).find(r => r.name === "s0/0/0");
  assert.equal(j.protocol, "down"); assert.match(j.reason, /encapsulation mismatch/);
});

test("a wrong copper cable shows as down with its reason; devices without cables print as before", () => {
  const {s} = sess("cables-lab", "SW1");
  assert.match(s.exec("show interfaces p2").output, /p2 is down\n[^]*Down because: wrong cable: PC2:eth0–SW1:p2 needs straight-through/);
  assert.match(s.exec("show ip interface brief").output, /p2 is down: wrong cable/);
  assert.match(s.exec("show interfaces p9").output, /Port media: fiber/);
  const plain = sess("rip-chain", "R1").s.exec("show ip interface brief").output;
  assert.doesNotMatch(plain, /Protocol|Down because/);
});

test("renderers say they cannot render the cable settings", () => {
  for (const r of ["linux", "frr", "openwrt"]) {
    const out = spawnSync("node", [`${ROOT}/cli/bin/opr-cli.mjs`, `${ROOT}/examples/serial-wan/spec.json`, "R1", "--render", r], {encoding: "utf8"});
    assert.match(out.stderr, /not rendered: port media/); assert.match(out.stderr, /not rendered: serial line settings/);
    assert.doesNotMatch(out.stdout, /opr-cli|clock/);
  }
});

test("the DTE explains which end supplies the clock", () => {
  const {s} = sess("serial-wan", "R2", "config");
  s.exec("interface s0/0/0");
  assert.match(s.exec("clock rate 128000").output, /^% .*DTE.*DCE/);
});
