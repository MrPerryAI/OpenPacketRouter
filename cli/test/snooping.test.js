import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {ROOT} from "./helpers.js";

const spec = () => JSON.parse(fs.readFileSync(`${ROOT}/validate/dhcp-snooping/snoop.json`, "utf8"));

test("show ip dhcp snooping: trusted ports and drops, with a JSON form; round-trips through the running config", () => {
  const s = createSession(engineBackend(spec()), "SW");
  s.exec("enable");
  assert.match(s.exec("show ip dhcp snooping").output, /Trusted ports: p1/);
  const j = JSON.parse(s.exec("show ip dhcp snooping | json").output);
  assert.deepEqual({enabled: j.enabled, trusted: j.trusted, dropped: j.dropped}, {enabled: true, trusted: ["p1"], dropped: {p3: 5}});   // the clients start by themselves: the rogue server's answers (5 messages) are dropped on its untrusted port
  // the facts real gear shows: the snooped VLANs, trusted or not and the rate limit of every interface, option 82, the binding count
  assert.equal(j.vlans, null); assert.deepEqual(j.option82, {insertion: false, modelled: false}); assert.equal(typeof j.bindings, "number");
  assert.deepEqual(j.interfaces.find(i => i.port === "p1"), {port: "p1", trusted: true, rateLimit: null, dropped: 0});
  assert.equal(j.interfaces.find(i => i.port === "p3").trusted, false); assert.equal(j.interfaces.find(i => i.port === "p3").dropped, 5);
  const text = s.exec("show ip dhcp snooping").output;
  assert.match(text, /Snooped VLANs: all/); assert.match(text, /option 82 is disabled/); assert.match(text, /Number of bindings: \d+/);
  assert.match(text, /p1\s+yes\s+unlimited/); assert.match(text, /Server messages dropped on untrusted ports: p3 5/);
  const cfg = s.exec("show running-config").output;
  assert.match(cfg, /^ip dhcp snooping$/m); assert.match(cfg, /interface p1\n ip dhcp snooping trust/);
});

test("configure: snooping and trust change the spec; trust needs snooping on", () => {
  const b = engineBackend({...spec(), nodes: spec().nodes.map(n => { if (n.name === "SW") { const {dhcpSnooping, ...r} = n; return r; } return n; })});
  const s = createSession(b, "SW");
  for (const c of ["enable", "configure terminal", "interface p1"]) s.exec(c);
  assert.match(s.exec("ip dhcp snooping trust").output, /Turn DHCP snooping on first/);
  s.exec("exit"); s.exec("ip dhcp snooping"); s.exec("interface p1"); s.exec("ip dhcp snooping trust");
  assert.deepEqual(b.spec().nodes.find(n => n.name === "SW").dhcpSnooping, {trusted: ["p1"]});
  s.exec("no ip dhcp snooping trust");
  assert.deepEqual(b.spec().nodes.find(n => n.name === "SW").dhcpSnooping, {trusted: []});
});
