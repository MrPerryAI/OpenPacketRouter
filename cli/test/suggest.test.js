import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {engineBackend} from "../src/backends/engine.js";
import {createSession} from "../src/index.js";
import {suggestChecks, runPracticeChecks} from "../src/checks.js";

for (const [id, kind] of Object.entries({
  "srwe-02-vlans":"access", "srwe-03-trunks":"trunk", "srwe-08-etherchannel":"port",
  "srwe-10-dhcpv4-server":"address", "ensa-01-ospf-single-area":"neighbor",
  "ensa-13-ebgp-basics":"route", "ensa-03-standard-acl":"blocked"
})) test("suggestions for " + id, () => {
  const read = file => fs.readFileSync(new URL("../../examples/" + id + "/" + file, import.meta.url), "utf8");
  const {spec} = JSON.parse(read(id + ".opr"));
  const backend = engineBackend(structuredClone(spec));
  const parts = read("answer.cfg").split(/^! ===== (\S+) =====$/m);
  for (let i = 1; i < parts.length; i += 2) {
    const session = createSession(backend, parts[i], {mode:"config"});
    for (const line of parts[i+1].split("\n").map(x => x.trim()).filter(Boolean))
      if (!line.startsWith("!")) session.exec(line);
  }
  const answer = backend.exportSpec(), before = structuredClone(answer);
  const checks = suggestChecks(answer);
  const peers = checks.filter(c => c.type === "neighbor").map(c => [c.protocol, ...[c.device, c.neighbor].sort()].join(" "));
  assert.equal(new Set(peers).size, peers.length);
  assert.equal(new Set(checks.map(c => c.text)).size, checks.length);
  for (const c of checks) if (c.type === "ping")
    assert.equal(c.text, c.from + (c.reach === false ? " cannot ping " : " can ping ") + c.to);
  assert.deepEqual(answer, before);
  assert.deepEqual(checks, suggestChecks(answer));
  assert.ok(checks.length <= 50 && checks.some(c => kind === "blocked" ? c.reach === false : c.type === kind), JSON.stringify(checks));
  assert.ok(runPracticeChecks({...answer, checks}).every(r => r.status === "done"));
  assert.ok(runPracticeChecks({...spec, checks}).some(r => r.status === "no"));
});

test("services must answer and hosts sharing a subnet need no ping", () => {
  const spec = {nodes: [
    {name:"PC", kind:"host", ifaces:{eth0:"10.0.0.1/24"}},
    {name:"Web", kind:"server", ifaces:{eth0:"10.0.0.2/24"},
      services:{tcp:{80:"http"}, http:{"/":"Welcome"}, dns:{"web.lab":"10.0.0.2"}}}
  ], links:[["PC:eth0","Web:eth0"]]};
  assert.deepEqual(suggestChecks(spec).map(c => c.type), ["web", "lookup"]);
  assert.deepEqual(suggestChecks(spec, {cut:new Set([0])}), []);
});

test("one ping per subnet pair, learned neighbors and gateway roles", () => {
  const sample = name => suggestChecks(JSON.parse(fs.readFileSync(new URL("../../examples/" + name + "/spec.json", import.meta.url))));
  assert.equal(sample("ipv6-basics").filter(c => c.type === "ping").length, 1);
  assert.ok(sample("eigrp-failover").some(c => c.type === "neighbor" && c.protocol === "eigrp"));
  assert.ok(sample("hsrp-gateway").some(c => c.type === "hsrp" && c.state === "active"));
});

test("a large network offers at most fifty verified checks", () => {
  const hosts = Array.from({length: 51}, (_, i) => ({kind: "host", name: "PC" + i, ifaces: {eth0: `10.0.0.${i + 1}/24`}}));
  const spec = {nodes: [{kind: "switch", name: "SW"}, ...hosts],
    links: hosts.map((h, i) => [h.name + ":eth0", "SW:p" + (i + 1)])};
  assert.deepEqual(suggestChecks(spec), []);
  spec.nodes[0].vlans = Object.fromEntries(hosts.map((_, i) => ["p" + (i + 1), {access:10}]));
  const checks = suggestChecks(spec);
  assert.equal(checks.length, 50);
  assert.ok(runPracticeChecks({...spec, checks}).every(r => r.status === "done"));
});

test("home router parts stay hidden even on configured VLANs", () => {
  const spec = JSON.parse(fs.readFileSync(new URL("../../examples/home-wireless-router/spec.json", import.meta.url)));
  spec.nodes.find(n => n.name === "WRT1-LAN").vlans = {"FastEthernet0/1":{access:10}};
  const checks = suggestChecks(spec);
  assert.ok(checks.length);
  assert.doesNotMatch(JSON.stringify(checks), /WRT1-(LAN|AP)/);
});
