// Faults found by playing the labs (reports/opr-lab-playthrough-2.md, 23 December).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {ROOT, loadDefs, freshBackend, applyAnswer, runChecks} from "../../tools/ccna-labs/lib.mjs";

const defs = await loadDefs();
const lab = id => defs.find(d => d.id === id);
const {createSession} = await import("../src/session.js");
const createSessionOn = (id, device) => createSession(freshBackend(lab(id)), device, {mode: "config"});
const taskText = (id, n) => lab(id).tasks[n - 1].text;

test("srwe-16: the tasks name the DHCP pools and the access port command the checks look for", () => {
  for (const pool of ["OFFICE", "STAFF", "GUEST"]) {
    assert.ok(taskText("srwe-16-wlc-wlans", 1).includes(pool), pool);
    assert.ok(lab("srwe-16-wlc-wlans").practice.some(p => p.under === `ip dhcp pool ${pool}`), `${pool} is checked`);
  }
  assert.match(taskText("srwe-16-wlc-wlans", 2), /Fa0\/1.*`switchport mode access`/);
});

test("ensa-04: the guide names controls Studio has, the page command and the hostname", () => {
  const studio = fs.readFileSync(path.join(ROOT, "studio/src/components/ActionsPanel.jsx"), "utf8");
  assert.match(studio, /<summary>Send a packet<\/summary>/);
  assert.match(taskText("ensa-04-extended-acl", 5), /Send a packet/);
  assert.doesNotMatch(JSON.stringify(lab("ensa-04-extended-acl").tasks), /Add PDU/);
  assert.ok(taskText("ensa-04-extended-acl", 1).includes("`http page / Reading%20room`"));
  assert.ok(taskText("ensa-04-extended-acl", 4).includes("`hostname R1`"));
});

test("net-07: the ping goes to VICTIM's leased address, and is answered when ARP inspection is off", () => {
  const def = lab("net-07-rogue-dhcp-and-arp"), ping = def.checks.find(c => c.device === "SPOOF");
  assert.equal(ping.command, "ping 10.90.9.100");
  const run = d => { const backend = freshBackend(d), {sessions} = applyAnswer(d, backend); return runChecks(d, backend, sessions); };
  const good = run(def);
  assert.match(good[0].output, /IPv4 address \.+ 10\.90\.9\.100\b/);
  assert.ok(good.find(r => r.check === ping).ok);
  const open = run({...def, answer: {...def.answer, SW1: def.answer.SW1.replace("ip arp inspection vlan 90", "")}});
  assert.ok(!open.find(r => r.check === ping).ok, "without inspection SPOOF reaches VICTIM");
});

test("srwe-21: students turn IPv6 routing on themselves", () => {
  const text = taskText("srwe-21-dhcpv6", 1);
  assert.ok(text.includes("`ipv6 unicast-routing`"));
  assert.doesNotMatch(text, /on by default/);
  assert.match(text, /Cisco router has it off/);
  // the line the task asks for is taken, though this simulator needs no answer to it
  const s = createSessionOn("srwe-21-dhcpv6", "R1");
  assert.equal(s.exec("ipv6 unicast-routing").output, "");
});

function standardConsole() {
  const def = lab("ensa-03-standard-acl"), backend = freshBackend(def), s = createSession(backend, "R1", {mode: "config"});
  return {backend, s, out: line => s.exec(line).output};
}

test("a standard access list refuses the extended and /length forms, by name and by number", () => {
  const {backend, out} = standardConsole();
  const refused = line => assert.match(out(line), /\^\n% Invalid input detected/, line);
  refused("access-list 10 permit ip 10.13.1.0 0.0.0.255 any");
  refused("access-list 10 permit 10.13.1.0/24");
  assert.equal(out("ip access-list standard HELP-CLIENTS"), "");
  refused("permit ip 10.13.1.0/24 any");
  refused("deny ip host 10.13.1.20 any");
  refused("20 permit ip 10.13.1.0 0.0.0.255 any");
  refused("permit 10.13.1.0/24");
  refused("permit 10.13.1.0/24 log");
  assert.equal(out("permit 10.13.1.0 0.0.0.255"), "");
  assert.equal(out("exit"), "");
  assert.equal(out("ip access-list 12"), "");
  refused("permit ip host 10.13.1.20 any");
  assert.equal(out("permit host 10.13.1.20"), "");
  assert.deepEqual(backend.spec().nodes.find(n => n.name === "R1").acl.lists["HELP-CLIENTS"], [{action: "permit", src: "10.13.1.0/24"}]);
});

test("a saved configuration file with the old standard-list lines still loads", () => {
  const file = "access-list 10 permit 10.13.1.0/24\nip access-list standard HELP-CLIENTS\n permit ip 10.13.1.0/24 any\nend\n";
  const def = lab("ensa-03-standard-acl");
  const loaded = freshBackend({...def, nodes: def.nodes.map(n => n.name === "R1" ? {...n, flash: {"old.cfg": file}} : n)});
  assert.deepEqual(loaded.flashCopy("R1", {flash: "old.cfg"}, {config: "running-config"}), {ok: true, bytes: file.length});
  const acl = loaded.spec().nodes.find(n => n.name === "R1").acl.lists;
  assert.deepEqual(acl["10"], [{action: "permit", src: "10.13.1.0/24"}]);
  assert.deepEqual(acl["HELP-CLIENTS"], [{action: "permit", src: "10.13.1.0/24"}]);
});

test("ensa-03 teaches the standard form", () => {
  const def = lab("ensa-03-standard-acl");
  assert.doesNotMatch(JSON.stringify(def.tasks) + def.answer.R1, /permit ip|\/24 any/);
  assert.ok(def.tasks[2].text.includes("`ip access-list standard HELP-CLIENTS`"));
  assert.ok(def.tasks[2].hint.includes("`permit 10.13.1.0 0.0.0.255`"));
});

