import test from "node:test";
import assert from "node:assert/strict";
import {runActions, validateSpec, loadSpec, applySpec, ping, qosReport, queuePlan} from "../src/index.js";

// A -- R -- B, with R's port toward B the slow one
const net = (qos, shape = {rate: "200kbit", burst: 1600, limit: 20000}) => ({nodes: [
  {name: "A", kind: "host", ifaces: {eth0: "10.0.1.2/24"}, gw: "10.0.1.1"},
  {name: "R", kind: "router", ifaces: {eth0: "10.0.1.1/24", eth1: "10.0.2.1/24"}, ...(qos ? {qos} : {})},
  {name: "B", kind: "host", ifaces: {eth0: "10.0.2.2/24"}, gw: "10.0.2.1"}],
  links: [["A:eth0", "R:eth0", 1], ["R:eth1", "B:eth0", 1, ...(shape ? [{shape}] : [])]]});
const classMaps = {VOICE: {match: "any", rules: [{dscp: [46]}]}, GOLD: {match: "any", rules: [{acl: "101"}]}};
const policy = (classes, dir = "out", port = "eth1") => ({classMaps, policyMaps: {P: {classes}}, bind: {[port]: {[dir]: "P"}}});
const warm = {do: "ping", src: "A", dst: "10.0.2.2"};
const mix = sends => ({do: "udpMix", src: "A", dst: "10.0.2.2", sends, settle: 5, keepCaches: true});
const DATA = {port: 5001, count: 8, size: 1000}, VOICE = {port: 5000, count: 3, size: 160, dscp: 46};
const ports = r => r.received.map(x => +x.split("/")[0]);
const run = (spec, ...actions) => runActions(spec, actions);

test("without a policy the voice datagrams arrive behind the download", () => {
  const [, r] = run(net(), warm, mix([DATA, VOICE]));
  assert.deepEqual(ports(r.result), [5001, 5001, 5001, 5001, 5001, 5001, 5001, 5001, 5000, 5000, 5000]);
});

test("a priority class goes ahead of what is waiting", () => {
  const [, r] = run(net(policy([{name: "VOICE", priority: 64}])), warm, mix([DATA, VOICE]));
  assert.deepEqual(ports(r.result), [5001, 5000, 5000, 5000, 5001, 5001, 5001, 5001, 5001, 5001, 5001]);
  const [out] = r.qos.R, [voice, rest] = out.classes;
  assert.equal(out.port, "eth1"); assert.equal(out.queued, true);
  assert.deepEqual([voice.name, voice.packets, voice.sent, voice.dropped, voice.policed, voice.waiting], ["VOICE", 3, 3, 0, 0, 0]);
  assert.equal(rest.name, "class-default"); assert.ok(rest.packets >= 9);   // the ping, the eight datagrams and ARP
  assert.equal(rest.sent, rest.packets); assert.equal(rest.waiting, 0);
});

test("an access list picks a class, and looking does not count on the list", () => {
  const spec = net(policy([{name: "GOLD", priority: 500}]));
  spec.nodes[1].acl = {lists: {101: [{action: "permit", proto: "udp", dport: 5000}]}};
  const [, r] = run(spec, warm, mix([DATA, VOICE]));
  assert.equal(ports(r.result)[1], 5000);
  assert.equal(r.qos.R[0].classes[0].packets, 3);
  assert.deepEqual(r.aclCounters.R["101"], [{seq: 10, matches: 0}]);
});

test("bandwidth shares the line between queues in proportion", () => {
  assert.deepEqual(queuePlan({classes: [{name: "GOLD", bandwidth: 600}, {name: "class-default", bandwidth: 200}]}, 1000).map(p => p.quantum), [1514, 505]);
  const spec = net(policy([{name: "GOLD", bandwidth: 120}, {name: "class-default", bandwidth: 40}]));
  spec.nodes[1].acl = {lists: {101: [{action: "permit", proto: "udp", dport: 5002}]}};
  const [, r] = run(spec, warm, mix([{port: 5001, count: 8, size: 1000}, {port: 5002, count: 8, size: 1000}]));
  assert.deepEqual(ports(r.result).map(p => p - 5000).join(""), "1122122212221111");   // GOLD gets three bytes for each one of the rest
});

