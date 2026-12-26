// IPv4 access lists: ip access-list / permit / deny / ip access-group, show access-lists, the spec they make, the Linux rendering.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {linuxCommands} from "../src/backends/linux.js";
import {runActions} from "../../engine/src/index.js";
import {ROOT} from "./helpers.js";

const spec = () => JSON.parse(fs.readFileSync(path.join(ROOT, "examples/acl-lab/spec.json"), "utf8"));
const blank = () => { const s = spec(); s.nodes = s.nodes.map(n => n.name === "R" ? (({acl, ...r}) => r)(n) : n); return s; };
const run = (s, lines) => lines.map(l => s.exec(l).output);

test("configure a list and apply it: the spec gets acl.lists and acl.bind", () => {
  const b = engineBackend(blank()), s = createSession(b, "R", {mode: "config"});
  const out = run(s, ["ip access-list WEB", "permit tcp 10.1.0.0/24 10.2.0.10:80", "permit icmp any any type 8", "deny udp any any:9000-9100", "exit",
    "interface eth0", "ip access-group WEB in", "end"]);
  assert.deepEqual(out.filter(Boolean), []);
  assert.deepEqual(b.spec().nodes.find(n => n.name === "R").acl, {
    lists: {WEB: [{action: "permit", proto: "tcp", src: "10.1.0.0/24", dst: "10.2.0.10", dport: 80}, {action: "permit", proto: "icmp", icmpType: 8},
      {action: "deny", proto: "udp", dport: "9000-9100"}]},
    bind: {eth0: {in: "WEB"}}});
});

test("the lists change what the engine does", () => {
  const b = engineBackend(blank()), s = createSession(b, "R", {mode: "config"});
  const ping = [{do: "ping", src: "A", dst: "10.2.0.10"}];
  assert.equal(runActions(b.spec(), ping)[0].result.ok, true);
  run(s, ["ip access-list ONLY-UDP", "permit udp any any", "exit", "interface eth0", "ip access-group ONLY-UDP in"]);
  assert.equal(runActions(b.spec(), ping)[0].result.error, "administratively prohibited");
});

test("mistakes are refused with a message", () => {
  const b = engineBackend(blank()), s = createSession(b, "R", {mode: "config"});
  s.exec("interface eth0");
  assert.equal(s.exec("ip access-group NOPE in").output, "", "a list that does not exist yet is accepted (the interface permits everything until it exists)");
  assert.deepEqual(b.spec().nodes.find(n => n.name === "R").acl.bind, {eth0: {in: "NOPE"}});
  s.exec("no ip access-group in");
  s.exec("exit"); s.exec("ip access-list L");
  assert.match(s.exec("permit ip any any:80").output, /only work with tcp and udp/);
  assert.match(s.exec("permit tcp any any:70000").output, /%/);
  assert.match(s.exec("permit tcp any any:90-80").output, /%/);
  assert.match(s.exec("no rule 3").output, /0 rules/);
  s.exec("permit ip any any"); s.exec("exit"); s.exec("interface eth0"); s.exec("ip access-group L out"); s.exec("exit");
  assert.equal(s.exec("no ip access-list L").output, "", "deleting an applied list is allowed: the interface then permits everything");
  assert.deepEqual(b.spec().nodes.find(n => n.name === "R").acl.bind, {eth0: {out: "L"}});
  assert.match(createSession(b, "A", {mode: "config"}).exec("ip access-list X").output, /%/);   // hosts have no access lists
});

test("no rule N removes one rule; show access-lists numbers them; | json is data", () => {
  const b = engineBackend(spec()), s = createSession(b, "R", {mode: "config"});
  s.exec("ip access-list TO-SERVERS"); assert.equal(s.exec("no rule 1").output, "");
  const p = createSession(b, "R", {mode: "priv"});
  const text = p.exec("show access-lists TO-SERVERS").output;
  assert.match(text, /Extended access list TO-SERVERS \(applied out on eth1\)/); assert.match(text, /20  permit ip any any/); assert.match(text, /implicit deny/);
  const j = JSON.parse(p.exec("show access-lists | json").output).accessLists;
  assert.deepEqual(j.map(l => l.name), ["FROM-LAN", "TO-SERVERS", "TO-LAN"]);
  assert.deepEqual(j[1].rules.map(r => [r.number, r.seq]), [[1, 20]]); assert.deepEqual(j[1].applied, [{interface: "eth1", direction: "out"}]);
  assert.match(p.exec("show access-lists NOPE").output, /No access list named NOPE/);
});

