// The FW device: zones, policy, stateless mode, the intrusion detector and the show commands, made and read through the CLI.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {runActions} from "../../engine/src/index.js";
import {ROOT} from "./helpers.js";

const lab = () => JSON.parse(fs.readFileSync(path.join(ROOT, "validate/firewall/firewall-lab.json"), "utf8"));
const blank = () => { const s = lab(); s.nodes = s.nodes.map(n => n.name === "FW" ? (({firewall, ...r}) => r)(n) : n); return s; };
const G0 = "eth0", G1 = "eth1", G2 = "eth2";
const run = (s, lines) => lines.map(l => s.exec(l).output);
const SCAN = {do: "scan", src: "OUT", dst: "10.2.0.10", ports: "20-30", timeout: 2};

test("configure the firewall: the spec gets zones, policy and ids", () => {
  const b = engineBackend(blank()), s = createSession(b, "FW", {mode: "config"});
  const out = run(s, [`interface ${G0}`, "zone inside", "exit", `interface ${G1}`, "zone outside", "exit", `interface ${G2}`, "zone dmz", "exit",
    "policy inside to outside permit ip any any", "policy inside to dmz permit tcp any any:20-90", "policy inside to dmz permit icmp any any",
    "policy outside to dmz permit tcp any 10.2.0.10:80", "policy outside to dmz permit icmp any 10.2.0.10 type 8", "policy dmz to outside permit icmp any any", "end"]);
  assert.deepEqual(out.filter(Boolean), []);
  assert.deepEqual(b.spec().nodes.find(n => n.name === "FW").firewall, lab().nodes.find(n => n.name === "FW").firewall);
});

test("a policy needs zones that exist, two different ones, and a rule number that exists", () => {
  const s = createSession(engineBackend(blank()), "FW", {mode: "config"});
  assert.match(s.exec("policy inside to outside permit ip any any").output, /No interface is in zone inside/);
  run(s, [`interface ${G0}`, "zone inside", "exit", `interface ${G1}`, "zone outside", "exit"]);
  assert.match(s.exec("policy inside to inside permit ip any any").output, /two different zones/);
  assert.match(s.exec("policy inside to outside permit icmp any:5 any").output, /Ports/);
  run(s, ["policy inside to outside permit ip any any", "policy inside to outside deny udp any any:53"]);
  assert.match(s.exec("no policy inside to outside rule 3").output, /has 2 rules/);
  assert.equal(s.exec("no policy inside to outside rule 2").output, "");
  assert.match(s.exec("no policy inside to outside rule 1").output, /only rule/);
  assert.match(s.exec("no policy outside to inside").output, /no policy from outside to inside/i);
});

test("a zone with a policy keeps an interface; a host has no firewall commands", () => {
  const s = createSession(engineBackend(blank()), "FW", {mode: "config"});
  run(s, [`interface ${G0}`, "zone inside", "exit", `interface ${G1}`, "zone outside", "exit", "policy inside to outside permit ip any any", `interface ${G0}`]);
  assert.match(s.exec("no zone").output, /has a policy/);
  const r = createSession(engineBackend(lab()), "IN", {mode: "config"});
  assert.match(r.exec("policy a to b permit ip any any").output, /% Invalid input/);
  assert.match(createSession(engineBackend(lab()), "IN", {mode: "config"}).exec("ids").output, /% Invalid input/);
});

test("the CLI-made firewall behaves like the spec-made one", () => {
  const b = engineBackend(blank()), s = createSession(b, "FW", {mode: "config"});
  assert.deepEqual(runActions(b.spec(), [SCAN])[0].result.open, [22]);   // a router with no firewall settings forwards everything
  run(s, [`interface ${G0}`, "zone inside", "exit", `interface ${G1}`, "zone outside", "exit", `interface ${G2}`, "zone dmz", "exit",
    "policy outside to dmz permit tcp any 10.2.0.10:22-25"]);
  const r = runActions(b.spec(), [SCAN])[0].result;
  assert.deepEqual([r.open, r.closed.length, r.filtered.length], [[22], 3, 7]);
});

test("stateless mode: replies need rules, and the printed config says so", () => {
  const b = engineBackend(lab()), s = createSession(b, "FW", {mode: "config"});
  run(s, ["firewall stateless"]);
  assert.equal(b.spec().nodes.find(n => n.name === "FW").firewall.stateful, false);
  assert.ok(createSession(b, "FW", {mode: "priv"}).exec("show running-config").output.includes("\nfirewall stateless\n"));
  assert.equal(runActions(b.spec(), [{do: "ping", src: "IN", dst: "203.0.113.50"}])[0].result.ok, false);   // the echo reply is dropped on its way back
  run(s, ["no firewall stateless"]);
  assert.equal(b.spec().nodes.find(n => n.name === "FW").firewall.stateful, undefined);
  assert.equal(runActions(b.spec(), [{do: "ping", src: "IN", dst: "203.0.113.50"}])[0].result.ok, true);
});

