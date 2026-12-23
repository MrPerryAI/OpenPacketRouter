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
