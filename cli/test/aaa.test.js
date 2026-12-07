import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

test("aaa authentication login default local makes the vty line ask for a local account", () => {
  const spec = {version: 1, name: "aaa", nodes: [{name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24"}}, {name: "PC", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}], links: [["R1:eth0", "PC:eth0"]]};
  const b = engineBackend(spec);
  const r = createSession(b, "R1", {mode: "priv"});
  for (const l of ["configure terminal", "ip domain-name lab.test", "crypto key generate rsa", "ip ssh version 2", "username admin secret s3cret", "line vty 0 4", "password vtypass", "login", "transport input telnet", "end"]) r.exec(l);
  const pc = createSession(b, "PC");
  pc.exec("telnet 10.0.0.1");
  assert.match(pc.prompt(), /^Password:/);   // a per-line password, until aaa is on
  const r2 = createSession(b, "R1", {mode: "priv"});
  r2.exec("configure terminal");
  assert.match(r2.exec("aaa authentication login default local").output, /aaa new-model/);
  for (const l of ["aaa new-model", "aaa authentication login default local", "end"]) r2.exec(l);
  assert.match(r2.exec("show running-config").output, /aaa authentication login default local/);
  const pc2 = createSession(b, "PC");
  pc2.exec("telnet 10.0.0.1");
  assert.match(pc2.prompt(), /^Username:/);
  r2.exec("configure terminal"); r2.exec("no aaa new-model"); r2.exec("end");
  assert.doesNotMatch(r2.exec("show running-config").output, /aaa/);
});
