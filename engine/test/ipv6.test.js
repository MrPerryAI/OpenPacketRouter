import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {loadSpec, ping, runActions, validateSpec} from "../src/index.js";
import {ip6ToInt, intToIp6, parseCidr6, solicitedNode, multicastMac} from "../src/addr6.js";

// The validator specs turn duplicate address detection on; these tests are about addressing and routing, so they run the same networks with it off
// (the dad tests at the end turn it on). The lab's leading wait is for the probes: dropped here.
const nodad = s => { for (const n of s.nodes) delete n.dad; return s; };
const lab = () => nodad(JSON.parse(fs.readFileSync(new URL("../../validate/ipv6/ipv6-lab.json", import.meta.url))));
const actions = () => JSON.parse(fs.readFileSync(new URL("../../validate/ipv6/ipv6-lab.actions.json", import.meta.url))).filter(a => a.do !== "wait");

test("address helpers: parse, compress, solicited-node group and its MAC", () => {
  assert.equal(intToIp6(ip6ToInt("2001:0db8:0000:0000:0000:0000:0000:0001")), "2001:db8::1");
  assert.equal(intToIp6(ip6ToInt("::")), "::");
  assert.equal(intToIp6(ip6ToInt("fe80::1:0:0:1")), "fe80::1:0:0:1");   // the longest run of zero groups is compressed
  assert.equal(intToIp6(ip6ToInt("1:0:0:2:0:0:0:3")), "1:0:0:2::3");
  assert.equal(parseCidr6("2001:db8:1::7/64").cidr, "2001:db8:1::/64");
  assert.equal(solicitedNode("2001:db8::5:1"), "ff02::1:ff05:1");
  assert.equal(multicastMac("ff02::1:ff05:1"), "33:33:ff:05:00:01");
  assert.throws(() => ip6ToInt("1::2::3")); assert.throws(() => ip6ToInt("12345::1"));
});

test("the IPv6 lab passes the spec check; bad IPv6 keys are caught", () => {
  const v = validateSpec(lab(), actions());
  assert.ok(v.ok, JSON.stringify(v.errors)); assert.deepEqual(v.warnings, []);
  const s = lab();
  s.nodes[1].ifaces6.eth0 = "10.0.0.1/24"; s.nodes[1].gw6 = "2001:db8:9::1"; s.nodes[4].routes6 = [["2001:db8:1::/64", "nope"]];
  const paths = validateSpec(s).errors.map(e => e.path);
  for (const p of ["$.nodes[1].ifaces6.eth0", "$.nodes[4].routes6[0]"]) assert.ok(paths.includes(p), p);
});

test("ping6 on the link: one solicitation, one advertisement, then the echo", () => {
  const [r] = runActions(lab(), [{do: "ping", src: "A", dst: "2001:db8:1::b"}]);
  assert.deepEqual([r.result.ok, r.result.from], [true, "2001:db8:1::b"]);
  assert.equal(r.frames["A:eth0>SW:p1"], 2);   // NS + echo request
  assert.equal(r.frames["B:eth0>SW:p2"], 2);   // NA + echo reply (the reply needs no solicitation: B learned A from the NS)
});

test("routed ping6, hop limit 1, no route, unresolvable neighbor", () => {
  const out = runActions(lab(), actions());
  const by = (src, dst, ttl) => out.find(o => o.action.src === src && o.action.dst === dst && o.action.ttl === ttl).result;
  assert.deepEqual([by("A", "2001:db8:2::c").ok, by("C", "2001:db8:1::a").ok], [true, true]);
  assert.deepEqual([by("A", "2001:db8:2::c", 1).error, by("A", "2001:db8:2::c", 1).from], ["time exceeded", "2001:db8:1::1"]);
  assert.equal(by("A", "2001:db8:3::1").error, "no route");        // answered by the router
  assert.equal(by("C", "2001:db8:3::1").error, "no route");        // C has no route at all
  const dead = out.find(o => o.action.dst === "2001:db8:2::99");
  assert.equal(dead.frames["R:eth1>C:eth0"], 3);                   // three solicitations, then "address unreachable" to A
  assert.equal(dead.frames["R:eth0>SW:p3"], 2);                   // the NA for A, then the error
});

test("each action reports the ICMPv6 message types sent on every cable direction, in the order sent (NS 135, NA 136, echo 128/129)", () => {
  const [r] = runActions(lab(), [{do: "ping", src: "A", dst: "2001:db8:1::b"}]);
  assert.deepEqual(r.icmp6["A:eth0>SW:p1"], [135, 128]);
  assert.deepEqual(r.icmp6["B:eth0>SW:p2"], [136, 129]);
  assert.deepEqual(r.icmp6["SW:p2>B:eth0"], [135, 128]);   // the switch floods the solicitation; the echo follows
});

