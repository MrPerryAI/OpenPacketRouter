// Console logging, `show logging`, `terminal monitor`, `logging synchronous`, and debug output on the live network (engine/src/logbus.js).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const ospf = () => JSON.parse(fs.readFileSync(new URL("../../validate/ospf/ospf-p2p.net", import.meta.url)));
const security = () => JSON.parse(fs.readFileSync(new URL("../../examples/device-security/spec.json", import.meta.url)));
const run = (s, ...lines) => { let r; for (const l of lines) { r = s.exec(l); assert.doesNotMatch(r.output, /^%/m, `${l}\n${r.output}`); } return r; };
const listen = s => { const got = []; s.onMessage(m => got.push(m)); return got; };
// the standalone backend applies a configuration change to the running network when the network is next looked at (a CLI session looks at it with `show`, `wait`, `ping`...)
const look = b => b.network();

test("logging commands set the device's log settings and print back as the same commands", () => {
  const b = engineBackend(ospf()), s = createSession(b, "R1", {mode: "config"});
  run(s, "logging console warnings", "logging buffered 8192 informational", "logging trap errors", "logging host 10.1.0.9", "service timestamps log datetime");
  assert.deepEqual(b.spec().nodes.find(n => n.name === "R1").management.logging, {console: 4, buffered: {size: 8192, level: 6}, trap: 3, hosts: ["10.1.0.9"], timestamps: "datetime"});
  const text = createSession(b, "R1", {mode: "priv"}).exec("show running-config").output;
  for (const line of ["logging console warnings", "logging buffered 8192 informational", "logging trap errors", "logging host 10.1.0.9", "service timestamps log datetime"]) assert.ok(text.includes(line), line);
  run(s, "logging console debugging", "logging buffered", "no logging host 10.1.0.9", "logging trap informational", "service timestamps log uptime");
  assert.equal(b.spec().nodes.find(n => n.name === "R1").management?.logging, undefined, "the factory defaults are not stored");
  run(s, "no logging console", "no logging buffered", "no service timestamps log");
  assert.deepEqual(b.spec().nodes.find(n => n.name === "R1").management.logging, {console: "off", buffered: false, timestamps: "none"});
  assert.match(s.exec("logging buffered 100").output, /^%|Invalid/);
  assert.match(s.exec("no logging host 10.9.9.9").output, /not a logging host/);
});

test("a host has no event logging commands (it keeps its own syslog service)", () => {
  const s = createSession(engineBackend(ospf()), "H1", {mode: "config"});
  assert.match(s.exec("logging console warnings").output, /Invalid|%/);
});

test("the console gets link and OSPF messages as the network runs, filtered by `logging console LEVEL`", () => {
  const b = engineBackend(ospf()), con = createSession(b, "R1", {mode: "config"}), got = listen(con);
  b.network();
  const ifname = Object.keys(b.spec().nodes.find(n => n.name === "R1").ifaces)[0];
  run(con, `interface ${ifname}`, "shutdown", "end"); look(b);
  assert.ok(got.some(m => /%LINK-5-CHANGED: Interface \S+ is now administratively down/.test(m.text)), got.map(m => m.text).join("\n"));
  assert.ok(got.some(m => /%LINEPROTO-5-UPDOWN/.test(m.text)));
  assert.ok(got.some(m => /%SYS-5-CONFIG_I: Configured from console by console/.test(m.text)), "leaving configuration mode logs who changed it");
  run(con, "wait 30");
  assert.ok(got.some(m => /%OSPF-5-ADJCHG: Neighbor .* went from Full to Down/.test(m.text)), "the OSPF neighbour lost with the interface: " + got.map(m => m.text).join(" | "));
  const n = got.length;
  run(con, "configure terminal", "logging console errors", "end");
  run(con, "configure terminal", `interface ${ifname}`, "no shutdown", "end"); look(b);
  run(con, "wait 30");
  const later = got.slice(n).filter(m => !/CONFIG_I/.test(m.text));
  assert.ok(later.length > 0 && later.every(m => m.message.severity <= 3), `only errors and worse after logging console errors: ${later.map(m => m.text).join(" | ")}`);
  assert.ok(later.some(m => /%LINK-3-UPDOWN: Interface \S+ is now up/.test(m.text)));
  run(con, "configure terminal", "no logging console", "end");
  const quiet = got.length; run(con, "configure terminal", `interface ${ifname}`, "shutdown", "end"); look(b);
  assert.equal(got.length, quiet, "no logging console: nothing reaches the console");
});

test("show logging keeps what the buffer collected (oldest first), in text and as JSON; clear logging empties it", () => {
  const b = engineBackend(ospf()), s = createSession(b, "R1", {mode: "priv"});
  b.network();
  const r = s.exec("show logging");
  assert.match(r.output, /Console logging: level debugging/);
  assert.match(r.output, /Buffer logging: level debugging, 4096 bytes/);
  assert.match(r.output, /%OSPF-5-ADJCHG: Neighbor 2\.2\.2\.2 .* to Full/);
  const j = s.exec("show logging | json").output;
  assert.ok(JSON.parse(j).buffer.length > 0 && JSON.parse(j).console.level === "debugging");
  assert.equal(s.exec("show logging | include ADJCHG").output.split("\n").every(l => /ADJCHG/.test(l)), true);
  s.exec("clear logging");
  assert.match(s.exec("show logging").output, /no messages yet/);
});

