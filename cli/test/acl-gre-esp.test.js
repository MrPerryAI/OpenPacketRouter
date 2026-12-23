// Access-list rules for the protocols gre (47) and esp (50), by name or number.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const spec = () => ({version: 1, nodes: [{name: "R1", kind: "router", ifaces: {eth0: "10.1.0.1/24"}}], links: []});
function lab() {
  const backend = engineBackend(spec()), s = createSession(backend, "R1");
  return {backend, run: (...lines) => lines.map(l => s.exec(l).output).join("\n")};
}
const rules = (l, name) => l.backend.spec().nodes[0].acl.lists[name];

test("named lists take gre and esp by name or number and write the name", () => {
  const l = lab();
  assert.doesNotMatch(l.run("enable", "configure terminal", "ip access-list VPN", "permit gre 203.0.113.1 198.51.100.1", "deny 50 any any", "5 permit esp any any", "permit 47 any any"), /%/);
  assert.deepEqual(rules(l, "VPN").map(r => [r.action, r.proto]), [["permit", "esp"], ["permit", "gre"], ["deny", "esp"], ["permit", "gre"]]);
  assert.match(l.run("end", "show running-config"), /5 permit esp any any\n \d+ permit gre host 203\.0\.113\.1 host 198\.51\.100\.1/);
  assert.doesNotMatch(l.run("configure terminal", "ip access-list VPN", "no deny esp any any", "no permit 47 any any"), /%/);
  assert.equal(rules(l, "VPN").length, 2);
});

test("numbered extended lists take gre and esp", () => {
  const l = lab();
  assert.doesNotMatch(l.run("enable", "configure terminal", "access-list 101 permit gre host 203.0.113.1 host 198.51.100.1", "access-list 101 permit 50 any any", "access-list 101 deny esp any any"), /%/);
  assert.deepEqual(rules(l, "101").map(r => r.proto), ["gre", "esp", "esp"]);
  assert.match(l.run("end", "show running-config"), /access-list 101 permit gre host 203\.0\.113\.1 host 198\.51\.100\.1\naccess-list 101 permit esp any any/);
  assert.match(l.run("configure terminal", "access-list 101 permit gre any eq 5 any"), /%/, "gre has no ports");
});