test("a router solicits from its link-local address, so the host solicits the router back before replying (Linux ndisc_solicit)", () => {
  const [r] = runActions(lab(), [{do: "ping", src: "A", dst: "2001:db8:2::c"}]);
  assert.deepEqual(r.icmp6["R:eth1>C:eth0"], [135, 128, 136]);   // NS for C, the forwarded echo, and the NA for C's own solicitation
  assert.deepEqual(r.icmp6["C:eth0>R:eth1"], [136, 135, 129]);   // NA, the reply, and C's solicitation for the gateway
  assert.deepEqual(r.icmp6["A:eth0>SW:p1"], [135, 128]);         // on A's own link nothing extra: A's solicitation came from its global address
});

// ---- router advertisements and SLAAC (validate/ipv6 ipv6-ra compares them with radvd and the kernel)
const raLab = () => nodad(JSON.parse(fs.readFileSync(new URL("../../validate/ipv6/ipv6-ra.json", import.meta.url))));
const raActions = () => JSON.parse(fs.readFileSync(new URL("../../validate/ipv6/ipv6-ra.actions.json", import.meta.url)));

test("a host solicits at start, the router answers by unicast, the host builds an address from the prefix and its MAC and a default route via the router", () => {
  const out = runActions(raLab(), raActions());
  assert.deepEqual(out[0].icmp6["A:eth0>SW:p1"], [133]);
  assert.deepEqual(out[0].icmp6["SW:p1>A:eth0"], [134, 133]);   // the advertisement for A, then B's solicitation (flooded) one second later: hosts solicit one second apart, as in Linux
  assert.deepEqual(out[0].slaac.A, {addresses: [{iface: "eth0", address: "2001:db8:1::ff:fe00:1", prefixLength: 64}], routes: [{iface: "eth0", destination: "::/0", via: "fe80::ff:fe00:3"}]});
  assert.equal(out[0].slaac.B.addresses[0].address, "2001:db8:1::ff:fe00:2");
  const pings = out.filter(e => e.action.do === "ping");   // (one action is a 62 s wait: the gateway routes get older than the probe interval)
  assert.ok(pings.slice(0, 4).every(e => e.result.ok), JSON.stringify(pings.map(e => e.result)));
  assert.equal(pings[4].result.error, "no route");   // an address nobody owns: the router answers "no route" through the learned gateway
});

test("router advertisements: periodic ones go out every interval; keys are checked", () => {
  const s = raLab(); s.nodes[3].ra.eth0.interval = 5;
  const out = runActions(s, [{do: "wait", seconds: 12}]);
  assert.equal(out[0].icmp6["R:eth0>SW:p3"].filter(t => t === 134).length, 4);   // answers to the two hosts' solicitations, then the periodic ones at 5 s and 10 s
  const bad = raLab(); bad.nodes[3].ra.eth0.prefix = "2001:db8:1::/48"; bad.nodes[3].ra.eth1 = {prefix: "2001:db8:2::/64"}; delete bad.nodes[3].ifaces6.eth1;
  const v = validateSpec(bad, []);
  assert.ok(!v.ok && v.errors.some(e => /64/.test(e.message)) && v.errors.some(e => /IPv6 address/.test(e.message)), JSON.stringify(v.errors));
});

test("router reachability probe (Linux rt6_probe): a host's first use of a gateway route older than 60 s sends one multicast solicitation from its link-local address, once per 60 s; younger routes and on-link destinations do not", () => {
  const types = (r, cable) => r.icmp6[cable];
  // Young route: the lab's C replies to A through R right away, no probe.
  const [young] = runActions(lab(), [{do: "ping", src: "A", dst: "2001:db8:2::c"}]);
  assert.deepEqual(types(young, "C:eth0>R:eth1"), [136, 135, 129]);
  // After 70 s the same ping makes A and C each probe their gateway once, after the packet that needed it (NS, echo, probe).
  const out = runActions(lab(), [{do: "wait", seconds: 70}, {do: "ping", src: "A", dst: "2001:db8:2::c"}, {do: "ping", src: "A", dst: "2001:db8:2::c"}, {do: "wait", seconds: 61}, {do: "ping", src: "A", dst: "2001:db8:2::c"}]);
  const [, old1, old2, , old3] = out;
  assert.deepEqual(types(old1, "C:eth0>R:eth1"), [136, 135, 129, 135]);
  assert.deepEqual(types(old1, "R:eth1>C:eth0"), [135, 128, 136, 136]);
  assert.deepEqual(types(old1, "A:eth0>SW:p1"), [135, 128, 135]);
  assert.deepEqual(types(old2, "C:eth0>R:eth1"), [136, 135, 129]);   // probed a moment ago: not again
  assert.deepEqual(types(old2, "A:eth0>SW:p1"), [135, 128]);
  assert.deepEqual(types(old3, "C:eth0>R:eth1"), [136, 135, 129, 135]);   // 61 s later: due again
  // On-link destination: no gateway, no probe, however old the node is.
  const [, link] = runActions(lab(), [{do: "wait", seconds: 70}, {do: "ping", src: "A", dst: "2001:db8:1::b"}]);
  assert.deepEqual(types(link, "A:eth0>SW:p1"), [135, 128]);
});