test("a full class queue drops only that class", () => {
  const [, r] = run(net(policy([{name: "VOICE", priority: 64}]), {rate: "200kbit", burst: 1600, limit: 3200}), warm, mix([DATA, VOICE]));
  const [voice, rest] = r.qos.R[0].classes;
  assert.equal(voice.dropped, 0); assert.equal(voice.sent, 3);
  assert.ok(rest.dropped > 0);
  assert.equal(r.drops["R:eth1"], rest.dropped);
});

test("with only a priority class the rest queues as it did without a policy", () => {
  const limit = {rate: "200kbit", burst: 1600, limit: 3200}, data = [warm, mix([DATA])];
  const [, plain] = run(net(null, limit), ...data), [, with_] = run(net(policy([{name: "VOICE", priority: 64}]), limit), ...data);
  assert.deepEqual(with_.drops, plain.drops);
  assert.deepEqual(with_.result.received, plain.result.received);
});

test("the priority rate is enforced only while the line is congested", () => {
  const voice = {...VOICE, count: 40};   // 40 x 202 bytes is more than the 1600-byte burst of an 8 kbit/s priority class
  const [, quiet] = run(net(policy([{name: "VOICE", priority: 8}]), null), warm, mix([voice]));
  assert.equal(quiet.result.received.length, 40);
  const [, busy] = run(net(policy([{name: "VOICE", priority: 8}])), warm, mix([{...DATA, count: 2}, voice]));
  assert.ok(busy.qos.R[0].classes[0].policed > 0);
});

test("an input policy marks and polices as packets arrive", () => {
  const [, r] = run(net(policy([{name: "class-default", setDscp: 10, police: {rate: 8000, burst: 2100}}], "in", "eth0"), null), warm, mix([{port: 5001, count: 5, size: 1000}]));
  assert.deepEqual(r.result.received, ["5001/1000/10", "5001/1000/10"]);
  const [c] = r.qos.R[0].classes;
  assert.deepEqual([c.packets, c.sent, c.policed], [6, 3, 3]);
});

test("an output policer drops what is over its rate, with or without a line rate", () => {
  const [, r] = run(net(policy([{name: "VOICE", police: {rate: 8000, burst: 1000}}]), null), warm, mix([{...VOICE, count: 10}]));
  assert.equal(r.result.received.length, 4);   // 202 bytes each on the wire
  assert.equal(r.qos.R[0].classes[0].policed, 6);
});

test("on a serial line a ping waits less once it has priority", () => {
  const spec = qos => ({nodes: [
    {name: "A", kind: "host", ifaces: {eth0: "10.0.1.2/24"}, gw: "10.0.1.1"},
    {name: "R1", kind: "router", ifaces: {eth0: "10.0.1.1/24", Serial0: "10.0.0.1/30"}, media: {Serial0: "serial"}, clockRate: {Serial0: 128000}, routes: [["10.0.2.0/24", "10.0.0.2"]], ...(qos ? {qos} : {})},
    {name: "R2", kind: "router", ifaces: {eth0: "10.0.2.1/24", Serial0: "10.0.0.2/30"}, media: {Serial0: "serial"}, routes: [["10.0.1.0/24", "10.0.0.1"]]},
    {name: "B", kind: "host", ifaces: {eth0: "10.0.2.2/24"}, gw: "10.0.2.1"}],
    links: [["A:eth0", "R1:eth0", 1], ["R1:Serial0", "R2:Serial0", 1, {dce: "R1:Serial0"}], ["R2:eth0", "B:eth0", 1]]});
  const rtt = qos => {
    const n = loadSpec(spec(qos)); n.run(n.time + 30);
    ping(n, "A", "10.0.2.2"); n.settle(2);
    const a = n.node("A");
    for (let k = 0; k < 20; k++) a.sendIp({dst: "10.0.2.2", ttl: 64, proto: "udp", udp: {sport: 40000, dport: 5001, payload: null, size: 1000}});
    const reply = ping(n, "A", "10.0.2.2", {timeout: 5}); n.settle(5);
    return reply.rtt_ms;
  };
  const icmp = {classMaps: {PING: {match: "any", rules: [{protocol: "icmp"}]}}, policyMaps: {P: {classes: [{name: "PING", priority: 32}]}}, bind: {Serial0: {out: "P"}}};
  const before = rtt(null), after = rtt(icmp);
  assert.ok(before > 1000, `without a policy ${before}`);
  assert.ok(after < 150, `with priority ${after}`);
});

