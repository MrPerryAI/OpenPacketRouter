// A GRE packet in Studio: its colour and list line, the inspector's cards (outer IPv4, GRE, the packet inside) and the layer-by-layer text.
import test from "node:test";
import assert from "node:assert/strict";
import {loadSpec} from "../../engine/src/spec.js";
import {frameKind, describeFrame, routingTable} from "../../studio/src/sim.js";
import {decodeStep} from "../../studio/src/pdu.js";
import {processing} from "../../engine/src/layers.js";
import {KINDS, kindName} from "../../studio/src/constants.js";

const inner = {src: "10.1.0.10", dst: "10.2.0.10", ttl: 63, proto: "icmp", icmp: {type: 8, code: 0, id: 1, seq: 1}};
const gre = (over = {}) => ({type: "ipv4", src: "02:00:00:00:00:01", dst: "02:00:00:00:00:02",
  ip: {src: "203.0.113.1", dst: "198.51.100.1", ttl: 255, proto: "gre", gre: {protocol: 0x0800, inner, ...over}}});
const cards = f => decodeStep({frame: f, from: "R1", fromIf: "eth1", to: "ISP", toIf: "eth0", link: 0, t: 0, arrive: 0.001}, {links: [["R1:eth1", "ISP:eth0"]]});

test("a GRE packet has its own kind and says what it carries", () => {
  assert.equal(frameKind(gre()), "gre"); assert.ok(KINDS.includes("gre")); assert.equal(kindName("gre"), "GRE");
  assert.equal(describeFrame(gre()), "GRE 203.0.113.1 → 198.51.100.1 carrying ICMP echo request 10.1.0.10 → 10.2.0.10, TTL 255");
  assert.match(describeFrame(gre({protocol: 0, inner: undefined})), /^GRE \S+ → \S+ keepalive/);
});

test("the inspector shows the outer header, the GRE header and the packet inside", () => {
  const c = cards(gre({key: 7}));
  assert.deepEqual(c.map(x => x.title), ["Layer 1 · Cable and port", "Layer 2 · Ethernet II", "Layer 3 · IPv4 (outer)", "GRE header", "Layer 3 · IPv4 (inside the tunnel)", "Layer 3 · ICMP, carried in an IP packet"]);
  const rows = Object.fromEntries(c[3].rows);
  assert.equal(rows["Carries"], "0x0800 (IPv4)"); assert.equal(rows["Key"], "7");
  assert.equal(Object.fromEntries(c[4].rows)["Source IP"], "10.1.0.10");
});

test("the layer text says who opens the packet", () => {
  const p = processing(gre(), {fromKind: "router", toKind: "router", from: "R1", to: "ISP"});
  const text = [...p.out, ...p.in].flatMap(x => x.lines).join(" ");
  assert.match(text, /GRE header.*10\.1\.0\.10 → 10\.2\.0\.10/);
  assert.match(text, /never reads the packet inside/);
});

test("the device panel's routing table follows the tunnel: no connected route while it is down, and a route into it names it", () => {
  const spec = {version: 1, nodes: [{name: "R1", kind: "router", ifaces: {eth0: "203.0.113.1/30", Tunnel0: "172.16.0.1/30"}, gw: "203.0.113.2",
    routes: [["10.2.0.0/24", "Tunnel0"]], tunnels: {Tunnel0: {source: "eth0", destination: "198.51.100.1"}}},
  {name: "ISP", kind: "router", ifaces: {eth0: "203.0.113.2/30"}}], links: [["R1:eth0", "ISP:eth0"]]};
  const net = loadSpec(spec); net._start(); net.run(2);
  const r1 = net.node("R1");
  assert.deepEqual(routingTable(r1).filter(r => r.iface === "Tunnel0").map(r => r.dst), ["172.16.0.0/30", "10.2.0.0/24"]);
  net.setLink("R1:eth0", false); net.run(4);
  assert.deepEqual(routingTable(r1).filter(r => r.iface === "Tunnel0"), []);
});
