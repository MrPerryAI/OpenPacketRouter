// Quality of service typed at the console: class-map, policy-map, service-policy, the show commands, the printed configuration.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {blankDevice} from "./helpers.js";

const spec = () => ({nodes: [
  {name: "A", kind: "host", ifaces: {eth0: "10.0.1.2/24"}, gw: "10.0.1.1"},
  {name: "R1", kind: "router", ifaces: {eth0: "10.0.1.1/24", Serial0: "10.0.0.1/30"}, media: {Serial0: "serial"}, clockRate: {Serial0: 128000}, routes: [["10.0.2.0/24", "10.0.0.2"]]},
  {name: "R2", kind: "router", ifaces: {eth0: "10.0.2.1/24", Serial0: "10.0.0.2/30"}, media: {Serial0: "serial"}, routes: [["10.0.1.0/24", "10.0.0.1"]]},
  {name: "B", kind: "host", ifaces: {eth0: "10.0.2.2/24"}, gw: "10.0.2.1"},
  {name: "SW", kind: "switch"}],
  links: [["A:eth0", "R1:eth0", 1], ["R1:Serial0", "R2:Serial0", 1, {dce: "R1:Serial0"}], ["R2:eth0", "B:eth0", 1]]});

function console_(device = "R1", backend = engineBackend(spec())) {
  const s = createSession(backend, device, {mode: "priv"});
  const run = line => s.exec(line).output;
  const ok = (...lines) => { for (const line of lines) { const out = run(line); assert.ok(!out.startsWith("%") && !out.includes("\n%"), `${line} -> ${out}`); } };
  return {s, run, ok, backend};
}
const POLICY = ["configure terminal",
  "access-list 101 permit udp any any",
  "class-map match-any VOICE", "match ip dscp ef cs3", "match protocol icmp", "exit",
  "class-map BULK", "match access-group 101", "exit",
  "policy-map WAN", "class VOICE", "priority 64", "class BULK", "bandwidth 32", "police 32000 4000", "set ip dscp af11", "class class-default", "bandwidth 16", "exit", "exit",
  "interface Serial0", "service-policy output WAN", "end"];
const node = backend => backend.spec().nodes.find(n => n.name === "R1");