test("a policy added or removed while frames wait loses none of them", () => {
  for (const [from, to] of [[null, policy([{name: "VOICE", priority: 64}])], [policy([{name: "VOICE", priority: 64}]), null]]) {
    const n = loadSpec(net(from)); n.run(n.time + 1);
    ping(n, "A", "10.0.2.2"); n.settle(1);
    let arrived = 0;
    n.taps.add((node, ifname, frame) => { if (node.name === "R" && ifname === "eth1" && frame.ip?.udp) arrived++; });
    const a = n.node("A"), send = () => a.sendIp({dst: "10.0.2.2", ttl: 64, proto: "udp", udp: {sport: 40000, dport: 5001, payload: null, size: 1000}});
    for (let k = 0; k < 5; k++) send();
    n.run(n.time + 0.01);
    assert.equal(applySpec(n, net(to)).ok, true);
    send(); n.settle(5);
    assert.equal(arrived, 6);
    assert.equal(qosReport(n, "R").length, to ? 1 : 0);
  }
});

test("classes and policies that are on no port change nothing", () => {
  const unbound = {...policy([{name: "VOICE", priority: 64}]), bind: {}};
  const both = [warm, mix([DATA, VOICE])];
  assert.deepEqual(runActions(net(unbound), both, {trace: true}).map(({qos, ...e}) => e), runActions(net(), both, {trace: true}));
});

test("a bad policy is refused in words", () => {
  const errors = qos => validateSpec(net(qos)).errors.map(e => e.message).join("\n");
  assert.equal(errors(policy([{name: "VOICE", priority: 64}])), "");
  assert.match(errors(policy([{name: "NOPE"}])), /class NOPE, which is not a class map/);
  assert.match(errors(policy([{name: "VOICE", priority: 8, bandwidth: 8}])), /priority or bandwidth, not both/);
  assert.match(errors(policy([{name: "class-default", priority: 8}])), /cannot be a priority class/);
  assert.match(errors(policy([], "out", "eth1.10")), /router port or serial line/);
  assert.match(errors({classMaps: {X: {match: "any", rules: [{protocol: "skype"}]}}}), /a rule is/);
});

// R1 -- R2 on a serial line, class-default policed far below what the routing protocols need
const routed = (proto, policed) => {
  const qos = dirs => ({classMaps: {}, policyMaps: {P: {classes: [{name: "class-default", police: {rate: 8000, burst: 1000}}]}}, bind: {[dirs.port]: dirs.ways}});
  const cfg = {ospf: {networks: ["10.0.0.0/8"]}, eigrp: {asn: 1, networks: [{network: "10.0.0.0", wildcard: "0.255.255.255"}]}, rip: {networks: ["10.0.0.0/8"]}}[proto];
  const r = (name, lan, wan) => ({name, kind: "router", ifaces: {eth0: lan, Serial0: wan}, media: {Serial0: "serial"}, ...(name === "R1" ? {clockRate: {Serial0: 128000}} : {}), [proto]: cfg,
    ...(policed ? {qos: qos({port: "Serial0", ways: policed})} : {})});
  return {nodes: [r("R1", "10.1.0.1/24", "10.0.0.1/30"), r("R2", "10.2.0.1/24", "10.0.0.2/30"),
    {name: "B", kind: "host", ifaces: {eth0: "10.2.0.2/24"}, gw: "10.2.0.1"}, {name: "A", kind: "host", ifaces: {eth0: "10.1.0.2/24"}, gw: "10.1.0.1"}],
    links: [["A:eth0", "R1:eth0", 1], ["R1:Serial0", "R2:Serial0", 1, {dce: "R1:Serial0"}], ["R2:eth0", "B:eth0", 1]]};
};
for (const proto of ["ospf", "eigrp", "rip"]) for (const way of ["out", "in"])
  test(`${proto} keeps its route under a low class-default policer ${way === "in" ? "in" : "out"}`, () => {
    const n = loadSpec(routed(proto, {[way]: "P"}));
    n.run(n.time + 60);
    let lost = 0;
    const q = n.node("R1").qos, own = p => p && (p.proto === "ospf" || p.proto === "eigrp" || p.udp?.dport === 520);
    const egress = q.egress.bind(q), ingress = q.ingress.bind(q);
    q.egress = (port, frame) => { const r = egress(port, frame); if (!r && own(frame.ip)) lost++; return r; };
    q.ingress = (port, p) => { const r = ingress(port, p); if (!r && own(p)) lost++; return r; };
    // small datagrams at many times the policed rate, so the bucket never holds a hello; longer than each protocol waits for one
    for (let k = 0, steps = {ospf: 100, eigrp: 40, rip: 240}[proto] * 200; k < steps; k++) {
      for (const [from, to] of [["A", "10.2.0.2"], ["B", "10.1.0.2"]]) n.node(from).sendIp({dst: to, ttl: 64, proto: "udp", udp: {sport: 40000, dport: 5001, payload: null, size: 10}});
      n.run(n.time + 0.005);
    }
    for (const [name, net] of [["R1", "10.2.0.0"], ["R2", "10.1.0.0"]]) assert.ok(n.node(name).routingTable().some(r => r.protocol === proto && JSON.stringify(r).includes(net.slice(0, 4))), `${name} lost the ${proto} route`);
    assert.ok(qosReport(n, "R1")[0].classes[0].policed > 0, "the traffic was policed");
    assert.equal(lost, 0, "no routing message was dropped by the policy");
  });