/** srwe-09 finished and running in real time, after every device has been heard. */
function neighbors() {
  const def = lab("srwe-09-cdp-lldp"), backend = freshBackend(def), {sessions} = applyAnswer(def, backend);
  const s = sessions.EDGE;
  s.exec("wait 65"); backend.setRealtime(true); s.exec("enable");
  const heard = (device, protocol) => (sessions[device].exec(`show ${protocol} neighbors | json`).json || []).map(n => n.iface).sort();
  sessions.SW1.exec("enable");
  const change = (device, port, line) => {
    const c = sessions[device];
    c.exec("configure terminal"); c.exec(`interface ${port}`);
    assert.equal(c.exec(line).output, "", line); c.exec("end");
  };
  return {change, heard, sessions};
}
const G0 = "GigabitEthernet0/0", G1 = "GigabitEthernet0/1";

test("no cdp enable on one port keeps the CDP neighbors heard on the others", () => {
  const {change, heard} = neighbors();
  assert.deepEqual(heard("EDGE", "cdp"), [G0, G1]);
  change("EDGE", "g0/1", "no cdp enable");
  assert.deepEqual(heard("EDGE", "cdp"), [G0]);
  change("EDGE", "g0/1", "cdp enable");
  assert.deepEqual(heard("EDGE", "cdp"), [G0]);
});

test("other settings on one port keep the neighbors", () => {
  for (const line of ["speed 100", "duplex full", "bandwidth 5000", "no mdix auto", "ip address 10.29.9.1 255.255.255.0"]) {
    const {change, heard} = neighbors();
    change("EDGE", "g0/1", line);
    assert.ok(heard("EDGE", "cdp").includes(G0), `${line}: CDP ${heard("EDGE", "cdp")}`);
    if (!/speed|duplex/.test(line)) assert.deepEqual(heard("EDGE", "lldp"), [G1], `${line}: LLDP`);
  }
});

test("LLDP turned off on one switch port keeps the neighbors on the others", () => {
  const {change, heard, sessions} = neighbors();
  for (const line of ["configure terminal", "lldp run", "end", "wait 35"]) sessions.SW1.exec(line);
  for (const line of ["configure terminal", "lldp run", "end"]) sessions.EDGE.exec(line);
  const before = heard("SW1", "lldp");
  assert.equal(before.length, 1, "SW1 hears EDGE");
  change("SW1", "f0/5", "no lldp receive");
  change("SW1", "f0/5", "no lldp transmit");
  assert.deepEqual(heard("SW1", "lldp"), before);
});

const {describeResult} = await import("../../engine/src/report.js");

test("a blocked connection is described in words, and the engine's result is unchanged", () => {
  const def = lab("ensa-04-extended-acl"), backend = freshBackend(def), {sessions} = applyAnswer(def, backend);
  const action = {do: "tcp", src: "READER", dst: "10.14.2.10", port: 7};
  const result = backend.run("READER", action);
  assert.equal(result.error, "os error 113");
  assert.equal(describeResult(action, result), "tcp READER → 10.14.2.10:7: failed: no route to the host, or a filter blocked it");
  const s = sessions.READER; s.exec("enable");
  const out = s.exec("telnet 10.14.1.1").output;
  assert.match(out, /connection failed: no route to the host, or a filter blocked it\./);
  assert.doesNotMatch(out, /os error/);
  for (const n of [13, 90, 101, 113, 999]) assert.doesNotMatch(describeResult(action, {ok: false, error: `os error ${n}`}), /os error/);
});

const {inlineCode} = await import("../../studio/src/inline-code.js");

test("hints show commands as code, not between backticks", () => {
  assert.deepEqual(inlineCode("Use `switchport mode trunk` on each port."), ["Use ", {code: "switchport mode trunk"}, " on each port."]);
  assert.deepEqual(inlineCode("A lone ` stays."), ["A lone ` stays."]);
  assert.match(fs.readFileSync(path.join(ROOT, "studio/src/components/Checks.jsx"), "utf8"), /inlineCode\(r\.hint\)/);
});

test("`?` lists each placeholder once", () => {
  const acl = standardConsole();
  acl.out("ip access-list L");
  const wlc = createSession(freshBackend(lab("srwe-16-wlc-wlans")), "WLC1", {mode: "config"});
  for (const [s, line, placeholder] of [[acl.s, "?", "<1-2147483647>"], [wlc, "wlan ?", "<1-16>"]])
    assert.equal(s.exec(line).output.split("\n").filter(l => l.trim().startsWith(placeholder)).length, 1, line);
});

test("the guides say how long to wait and what the go-further step shows", () => {
  assert.match(JSON.stringify(lab("ensa-17-loopbacks").tasks), /about a minute/);
  assert.match(JSON.stringify(lab("ensa-17-loopbacks").tasks), /a route to one address/);
  assert.match(lab("ensa-17-loopbacks").further[0], /not done/);
  assert.match(lab("srwe-09-cdp-lldp").troubleshooting[0], /up to a minute/);
  assert.match(lab("srwe-09-cdp-lldp").further[0], /keeps SW1/);
});

test("show ip dhcp snooping says nothing about how the simulator is built", () => {
  const def = lab("net-07-rogue-dhcp-and-arp"), backend = freshBackend(def), {sessions} = applyAnswer(def, backend);
  const s = sessions.SW1; s.exec("enable");
  const out = s.exec("show ip dhcp snooping").output;
  assert.match(out, /Insertion of option 82 is disabled/);
  assert.doesNotMatch(out, /teaching model/);
});
