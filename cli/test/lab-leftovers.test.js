import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {loadDefs, freshBackend, prepare, applyConfig} from "../../tools/ccna-labs/lib.mjs";
import {createSession} from "../src/index.js";

const defs = await loadDefs();
const lab = id => defs.find(d => d.id.startsWith(id));
function solved(id, name, edit) {
  const d = lab(id), b = freshBackend(d), {sessions} = prepare(d, b);
  for (const config of [d.answer, edit]) if (config) assert.deepEqual(applyConfig(config, b, sessions).refused, []);
  const s = sessions[name] ?? createSession(b, name);
  s.exec("enable");
  return cmd => s.exec(cmd).output;
}

test("a trunk logs the remote native VLAN and its own", () => {
  const run = solved("srwe-03", "LOWER", {UPPER: "interface g0/1\n switchport trunk native vlan 1"});
  run("wait 65");
  assert.match(run("show logging"), /CDP-4-NATIVE_VLAN_MISMATCH: .*99\b.*\b1\b/);
});
test("a routed port has no native VLAN to mismatch", () => {
  const d = lab("srwe-20"), b = freshBackend(d), {sessions} = prepare(d, b);
  for (const config of [d.answer, {D1: "interface g1/0/1\n no switchport\n ip address 10.77.0.1 255.255.255.0", ACCESS: "interface fa0/23\n switchport mode access\n switchport access vlan 10"}])
    assert.deepEqual(applyConfig(config, b, sessions).refused, []);
  for (const name of ["D1", "ACCESS"]) {
    const s = sessions[name] ?? createSession(b, name); s.exec("enable"); if (name === "D1") s.exec("wait 130");
    const about = s.exec("show logging").output.split("\n").filter(l => /NATIVE_VLAN_MISMATCH/.test(l));
    assert.deepEqual(about.filter(l => /Ethernet1\/0\/1\b/.test(l)), [], name);
  }
});
test("ARP inspection statistics report live counters", () => {
  assert.match(solved("srwe-14", "SW1")("show ip arp inspection statistics"), /VLAN\s+Forwarded\s+Dropped\s+\d+\s+\d+\s+\d+/);
});
test("SNMP use is visible on the access list", () => {
  assert.match(solved("net-20", "R1")("show access-lists"), /10 .*used by SNMP/);
});
test("NetFlow exports point to the monitoring server", () => {
  assert.match(solved("net-20", "R1")("show ip flow export"), /version 9.*10\.90\.0\.10.*2055[\s\S]*[1-9]\d* datagrams/i);
});
test("the client lease identifies the WAN port and leased address", () => {
  assert.match(solved("net-26", "BRANCH")("show dhcp lease"), /GigabitEthernet0\/1.*100\.64\.0\.2.*bound/i);
});
test("the core lists the modules fitted to both replacement runs", () => {
  const out = solved("net-18", "CORE")("show interfaces transceiver");
  assert.match(out, /Gi1\/1\/2\s+1000BASE-LX/);
  assert.match(out, /Gi1\/1\/3\s+1000BASE-SX/);
});

for (const [id, section, pattern] of [
  ["itn-05", "tasks", /30 seconds/],
  ["itn-08", "practice", /default route/],
  ["net-09", "further", /refused/],
  ["srwe-19", "tasks", /few seconds/],
  ["net-20", "tasks", /one error/],
]) test(id + " explains what to expect", () => assert.match(JSON.stringify(lab(id)[section]), pattern));
const guide = id => readFileSync(new URL("../../docs/labs/" + id + ".md", import.meta.url), "utf8");
test("the home guide uses the name on the map", () => assert.doesNotMatch(guide("home-wireless-router"), /WRT1-(AP|LAN)/));
test("the client opens the site by name", () => assert.match(guide("dhcp-dns-web"), /Web Browser.*http:\/\//));