test("the commands build the spec's qos key, and the prompts name the mode", () => {
  const {s, ok, backend} = console_();
  ok("configure terminal", "class-map match-any VOICE");
  assert.match(s.prompt(), /\(config-cmap\)#/);
  ok("exit", "policy-map P");
  assert.match(s.prompt(), /\(config-pmap\)#/);
  ok("class VOICE");
  assert.match(s.prompt(), /\(config-pmap-c\)#/);
  ok("exit");
  assert.match(s.prompt(), /\(config-pmap\)#/);
  ok("exit", "no policy-map P", "no class-map VOICE", "end");
  assert.equal(node(backend).qos, undefined);
  for (const line of POLICY) ok(line);
  assert.deepEqual(node(backend).qos, {
    classMaps: {VOICE: {match: "any", rules: [{dscp: [46, 24]}, {protocol: "icmp"}]}, BULK: {match: "all", rules: [{acl: "101"}]}},
    policyMaps: {WAN: {classes: [{name: "VOICE", priority: 64}, {name: "BULK", bandwidth: 32, police: {rate: 32000, burst: 4000}, setDscp: 10}, {name: "class-default", bandwidth: 16}]}},
    bind: {Serial0: {out: "WAN"}}});
});

test("the printed configuration pastes back to the same node", () => {
  const {ok, run, backend} = console_();
  for (const line of POLICY) ok(line);
  const text = run("show running-config");
  assert.match(text, /class-map match-any VOICE\n match ip dscp ef cs3\n match protocol icmp\n!/);
  assert.match(text, /policy-map WAN\n class VOICE\n  priority 64\n class BULK\n  bandwidth 32\n  police 32000 4000\n  set ip dscp af11\n class class-default\n  bandwidth 16\n!/);
  assert.match(text, /interface Serial0[^!]* service-policy output WAN/);
  const blank = engineBackend(blankDevice(backend.spec(), "R1")), s = createSession(blank, "R1", {mode: "config"});
  for (const line of text.split("\n")) if (!/^\s*(!|end$)/.test(line)) { const out = s.exec(line.trim()).output; assert.ok(!out.includes("%"), `${line} -> ${out}`); }
  assert.deepEqual(node(blank), node(backend));
  const again = console_("R1", engineBackend(backend.spec()));
  assert.equal(again.run("show running-config"), text);
});

test("show class-map and show policy-map print what was typed, show policy-map interface the counters", () => {
  const {ok, run} = console_();
  assert.equal(run("show class-map"), "No class maps are configured.");
  assert.equal(run("show policy-map interface"), "No interface has a service policy.");
  for (const line of POLICY) ok(line);
  assert.match(run("show class-map"), /Class map VOICE \(match-any\)\n  match ip dscp ef cs3\n  match protocol icmp/);
  assert.match(run("show class-map BULK"), /^Class map BULK \(match-all\)\n  match access-group 101$/);
  assert.match(run("show policy-map WAN"), /Policy map WAN\n  class VOICE\n    priority 64/);
  assert.match(run("show class-map NOPE"), /^There is no class map NOPE\.$/);
  run("ping 10.0.2.2");
  const out = run("show policy-map interface Serial0");
  assert.match(out, /Serial0: policy map WAN, output, line 128 kbit\/s/);
  assert.match(out, /VOICE\s+priority 64\s+[1-9]\d*/);
  assert.equal(run("show policy-map interface eth0"), "eth0 has no service policy.");
});

test("a port without a line rate says that nothing waits", () => {
  const {ok, run} = console_();
  for (const line of POLICY.slice(0, -3)) ok(line);
  ok("interface eth0", "service-policy output WAN", "end");
  assert.match(run("show policy-map interface eth0"), /no line rate, so nothing waits/);
});

test("more priority and bandwidth than the line sends is refused with the numbers", () => {
  const {ok, run} = console_();
  ok("configure terminal", "class-map V", "match ip dscp ef", "exit", "policy-map BIG", "class V", "priority 200", "exit", "exit", "interface Serial0");
  assert.equal(run("service-policy output BIG"), "% Policy map BIG asks for 200 kbit/s of priority and bandwidth, but Serial0 sends 128 kbit/s.");
  ok("exit", "policy-map OK", "class V", "priority 100", "exit", "exit", "interface Serial0", "service-policy output OK", "exit", "policy-map OK", "class class-default");
  assert.equal(run("bandwidth 64"), "% Policy map OK asks for 164 kbit/s of priority and bandwidth, but Serial0 sends 128 kbit/s.");
});

test("what is in use is not removed, and the message says by what", () => {
  const {ok, run} = console_();
  for (const line of POLICY) ok(line);
  ok("configure terminal");
  assert.match(run("no class-map VOICE"), /^% Class map VOICE is used by policy map WAN/);
  assert.match(run("no policy-map WAN"), /^% Policy map WAN is on Serial0/);
  assert.match(run("no access-list 101"), /^% Access list 101 is used by class map BULK \(in policy map WAN\)/);
  ok("interface Serial0", "no service-policy output", "exit", "no policy-map WAN", "no class-map VOICE", "no class-map BULK", "no access-list 101");
});

test("a service policy is refused where it cannot go, in one sentence", () => {
  const {ok, run} = console_();
  ok("configure terminal", "policy-map P", "exit", "interface loopback 0");
  assert.equal(run("service-policy output P"), "% A service policy goes on a router port or serial line, not on Loopback0.");
  ok("exit", "interface eth0.10");
  assert.equal(run("service-policy output P"), "% A service policy goes on a router port or serial line, not on eth0.10.");
  ok("exit", "interface Serial0");
  assert.match(run("service-policy output NOPE"), /^% There is no policy map NOPE yet/);
  ok("service-policy output P", "exit", "policy-map Q", "exit", "interface Serial0");
  assert.match(run("service-policy output Q"), /^% Serial0 already has policy map P output/);
  ok("exit", "class-map V", "exit", "policy-map R", "class V", "priority 8", "exit", "exit", "interface eth0");
  assert.match(run("service-policy input R"), /^% Policy map R has priority or bandwidth, which work only on the way out/);
});

test("what is not built is refused by name", () => {
  const {ok, run} = console_();
  ok("configure terminal", "class-map V");
  assert.equal(run("match protocol skype"), "% match protocol skype is not supported: this simulator tells apart dns, ftp, http, icmp, rtp.");
  assert.equal(run("match precedence 5"), "% match precedence is not supported in this simulator.");
  ok("exit", "policy-map P", "class class-default");
  for (const [line, name] of [["random-detect", "random-detect"], ["fair-queue", "fair-queue"], ["shape average 64000", "shape"], ["service-policy CHILD", "A policy inside a policy"], ["priority percent 10", "priority percent"]])
    assert.equal(run(line), `% ${name} is not supported in this simulator.`, line);
  assert.match(run("police 1000"), /at least 8000/);
  assert.match(run("police 8000 conform-action transmit exceed-action set-dscp-transmit 0"), /^% police here always/);
  ok("police cir 8000 conform-action transmit exceed-action drop", "end");
  assert.match(console_("SW").run("show class-map"), /quality of service works on routers here/);
});

test("default interface takes the policy off, and clear counters starts the counters again", () => {
  const {ok, run, backend} = console_();
  for (const line of POLICY) ok(line);
  run("ping 10.0.2.2");
  run("clear counters");
  assert.match(run("show policy-map interface"), /VOICE\s+priority 64\s+0\s/);
  ok("configure terminal"); run("default interface Serial0"); ok("end");
  assert.equal(node(backend).qos.bind, undefined);
});

test("a slower clock rate takes off a policy the line can no longer carry, and the configuration pastes back", () => {
  const {ok, run, backend} = console_();
  ok("configure terminal", "class-map VOICE", "match ip dscp ef", "exit", "policy-map P", "class VOICE", "priority 100", "exit", "exit", "interface Serial0", "service-policy output P");
  const said = run("clock rate 64000");
  assert.match(said, /Policy map P asks for 100 kbit\/s.*Serial0.*64 kbit\/s.*taken off/);
  assert.ok(!said.startsWith("%"), said);
  run("end");
  const text = run("show running-config");
  assert.doesNotMatch(text, /service-policy/);
  assert.match(text, /policy-map P\n class VOICE\n  priority 100/);
  const blank = engineBackend(blankDevice(backend.spec(), "R1")), s = createSession(blank, "R1", {mode: "config"});
  for (const line of text.split("\n")) if (!/^\s*(!|end$)/.test(line)) { const out = s.exec(line.trim()).output; assert.ok(!out.includes("%"), `${line} -> ${out}`); }
});

test("a configuration file may carry a policy the line cannot: it is taken, with a message", () => {
  const backend = engineBackend(spec()), s = createSession(backend, "R1", {mode: "config", configurationFile: true});
  for (const line of ["class-map VOICE", "match ip dscp ef", "policy-map P", "class VOICE", "priority 500", "interface Serial0"]) assert.ok(!s.exec(line).output.includes("%"), line);
  const out = s.exec("service-policy output P").output;
  assert.ok(!out.includes("%") && /asks for 500 kbit\/s.*128 kbit\/s/.test(out), out);
  assert.equal(backend.spec().nodes.find(n => n.name === "R1").qos.bind.Serial0.out, "P");
});
