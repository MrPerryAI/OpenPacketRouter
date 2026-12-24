// Fault-finding labs: "Check my work" must not give the faults away, and breaking something that worked must not pass it.
import test from "node:test";
import assert from "node:assert/strict";
import {loadDefs, freshBackend, prepare, applyConfig, startSpec, answerLines} from "../../tools/ccna-labs/lib.mjs";
import {runPracticeChecks, mergeRows} from "../src/checks.js";

const defs = await loadDefs();
const labs = defs.filter(d => d.faultFinding);
const metres = layout => layout && Object.fromEntries(Object.entries(layout).map(([n, p]) => [n, {x: p.x / 4, y: p.y / 4}]));
const rowsOf = (def, spec, layout = def.layout) => mergeRows(spec.checks, runPracticeChecks(spec, {layout: metres(layout)}));

/** After the right answer, each of these breaks something. The checks must notice every one. */
const BROKEN = {
  "ensa-16-ipsec-faults": {
    "NAT removed at head office": {HQ: "no ip nat inside source list 101 interface g0/1 overload"},
    "NAT removed at the branch": {BRANCH: "no ip nat inside source list 101 interface g0/1 overload"},
    "VPN taken off head office": {HQ: "interface g0/1\n no crypto map VPN"},
  },
  "net-02-fix-address-faults": {
    "server gateway removed": {FILES: "no ip default-gateway"},
    "user port on the router shut": {R1: "interface g0/0\n shutdown"},
  },
  "net-03-fix-vlan-and-dns-faults": {
    "everything moved to VLAN 1": {SW1: "interface fa0/1\n switchport access vlan 1\ninterface g0/1\n switchport trunk allowed vlan 1",
      SW2: "interface fa0/1\n switchport access vlan 1\ninterface fa0/2\n switchport access vlan 1\ninterface g0/1\n switchport trunk allowed vlan 1"},
  },
  "net-04-fix-wan-faults": {
    "branch LAN port shut": {BR: "interface g0/0\n shutdown"},
    "name server turned off": {SRV: "no ip dns server"},
  },
  "net-28-clinic-wifi-faults": {
    "network opened": {AP1: "wlan security open", LT1: "wifi ssid Clinic"},
    "other access point turned up instead": {AP1: "wlan range 20", AP2: "wlan range 100"},
    "typed address instead of the VLAN": {LT3: "interface Wlan0\n ip address 10.28.10.50 255.255.255.0"},
    "everything left in VLAN 1": {SW1: "interface range fa0/1-3\n switchport access vlan 1\ninterface g0/1\n switchport access vlan 1"},
  },
  "net-29-check-the-records": {
    "ports in use shut and renamed, account gone": {SW1: "interface fa0/1\n shutdown\n switchport access vlan 999\n no description\ninterface fa0/3\n shutdown\n description wrong\nend\nwrite memory",
      R1: "no username admin\nend\nwrite memory"},
    "one computer's port shut": {SW1: "interface fa0/1\n shutdown\nend\nwrite memory"},
    "the account gone": {R1: "no username admin\nend\nwrite memory"},
    "a gateway removed": {ANNA: "no ip default-gateway"},
    "sign-in on the remote lines removed": {R1: "line vty 0 4\n no login\nend\nwrite memory"},
    "router port shut": {R1: "interface g0/0\n shutdown\nend\nwrite memory"},
  },
  "net-30-phone-faults": {
    "a line renumbered": {R1: "ephone-dn 1\n number 2222"},
    "access VLAN used for voice": {SW1: "interface fa0/2\n no switchport voice vlan\n switchport access vlan 20"},
    "data pool removed": {R1: "no ip dhcp pool DATA"},
  },
};

test("fault-finding labs all have something to break", () => {
  assert.deepEqual(labs.map(d => d.id).sort(), Object.keys(BROKEN).sort());
});