test("logging synchronous is reported with each console message so the terminal can redraw the prompt", () => {
  const b = engineBackend(ospf()), s = createSession(b, "R1", {mode: "config"}), got = listen(s);
  b.network();
  const ifname = Object.keys(b.spec().nodes.find(n => n.name === "R1").ifaces)[0];
  run(s, `interface ${ifname}`, "shutdown"); look(b);
  assert.ok(got.length && got.every(m => m.synchronous === false));
  got.length = 0;
  run(s, "exit", "line console 0", "logging synchronous", "exit", `interface ${ifname}`, "no shutdown"); look(b);
  assert.ok(got.length && got.every(m => m.synchronous === true));
});

test("debug: ospf adjacency output reaches the console while on; show debugging lists it; undebug all stops it", () => {
  const b = engineBackend(ospf()), s = createSession(b, "R1", {mode: "priv"}), got = listen(s);
  const R = createSession(b, "R2", {mode: "config"});
  b.network();
  assert.equal(s.exec("show debugging").output, "No debug output is on.");
  assert.match(run(s, "debug ip ospf adj").output, /adjacency/i);
  assert.match(s.exec("show debugging").output, /OSPF adjacency/);
  const ifname = Object.keys(b.spec().nodes.find(n => n.name === "R2").ifaces)[0];
  run(R, `interface ${ifname}`, "shutdown", "end"); look(b); run(s, "wait 30");
  const dbg = got.filter(m => m.message.debug);
  assert.ok(dbg.length > 0 && dbg.every(m => /OSPF-ADJ: /.test(m.text)), got.map(m => m.text).join("\n"));
  run(s, "undebug all");
  assert.equal(s.exec("show debugging").output, "No debug output is on.");
  const n = got.length; run(R, "configure terminal", `interface ${ifname}`, "no shutdown", "end"); look(b); run(s, "wait 30");
  assert.ok(got.slice(n).every(m => !m.message.debug), "no debug output after undebug all");
  run(s, "debug ip icmp", "no debug ip icmp"); assert.equal(s.exec("show debugging").output, "No debug output is on.");
  run(s, "debug ip packet", "no debug all"); assert.equal(s.exec("show debugging").output, "No debug output is on.");
});

test("debug ip icmp shows the pings a router sends and receives; debug spanning-tree events is a switch command", () => {
  const b = engineBackend(ospf()), s = createSession(b, "R1", {mode: "priv"}), got = listen(s);
  b.network();
  run(s, "debug ip icmp");
  const dst = Object.values(b.spec().nodes.find(n => n.name === "R2").ifaces)[0].split("/")[0];
  run(s, `ping ${dst}`);
  assert.ok(got.some(m => /ICMP: sent .*echo request/.test(m.text)) && got.some(m => /ICMP: received .*echo reply/.test(m.text)), got.map(m => m.text).join("\n"));
  assert.match(s.exec("debug spanning-tree events").output, /%|Invalid/, "a router has no spanning tree");
  const sw = createSession(engineBackend(security()), "SW1", {mode: "priv"});
  assert.match(run(sw, "debug spanning-tree events").output, /Spanning tree event debugging is on/);
});

test("terminal monitor: a remote session sees the device's messages only after asking for them", () => {
  const spec = security();
  const b = engineBackend(spec);
  const setup = createSession(b, "SW1", {mode: "config"});
  run(setup, "line vty 0 4", "password class", "login", "transport input telnet", "end");
  const pc = createSession(b, "PC1");
  run(pc, "telnet 192.0.2.2"); run(pc, "class");
  assert.equal(pc.device, "SW1");
  const got = listen(pc);
  const r1 = createSession(b, "R1", {mode: "config"});
  b.network();
  run(r1, "interface eth0", "shutdown", "end"); look(b);
  assert.equal(got.length, 0, "a remote session sees nothing by default");
  run(r1, "configure terminal", "interface eth0", "no shutdown", "end"); look(b);
  run(pc, "terminal monitor");
  run(r1, "configure terminal", "interface eth0", "shutdown", "end"); look(b);
  assert.ok(got.some(m => /%LINK-3-UPDOWN: Interface p2 is now down/.test(m.text)), got.map(m => m.text).join("\n"));
  run(pc, "terminal no monitor"); const n = got.length;
  run(r1, "configure terminal", "interface eth0", "no shutdown", "end"); look(b);
  assert.equal(got.length, n);
});

test("logging host: the router's messages arrive at the syslog server as UDP datagrams on the live network", () => {
  const spec = ospf(), h = spec.nodes.find(n => n.name === "H3");
  h.services = {...(h.services || {}), syslog: true};
  const addr = Object.values(h.ifaces)[0].split("/")[0];
  const b = engineBackend(spec), s = createSession(b, "R1", {mode: "config"});
  run(s, `logging host ${addr}`, "logging trap debugging");
  const net = b.network();
  const ifname = Object.keys(b.spec().nodes.find(n => n.name === "R1").ifaces)[0];
  run(s, `interface ${ifname}`, "shutdown", "end"); look(b); b.advance(30);
  // (the messages about the shut interface were queued behind an ARP on that very interface and are lost, as on real gear; once the routes moved to the other cable a later message gets through)
  run(s, "configure terminal", "logging buffered 5000", "end"); look(b); b.advance(5);
  const log = b.network().node("H3").syslogLog || [];
  assert.ok(log.some(x => /%SYS-5-CONFIG_I: Configured from console by console/.test(x)), JSON.stringify(log));
  assert.ok(log.every(x => /^<\d+>/.test(x)), "RFC 3164 datagrams");
});
