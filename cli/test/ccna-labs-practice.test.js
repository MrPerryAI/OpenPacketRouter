// "Check my work" against the lab guides: every numbered task has a check, and leaving out any line of the answer is noticed.
// What cannot be checked is listed here, with the reason.
import test from "node:test";
import assert from "node:assert/strict";
import {loadDefs, freshBackend, prepare, applyConfig, answerLines} from "../../tools/ccna-labs/lib.mjs";
import {runPracticeChecks} from "../src/checks.js";

const defs = await loadDefs();
/** Leaving out every line of every answer takes minutes, so the labs are shared among four test files that run side by side:
 *  this one (part 0) and ccna-labs-practice-1 to -3.test.js, which set the part and load this file. */
const PARTS = 4, part = globalThis.practicePart ?? 0;

/** Numbered tasks with nothing to check: {lab: {task number: why}}. */
const OBSERVE = "It only reads what the network is doing and leaves nothing behind.";
const PAPER = "It is worked out or written down on paper.";
const DRAWN = "It is drawn on the map, and there is more than one right drawing.";
const TRAFFIC = "It sends test traffic; what it shows is tried by the other checks.";
const NOT_CHECKABLE = {
  "ensa-07-ntp-and-syslog": {5: OBSERVE},
  "ensa-14-gre-tunnel": {5: "It looks inside captured packets.", 6: TRAFFIC},
  "ensa-15-ipsec-vpn": {7: "It looks inside captured packets."},
  "itn-04-subnetting": {1: PAPER, 2: PAPER},
  "itn-06-ipv6-addressing": {2: OBSERVE},
  "itn-08-ping-and-traceroute": {4: OBSERVE},
  "net-02-fix-address-faults": {1: OBSERVE, 2: OBSERVE, 4: TRAFFIC},
  "net-03-fix-vlan-and-dns-faults": {1: OBSERVE, 2: OBSERVE, 3: OBSERVE},
  "net-04-fix-wan-faults": {1: OBSERVE, 5: PAPER},
  "net-06-routing-table-and-path": {3: PAPER},
  "net-07-rogue-dhcp-and-arp": {1: OBSERVE},
  "net-08-mac-flooding": {4: OBSERVE},
  "net-09-peer-and-client-server": {5: PAPER},
  "net-10-osi-layers": {2: OBSERVE, 4: OBSERVE, 6: "It steps through frames in Simulation mode."},
  "net-12-detect-port-scan": {3: TRAFFIC, 4: OBSERVE},
  "net-13-port-mirroring": {4: "It reads captured frames."},
  "net-14-server-logins": {5: "A sign-in and a look at the log: neither is kept in a configuration.", 6: TRAFFIC, 7: "The server is unplugged for one sign-in and plugged back.",
    8: "It ends with RADIUS in place of TACACS+ at login; the login check accepts either."},
  "net-25-plant-network": {1: OBSERVE, 4: OBSERVE},
  "net-26-internet-connections": {1: OBSERVE, 2: OBSERVE, 6: TRAFFIC},
  "net-27-wireless-survey": {1: OBSERVE, 2: TRAFFIC, 3: OBSERVE},
  "net-23-password-recovery": {1: OBSERVE, 2: "It interrupts a start; nothing is left behind.", 3: "The register and the empty start are undone by the later tasks."},
  "net-16-hub-and-switch": {2: OBSERVE, 3: "Two pings are sent at once and the counters are read.", 5: OBSERVE},
  "net-17-document-a-network": {2: PAPER, 3: DRAWN, 4: DRAWN},
  "net-20-network-monitoring": {3: PAPER, 7: "It reads captured frames."},
  "srwe-20-layer3-switch-gateways": {5: "Cables are pulled and plugged back."},
  "srwe-03-trunks": {2: "Dynamic modes are tried and then replaced in task 3."},
  "srwe-08-etherchannel": {5: "A cable is pulled and plugged back."},
  "srwe-13-port-security": {3: "The port is err-disabled until task 4 brings it back."},
  "srwe-18-ipv6-link-local": {1: OBSERVE, 2: "The command is refused, so nothing is left."},
  "srwe-19-poe-and-vlans": {1: OBSERVE},
  "net-28-clinic-wifi-faults": {1: OBSERVE, 2: OBSERVE},
  "net-29-check-the-records": {1: OBSERVE, 2: PAPER, 5: DRAWN},
  "net-30-phone-faults": {1: OBSERVE},
  "net-31-office-server-firewalls": {1: OBSERVE, 5: TRAFFIC},
  "net-32-http-and-https": {2: "It reads captured frames."},
  "net-35-quality-of-service": {1: OBSERVE, 2: TRAFFIC},
};