// Duplicate address detection (the node key `dad`): one solicitation from :: per address, a second node adding the same address loses.
const dadNet = on => ({version: 1, nodes: [
  {name: "SW", kind: "switch"},
  {name: "A", kind: "host", dad: on, ifaces6: {eth0: "2001:db8:1::a/64"}},
  {name: "B", kind: "host", dad: on, ifaces6: {eth0: "2001:db8:1::b/64"}},
  {name: "C", kind: "host", dad: on, ifaces6: {eth0: "2001:db8:1::c/64"}}],
  links: [["A:eth0", "SW:p1"], ["B:eth0", "SW:p2"], ["C:eth0", "SW:p3"]]});

test("dad: every address is probed once from ::, nothing answers, then pings work", () => {
  const out = runActions(dadNet(true), [{do: "wait", seconds: 3}, {do: "ping", src: "A", dst: "2001:db8:1::b"}]);
  assert.deepEqual(out[0].icmp6["A:eth0>SW:p1"], [135, 135]);   // link-local and global
  assert.equal(out[0].icmp6["SW:p2>B:eth0"].length, 4);          // A's and C's probes flooded to B
  assert.equal(out[1].result.ok, true);
});

test("dad off: no probes at all (the default, as with Linux nodad)", () => {
  const out = runActions(dadNet(false), [{do: "wait", seconds: 3}]);
  assert.deepEqual(out[0].icmp6, {});
});

test("dad: a second node adding a used address is answered for, and does not use it", () => {
  const out = runActions(dadNet(true), [{do: "wait", seconds: 3},
    {do: "addr6", src: "B", iface: "eth0", address: "2001:db8:1::a/64"},
    {do: "ping", src: "C", dst: "2001:db8:1::a"}]);
  assert.equal(out[1].icmp6["B:eth0>SW:p2"][0], 135);   // B probes the address
  assert.deepEqual(out[1].icmp6["A:eth0>SW:p1"], [136]); // A defends it, to all nodes
  assert.equal(out[2].result.ok, true);
  // only A answers: B's copy is failed, so the echo reply came from A's MAC (one reply on A's cable, none on B's)
  assert.equal(out[2].icmp6["B:eth0>SW:p2"]?.includes(129) ?? false, false);
  assert.ok(out[2].icmp6["A:eth0>SW:p1"].includes(129));
});

test("static routes via a link-local next hop: the interface names the exit, pings cross the chain, errors come from the right router", () => {
  const spec = JSON.parse(fs.readFileSync(new URL("../../validate/ipv6/ipv6-ll.json", import.meta.url)));
  const acts = JSON.parse(fs.readFileSync(new URL("../../validate/ipv6/ipv6-ll.actions.json", import.meta.url)));
  assert.ok(validateSpec(spec, acts).ok);
  const r = runActions(spec, acts);
  assert.deepEqual(r.map(x => x.result.ok), [true, true, true, true, false, false]);
  assert.equal(r[5].result.from, "2001:db8:3::2");        // R2 has no route to 2001:db8:9::/64
  const bad = JSON.parse(JSON.stringify(spec));
  bad.nodes[0].routes6 = [["2001:db8:3::/64", "fe80::2"]];                // link-local without an interface
  bad.nodes[1].routes6 = [["2001:db8:3::/64", "fe80::2", null, "eth9"]];        // an interface the node does not have
  const paths = validateSpec(bad).errors.map(e => e.path);
  for (const p of ["$.nodes[0].routes6[0]", "$.nodes[1].routes6[0]"]) assert.ok(paths.includes(p), p);
});

test("IPv6 floating defaults prefer distance and recover when the primary link returns", () => {
  const spec = JSON.parse(fs.readFileSync(new URL("../../validate/ipv6/ipv6-ll.json", import.meta.url)));
  spec.nodes[1].routes6 = [["::/0", "fe80::1", 20, "eth0"], ["::/0", "fe80::1", null, "eth1"]];
  const net = loadSpec(spec), exit = () => net.node("R1").v6.route("2001:db8:9::1").iface;
  assert.equal(exit(), "eth1");
  net.setLink("R1:eth1", false);
  assert.equal(exit(), "eth0");
  net.setLink("R1:eth1", true);
  assert.equal(exit(), "eth1");
});

