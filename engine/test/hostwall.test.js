// The firewall of a PC or server (hostwall.js): rules, defaults, and that the answers to what it let through come back.
import test from "node:test";
import assert from "node:assert/strict";
import {Network} from "../src/network.js";
import {tcpRequest} from "../src/tcp.js";
import {ping, udpRequest, traceroute} from "../src/apps.js";
import {validateSpec} from "../src/spec.js";
import {applySpec} from "../src/live.js";

const A = "10.0.0.1", B = "10.0.0.2", C = "10.0.0.3";
const spec = (a = {}, b = {}) => ({nodes: [
  {name: "A", kind: "host", ifaces: {eth0: A + "/24"}, gw: "10.0.0.254", services: a},
  {name: "B", kind: "server", ifaces: {eth0: B + "/24"}, services: {tcp: {80: "http", 7: "echo"}, http: {"/": "B"}, dns: {"b.example.com": B}, ...b}},
  {name: "C", kind: "host", ifaces: {eth0: C + "/24"}},
  {name: "R", kind: "router", ifaces: {eth0: "10.0.0.254/24", eth1: "10.0.1.1/24"}},
  {name: "D", kind: "server", ifaces: {eth0: "10.0.1.2/24"}, gw: "10.0.1.1"},
  {name: "S", kind: "switch"}],
  links: [["A:eth0", "S:p1"], ["B:eth0", "S:p2"], ["C:eth0", "S:p3"], ["R:eth0", "S:p4"], ["R:eth1", "D:eth0"]]});
const lan = (a, b) => Network.fromSpec(spec(a, b));
const wall = (rules = [], extra = {}) => ({hostFirewall: {enabled: true, incoming: "block", rules, ...extra}});
const page = (net, from, to) => tcpRequest(net, from, to, 80, {http: "/", body: true});

test("with incoming traffic blocked, the answers to the computer's own traffic still come back", () => {
  const net = lan(wall());
  assert.equal(page(net, "A", B).body, "B", "TCP");
  assert.equal(ping(net, "A", B).ok, true, "ping");
  assert.equal(udpRequest(net, "A", B, 53, {q: "b.example.com"}).payload.a, B, "UDP");
  assert.equal(udpRequest(net, "A", B, 999, {}).error, "port unreachable", "the ICMP error about our own datagram");
  assert.deepEqual(traceroute(net, "A", "10.0.1.2").hops.map(h => h.from), ["10.0.0.254", "10.0.1.2"], "time exceeded from a router on the way");
  assert.equal(ping(net, "C", A).ok, false, "but nobody else gets in");
  assert.equal(page(net, "C", A).ok, false);
});

test("a computer that pinged us, or that we pinged, cannot open anything with it", () => {
  const net = lan(wall([], {}), {});
  assert.equal(ping(net, "A", B).ok, true);
  assert.equal(ping(net, "B", A).ok, false, "an echo request is never a reply");
});

test("a server that lets a connection in answers it even when its outgoing rules would block new traffic to the client", () => {
  const net = lan({}, wall([{action: "allow", protocol: "tcp", port: 80}, {action: "block", direction: "out", remote: A}]));
  assert.equal(page(net, "A", B).body, "B");
  assert.equal(ping(net, "B", A).ok, false, "its own new traffic to the client is still blocked");
});

test("rules run in order, match protocol, port, sender and direction, and count what they match", () => {
  const rules = [{action: "block", protocol: "tcp", port: 80, remote: A}, {action: "allow", protocol: "tcp", port: 80}, {action: "block", protocol: "icmp"}];
  const net = lan({}, wall(rules, {incoming: "allow"}));
  assert.equal(page(net, "A", B).ok, false);
  assert.equal(page(net, "C", B).body, "B");
  assert.equal(ping(net, "C", B).ok, false);
  assert.equal(tcpRequest(net, "C", B, 7).ok, true, "no rule matches: the default");
  const [first, second, third] = hits(net, "B");
  assert.ok(first > 0 && second > 0 && third === 1, `${first} ${second} ${third}`);
  assert.equal(ping(lan(wall([{action: "block", direction: "out", protocol: "icmp"}], {incoming: "allow"})), "A", B).error, "timeout", "outgoing: dropped silently");
});
import {hostFirewallHits} from "../src/hostwall.js";
function hits(net, name) { return hostFirewallHits(net.node(name)); }

test("off means off", () => {
  const net = lan({}, {hostFirewall: {enabled: false, incoming: "block", rules: [{action: "block"}]}});
  assert.equal(page(net, "A", B).body, "B");
});

test("wrong firewall settings are refused with a plain reason", () => {
  const problem = hostFirewall => validateSpec(spec({hostFirewall})).errors.map(e => e.message).join("\n");
  assert.match(problem({enabled: "yes"}), /"enabled": true or false/);
  assert.match(problem({enabled: true, incoming: "drop"}), /allow or block/);
  assert.match(problem({enabled: true, rules: [{action: "block", protocol: "tcp", port: 70000}]}), /rule 1: the port must be a number from 1 to 65535/);
  assert.match(problem({enabled: true, rules: [{action: "block", protocol: "icmp", port: 7}]}), /ICMP has no ports/);
  assert.match(problem({enabled: true, rules: [{action: "block", remote: "example.com"}]}), /IPv4 address/);
  assert.match(problem(null), /"enabled"/);
  assert.equal(problem({enabled: true, rules: []}), "");
});

test("a computer with incoming traffic blocked still gets an address from DHCP", () => {
  const s = spec(wall(), {dhcp: {range: ["10.0.0.100", "10.0.0.110"]}});
  s.nodes[0].ifaces.eth0 = "dhcp";
  const net = Network.fromSpec(s, {autoDhcp: true});
  net.run(40);
  assert.equal(net.node("A").ifaces.eth0.ip, "10.0.0.100");
});

test("rules edited on a running network act like a freshly started one, and an edited rule counts from nothing", () => {
  const net = lan({}, wall([], {incoming: "allow"}));
  assert.equal(page(net, "A", B).body, "B");
  for (const rules of [[{action: "block", protocol: "tcp", port: 80}], [{action: "allow", protocol: "tcp", port: 80}], [{action: "block"}]]) {
    const next = spec({}, wall(rules, {incoming: "allow"}));
    applySpec(net, next);
    assert.deepEqual(hits(net, "B"), [0]);
    assert.equal(page(net, "A", B).ok, page(Network.fromSpec(next), "A", B).ok, JSON.stringify(rules));
  }
  applySpec(net, spec());
  assert.equal(page(net, "A", B).body, "B");
});

test("editing the rule list keeps each rule's packet count", () => {
  const echo = {action: "block", direction: "in", protocol: "tcp", port: 7}, noPing = {action: "block", protocol: "icmp"};
  const net = lan({}, wall([echo], {incoming: "allow"}));
  tcpRequest(net, "A", B, 7, {});
  const [seen] = hits(net, "B");
  assert.ok(seen > 0);
  const edit = rules => { applySpec(net, spec({}, wall(rules, {incoming: "allow"}))); return hits(net, "B"); };
  assert.deepEqual(edit([echo, noPing]), [seen, 0], "added");
  assert.deepEqual(edit([noPing, echo]), [0, seen], "moved");
  assert.deepEqual(edit([{action: "block", protocol: "tcp", port: 7}]), [seen], "removed, and the direction left out");
  assert.deepEqual(edit([noPing]), [0]);
  assert.deepEqual(edit([noPing, echo]), [0, 0], "a rule typed again starts from nothing");
});