test("ARP is not dropped by a policy", () => {
  const spec = net(policy([{name: "class-default", police: {rate: 8000, burst: 1000}}]), null);
  const n = loadSpec(spec); n.run(n.time + 1);
  ping(n, "A", "10.0.2.2"); n.settle(1);
  for (let k = 0; k < 40; k++) n.node("A").sendIp({dst: "10.0.2.2", ttl: 64, proto: "udp", udp: {sport: 40000, dport: 5001, payload: null, size: 0}});   // 42 bytes each, as ARP
  n.run(n.time + 0.002);
  n.node("R").arp.clear();
  let asked = 0;
  n.taps.add((node, ifname, frame) => { if (node.name === "R" && ifname === "eth1" && frame.type === "arp") asked++; });
  n.node("A").sendIp({dst: "10.0.2.2", ttl: 64, proto: "udp", udp: {sport: 40000, dport: 5001, payload: null, size: 0}});
  n.run(n.time + 0.002);
  assert.ok(asked > 0, "R's ARP request left the policed port");
});

test("clear counters while frames wait keeps counting them", () => {
  const n = loadSpec(net(policy([{name: "VOICE", priority: 64}]))); n.run(n.time + 1);
  ping(n, "A", "10.0.2.2"); n.settle(1);
  for (let k = 0; k < 8; k++) n.node("A").sendIp({dst: "10.0.2.2", ttl: 64, proto: "udp", udp: {sport: 40000, dport: 5001, payload: null, size: 1000}});
  n.run(n.time + 0.05);
  const rest = () => qosReport(n, "R")[0].classes[1];
  const waiting = rest().waiting; assert.ok(waiting > 3, `waiting ${waiting}`);
  n.node("R").qos.clearCounters();
  assert.equal(rest().waiting, waiting);
  n.settle(5);
  assert.deepEqual([rest().sent, rest().waiting], [waiting + rest().packets, 0]);   // the ones that waited, and any that came since
  assert.ok(rest().packets < 3);
});

// ---- what review 107 found

const TIGHT = {policyMaps: {T: {classes: [{name: "class-default", police: {rate: 8000, burst: 1000}}]}}, bind: {eth1: {out: "T"}}};
const ospfInner = {src: "172.16.0.1", dst: "224.0.0.5", ttl: 1, proto: "ospf", ospf: {type: "hello", size: 48}};
const carried = {
  "OSPF in GRE": {proto: "gre", gre: {protocol: 0x0800, inner: ospfInner}},
  "a GRE keepalive": {proto: "gre", gre: {protocol: 0x0800, inner: {src: "10.0.2.9", dst: "10.0.2.1", ttl: 255, proto: "gre", gre: {protocol: 0}}}},
  "the reply to a GRE keepalive": {proto: "gre", gre: {protocol: 0}},
  "OSPF in ESP": {proto: "esp", esp: {spi: 1, seq: 1, block: 16, iv: 16, icv: 12, inner: ospfInner}},
};
for (const [what, inside] of Object.entries(carried)) test(`a tight policer does not drop ${what}`, () => {
  const n = loadSpec(net(TIGHT));
  const q = n.node("R").qos, frame = {type: "ipv4", ip: {src: "10.0.2.1", dst: "10.0.2.9", ttl: 255, ...inside}};
  for (let i = 0; i < 60; i++) assert.ok(q.egress("eth1", structuredClone(frame)), `frame ${i} was dropped`);
});

