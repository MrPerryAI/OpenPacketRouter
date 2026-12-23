import {test} from "node:test";
import assert from "node:assert/strict";
import {Network} from "../src/index.js";
import {eigrpLength, ospf2Length as ospfLength} from "../src/wire-routing.js";

const R1 = extra => ({name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24", eth1: "10.1.0.1/24"}, ...extra});
const R2 = extra => ({name: "R2", kind: "router", ifaces: {eth0: "10.0.0.2/24"}, ...extra});
const spec = (a, b) => ({version: 1, name: "big", nodes: [R1(a), R2(b), {name: "H1", kind: "host", ifaces: {eth0: "10.1.0.10/24"}, gw: "10.1.0.1"}],
  links: [["R1:eth0", "R2:eth0", 1], ["R1:eth1", "H1:eth0", 1]]});
const statics = Array.from({length: 200}, (_, i) => [`172.16.${i}.0/24`, "10.1.0.10"]);
function watch(s, secs, pick) {
  const net = Network.fromSpec(s), sent = [];
  net.taps.add((n, i, f) => { const m = pick(f); if (m) sent.push({from: n.name, ...m}); });
  net.run(secs);
  return {net, sent};
}

test("EIGRP splits a large update the way the interface MTU requires", () => {
  const e = {asn: 1, networks: ["10.0.0.0/8"]};
  const big = spec({routes: statics, eigrp: {...e, redistribute: [{source: "static", metric: [100000, 100, 255, 1, 1500]}]}}, {eigrp: e});
  const net = Network.fromSpec(big); net.run(30);
  net.setLink("R2:eth0", false); net.run(40);
  const sizes = [], counts = [];
  net.taps.add((n, i, f) => { const m = f.ip?.eigrp; if (n.name === "R1" && m?.entries) { sizes.push(20 + eigrpLength(m)); counts.push(m.entries.length); } });
  net.setLink("R2:eth0", true); net.run(60);
  assert.ok(sizes.length > 1 && Math.max(...sizes) <= 1500, `largest datagram ${Math.max(...sizes)}`);
  assert.equal(net.node("R2").eigrp.fib().filter(r => r.cidr.startsWith("172.16.")).length, 200);
});

test("OSPF splits link state updates and acknowledgements at the MTU", () => {
  const o = {networks: ["10.0.0.0/8"]};
  const big = spec({routes: statics, ospf: {...o, routerId: "1.1.1.1", redistribute: [{source: "static"}]}}, {ospf: {...o, routerId: "2.2.2.2"}});
  const {net, sent} = watch(big, 120, f => f.ip?.ospf && ["lsu", "ack"].includes(f.ip.ospf.type) && {type: f.ip.ospf.type, size: 20 + ospfLength(f.ip.ospf)});
  for (const type of ["lsu", "ack"]) { const m = Math.max(...sent.filter(x => x.type === type).map(x => x.size)); assert.ok(m <= 1500, `${type}: ${m} bytes`); }
  assert.equal(net.node("R2").ospf.describe().filter(r => r.network.startsWith("172.16.")).length, 200);
});

test("RIPng repeats the next hop when a split falls between it and its routes", () => {
  const node = {name: "R", kind: "router", ifaces6: {eth0: "2001:db8::1/64"}, ripng: {networks: ["eth0"]}};
  const net = Network.fromSpec({version: 1, name: "n", nodes: [node, {name: "H", kind: "host", ifaces6: {eth0: "2001:db8::2/64"}}], links: [["R:eth0", "H:eth0", 1]]});
  net.run(5);
  const r = net.node("R").ripng ?? net.node("R").v6.ripng;
  const route = {prefix: "x", len: 64, tag: 0, metric: 2};
  const many = k => Array.from({length: k}, () => route), hop = {prefix: "fe80::9", len: 0, tag: 0, metric: 255};
  const packets = [];
  r._send = (ifname, to, m) => packets.push(m.entries);
  r.entries = () => [...many(70), hop, ...many(10)];
  r._output("eth0", null, "all");
  assert.deepEqual(packets.map(p => p.length), [72, 10]);
  assert.equal(packets[1][0], hop);
  packets.length = 0; r.entries = () => [...many(71), hop, ...many(2)];
  r._output("eth0", null, "all");
  assert.deepEqual(packets.map(p => p.length), [71, 3], "a next hop is never the last entry of a packet");
});

test("OSPF still forms an adjacency over a tunnel whose MTU holds less than one header per packet", {timeout: 60000}, () => {
  for (const [mtu, md5] of [[68, false], [68, true], [76, true], [80, true]]) {
    const auth = md5 ? {interfaces: {Tunnel0: {authentication: "md5", messageDigestKeys: {1: "k"}}}} : {};
    const router = (name, k, lan, extra) => ({name, kind: "router", ifaces: {eth0: `192.0.2.${k}/24`, eth1: lan, Tunnel0: `10.9.0.${k}/24`},
      tunnels: {Tunnel0: {source: "eth0", destination: `192.0.2.${3 - k}`, mtu}}, ospf: {networks: ["10.0.0.0/8"], routerId: `${k}.${k}.${k}.${k}`, ...auth, ...extra}, ...(extra ? {routes: statics.slice(0, 5)} : {})});
    const net = Network.fromSpec({version: 1, name: "t", nodes: [router("R1", 1, "10.1.0.1/24", {redistribute: [{source: "static"}]}), router("R2", 2, "10.2.0.1/24"),
      {name: "H1", kind: "host", ifaces: {eth0: "10.1.0.10/24"}, gw: "10.1.0.1"}], links: [["R1:eth0", "R2:eth0", 1], ["R1:eth1", "H1:eth0", 1]]});
    net.run(120);
    const learned = net.node("R2").ospf.describe().filter(r => r.network.startsWith("172.16.")).length;
    assert.equal(learned, 5, `ip mtu ${mtu}${md5 ? " with MD5" : ""}: ${learned} of 5 routes`);
  }
});

test("RIPng puts at least one route in a packet however small the MTU", () => {
  const node = {name: "R", kind: "router", ifaces6: {eth0: "2001:db8::1/64"}, ripng: {networks: ["eth0"]}};
  const net = Network.fromSpec({version: 1, name: "n", nodes: [node, {name: "H", kind: "host", ifaces6: {eth0: "2001:db8::2/64"}}], links: [["R:eth0", "H:eth0", 1]]});
  net.run(5);
  const r = net.node("R").ripng ?? net.node("R").v6.ripng;
  r.node.ifaces.eth0.tunnel = {cfg: {mtu: 68}};
  const route = {prefix: "x", len: 64, tag: 0, metric: 2}, hop = {prefix: "fe80::9", len: 0, tag: 0, metric: 255}, packets = [];
  r._send = (ifname, to, m) => packets.push(m.entries);
  r.entries = () => [route, hop, route, route];
  r._output("eth0", null, "all");
  assert.deepEqual(packets.map(p => p.length), [1, 2, 2]);
});

/** A ring of four routers with 20 ms links; R1 redistributes `n` static routes that hang off its own LAN. */
function ring(n) {
  const e = {asn: 1, networks: ["10.0.0.0/8"]}, r = (name, ifaces, extra = {}) => ({name, kind: "router", ifaces, eigrp: e, ...extra});
  const routes = Array.from({length: n}, (_, i) => [`172.${16 + (i >> 8)}.${i & 255}.0/24`, "10.1.0.10"]);
  return Network.fromSpec({version: 1, name: "ring", nodes: [
    r("R1", {eth0: "10.12.0.1/24", eth1: "10.14.0.1/24", eth2: "10.1.0.1/24"}, {routes, eigrp: {...e, redistribute: [{source: "static", metric: [100000, 100, 255, 1, 1500]}]}}),
    r("R2", {eth0: "10.12.0.2/24", eth1: "10.23.0.2/24"}), r("R3", {eth0: "10.23.0.3/24", eth1: "10.34.0.3/24"}), r("R4", {eth0: "10.34.0.4/24", eth1: "10.14.0.4/24"}),
    {name: "H1", kind: "host", ifaces: {eth0: "10.1.0.10/24"}, gw: "10.1.0.1"}],
    links: [["R1:eth0", "R2:eth0", 20], ["R2:eth1", "R3:eth0", 20], ["R3:eth1", "R4:eth0", 20], ["R4:eth1", "R1:eth1", 20], ["R1:eth2", "H1:eth0", 1]]});
}

test("EIGRP sends the changes that wait for an acknowledgement together", () => {
  const net = ring(400), sizes = [];
  net.taps.add((n, i, f) => { const m = f.ip?.eigrp; if (m?.entries) sizes.push(20 + eigrpLength(m)); });
  const learned = () => ["R2", "R3", "R4"].map(x => net.node(x).eigrp.fib().filter(r => r.cidr.startsWith("172.")).length);
  let t = 0;
  const converge = want => {
    for (let k = 1; k <= 600; k++) { t += 0.1; net.run(t); if (net.time < t) net.time = t; if (learned().every(c => c === want) && ["R1", "R2", "R3", "R4"].every(x => net.node(x).eigrp.topology().every(e => e.state === "P"))) return k / 10; }
    return Infinity;
  };
  const times = {start: converge(400)};
  net.setLink("R1:eth2", false); times.gone = converge(0);
  net.setLink("R1:eth2", true); times.back = converge(400);
  for (const [event, s] of Object.entries(times)) assert.ok(s <= 5, `${event}: ${s} s`);
  assert.ok(Math.max(...sizes) <= 1500, `largest datagram ${Math.max(...sizes)}`);
});

test("OSPF splits link state requests at the MTU", () => {
  const o = {networks: ["10.0.0.0/8"]};
  for (const mtu of [576, 1500]) {
    const s = spec({routes: statics, ospf: {...o, routerId: "1.1.1.1", redistribute: [{source: "static"}]}}, {ospf: {...o, routerId: "2.2.2.2"}});
    s.nodes[0].ifaces.Tunnel0 = "10.9.0.1/30"; s.nodes[1].ifaces.Tunnel0 = "10.9.0.2/30";
    s.nodes[0].tunnels = {Tunnel0: {source: "eth0", destination: "192.0.2.2", mtu}}; s.nodes[1].tunnels = {Tunnel0: {source: "eth0", destination: "192.0.2.1", mtu}};
    s.nodes[0].ifaces.eth0 = "192.0.2.1/24"; s.nodes[1].ifaces.eth0 = "192.0.2.2/24";
    const {net, sent: all} = watch(s, 120, f => { const p = f.ip?.gre?.inner; return p?.ospf?.type === "lsr" && {size: 20 + ospfLength(p.ospf)}; });
    const largest = Math.max(...all.map(x => x.size));
    assert.ok(all.length > 1 && largest <= mtu, `ip mtu ${mtu}: largest request ${largest} bytes`);
    assert.ok(largest > mtu - 24 - 12, `ip mtu ${mtu}: requests are filled (${largest} bytes)`);
    assert.equal(net.node("R2").ospf.describe().filter(r => r.network.startsWith("172.16.")).length, 200);
  }
});