test("the same link-local neighbor address resolves independently on two links", () => {
  const spec = JSON.parse(fs.readFileSync(new URL("../../validate/ipv6/ipv6-ll.json", import.meta.url)));
  const v6 = loadSpec(spec).node("R1").v6, sent = [];
  v6.frameOut = (iface, mac, p) => sent.push([iface, mac, p.dst]);
  const send = (iface, dst) => v6.out({iface, nextHop: "fe80::1"}, {dst}, true);
  send("eth0", "2001:db8::a");
  send("eth1", "2001:db8::b");
  v6.learn("fe80::1", "02:00:00:00:00:02", "eth1");
  v6.learn("fe80::1", "02:00:00:00:00:01", "eth0");
  send("eth1", "2001:db8::c");
  assert.deepEqual(sent, [
    ["eth1", "02:00:00:00:00:02", "2001:db8::b"],
    ["eth0", "02:00:00:00:00:01", "2001:db8::a"],
    ["eth1", "02:00:00:00:00:02", "2001:db8::c"],
  ]);
});

test("a link-local route can leave through an interface that gets its address automatically", () => {
  const spec = {version: 1, nodes: [
    {name: "R1", kind: "router", ifaces6: {g0: "2001:db8:1::1/64", g1: "2001:db8:9::1/64"}, ra: {g0: {prefix: "2001:db8:1::/64"}}},
    {name: "H1", kind: "host", slaac: ["eth0"]},
    {name: "H2", kind: "host", ifaces6: {eth0: "2001:db8:9::10/64"}, gw6: "2001:db8:9::1"},
  ], links: [["H1:eth0", "R1:g0"], ["H2:eth0", "R1:g1"]]};
  const probe = loadSpec(spec), ll = probe.node("R1").v6.linkLocal("g0");
  spec.nodes[1].routes6 = [["2001:db8:9::/64", ll, null, "eth0"]];
  assert.deepEqual(validateSpec(spec).errors, []);
  const net = loadSpec(spec); net.run(10);
  const r = net.node("H1").v6.route("2001:db8:9::10");
  assert.deepEqual([r.iface, r.nextHop, r.prefix], ["eth0", ll, 64]);
  assert.ok(ping(net, "H1", "2001:db8:9::10").ok);
  for (const [key, value] of [["dhcp6", {eth0: {mode: "client"}}]]) {
    const client = JSON.parse(JSON.stringify(spec)); delete client.nodes[1].slaac; client.nodes[1][key] = value;
    assert.deepEqual(validateSpec(client).errors, []);
  }
  const bare = JSON.parse(JSON.stringify(spec));
  bare.nodes[0].ifaces = {g2: "10.0.0.1/24"}; bare.nodes[0].routes6 = [["2001:db8:5::/64", "fe80::1", null, "g2"]];
  bare.links.push(["R1:g2", "H3:eth0"]); bare.nodes.push({name: "H3", kind: "host", ifaces: {eth0: "10.0.0.2/24"}});
  assert.deepEqual(validateSpec(bare).errors.map(e => e.message), ["g2 has no IPv6 address"]);
});

test("connected advertisements use both ports and honor a per-port prefix, flags and timers", () => {
  const spec = JSON.parse(fs.readFileSync(new URL("../../validate/ipv6/ipv6-connected.json", import.meta.url)));
  const router = spec.nodes.find(n => n.name === "R");
  router.ra = {eth0: {prefix: "2001:db8:7::/64", interval: 20, managed: true, other: true, autonomous: false}};
  const net = loadSpec(spec), sent = [];
  (net.taps ||= new Set()).add((n, port, frame) => {
    if (n.name === "R" && frame.ip6?.icmp?.type === 134) sent.push({port, time: net.time, ...frame.ip6.icmp});
  });
  net.run(601);
  const first = sent.find(r => r.port === "eth0" && r.time === 20);
  assert.equal(first.managed, true);
  assert.equal(first.other, true);
  // with the setting stored, the named prefix is advertised beside the connected one, each with the port's flags and timers
  assert.deepEqual(first.prefix, {cidr:"2001:db8:1::/64", autonomous:false, onLink:true, validLifetime:2592000, preferredLifetime:604800});
  assert.deepEqual(first.extraPrefix, {cidr:"2001:db8:7::/64", autonomous:false, onLink:true, validLifetime:2592000, preferredLifetime:604800});
  const second = sent.find(r => r.port === "eth1");
  assert.equal(second.time, 600);
  assert.equal(second.routerLifetime, 1800);
  assert.equal(second.prefix.cidr, "2001:db8:2::/64");
  assert.equal(router.ra.eth1, undefined);
});