test("Linux rendering: nftables rules on iifname/oifname with the implicit deny", () => {
  const b = engineBackend(spec()), cmds = linuxCommands(b.getConfig("R"), {kind: "router"}).filter(c => c.startsWith("nft"));
  assert.ok(cmds.some(c => c.includes("hook prerouting")) && cmds.some(c => c.includes("hook forward")));
  assert.ok(cmds.includes('nft add rule ip opr_acl acl_in iifname "eth0" ip daddr 10.2.0.10 udp dport 53 accept'), cmds.join("\n"));
  assert.ok(cmds.includes('nft add rule ip opr_acl acl_in iifname "eth0" icmp type 8 ip saddr 10.1.0.0/24 ip daddr 10.2.0.0/24 accept'), cmds.join("\n"));
  assert.ok(cmds.includes('nft add rule ip opr_acl acl_out oifname "eth1" udp dport 9000-9100 reject with icmp type admin-prohibited'));
  assert.ok(cmds.includes('nft add rule ip opr_acl acl_out oifname "eth1" reject with icmp type admin-prohibited'));
  assert.deepEqual(linuxCommands(b.getConfig("A"), {kind: "host"}).filter(c => c.startsWith("nft")), []);
});

test("sequence numbers: insert with NN, no NN, resequence; the running config shows numbers only when they are not 10, 20, ...", () => {
  const b = engineBackend(blank()), s = createSession(b, "R", {mode: "config"});
  const lines = ["ip access-list extended L", "permit tcp any any:80", "deny udp any any", "permit icmp any any", "15 deny tcp any any:23", "exit"];
  assert.deepEqual(run(s, lines).filter(Boolean), []);
  const R = () => b.spec().nodes.find(n => n.name === "R").acl.lists.L;
  assert.deepEqual(R().map(r => r.seq), [10, 15, 20, 30]);
  assert.deepEqual(R().map(r => r.action + (r.dport ?? "")), ["permit80", "deny23", "deny", "permit"]);
  assert.match(s.exec("do show running-config").output, /ip access-list extended L\n 10 permit tcp any any eq 80\n 15 deny tcp any any eq 23\n 20 deny udp any any\n 30 permit icmp any any/);
  s.exec("ip access-list extended L");
  assert.match(s.exec("15 permit ip any any").output, /already used/);
  assert.equal(s.exec("no 15").output, "");
  assert.match(s.exec("no 15").output, /No rule with sequence number 15/);
  assert.deepEqual(R().map(r => r.seq), [undefined, undefined, undefined], "10, 20, 30 are plain again: no numbers in the spec");
  s.exec("exit");
  assert.equal(s.exec("ip access-list resequence L 100 5").output, "");
  assert.deepEqual(R().map(r => r.seq), [100, 105, 110]);
  assert.equal(s.exec("ip access-list resequence L 10 10").output, "");
  assert.deepEqual(R().map(r => r.seq), [undefined, undefined, undefined], "10, 20, 30 are the plain numbers again");
  assert.match(s.exec("ip access-list resequence NOPE 10 10").output, /No access list/);
  assert.match(s.exec("ip access-list resequence L 2147483647 10").output, /pass 2147483647/);
});

test("an appended rule after a deletion takes the next free number; show access-lists prints sequence numbers and (N matches)", () => {
  const b = engineBackend(spec()), p = createSession(b, "R", {mode: "priv"});
  assert.match(p.exec("show access-lists FROM-LAN").output, /\n  10  permit udp any host 10.2.0.10 eq 53\n  20  /);
  createSession(b, "A", {mode: "priv"}).exec("ping 10.2.0.10 repeat 1");
  const out = p.exec("show access-lists FROM-LAN").output;
  assert.match(out, /50  permit icmp 10.1.0.0 0.0.0.255 10.2.0.0 0.0.0.255 echo \(1 match\)/);
  assert.match(out, /10  permit udp .*53\n/, "a rule nothing matched shows no count");
  const j = JSON.parse(p.exec("show access-lists FROM-LAN | json").output).accessLists[0];
  assert.deepEqual(j.rules.map(r => r.matches), [0, 0, 0, 0, 1]);
  assert.match(p.exec("clear access-list counters NOPE").output, /No access list named NOPE/);
  assert.match(p.exec("clear access-list counters").output, /Cleared the match counters of 3 rules/);
  assert.doesNotMatch(p.exec("show access-lists").output, /matche?s?\)/);
});

