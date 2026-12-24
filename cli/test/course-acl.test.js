// Access lists typed the way a CCNA course writes them.
import {test} from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const spec = () => ({nodes: [
  {name: "R", kind: "router", ifaces: {g0: "10.0.0.1/24", g1: "10.0.1.1/24"}},
  {name: "A", kind: "host", ifaces: {eth0: "10.0.0.10/24"}, gw: "10.0.0.1"},
  {name: "B", kind: "server", ifaces: {eth0: "10.0.1.10/24"}, gw: "10.0.1.1", services: {tcp: {80: "echo"}}},
], links: [["R:g0", "A:eth0"], ["R:g1", "B:eth0"]]});
const open = () => {
  const backend = engineBackend(spec()), s = createSession(backend, "R", {authenticate: false, mode: "priv"});
  const run = (...lines) => lines.map(l => { const r = s.exec(l); return r.output || ""; });
  const ok = (...lines) => { for (const l of lines) { const out = s.exec(l).output || ""; assert.ok(!out.startsWith("%") && !out.includes("^\n%"), `${l} -> ${out}`); } };
  const out = l => s.exec(l).output;
  return {backend, s, run, ok, out};
};
const rules = (backend, name) => backend.spec().nodes[0].acl.lists[name];

test("extended named list: host, wildcard, port names, log, ICMP types", () => {
  const {backend, ok} = open();
  ok("conf t", "ip access-list extended B",
    "deny icmp any host 10.0.0.2", "permit tcp any host 10.0.0.2 eq www", "permit ip 10.0.0.0 0.0.0.255 any",
    "permit tcp any any eq ftp", "permit udp any any eq domain", "permit tcp any host 1.2.3.4 eq echo",
    "permit icmp any any echo-reply", "permit icmp any any host-unreachable log", "deny ip any any log");
  assert.deepEqual(rules(backend, "B"), [
    {action: "deny", proto: "icmp", dst: "10.0.0.2"},
    {action: "permit", proto: "tcp", dst: "10.0.0.2", dport: 80},
    {action: "permit", src: "10.0.0.0/24"},
    {action: "permit", proto: "tcp", dport: 21},
    {action: "permit", proto: "udp", dport: 53},
    {action: "permit", proto: "tcp", dst: "1.2.3.4", dport: 7},
    {action: "permit", proto: "icmp", icmpType: 0},
    {action: "permit", proto: "icmp", icmpType: 3, icmpCode: 1, log: true},
    {action: "deny", log: true},
  ]);
});

test("standard named list and ip access-list standard mode", () => {
  const {backend, s, ok, out} = open();
  ok("conf t", "ip access-list standard VTY", "permit host 10.0.0.10", "20 permit 10.0.1.0 0.0.0.255", "deny any log", "remark notes");
  assert.equal(s.prompt(), "R(config-acl)#");
  assert.match(out("permit tcp any any"), /standard/i);
  assert.deepEqual(backend.spec().nodes[0].acl.standard, ["VTY"]);
  assert.match(out("do show running-config"), /ip access-list standard VTY\n permit host 10\.0\.0\.10\n permit 10\.0\.1\.0 0\.0\.0\.255\n deny any log\n remark notes/);
  assert.match(out("do show ip access-lists"), /VTY/);
  ok("exit");
  assert.match(out("ip access-list extended VTY"), /standard list/);
});

test("running configuration uses IOS syntax and replays", () => {
  const {backend, ok, out} = open();
  ok("conf t", "ip access-list extended B", "permit tcp 10.0.0.0 0.0.0.255 host 10.0.1.10 range 20 21 established",
    "permit icmp any any echo log", "permit udp any eq bootpc any eq bootps", "access-list 101 permit tcp any host 1.2.3.4 eq www established",
    "access-list 101 permit icmp any any echo-reply", "access-list 10 permit 192.168.1.0 0.0.0.255 log", "access-list 10 deny any");
  const text = out("do show running-config");
  assert.match(text, /ip access-list extended B\n permit tcp 10\.0\.0\.0 0\.0\.0\.255 host 10\.0\.1\.10 range 20 21 established\n permit icmp any any echo log\n permit udp any eq 68 any eq 67/);
  assert.match(text, /access-list 101 permit tcp any host 1\.2\.3\.4 eq 80 established\naccess-list 101 permit icmp any any echo-reply/);
  assert.match(text, /access-list 10 permit 192\.168\.1\.0 0\.0\.0\.255 log\naccess-list 10 deny any/);
  const again = open();
  again.ok("conf t", ...text.split("\n").slice(text.split("\n").findIndex(l => /^(ip )?access-list/.test(l))).filter(l => /^(ip access-list|access-list| (permit|deny))/.test(l)).map(l => l.trim()));
  assert.deepEqual(again.backend.spec().nodes[0].acl, backend.spec().nodes[0].acl);
});

test("the old prefix form is still accepted, and no removes a rule in either form", () => {
  const {backend, ok} = open();
  ok("conf t", "ip access-list L", "permit ip 10.0.0.0/24 any", "permit tcp any 10.0.1.10:80", "permit ip 10.0.0.1 10.0.0.2",
    "no permit ip 10.0.0.0 0.0.0.255 any", "no permit tcp any host 10.0.1.10 eq www");
  assert.deepEqual(rules(backend, "L"), [{action: "permit", src: "10.0.0.1", dst: "10.0.0.2", seq: 30}]);
});

test("what the simulator cannot do is refused with the reason", () => {
  const {ok, out} = open();
  ok("conf t", "ip access-list extended B");
  for (const [line, why] of [["permit tcp any any neq 80", /neq/], ["permit tcp any any eq 80 443", /one port/i], ["permit ip any any dscp ef", /dscp/],
    ["permit ip 10.0.0.0 0.0.255.0 any", /[Ww]ildcard/], ["permit tcp any any syn", /syn/]]) assert.match(out(line), why, line);
});

test("log writes a message when a packet matches", () => {
  const {backend, ok, out} = open();
  ok("conf t", "ip access-list extended B", "deny icmp any host 10.0.1.10 echo log", "permit ip any any", "interface g0", "ip access-group B in", "end");
  backend.application("A", {do: "ping", dst: "10.0.1.10"});
  assert.match(out("show logging"), /ACL.*list B denied icmp 10\.0\.0\.10 -> 10\.0\.1\.10/);
  assert.match(out("show ip access-lists"), /deny icmp any host 10\.0\.1\.10 echo log/);
});

test("remote line access lists count and log denied connections", () => {
  const {backend, ok, out} = open();
  ok("conf t", "access-list 2 deny 10.0.0.10 log", "line vty 0 4", "password sample", "login", "transport input telnet", "access-class 2 in", "end");
  createSession(backend, "A", {mode:"priv"}).exec("telnet 10.0.0.1");
  assert.match(out("show ip access-lists 2"), /VTY/);
  assert.ok(backend.state("R").aclCounters["2"][0].matches > 0);
  assert.match(out("show logging"), /list 2 denied tcp/);
});

test("single port boundaries display as lt and gt", () => {
  const {ok, out} = open();
  ok("conf t", "ip access-list extended PORTS", "permit tcp any lt 23 any gt 22", "end");
  assert.match(out("show run"), /permit tcp any lt 23 any gt 22/);
});
