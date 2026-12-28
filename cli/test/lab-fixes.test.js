// Faults found by playing labs as a student: what a guide shows must be what the student meets.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {runPracticeChecks} from "../src/checks.js";
import {ROOT, loadDefs, startSpec, freshBackend, applyConfig, applyAnswer, answerLines} from "../../tools/ccna-labs/lib.mjs";

const defs = await loadDefs();
const lab = id => defs.find(d => d.id === id);
const guide = id => fs.readFileSync(path.join(ROOT, "docs/labs", id + ".md"), "utf8");
const examples = fs.readdirSync(path.join(ROOT, "examples"), {withFileTypes: true}).filter(e => e.isDirectory()).map(e => e.name);

// These labs start with no settings at all, so a router or switch opens as Router or Switch while the guide's prompt is its name.
// Each needs the names listed in its definition (`named`). Nothing may be added to this list.
const UNNAMED = ["ensa-01-ospf-single-area", "ensa-02-ospf-tuning", "ensa-03-standard-acl", "ensa-05-static-nat", "ensa-06-pat-overload",
  "ensa-07-ntp-and-syslog", "ensa-09-wan-serial-and-ospf", "ensa-10-tftp-backup", "ensa-11-dynamic-nat-pool", "ensa-12-ospfv3",
  "ensa-13-ebgp-basics", "ensa-14-gre-tunnel", "ensa-15-ipsec-vpn", "ensa-17-loopbacks", "itn-03-ipv4-addressing", "itn-04-subnetting",
  "itn-05-arp-and-mac", "itn-06-ipv6-addressing", "itn-07-ipv6-slaac", "itn-08-ping-and-traceroute", "net-01-ports-and-services",
  "net-06-routing-table-and-path", "net-08-mac-flooding", "net-10-osi-layers", "net-11-dmz-stateful-firewall", "net-13-port-mirroring",
  "net-15-port-authentication", "net-19-ip-phones", "srwe-01-switch-basics", "srwe-02-vlans", "srwe-03-trunks", "srwe-04-router-on-a-stick",
  "srwe-05-svi-intervlan", "srwe-06-stp-root", "srwe-07-rapid-pvst", "srwe-08-etherchannel", "srwe-10-dhcpv4-server", "srwe-11-dhcpv4-relay",
  "srwe-12-static-and-default-routes", "srwe-13-port-security", "srwe-14-dhcp-snooping", "srwe-17-hsrp", "srwe-19-poe-and-vlans",
  "srwe-20-layer3-switch-gateways"];