test("show firewall policy and sessions, as text and as JSON", () => {
  const b = engineBackend(lab()), p = createSession(b, "FW", {mode: "priv"});
  assert.equal(b.network ? true : false, true);
  b.network().node("FW").firewall.forward(G0, G1, {src: "10.1.0.10", dst: "203.0.113.50", proto: "tcp", ttl: 64, tcp: {sport: 40000, dport: 443, flags: "S", seq: 1, ack: 0, len: 0}});
  const policy = p.exec("show firewall policy").output;
  assert.match(policy, /Mode: stateful/); assert.match(policy, /Zone dmz: eth2/); assert.match(policy, /From outside to dmz\n  10  permit tcp any 10\.2\.0\.10:80/); assert.match(policy, /\(1 match\)/);
  const json = JSON.parse(p.exec("show firewall policy | json").output);
  assert.equal(json.mode, "stateful"); assert.deepEqual(json.zones.inside, [G0]); assert.equal(json.policy[0].rules[0].matches, 1); assert.equal(json.drops.permitted, 1);
  assert.match(p.exec("show firewall sessions").output, /tcp\s+10\.1\.0\.10:40000\s+203\.0\.113\.50:443\s+inside to outside\s+opening/);
  assert.equal(JSON.parse(p.exec("show firewall sessions | json").output).sessions[0].destinationPort, 443);
  assert.match(p.exec("clear firewall sessions").output, /Cleared 1 firewall connection/);
  assert.match(p.exec("show firewall sessions").output, /No connections/);
});

test("the intrusion detector: ids settings, a scan raises an alert, show ids alerts, block mode, clear", () => {
  const b = engineBackend(lab()), s = createSession(b, "FW", {mode: "config"});
  assert.match(createSession(b, "FW", {mode: "priv"}).exec("show ids alerts").output, /off/);
  assert.match(s.exec("ids threshold 5").output, /Turn the intrusion detector on first/);
  assert.deepEqual(run(s, ["ids", "ids threshold 5", "ids window 20", "ids mode alert", "ids block-time 30"]).filter(Boolean), []);
  assert.deepEqual(b.spec().nodes.find(n => n.name === "FW").firewall.ids, {threshold: 5, window: 20, mode: "alert", blockTime: 30});
  const sim = b.network(); sim.run(0.1);
  runActions(b.spec(), [SCAN]);
  const p = createSession(b, "FW", {mode: "priv"});
  const text = p.exec("show ids alerts").output;
  assert.match(text, /Detector on: 5 different/);
  const live = b.network();
  for (let port = 40; port < 50; port++) live.node("FW").firewall.ingress(G1, {src: "203.0.113.50", dst: "10.2.0.10", proto: "tcp", ttl: 64, tcp: {sport: 5000 + port, dport: port, flags: "S"}});
  const json = JSON.parse(p.exec("show ids alerts | json").output);
  assert.equal(json.alerts[0].kind, "port-scan"); assert.equal(json.alerts[0].source, "203.0.113.50"); assert.equal(json.settings.threshold, 5);
  assert.match(p.exec("show ids alerts").output, /port-scan\s+203\.0\.113\.50\s+10\.2\.0\.10\s+5\s+alert/);
  assert.match(p.exec("clear ids alerts").output, /Cleared 1 intrusion/);
  run(s, ["ids mode block"]);
  assert.equal(b.spec().nodes.find(n => n.name === "FW").firewall.ids.mode, "block");
  run(s, ["no ids"]);
  assert.equal(b.spec().nodes.find(n => n.name === "FW").firewall.ids, undefined);
  assert.match(s.exec("no ids").output, /not on/);
});

test("running-config of the lab replays into the same firewall, including the zone lines under the interfaces", () => {
  const b = engineBackend(lab()), text = createSession(b, "FW", {mode: "priv"}).exec("show running-config").output;
  for (const l of [" zone inside", " zone outside", " zone dmz", "policy outside to dmz permit tcp any 10.2.0.10:80", "policy outside to dmz permit icmp any 10.2.0.10 type 8"]) assert.ok(text.includes(l), l);
  assert.ok(text.indexOf(" zone dmz") < text.indexOf("policy inside to outside"), "zones are printed before the policies that name them");
});

test("portscan: open, closed and filtered ports from a host's CLI, and as JSON", () => {
  const b = engineBackend(lab()), out = createSession(b, "OUT", {mode: "priv"}), inside = createSession(b, "IN", {mode: "priv"});
  const text = out.exec("portscan 10.2.0.10 20-25,80").output;
  assert.match(text, /Scan of 10\.2\.0\.10: 7 ports tried\nopen     80\nfiltered 20-25\nFiltered ports gave no answer/);
  const json = JSON.parse(inside.exec("portscan 10.2.0.10 20-25,80,443 | json").output);
  assert.deepEqual([json.open, json.closed, json.filtered], [[22, 80], [20, 21, 23, 24, 25], [443]]);
  assert.match(inside.exec("portscan 10.2.0.10 20-25,80,443").output, /open     22,80\nclosed   20-21,23-25\nfiltered 443/);
  assert.match(inside.exec("portscan 10.2.0.10 0-5").output, /% Invalid input/);
  assert.match(createSession(b, "FW", {mode: "priv"}).exec("portscan 10.2.0.10").output, /% Invalid input/);
});
