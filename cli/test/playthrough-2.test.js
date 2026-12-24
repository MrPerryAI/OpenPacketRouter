// Faults found by playing the labs (reports/opr-lab-playthrough-2.md, 23 December).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {ROOT, loadDefs, freshBackend, applyAnswer, runChecks} from "../../tools/ccna-labs/lib.mjs";

const defs = await loadDefs();
const lab = id => defs.find(d => d.id === id);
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
  assert.match(lab("srwe-21-dhcpv6").answer.R1, /ipv6 unicast-routing/);
  assert.match(lab("srwe-21-dhcpv6").answer.R2, /ipv6 unicast-routing/);
});
