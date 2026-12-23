import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {ROOT} from "./helpers.js";
import {Network} from "../../engine/src/network.js";

const spec = () => JSON.parse(fs.readFileSync(`${ROOT}/validate/dhcp-snooping/snoop.json`, "utf8"));

test("show ip dhcp snooping: trusted ports and drops, with a JSON form; round-trips through the running config", () => {
  const s = createSession(engineBackend(spec()), "SW");
  s.exec("enable");
  assert.match(s.exec("show ip dhcp snooping").output, /Trusted ports: p1/);
  const j = JSON.parse(s.exec("show ip dhcp snooping | json").output);
  assert.deepEqual({enabled: j.enabled, trusted: j.trusted, dropped: j.dropped}, {enabled: true, trusted: ["p1"], dropped: {p3: 5}});   // the clients start by themselves: the rogue server's answers (5 messages) are dropped on its untrusted port
  // the facts real gear shows: the snooped VLANs, trusted or not and the rate limit of every interface, option 82, the binding count
  assert.equal(j.vlans, null); assert.deepEqual(j.option82, {insertion: false, allowUntrusted: true, inserted: 0, dropped: 0, removed: 0, modelled: true}); assert.equal(typeof j.bindings, "number");
  assert.deepEqual(j.interfaces.find(i => i.port === "p1"), {port: "p1", trusted: true, rateLimit: null, dropped: 0});
  assert.equal(j.interfaces.find(i => i.port === "p3").trusted, false); assert.equal(j.interfaces.find(i => i.port === "p3").dropped, 5);
  const text = s.exec("show ip dhcp snooping").output;
  assert.match(text, /Snooped VLANs: all/); assert.match(text, /Insertion of option 82 is disabled/); assert.match(text, /Option 82 on untrusted port is allowed/);   // an older spec never touches option 82
   assert.match(text, /Number of bindings: \d+/);
  assert.match(text, /p1\s+yes\s+unlimited/); assert.match(text, /Server messages dropped on untrusted ports: p3 5/);
  const cfg = s.exec("show running-config").output;
  assert.match(cfg, /^ip dhcp snooping$/m); assert.match(cfg, /interface p1\n ip dhcp snooping trust/);
});

test("configure: snooping and trust change the spec; trust needs snooping on", () => {
  const b = engineBackend({...spec(), nodes: spec().nodes.map(n => { if (n.name === "SW") { const {dhcpSnooping, ...r} = n; return r; } return n; })});
  const s = createSession(b, "SW");
  for (const c of ["enable", "configure terminal", "interface p1"]) s.exec(c);
  assert.equal(s.exec("ip dhcp snooping trust").output, "");   // kept until snooping is on
  assert.deepEqual(b.spec().nodes.find(n => n.name === "SW").dhcpSnooping, {off: true, trusted: ["p1"], option82: true});
  s.exec("no ip dhcp snooping trust");
  s.exec("exit"); s.exec("ip dhcp snooping"); s.exec("interface p1"); s.exec("ip dhcp snooping trust");
  assert.deepEqual(b.spec().nodes.find(n => n.name === "SW").dhcpSnooping, {trusted: ["p1"], option82: true});   // turned on from the CLI: option 82 insertion is on by default, as on real gear
  s.exec("no ip dhcp snooping trust");
  assert.deepEqual(b.spec().nodes.find(n => n.name === "SW").dhcpSnooping, {trusted: [], option82: true});
});

test("DHCP option 82 commands: two independent settings, on by default with snooping, each printed on its own, shown in show ip dhcp snooping", () => {
  const b = engineBackend({...spec(), nodes: spec().nodes.map(n => { if (n.name === "SW") { const {dhcpSnooping, ...r} = n; return r; } return n; })});
  const s = createSession(b, "SW", {mode: "config"}), node = () => b.spec().nodes.find(n => n.name === "SW").dhcpSnooping;
  const priv = c => createSession(b, "SW", {mode: "priv"}).exec(c).output;
  s.exec("ip dhcp snooping"); assert.equal(node().option82, true); assert.equal(node().option82AllowUntrusted, undefined);
  assert.doesNotMatch(priv("show running-config"), /information option/, "the defaults are not printed");
  assert.match(priv("show ip dhcp snooping"), /option 82 is enabled[\s\S]*Option 82 on untrusted port is not allowed/);
  assert.equal(s.exec("ip dhcp snooping information option allow-untrusted").output.startsWith("%"), false);
  assert.equal(node().option82AllowUntrusted, true); assert.equal(node().option82, true);
  assert.match(priv("show running-config"), /^ip dhcp snooping information option allow-untrusted$/m);
  assert.match(priv("show ip dhcp snooping"), /option 82 is enabled[\s\S]*Option 82 on untrusted port is allowed/);
  // insertion off does not clear allow-untrusted, and both lines print
  s.exec("no ip dhcp snooping information option");
  assert.equal(node().option82AllowUntrusted, undefined, "off plus allow is the same as no option 82 handling at all: no keys");
  const cfg = priv("show running-config"); assert.match(cfg, /^no ip dhcp snooping information option$/m); assert.match(cfg, /^ip dhcp snooping information option allow-untrusted$/m);
  // allow-untrusted off again: insertion stays off, and the drop rule is back on its own
  s.exec("no ip dhcp snooping information option allow-untrusted");
  assert.deepEqual(node(), {trusted: [], option82: false});
  assert.match(priv("show ip dhcp snooping"), /option 82 is disabled[\s\S]*Option 82 on untrusted port is not allowed/);
  assert.equal(JSON.parse(priv("show ip dhcp snooping | json")).option82.insertion, false);
  s.exec("ip dhcp snooping information option allow-untrusted"); assert.match(priv("show ip dhcp snooping"), /disabled[\s\S]*is allowed/);   // allowed with insertion off
  s.exec("ip dhcp snooping information option"); assert.equal(node().option82, true); assert.equal(node().option82AllowUntrusted, true);
});