test("routed ports (no switchport): address, show ip interface brief, route, ping, ACL, and back with switchport", () => {
  const sp = {version: 1, name: "t", nodes: [
    {name: "A", kind: "host", ifaces: {eth0: "10.0.1.10/24"}, gw: "10.0.1.1"}, {name: "SW", kind: "switch"},
    {name: "B", kind: "host", ifaces: {eth0: "10.0.2.10/24"}, gw: "10.0.2.1"}], links: [["A:eth0", "SW:p1", 1], ["SW:p2", "B:eth0", 1]]};
  const b = engineBackend(sp), s = createSession(b, "SW", {mode: "config"});
  assert.match(s.exec("ip address 10.0.1.1 255.255.255.0").output, /./, "no interface selected yet");
  s.exec("interface p1");
  assert.match(s.exec("ip address 10.0.1.1 255.255.255.0").output, /routed port/, "a switching port takes no address: no switchport first");
  assert.equal(s.exec("no switchport").output, "");
  assert.equal(s.exec("no switchport").output, "", "saying it again is silent, so a saved configuration pastes back");
  assert.match(s.exec("switchport mode access").output, /routed port/);
  assert.equal(s.exec("ip address 10.0.1.1 255.255.255.0").output, "");
  s.exec("exit"); s.exec("interface p2"); s.exec("no switchport"); s.exec("ip address 10.0.2.1/24"); s.exec("exit");
  assert.deepEqual(b.spec().nodes.find(n => n.name === "SW").ifaces, {p1: "10.0.1.1/24", p2: "10.0.2.1/24"});
  const p = createSession(b, "SW", {mode: "priv"});
  assert.match(p.exec("show running-config").output, /interface p1\n no switchport\n ip address 10.0.1.1 255.255.255.0/);
  assert.match(p.exec("show ip interface brief").output, /p1\s+10\.0\.1\.1\/24\s+manual\s+up\s+up/);
  assert.match(p.exec("show ip route").output, /10\.0\.2\.0\/24 on p2/);
  assert.match(createSession(b, "A", {mode: "priv"}).exec("ping 10.0.2.10").output, /4 answered/);
  s.exec("ip access-list DENY-ICMP"); s.exec("deny icmp any any"); s.exec("permit ip any any"); s.exec("exit");
  s.exec("interface p1"); assert.equal(s.exec("ip access-group DENY-ICMP in").output, ""); s.exec("exit");
  assert.match(createSession(b, "A", {mode: "priv"}).exec("ping 10.0.2.10").output, /administratively prohibited|0 answered/);
  assert.match(p.exec("show access-lists DENY-ICMP").output, /10  deny icmp any any \(\d+ match/);
  s.exec("interface p1"); assert.equal(s.exec("switchport").output, "");
  assert.equal(s.exec("switchport").output, "");
  assert.equal(s.exec("switchport mode access").output, "");
  assert.equal(b.spec().nodes.find(n => n.name === "SW").ifaces?.p1, undefined);
  assert.equal(b.spec().nodes.find(n => n.name === "SW").acl?.bind?.p1, undefined, "switchport removes the interface's L3 settings, ACL binding included");
});

test("a port 21 deny interrupts FTP and blocks a new login", () => {
  const network = blank();
  network.nodes.find(n => n.name === "S").services.ftp = {users: {ann: "demo"}};
  const b = engineBackend(network), pc = createSession(b, "A"), router = createSession(b, "R", {mode: "config"});
  run(pc, ["ftp 10.2.0.10", "ann", "demo"]);
  assert.equal(pc.prompt().trim(), "ftp>");
  assert.deepEqual(run(router, ["ip access-list BLOCK", "deny tcp any any:21", "permit ip any any", "exit",
    "interface eth0", "ip access-group BLOCK in", "end"]).filter(Boolean), []);
  assert.match(pc.exec("dir").output, /timed out|unreachable|closed/);
  assert.equal(pc.prompt(), "A>");
  assert.match(pc.exec("ftp 10.2.0.10").output, /timed out|unreachable/);
  assert.equal(pc.prompt(), "A>");
});
test("a data connection that is refused leaves ftp> open, and works once it is allowed", () => {
  const network = blank();
  network.nodes.find(n => n.name === "S").services.ftp = {users: {ann: "demo"}, files: {"a.txt": "sample"}};
  const b = engineBackend(network), pc = createSession(b, "A"), router = createSession(b, "R", {mode: "config"});
  run(pc, ["ftp 10.2.0.10", "ann", "demo"]);
  assert.equal(pc.prompt(), "ftp> ");
  assert.deepEqual(run(router, ["ip access-list BLOCK", "permit tcp any any:21", "deny tcp any any", "permit ip any any", "exit",
    "interface eth0", "ip access-group BLOCK in", "end"]).filter(Boolean), []);
  for (const line of ["dir", "get a.txt", "dir"]) {
    assert.equal(pc.exec(line).output, "% The FTP data connection failed: a firewall or an access list on the way may be blocking it. You are still signed in.", line);
    assert.equal(pc.prompt(), "ftp> ", line);
  }
  run(router, ["configure terminal", "interface eth0", "no ip access-group BLOCK in", "end"]);
  assert.equal(pc.exec("dir").output, "a.txt");
  assert.equal(pc.exec("get a.txt").output, "sample");
  assert.match(pc.exec("quit").output, /^221/);
});
