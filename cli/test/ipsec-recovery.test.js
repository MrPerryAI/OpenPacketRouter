// The console side of recovery: reload, keepalives, port names, where a list is used, and ports without an address.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {loadDefs, applyConfig, startSpec} from "../../tools/ccna-labs/lib.mjs";

const def = (await loadDefs()).find(d => d.id === "ensa-15-ipsec-vpn");
function lab() {
  const backend = engineBackend(startSpec(def));
  assert.deepEqual(applyConfig(def.answer, backend).refused, []);
  const consoles = {};
  const run = (name, ...lines) => {
    if (!consoles[name]) { consoles[name] = createSession(backend, name); consoles[name].exec("enable"); }
    return lines.map(l => consoles[name].exec(l).output).join("\n");
  };
  return {run, backend};
}
const answered = out => /[1-9]\d* answered/.test(out);
const vpnUp = l => { l.run("HPC", "ping 10.15.2.10"); assert.ok(answered(l.run("HPC", "ping 10.15.2.10"))); };
const recovers = l => { for (let i = 0; i < 15; i++) { if (answered(l.run("HPC", "ping 10.15.2.10"))) return true; l.run("HPC", "wait 5"); } return false; };

test("the far router saves and reloads, this one clears its IPsec association: traffic brings the tunnel back", () => {
  const l = lab(); vpnUp(l);
  l.run("BRANCH", "write memory", "reload", "\n", "wait 30");
  l.run("HQ", "clear crypto sa");
  assert.ok(recovers(l));
});

test("crypto isakmp keepalive brings it back with no clearing, and is kept in the configuration", () => {
  const l = lab(); vpnUp(l);
  assert.doesNotMatch(l.run("HQ", "configure terminal", "crypto isakmp keepalive 10 2", "end"), /%/);
  assert.match(l.run("HQ", "show running-config"), /^crypto isakmp keepalive 10 2$/m);
  l.run("BRANCH", "write memory", "reload", "\n", "wait 30");
  assert.ok(recovers(l));
  assert.doesNotMatch(l.run("HQ", "configure terminal", "crypto isakmp keepalive 20 periodic", "end"), /%/);
  assert.match(l.run("HQ", "show running-config"), /^crypto isakmp keepalive 20 periodic$/m);
  l.run("HQ", "configure terminal", "no crypto isakmp keepalive", "end");
  assert.doesNotMatch(l.run("HQ", "show running-config"), /keepalive/);
});

test("an IKEv2 profile takes dpd", () => {
  const l = lab();
  assert.doesNotMatch(l.run("HQ", "configure terminal", "crypto ikev2 profile P", "dpd 10 2 on-demand", "end"), /%/);
  assert.match(l.run("HQ", "show running-config"), /^ dpd 10 2 on-demand$/m);
  assert.deepEqual(l.backend.spec().nodes.find(n => n.name === "HQ").crypto.ikev2.profiles.P.dpd, {interval: 10, retry: 2, mode: "on-demand"});
  l.run("HQ", "configure terminal", "crypto ikev2 profile P", "no dpd", "end");
  assert.doesNotMatch(l.run("HQ", "show running-config"), /dpd/);
});

test("access lists take the isakmp port names", () => {
  const l = lab();
  assert.doesNotMatch(l.run("HQ", "configure terminal", "ip access-list extended OUTSIDE", "permit udp any any:isakmp", "permit udp any any:non500-isakmp", "exit",
    "access-list 120 permit udp any any eq isakmp", "access-list 120 permit udp any eq non500-isakmp any", "end"), /%/);
  const shown = l.run("HQ", "show access-lists");
  assert.match(shown, /permit udp any any eq 500\b/); assert.match(shown, /permit udp any any eq 4500\b/); assert.match(shown, /permit udp any eq 4500 any\b/);
});

test("show access-lists says which crypto map or NAT rule uses a list", () => {
  const l = lab();
  const shown = l.run("HQ", "show access-lists");
  assert.match(shown, /^Extended access list 110 \(used by crypto map VPN 10\)$/m);
  assert.match(shown, /^Extended access list \S+ \(used by NAT\)$/m);
});

test("a crypto map and NAT are accepted on a port that has no address yet", () => {
  const l = lab();
  assert.doesNotMatch(l.run("BRANCH", "configure terminal", "interface s0/1/0", "crypto map VPN", "ip nat outside", "end"), /%/);
  const shown = l.run("BRANCH", "show running-config");
  assert.match(shown, /interface Serial0\/1\/0\n(?: .*\n)* crypto map VPN/);
  assert.match(shown, /interface Serial0\/1\/0\n(?: .*\n)* ip nat outside/);
});