for (const def of labs) {
  test(`${def.id}: before any work, no check says what is wrong`, () => {
    const spec = startSpec(def), rows = rowsOf(def, spec);
    assert.ok(spec.checks.every(c => c.quiet), "every check is quiet");
    assert.ok(rows.some(r => r.status !== "done"), "doing nothing does not pass");
    assert.deepEqual(rows.filter(r => r.seen).map(r => `${r.text}: ${r.seen}`), []);
    // A word of the answer that the student has not already been told (in the task sheet) is a giveaway.
    const told = [def.title, def.goal, def.scenario, JSON.stringify(def.plan || {}), JSON.stringify(def.roles || {}), ...def.nodes.map(n => n.name)].join(" ").toLowerCase();
    const words = s => s.toLowerCase().match(/[a-z0-9][a-z0-9./-]*[a-z0-9]/g) || [];
    const secret = new Set(Object.values(def.answer).flatMap(text => answerLines(text).flatMap(words)).filter(w => w.length > 3 && !told.includes(w)));
    assert.deepEqual(rows.flatMap(r => words(`${r.text} ${r.hint}`).filter(w => secret.has(w)).map(w => `${r.text}: ${w}`)), []);
  });

  test(`${def.id}: breaking what worked does not pass`, () => {
    const run = extra => {
      const backend = freshBackend(def);
      const {sessions} = prepare(def, backend);
      applyConfig(def.answer, backend, sessions);
      if (def.finish) applyConfig(def.finish, backend);
      if (extra) assert.deepEqual(applyConfig(extra, backend).refused, []);
      return rowsOf(def, backend.exportSpec());
    };
    assert.deepEqual(run().filter(r => r.status !== "done").map(r => r.text), [], "the answer passes");
    for (const [name, extra] of Object.entries(BROKEN[def.id])) assert.ok(run(extra).some(r => r.status !== "done"), name);
  });
}

test("net-28: moving the exam room laptop beside the access point is not a fix", () => {
  const def = defs.find(d => d.id === "net-28-clinic-wifi-faults");
  const backend = freshBackend(def);
  const {sessions} = prepare(def, backend);
  applyConfig({...def.answer, AP1: ""}, backend, sessions);
  const rows = rowsOf(def, backend.exportSpec(), {...def.layout, LT2: {x: def.layout.AP1.x + 20, y: def.layout.AP1.y}});
  assert.deepEqual(rows.filter(r => r.status !== "done").map(r => r.text), ["The exam room laptop reaches the records server"]);
});

test("net-31: a firewall that lets too much through does not pass", () => {
  const def = defs.find(d => d.id === "net-31-office-server-firewalls");
  const run = answer => {
    const backend = freshBackend(def);
    const {sessions} = prepare(def, backend);
    assert.deepEqual(applyConfig(answer, backend, sessions).refused, []);
    return rowsOf(def, backend.exportSpec());
  };
  assert.deepEqual(run(def.answer).filter(r => r.status !== "done").map(r => r.text), [], "the answer passes");
  const wrong = {
    "web page of every computer open to the internet": {...def.answer, FW: def.answer.FW.replace("any 10.31.1.10:80", "any any:80")},
    "FW: every protocol to the server": {...def.answer, FW: def.answer.FW.replace("permit tcp any 10.31.1.10:80", "permit ip any 10.31.1.10")},
    "FW: every TCP port of the server": {...def.answer, FW: def.answer.FW.replace("10.31.1.10:80", "10.31.1.10")},
    "FW: file service as well": {...def.answer, FW: def.answer.FW + "\npolicy outside to inside permit tcp any 10.31.1.10:21"},
    "FW: test service as well": {...def.answer, FW: def.answer.FW + "\npolicy outside to inside permit tcp any 10.31.1.10:7"},
    "FW: UDP as well": {...def.answer, FW: def.answer.FW + "\npolicy outside to inside permit udp any any"},
    "server allows everything but two ports": {...def.answer, SERVER: "firewall allow in tcp port 21 from 10.31.1.5\nfirewall block in tcp port 7\nfirewall block in tcp port 21\nfirewall on"},
  };
  for (const [name, answer] of Object.entries(wrong)) assert.ok(run(answer).some(r => r.status !== "done"), name);
});

test("quiet checks with the same sentence are one line, done only when all are", () => {
  const list = [{quiet: true}, {quiet: true}, {}, {}];
  const rows = [{text: "A", status: "done", seen: ""}, {text: "A", status: "no", seen: ""}, {text: "A", status: "done", seen: ""}, {text: "A", status: "no", seen: "why"}];
  assert.deepEqual(mergeRows(list, rows).map(r => r.status), ["no", "done", "no"]);
});

test("a quiet check says nothing about what was seen, and a call can require a line number", () => {
  const def = defs.find(d => d.id === "net-30-phone-faults");
  const backend = freshBackend(def);
  const {sessions} = prepare(def, backend);
  applyConfig(def.answer, backend, sessions);
  const spec = backend.exportSpec();
  const call = {type: "call", text: "c", from: "FRONT", to: "OFFICE", number: "1009"};
  const [loud, quiet] = runPracticeChecks({...spec, checks: [call, {...call, quiet: true}]});
  assert.deepEqual([loud.status, loud.seen, quiet.status, quiet.seen], ["no", "OFFICE is line 1002, not 1009.", "no", ""]);
});