test("every console prompt a guide shows is the one the opening network has", () => {
  const wrong = [], unnamed = new Set();
  for (const id of examples) {
    const def = lab(id), spec = JSON.parse(fs.readFileSync(path.join(ROOT, "examples", id, "spec.json"), "utf8"));
    const backend = engineBackend(spec);
    const content = guide(id), words = new Set(content.split(/[^\w-]+/));
    const shown = new Set([...content.matchAll(/^([A-Za-z][\w-]*)(?:\([\w-]+\))?[>#] /gm)].map(m => m[1]));
    // A guide can direct students to a device by name without printing its prompt.
    if (def) for (const {name} of spec.nodes) if (words.has(name)) shown.add(name);
    for (const name of shown) {
      const node = spec.nodes.find(n => n.name === name);
      if (!node || !["router", "switch"].includes(node.kind)) continue;
      // A lab that has the student name the device opens with the factory name, and a locked console opens at a password.
      if (def && answerLines(def.answer[name] ?? "").includes("hostname " + name)) continue;
      const prompt = createSession(backend, name).prompt();
      if (/password|username/i.test(prompt)) continue;
      if (prompt.trim() === name + ">" || prompt.trim() === name + "#") continue;
      if (def && !def.start && !def.named) unnamed.add(id);
      else wrong.push(`${id}: ${name} opens as ${prompt.trim()}`);
    }
  }
  assert.deepEqual(wrong, []);
  assert.deepEqual([...unnamed].sort(), UNNAMED);
});

test("the port scan lab: permitting only port 80 is not enough", () => {
  const def = lab("net-12-detect-port-scan"), backend = freshBackend(def);
  const answer = {...def.answer, FW: def.answer.FW.replace("10.60.2.10:20-90", "10.60.2.10:80")};
  assert.notEqual(answer.FW, def.answer.FW);
  assert.deepEqual(applyConfig(answer, backend).refused, []);
  const open = runPracticeChecks(backend.exportSpec()).filter(r => r.status !== "done");
  assert.ok(open.some(r => /port 22/.test(r.text) && r.status === "no"), JSON.stringify(open));
});

test("the port scan lab: permitting only ports 22 and 80 is not enough", () => {
  const def = lab("net-12-detect-port-scan"), backend = freshBackend(def);
  const two = def.answer.FW.replace(/^(\s*)(policy outside to dmz permit tcp any 10\.60\.2\.10):20-90$/m, "$1$2:22\n$1$2:80");
  assert.notEqual(two, def.answer.FW);
  assert.deepEqual(applyConfig({...def.answer, FW: two}, backend).refused, []);
  const open = runPracticeChecks(backend.exportSpec()).filter(r => r.status !== "done");
  assert.ok(open.some(r => /port 90/.test(r.text) && r.status === "no"), JSON.stringify(open));
});

test("the port scan lab: the policy command has a hint and the alert time is explained", () => {
  assert.match(lab("net-12-detect-port-scan").tasks[0].hint ?? "", /policy outside to dmz permit tcp/);
  assert.match(guide("net-12-detect-port-scan"), /your time will differ/i);
});

test("the service desk lab: no check is done before the student starts", () => {
  const done = runPracticeChecks(freshBackend(lab("net-34-service-desk")).exportSpec()).filter(r => r.status === "done");
  assert.deepEqual(done.map(r => r.text), []);
});

test("the service desk lab: keeping each desk on one copy is still noticed, and the answer passes", () => {
  const def = lab("net-34-service-desk");
  const good = freshBackend(def);
  assert.deepEqual(applyAnswer(def, good).refused, []);
  assert.deepEqual(runPracticeChecks(good.exportSpec()).filter(r => r.status !== "done"), []);
  const sticky = freshBackend(def);
  applyConfig({...def.answer, ENTRY: def.answer.ENTRY + "\nbalancer sticky"}, sticky);
  assert.ok(runPracticeChecks(sticky.exportSpec()).some(r => r.status === "no" && /same copy/.test(r.seen)));
});

test("guides use a student's words", () => {
  for (const id of examples) {
    const student = guide(id).split(/^## Run it from a terminal/m)[0];
    if (lab(id)) assert.doesNotMatch(student, /examples\//, `${id}: a repository path in the student's part`);
    assert.doesNotMatch(student, /catv cable/, id);
  }
  const igmp = guide("igmp-snooping");
  assert.doesNotMatch(igmp, /`show multicast` on B counts/);
  assert.doesNotMatch(igmp, /The timers are short so the lab runs in seconds/);
});

for (const ports of ["", ":20-443", ":22-90", ":20-91", ":1-442", ":19-90"]) test(`the port scan lab: a rule for ports "${ports}" is not the one asked for`, () => {
  const def = lab("net-12-detect-port-scan"), backend = freshBackend(def);
  const answer = {...def.answer, FW: def.answer.FW.replace("10.60.2.10:20-90", "10.60.2.10" + ports)};
  assert.notEqual(answer.FW, def.answer.FW);
  assert.deepEqual(applyConfig(answer, backend).refused, []);
  const open = runPracticeChecks(backend.exportSpec()).filter(r => r.status === "no");
  assert.ok(open.some(r => /[Pp]ort (19|20|91|443)\b/.test(r.text)), JSON.stringify(open));
});

test("the quality of service lab: class maps typed without match-any pass the checks", () => {
  const def = lab("net-35-quality-of-service"), backend = freshBackend(def);
  const answer = {...def.answer, R2: def.answer.R2.replaceAll("class-map match-any ", "class-map ")};
  assert.notEqual(answer.R2, def.answer.R2);
  assert.deepEqual(applyConfig(answer, backend).refused, []);
  const open = runPracticeChecks(backend.exportSpec()).filter(r => r.status !== "done");
  assert.deepEqual(open.map(r => r.seen), []);
});

const qosOpen = change => {
  const def = lab("net-35-quality-of-service"), backend = freshBackend(def), R2 = change(def.answer.R2);
  assert.notEqual(R2, def.answer.R2);
  assert.deepEqual(applyConfig({...def.answer, R2}, backend).refused, []);
  return runPracticeChecks(backend.exportSpec()).filter(r => r.status !== "done").map(r => r.text);
};

test("the quality of service lab: a match-all class map with a second match line does not pass", () => {
  const open = qosOpen(a => a.replace("class-map match-any VOICE", "class-map VOICE").replace("match ip dscp ef", "match ip dscp ef\n       match protocol icmp"));
  assert.deepEqual(open, ["VOICE picks its packets"]);
});

test("the quality of service lab: a class map that also takes another mark does not pass", () => {
  const open = qosOpen(a => a.replace("match ip dscp ef", "match ip dscp ef cs3"));
  assert.deepEqual(open, ["VOICE picks its packets"]);
});

test("the quality of service lab: priority and bandwidth given to the wrong classes do not pass", () => {
  const open = qosOpen(a => a.replace("priority 16", "@").replace("bandwidth 16", "priority 16").replace("@", "bandwidth 16"));
  assert.deepEqual(open, ["Voice goes first, up to 16 kbit/s", "Ping is kept 16 kbit/s"]);
});
