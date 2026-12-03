import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const spec = () => ({version: 1, nodes: [
  {name: "SW", kind: "switch", dhcpSnooping: {trusted: ["p1"]}},
  {name: "SRV", kind: "server", ifaces: {eth0: "10.0.0.1/24"}, services: {dhcp: {range: ["10.0.0.100", "10.0.0.110"], lease: 3600, router: "10.0.0.1"}}},
  {name: "PC1", kind: "host", ifaces: {eth0: "dhcp"}}, {name: "ATT", kind: "host", ifaces: {eth0: "10.0.0.77/24"}}],
  links: [["SRV:eth0", "SW:p1"], ["PC1:eth0", "SW:p2"], ["ATT:eth0", "SW:p3"]]});
const run = (s, cmds) => cmds.map(c => s.exec(c).output);
const sw = () => { const b = engineBackend(spec()); return {b, s: createSession(b, "SW", {mode: "priv"})}; };

test("show ip dhcp snooping binding: the client's address, VLAN, port and lease; JSON form", () => {
  const {s, b} = sw(); b.settle?.(3);
  const out = s.exec("show ip dhcp snooping binding").output;
  assert.match(out, /MAC address\s+IP address\s+Lease left \(s\)\s+Type\s+VLAN\s+Interface/);
  assert.match(out, /02:00:00:00:00:\w\w\s+10\.0\.0\.100\s+\d+\s+dhcp-snooping\s+1\s+p2/); assert.match(out, /Total number of bindings: 1/);
  assert.equal(JSON.parse(s.exec("show ip dhcp snooping binding | json").output).bindings[0].port, "p2");
});

test("commands set the spec and print back: snooping vlans, rate limit, ARP inspection vlan/trust/limit, ip verify source", () => {
  const {s, b} = sw();
  const out = run(s, ["configure terminal", "ip dhcp snooping vlan 1,10", "ip arp inspection vlan 1", "interface p1", "ip arp inspection trust", "exit", "interface p2", "ip dhcp snooping limit rate 20", "ip arp inspection limit rate 30", "ip verify source", "end"]);
  assert.deepEqual(out.filter(x => /^%/.test(x)), []);
  assert.deepEqual(b.spec().nodes[0].dhcpSnooping, {trusted: ["p1"], vlans: [1, 10], rateLimit: {p2: 20}, arpInspection: {vlans: [1], trusted: ["p1"], limit: {p2: 30}}, ipSourceGuard: ["p2"]});
  const cfg = s.exec("show running-config").output;
  for (const l of ["ip dhcp snooping vlan 1,10", "ip arp inspection vlan 1", " ip arp inspection trust", " ip dhcp snooping limit rate 20", " ip arp inspection limit rate 30", " ip verify source"]) assert.ok(cfg.includes(l), l);
  run(s, ["configure terminal", "no ip dhcp snooping vlan 10", "no ip dhcp snooping vlan 1"]);
  assert.match(s.exec("no ip dhcp snooping vlan 1").output, /would leave no VLAN/);
});

test("refusals: everything needs snooping on; snooping cannot go off while ARP inspection or source guard need it; trusted ports have no source guard", () => {
  const b = engineBackend({...spec(), nodes: spec().nodes.map(n => { if (n.name === "SW") { const {dhcpSnooping, ...r} = n; return r; } return n; })}), s = createSession(b, "SW", {mode: "priv"});
  s.exec("configure terminal"); s.exec("interface p2");
  assert.match(s.exec("ip verify source").output, /Turn DHCP snooping on first/); assert.match(s.exec("ip arp inspection trust").output, /Turn DHCP snooping on first/);
  s.exec("exit"); assert.match(s.exec("ip arp inspection vlan 1").output, /Turn DHCP snooping on first/);
  s.exec("ip dhcp snooping"); s.exec("ip arp inspection vlan 1"); s.exec("interface p2"); s.exec("ip verify source"); s.exec("ip dhcp snooping trust");
  assert.match(s.exec("ip dhcp snooping trust").output, /untrusted ports/); s.exec("exit");
  assert.match(s.exec("no ip dhcp snooping").output, /Remove these first.*ip arp inspection vlan.*ip-verify-source on p2/);
  s.exec("no ip arp inspection vlan 1"); s.exec("interface p2"); s.exec("no ip verify source"); s.exec("exit");
  assert.equal(s.exec("no ip dhcp snooping").output, "");
});

test("show ip arp inspection / interfaces / verify source: live counters and the permitted sources", () => {
  const b = engineBackend(spec()), s = createSession(b, "SW", {mode: "priv"});
  run(s, ["configure terminal", "ip arp inspection vlan 1", "interface p1", "ip arp inspection trust", "exit", "interface p2", "ip verify source", "interface p3", "ip verify source", "end"]);
  const att = createSession(b, "ATT", {mode: "priv"}); att.exec("ping 10.0.0.1");
  const out = s.exec("show ip arp inspection").output;
  assert.match(out, /Dynamic ARP inspection is on for VLAN 1/); assert.match(out, /1\s+\d+\s+[1-9]\d*\s*$/m, "ATT's ARP was dropped");
  const ifs = s.exec("show ip arp inspection interfaces").output; assert.match(ifs, /p1\s+trusted\s+none/); assert.match(ifs, /p2\s+untrusted\s+15/);
  const v = s.exec("show ip verify source").output;
  assert.match(v, /p2\s+ip\s+active\s+10\.0\.0\.100\s+1/); assert.match(v, /p3\s+ip\s+active\s+deny-all/);
});
