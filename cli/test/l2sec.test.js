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

test("static ARP access lists: arp access-list, ip arp inspection filter, shows, running-config round trip, and the engine acts on them", () => {
  const {s, b} = sw();
  const out = run(s, ["configure terminal", "arp access-list HOSTS", "permit ip host 10.0.0.77 mac host 0200.0000.0099", "deny ip host 10.0.0.1 mac any", "permit ip any mac any", "exit",
    "ip arp inspection vlan 1", "ip arp inspection filter HOSTS vlan 1 static", "interface p1", "ip arp inspection trust", "end"]);
  assert.deepEqual(out.filter(x => /^%/.test(x)), []);
  assert.deepEqual(b.spec().nodes[0].dhcpSnooping.arpInspection, {vlans: [1], trusted: ["p1"],
    acls: {HOSTS: [{action: "permit", ip: "10.0.0.77", mac: "02:00:00:00:00:99"}, {action: "deny", ip: "10.0.0.1", mac: "any"}, {action: "permit", ip: "any", mac: "any"}]}, filters: {1: {acl: "HOSTS", static: true}}});
  const cfg = s.exec("show running-config").output;
  assert.match(cfg, /arp access-list HOSTS\n permit ip host 10\.0\.0\.77 mac host 0200\.0000\.0099\n deny ip host 10\.0\.0\.1 mac any\n permit ip any mac any\n/);
  assert.match(cfg, /ip arp inspection filter HOSTS vlan 1 static/);
  assert.ok(cfg.indexOf("arp access-list HOSTS") < cfg.indexOf("ip arp inspection filter"), "the list is defined before the filter that names it");
  const show = s.exec("show arp access-list").output;
  assert.match(show, /ARP access list HOSTS, used by VLAN 1 \(static\)/); assert.match(show, /10 permit ip host 10\.0\.0\.77 mac host 0200\.0000\.0099/);
  assert.equal(JSON.parse(s.exec("show arp access-list HOSTS | json").output).arpAccessLists[0].entries.length, 3);
  assert.match(s.exec("show arp access-list NOPE").output, /No ARP access list named NOPE/);
  assert.match(s.exec("show ip arp inspection").output, /VLAN 1: ARP access list HOSTS \(static/);
  // round trip: the printed text rebuilds the same node
  const r = engineBackend({...spec(), nodes: spec().nodes.map(n => n.name === "SW" ? {name: "SW", kind: "switch"} : n)}), rs = createSession(r, "SW", {mode: "config"});
  for (const l of cfg.split("\n")) if (!/^\s*(!|end$)/.test(l) && /^(ip dhcp snooping|arp access|\s*permit|\s*deny|ip arp|interface p1|\s*ip arp inspection trust|\s*ip dhcp snooping trust)/.test(l)) assert.ok(!rs.exec(l.trim()).output.startsWith("%"), l);
  assert.deepEqual(r.spec().nodes[0].dhcpSnooping.arpInspection, b.spec().nodes[0].dhcpSnooping.arpInspection);
  // refusals say why
  const c = createSession(b, "SW", {mode: "config"});
  assert.match(c.exec("no ip dhcp snooping").output, /arp access-list|ip arp inspection vlan/);
  assert.deepEqual(run(c, ["no ip arp inspection filter HOSTS vlan 1 static", "arp access-list HOSTS", "no permit ip any mac any"]).filter(x => /^%/.test(x)), []);
  assert.equal(b.spec().nodes[0].dhcpSnooping.arpInspection.acls.HOSTS.length, 2); assert.equal(b.spec().nodes[0].dhcpSnooping.arpInspection.filters, undefined);
  assert.match(c.exec("no permit ip any mac any").output, /No entry like that/);   // (still inside the list)
  // a list that a VLAN still uses can be deleted, as on real gear: the filter stays and refers to nothing
  const d = createSession(b, "SW", {mode: "config"});
  assert.deepEqual(run(d, ["ip arp inspection filter HOSTS vlan 1 static"]).filter(x => /^%/.test(x)), []);
  assert.match(d.exec("no arp access-list HOSTS").output, /deleted but VLAN 1 still names it.*matches nothing/);
  assert.deepEqual(b.spec().nodes[0].dhcpSnooping.arpInspection.filters, {1: {acl: "HOSTS", static: true}}); assert.equal(b.spec().nodes[0].dhcpSnooping.arpInspection.acls, undefined);
  const after = s.exec("show running-config").output; assert.match(after, /ip arp inspection filter HOSTS vlan 1 static/); assert.doesNotMatch(after, /arp access-list HOSTS/);
  assert.match(s.exec("show arp access-list").output, /ARP access list HOSTS, used by VLAN 1 \(static\)[\s\S]*not defined: it matches nothing/);
  assert.match(s.exec("show ip arp inspection").output, /VLAN 1: ARP access list HOSTS \(not defined: matches nothing\) \(static/);
  assert.match(d.exec("ip arp inspection filter NOPE vlan 5").output, /does not exist \(yet\)/);
  // the printed text still replays (the filter line alone is accepted)
  const r2 = engineBackend({...spec(), nodes: spec().nodes.map(n => n.name === "SW" ? {name: "SW", kind: "switch"} : n)}), rs2 = createSession(r2, "SW", {mode: "config"});
  for (const l of after.split("\n")) if (/^(ip dhcp snooping|ip arp inspection filter)/.test(l)) assert.ok(!rs2.exec(l.trim()).output.startsWith("%"), l);
  assert.deepEqual(r2.spec().nodes[0].dhcpSnooping.arpInspection.filters, {1: {acl: "HOSTS", static: true}});
});