test("an input policy sees IPv6 as class-default", () => {
  const spec = net(policy([{name: "class-default", police: {rate: 8000, burst: 1000}}], "in", "eth0"), null);
  spec.nodes[0].ifaces6 = {eth0: "2001:db8:1::2/64"}; spec.nodes[0].gw6 = "2001:db8:1::1";
  spec.nodes[1].ifaces6 = {eth0: "2001:db8:1::1/64", eth1: "2001:db8:2::1/64"}; spec.nodes[1].ipv6UnicastRouting = true;
  spec.nodes[2].ifaces6 = {eth0: "2001:db8:2::2/64"}; spec.nodes[2].gw6 = "2001:db8:2::1";
  const n = loadSpec(spec); n.run(n.time + 5);
  assert.ok(ping(n, "A", "2001:db8:2::2").ok);
  const before = qosReport(n, "R")[0].classes[0];
  for (let i = 0; i < 20; i++) ping(n, "A", "2001:db8:2::2", {size: 200});
  const after = qosReport(n, "R")[0].classes[0];
  assert.ok(after.packets - before.packets >= 20, `${after.packets - before.packets} counted`);
  assert.ok(after.policed > before.policed, "nothing policed");
});

test("one round of the shared queues is a few frames, not a second of the line", () => {
  const plan = queuePlan({classes: [{name: "V", priority: 16}, {name: "G", bandwidth: 8}, {name: "H", bandwidth: 16}]}, 128);
  assert.ok(Math.max(...plan.map(p => p.quantum)) <= 1514, JSON.stringify(plan.map(p => p.quantum)));
  assert.deepEqual(plan.map(p => p.quantum), [0, 138, 276, 1514]);
});

// A serial line of 128 kbit/s from R to a second router, B behind it
const serial = (classes, clock = 128000) => ({nodes: [
  {name: "A", kind: "host", ifaces: {eth0: "10.0.1.2/24"}, gw: "10.0.1.1"},
  {name: "R", kind: "router", ifaces: {eth0: "10.0.1.1/24", eth1: "10.0.0.1/30"}, media: {eth1: "serial"}, clockRate: {eth1: clock}, routes: [["10.0.2.0/24", "10.0.0.2"]], qos: policy(classes)},
  {name: "R2", kind: "router", ifaces: {eth0: "10.0.0.2/30", eth1: "10.0.2.1/24"}, media: {eth0: "serial"}, routes: [["10.0.1.0/24", "10.0.0.1"]]},
  {name: "B", kind: "host", ifaces: {eth0: "10.0.2.2/24"}, gw: "10.0.2.1"}],
  links: [["A:eth0", "R:eth0", 1], ["R:eth1", "R2:eth0", 1, {dce: "R:eth1"}], ["R2:eth1", "B:eth0", 1]]});
const busy = (classes = [{name: "VOICE", priority: 32}]) => {
  const n = loadSpec(serial(classes)); n.run(n.time + 30); ping(n, "A", "10.0.2.2"); n.settle(2);
  const got = []; n.taps.add((node, ifn, f) => { if (node.name === "R" && ifn === "eth1" && f.ip?.udp) got.push(f.ip.udp.dport); });
  const send = count => { for (let k = 0; k < count; k++) n.node("A").sendIp({dst: "10.0.2.2", ttl: 64, proto: "udp", udp: {sport: 4000, dport: 5001, payload: null, size: 1000}}); };
  return {n, send, got};
};
const addsUp = (n, when) => { for (const r of qosReport(n, "R")) for (const c of r.classes)
  assert.equal(c.sent + c.dropped + c.policed + c.waiting, c.packets, `${when}: ${c.name} ${JSON.stringify(c)}`); };

test("the counters add up while a serial line is sending", () => {
  const {n, send} = busy();
  send(10);
  for (let i = 0; i < 40; i++) { n.run(n.time + 0.021); addsUp(n, `step ${i}`); }
});