test("ip dhcp relay information trusted on a router interface: the spec key, running-config, show interfaces, leases behind a snooping switch", () => {
  const sp = {version: 1, nodes: [{name: "SW", kind: "switch", dhcpSnooping: {trusted: ["p1"], option82: true}},
    {name: "R", kind: "router", ifaces: {eth0: "10.0.0.1/24", eth1: "10.9.9.1/24"}, services: {dhcp: {range: ["10.0.0.100", "10.0.0.110"], lease: 3600, router: "10.0.0.1"}}},
    {name: "PC1", kind: "host", ifaces: {eth0: "dhcp"}}], links: [["R:eth0", "SW:p1"], ["PC1:eth0", "SW:p2"]]};
  const leased = spec => { const net = Network.fromSpec(spec); net.run(4); return net.node("SW").l2guardState().bindings.length; };
  const b = engineBackend(sp), r = createSession(b, "R", {mode: "config"});
  const rSpec = () => b.spec().nodes.find(n => n.name === "R").services;
  r.exec("interface eth1"); assert.ok(!r.exec("ip dhcp relay information trusted").output.startsWith("%"));
  assert.equal(leased(b.spec()), 0, "trusting another interface does not help eth0");
  r.exec("exit"); r.exec("interface eth0");
  assert.ok(!r.exec("ip dhcp relay information trusted").output.startsWith("%"));
  assert.deepEqual(rSpec().dhcpRelayTrusted, ["eth0", "eth1"]);
  assert.match(createSession(b, "R", {mode: "priv"}).exec("show running-config").output, /interface eth0\n[^!]*ip dhcp relay information trusted/);
  assert.match(createSession(b, "R", {mode: "priv"}).exec("show interfaces eth0").output, /DHCP relay information: trusted/);
  assert.equal(leased(b.spec()), 1, "trusted on the receiving interface: the client gets its lease");
  r.exec("no ip dhcp relay information trusted"); assert.deepEqual(rSpec().dhcpRelayTrusted, ["eth1"]);
  assert.equal(leased(b.spec()), 0);
  const sw = createSession(b, "SW", {mode: "config"}); sw.exec("interface p1"); assert.match(sw.exec("ip dhcp relay information trusted").output, /% Invalid input/, "a switch has no such command");
});

test("ip dhcp relay information trust-all on a router: the spec key, the running-config line, and leases with and without it behind a snooping switch", () => {
  const sp = {version: 1, nodes: [{name: "SW", kind: "switch", dhcpSnooping: {trusted: ["p1"], option82: true}},
    {name: "R", kind: "router", ifaces: {eth0: "10.0.0.1/24"}, services: {dhcp: {range: ["10.0.0.100", "10.0.0.110"], lease: 3600, router: "10.0.0.1"}}},
    {name: "PC1", kind: "host", ifaces: {eth0: "dhcp"}}], links: [["R:eth0", "SW:p1"], ["PC1:eth0", "SW:p2"]]};
  const leased = spec => { const net = Network.fromSpec(spec); net.run(4); return net.node("SW").l2guardState().bindings.length; };
  assert.equal(leased(sp), 0, "a router DHCP server drops option 82 with giaddr 0.0.0.0 by default");
  const b = engineBackend(sp), r = createSession(b, "R", {mode: "config"});
  assert.ok(!r.exec("ip dhcp relay information trust-all").output.startsWith("%"));
  assert.equal(b.spec().nodes.find(n => n.name === "R").services.dhcpRelayTrustAll, true);
  assert.match(createSession(b, "R", {mode: "priv"}).exec("show running-config").output, /^ip dhcp relay information trust-all$/m);
  assert.equal(leased(b.spec()), 1, "with trust-all the client gets its lease");
  r.exec("no ip dhcp relay information trust-all"); assert.equal(b.spec().nodes.find(n => n.name === "R").services.dhcpRelayTrustAll, undefined);
});