/** Answer lines that can be left out without a check noticing: [lab (or "" for any), line, why]. */
const DEFAULT = "It is the default, so the device is the same without it.";
const ACCOUNT = "Adding an account or client starts the service too.";
const NOT_NOTICED = [
  ["", /^do (wait|ping|clear) /, "It waits, sends traffic or empties a table; no setting changes."],
  ["ensa-07-ntp-and-syslog", "no shutdown", "The port is shut and brought up again later in the same steps."],
  ["ensa-07-ntp-and-syslog", "shutdown", "Taking the port down and up again only makes log messages."],
  ["ensa-07-ntp-and-syslog", "logging buffered", DEFAULT],
  ["ensa-07-ntp-and-syslog", "logging trap informational", DEFAULT],
  ["ensa-09-wan-serial-and-ospf", "encapsulation hdlc", DEFAULT],
  ["ensa-10-tftp-backup", /^do copy tftp:\/\/\S+\/site-confg running-config$/, "Merging the saved file back leaves the settings as they were."],
  ["ensa-16-ipsec-faults", /^no crypto isakmp key /, "The right key for the same address takes the place of the wrong one."],
  ["ensa-08-device-hardening", "no shutdown", DEFAULT],
  ["itn-01-first-config", "no shutdown", DEFAULT],
  ["net-15-port-authentication", "no shutdown", DEFAULT],
  ["net-23-password-recovery", "login", "The copied configuration already has it."],
  ["srwe-01-switch-basics", "no shutdown", DEFAULT],
  ["srwe-05-svi-intervlan", "no shutdown", DEFAULT],
  ["srwe-05-svi-intervlan", "ip routing", DEFAULT],
  ["srwe-20-layer3-switch-gateways", "ip routing", DEFAULT],
  ["srwe-20-layer3-switch-gateways", "no shutdown", DEFAULT],
  ["srwe-20-layer3-switch-gateways", /^standby \d+ priority 100$/, DEFAULT],
  ["srwe-09-cdp-lldp", "cdp run", DEFAULT],
  ["srwe-13-port-security", "switchport port-security maximum 1", DEFAULT],
  ["srwe-13-port-security", "switchport port-security violation shutdown", DEFAULT],
  ["", /^encapsulation dot1q /, "A subinterface's number is already its VLAN."],
  ["srwe-16-wlc-wlans", "wlan 2 security open", DEFAULT],
  ["", /^service (ftp|mail)$/, ACCOUNT],
  ["", /^(tacacs service|radius server)$/, ACCOUNT],
];

/** Lines that only say where the next lines go; without one the lines after it mean something else. */
const PLACE = /^(interface |line |router |ipv6 router |vlan \d+$|exit$|end$|ip dhcp pool |ipv6 dhcp pool |ip access-list |radius server \S|tacacs server )/;
const metres = layout => layout && Object.fromEntries(Object.entries(layout).map(([n, p]) => [n, {x: p.x / 4, y: p.y / 4}]));
const allDone = (def, answer) => {
  const backend = freshBackend(def);
  const {sessions} = prepare(def, backend);   // the cables a lab has the student change, and its console steps
  applyConfig(answer, backend, sessions);
  if (def.finish) applyConfig(def.finish, backend);
  return runPracticeChecks(backend.exportSpec(), {layout: metres(def.layout)}).every(r => r.status === "done");
};

if (part === 0) test("every lab has practice checks", () => {
  assert.deepEqual(defs.filter(d => !d.practice?.length).map(d => d.id), []);
});

if (part === 0) test("every numbered task has a check, or a stated reason why it cannot have one", () => {
  const missing = [];
  for (const d of defs) d.tasks.forEach((_, i) => {
    const checked = (d.practice || []).some(c => c.task === i + 1), why = NOT_CHECKABLE[d.id]?.[i + 1];
    if (!checked && !why) missing.push(`${d.id} task ${i + 1}`);
    assert.ok(!(checked && why), `${d.id} task ${i + 1} has a check and is listed as not checkable`);
  });
  assert.deepEqual(missing, []);
  for (const d of defs) for (const c of d.practice || []) assert.ok(c.task >= 1 && c.task <= d.tasks.length, `${d.id}: "${c.text}" names no task`);
});

for (const def of defs.filter(d => d.practice).filter((_, i) => i % PARTS === part)) {
  test(`${def.id}: leaving out any line of the answer is noticed`, () => {
    const unnoticed = [];
    for (const [device, text] of Object.entries(def.answer)) {
      const lines = answerLines(text);
      for (const [i, line] of lines.entries()) {
        if (PLACE.test(line) || NOT_NOTICED.some(([lab, what]) => (!lab || lab === def.id) && (what instanceof RegExp ? what.test(line) : what === line))) continue;
        // A hardware switch already runs PVST at boot. Change that default to test the mode check.
        const changed = lines.flatMap((l, k) => k !== i ? [l] : line === "spanning-tree mode pvst" ? ["spanning-tree mode rapid-pvst"] : []);
        if (allDone(def, {...def.answer, [device]: changed.join("\n")})) unnoticed.push(`${device}: ${line}`);
      }
    }
    assert.deepEqual(unnoticed, []);
  });
}
