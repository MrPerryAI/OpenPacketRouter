// The console refuses what a tunnel interface cannot have, in plain words, and keeps working.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const spec = () => ({version: 1, nodes: [{name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24"}}], links: []});
function lab() {
  const s = createSession(engineBackend(spec()), "R1");
  const run = (...lines) => lines.map(l => s.exec(l).output).join("\n");
  run("enable", "configure terminal", "interface tunnel0", "ip address 172.16.0.1 255.255.255.252");
  return run;
}

test("IPv6 commands are refused on a tunnel and the show commands keep working", () => {
  const run = lab();
  for (const line of ["ipv6 address 2001:db8::1/64", "ipv6 address fe80::1 link-local", "ipv6 ospf 1 area 0", "ipv6 traffic-filter X in"])
    assert.match(run(line), /^% IPv6 over a tunnel is not modeled yet/, line);
  const shown = run("end", "show running-config", "show ip interface brief", "show interfaces");
  assert.doesNotMatch(shown, /Cannot read|ipv6/);
  assert.match(shown, /172\.16\.0\.1/);
});

test("ip address dhcp is refused on a tunnel", () => {
  const run = lab();
  assert.match(run("ip address dhcp"), /^% .*a DHCP address needs Ethernet/);
  assert.match(run("end", "show running-config"), /ip address 172\.16\.0\.1 255\.255\.255\.252/);
});