test("a new clock rate keeps what is waiting, and it still adds up", () => {
  const {n, send} = busy();
  send(10); n.run(n.time + 0.02);
  assert.ok(applySpec(n, serial([{name: "VOICE", priority: 32}], 2000000)).ok);
  addsUp(n, "just after");
  n.settle(30); addsUp(n, "after");
  const rest = qosReport(n, "R")[0].classes.at(-1);
  assert.equal(rest.waiting, 0); assert.equal(rest.dropped, 0);
});

for (const gap of [0.01, 5]) test(`frames lost to a cable cut for ${gap} s count as dropped, not sent`, () => {
  const {n, send} = busy();
  const before = qosReport(n, "R")[0].classes.at(-1);
  send(10); n.run(n.time + 0.02);
  n.setLink("R:eth1", false); addsUp(n, "cut"); n.run(n.time + gap); addsUp(n, "down");
  n.setLink("R:eth1", true); n.settle(30); addsUp(n, "restored");
  const after = qosReport(n, "R")[0].classes.at(-1);
  assert.equal(after.sent - before.sent, 0, "counted as sent though the cable was cut");
  assert.equal(after.dropped - before.dropped, after.packets - before.packets);
});

// The same line under another name for R: its cables stay, R is rebuilt
const renamed = (spec, from, to) => {
  const s = structuredClone(spec), ref = r => r.startsWith(from + ":") ? to + r.slice(from.length) : r;
  s.nodes.find(x => x.name === from).name = to;
  s.links = s.links.map(([a, b, delay, o]) => [ref(a), ref(b), delay, ...(o ? [o.dce ? {...o, dce: ref(o.dce)} : o] : [])]);
  return s;
};
const arrivals = n => { const got = []; n.taps.add((node, ifn, f) => { if (f.ip?.udp?.dport === 5001 && node.ifaces[ifn].peer.node.name === "B") got.push(f); }); return got; };

for (const names of [["RX"], ["RX", "RY"]]) test(`frames waiting under a policy still arrive after the router is renamed ${names.length} time(s)`, () => {
  const {n, send} = busy(), got = arrivals(n);
  send(10); n.run(n.time + 0.02);
  let spec = serial([{name: "VOICE", priority: 32}]), from = "R";
  for (const to of names) { spec = renamed(spec, from, to); from = to; assert.ok(applySpec(n, structuredClone(spec)).ok); n.run(n.time + 0.02); }
  n.settle(30);
  assert.equal(got.length, 10);
  const rest = qosReport(n, from)[0].classes.at(-1);
  assert.equal(rest.sent + rest.dropped, rest.packets); assert.equal(rest.dropped, 0); assert.equal(rest.waiting, 0);
});

test("a policy added while a frame is being sent, then the far router rebuilt: the line keeps its speed", () => {
  const withPolicy = serial([{name: "VOICE", priority: 32}]), without = structuredClone(withPolicy);
  delete without.nodes[1].qos;
  const n = loadSpec(without); n.run(n.time + 30); ping(n, "A", "10.0.2.2"); n.settle(2);
  const left = []; n.taps.add((node, ifn, f) => { if (node.name === "R" && ifn === "eth1" && f.ip?.udp?.dport === 5001) left.push(n.time); });
  const send = () => n.node("A").sendIp({dst: "10.0.2.2", ttl: 64, proto: "udp", udp: {sport: 4000, dport: 5001, payload: null, size: 1000}});
  for (let k = 0; k < 12; k++) send();
  n.run(n.time + 0.01);
  assert.ok(applySpec(n, structuredClone(withPolicy)).ok); send(); n.run(n.time + 0.005);
  const far = structuredClone(withPolicy); far.nodes[2].bandwidth = {eth0: 64};
  assert.deepEqual(applySpec(n, far).swapped, ["R2"]);
  n.settle(30);
  assert.equal(left.length, 13);
  const gaps = left.slice(1).map((t, i) => t - left[i]);
  assert.ok(Math.min(...gaps) > 0.064, `1000 bytes take 65 ms at 128 kbit/s: ${gaps.map(g => Math.round(g * 1000))}`);
  assert.equal(n.node("R").ifaces.eth1.shaper.backlog, 0);
});
