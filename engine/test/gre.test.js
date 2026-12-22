import test from "node:test";
import assert from "node:assert/strict";
import {Network, ping, traceroute, validateSpec, applySpec, frameBytes, tcpRequest} from "../src/index.js";

const net24 = (a, b) => ({[a]: b});
/** H1 - R1 - ISP - R2 - H2. The provider knows nothing of the two LANs; R1 and R2 join them with a tunnel. */
export function vpn({r1 = {}, r2 = {}, t1 = {}, t2 = {}, isp = {}} = {}) {
  return {version: 1, nodes: [
    {name: "H1", kind: "host", ifaces: net24("eth0", "10.1.0.10/24"), gw: "10.1.0.1"},
    {name: "R1", kind: "router", ifaces: {eth0: "10.1.0.1/24", eth1: "203.0.113.1/30", Tunnel0: "172.16.0.1/30"},
      routes: [["0.0.0.0/0", "203.0.113.2"], ["10.2.0.0/24", "172.16.0.2"]], tunnels: {Tunnel0: {source: "eth1", destination: "198.51.100.1", ...t1}}, ...r1},
    {name: "ISP", kind: "router", ifaces: {eth0: "203.0.113.2/30", eth1: "198.51.100.2/30"}, ...isp},
    {name: "R2", kind: "router", ifaces: {eth0: "198.51.100.1/30", eth1: "10.2.0.1/24", Tunnel0: "172.16.0.2/30"},
      routes: [["0.0.0.0/0", "198.51.100.2"], ["10.1.0.0/24", "172.16.0.1"]], tunnels: {Tunnel0: {source: "198.51.100.1", destination: "203.0.113.1", ...t2}}, ...r2},
    {name: "H2", kind: "host", ifaces: net24("eth0", "10.2.0.10/24"), gw: "10.2.0.1"},
  ], links: [["H1:eth0", "R1:eth0"], ["R1:eth1", "ISP:eth0"], ["ISP:eth1", "R2:eth0"], ["R2:eth1", "H2:eth0"]]};
}
const boot = spec => { const net = Network.fromSpec(spec); net._start(); net.run(net.time + 1); return net; };
const later = (net, s) => net.run(net.time + s);
const tap = net => { const seen = []; net.taps.add((n, i, f) => seen.push({from: `${n.name}:${i}`, f})); return seen; };
const tun = (net, r, name = "Tunnel0") => net.node(r).ifaces[name].tunnel;

test("the spec accepts a tunnel and rejects what a tunnel cannot be", () => {
  const v = validateSpec(vpn({t1: {key: 7, mtu: 1400, keepalive: {seconds: 10, retries: 3}}}));
  assert.ok(v.ok, JSON.stringify(v.errors)); assert.deepEqual(v.warnings, []);
  const bad = vpn({t1: {source: "eth9", destination: "somewhere", key: -1, mtu: 10, keepalive: {seconds: 0}, colour: 1}});
  const paths = validateSpec(bad).errors.map(e => e.path);
  for (const k of ["source", "destination", "key", "mtu", "keepalive", "colour"]) assert.ok(paths.includes(`$.nodes[1].tunnels.Tunnel0.${k}`), `${k}: ${paths}`);
  const cabled = vpn(); cabled.links.push(["R1:Tunnel0", "H2:eth1"]);
  assert.match(validateSpec(cabled).errors.map(e => e.message).join(), /tunnel/i);
});

test("a ping crosses the tunnel in GRE; the provider only sees the outer addresses", () => {
  const net = boot(vpn()), seen = tap(net);
  assert.equal(tun(net, "R1").up, true);
  assert.equal(ping(net, "H1", "10.2.0.10").ok, true);
  const out = seen.find(x => x.from === "R1:eth1" && x.f.ip?.proto === "gre").f.ip;
  assert.equal(out.src, "203.0.113.1"); assert.equal(out.dst, "198.51.100.1"); assert.equal(out.ttl, 255);
  assert.equal(out.gre.protocol, 0x0800); assert.equal(out.gre.key, undefined);
  assert.equal(out.gre.inner.src, "10.1.0.10"); assert.equal(out.gre.inner.dst, "10.2.0.10"); assert.equal(out.gre.inner.ttl, 63);
  assert.equal(out.gre.inner.icmp.type, 8);
  assert.ok(seen.some(x => x.from === "ISP:eth1" && x.f.ip?.gre), "the provider forwards the outer packet");
});

test("GRE adds 24 bytes, 28 with a key", () => {
  const inner = {src: "10.1.0.10", dst: "10.2.0.10", ttl: 63, proto: "icmp", icmp: {type: 8, size: 100}};
  const outer = key => ({type: "ipv4", ip: {src: "a", dst: "b", ttl: 255, proto: "gre", gre: {protocol: 0x0800, ...key, inner}}});
  const plain = frameBytes({type: "ipv4", ip: inner});
  assert.equal(frameBytes(outer({})), plain + 24); assert.equal(frameBytes(outer({key: 5})), plain + 28);
});

test("traceroute shows the tunnel as one hop", () => {
  const net = boot(vpn());
  assert.deepEqual(traceroute(net, "H1", "10.2.0.10").hops.map(h => h.from), ["10.1.0.1", "172.16.0.2", "10.2.0.10"]);
});

test("the key must match at both ends", () => {
  const good = boot(vpn({t1: {key: 42}, t2: {key: 42}})), seen = tap(good);
  assert.equal(ping(good, "H1", "10.2.0.10").ok, true);
  assert.equal(seen.find(x => x.f.ip?.gre).f.ip.gre.key, 42);
  const bad = boot(vpn({t1: {key: 42}, t2: {key: 43}})), wire = tap(bad);
  assert.equal(ping(bad, "H1", "10.2.0.10").ok, false);
  assert.ok(wire.some(x => x.f.ip?.icmp?.type === 3 && x.f.ip.icmp.code === 3 && x.f.ip.src === "198.51.100.1"), "R2 answers port unreachable");
});

test("no route to the destination, a dead source or a shutdown keep the tunnel down", () => {
  const none = boot(vpn({r1: {routes: []}}));
  assert.equal(tun(none, "R1").up, false); assert.match(tun(none, "R1").reason, /no route/);
  assert.equal(none.node("R1").route("172.16.0.2"), null, "no connected route while it is down");
  const net = boot(vpn());
  net.setLink("R1:eth1", false); later(net, 1);
  assert.equal(tun(net, "R1").up, false); assert.match(tun(net, "R1").reason, /source/);
  net.setLink("R1:eth1", true); later(net, 2);
  assert.equal(tun(net, "R1").up, true);
  const shut = boot(vpn({r1: {shutdown: ["Tunnel0"]}}));
  assert.equal(tun(shut, "R1").up, false);
  const half = boot(vpn({t1: {destination: undefined}}));
  assert.match(tun(half, "R1").reason, /destination/);
});

test("a static route out of the tunnel follows its state", () => {
  const net = boot(vpn({r1: {routes: [["0.0.0.0/0", "203.0.113.2"], ["10.2.0.0/24", "Tunnel0"]]}}));
  assert.equal(net.node("R1").route("10.2.0.10").iface, "Tunnel0");
  assert.equal(ping(net, "H1", "10.2.0.10").ok, true);
});

test("without keepalives the tunnel stays up when the far end is gone; with them it goes down and comes back", () => {
  const plain = boot(vpn()); plain.setLink("ISP:eth1", false); later(plain, 60);
  assert.equal(tun(plain, "R1").up, true);
  const net = boot(vpn({t1: {keepalive: {seconds: 5, retries: 3}}})), seen = tap(net);
  later(net, 20);
  assert.equal(tun(net, "R1").up, true);
  const sent = seen.find(x => x.from === "R1:eth1" && x.f.ip?.gre?.inner?.proto === "gre").f.ip.gre.inner;
  assert.equal(sent.src, "198.51.100.1"); assert.equal(sent.dst, "203.0.113.1"); assert.equal(sent.gre.protocol, 0);
  assert.equal(frameBytes({type: "ipv4", ip: sent}), 14 + 20 + 4, "the reply holds nothing: an IP and a GRE header");
  assert.ok(seen.some(x => x.from === "R2:eth0" && x.f.ip?.proto === "gre" && x.f.ip.gre.protocol === 0), "R2 routes the reply back, with no keepalive configured itself");
  net.setLink("ISP:eth1", false); later(net, 9);
  assert.equal(tun(net, "R1").up, true, "not before the retries are used up");
  later(net, 12);
  assert.equal(tun(net, "R1").up, false); assert.match(tun(net, "R1").reason, /keepalive/);
  net.setLink("ISP:eth1", true); later(net, 7);
  assert.equal(tun(net, "R1").up, true);
});

test("keepalives fail when the far tunnel is shut down", () => {
  const net = boot(vpn({t1: {keepalive: {seconds: 2, retries: 2}}, r2: {shutdown: ["Tunnel0"]}}));
  later(net, 8);
  assert.equal(tun(net, "R1").up, false);
});

const ospf = (extra = []) => ({networks: ["172.16.0.0/30", ...extra], passive: ["eth0", "eth1"].filter(x => extra.length && x === extra[0])});
const routed = (opts = {}) => vpn({...opts,
  r1: {routes: [["0.0.0.0/0", "203.0.113.2"]], ospf: {networks: ["172.16.0.0/30", "10.1.0.0/24"]}, ...opts.r1},
  r2: {routes: [["0.0.0.0/0", "198.51.100.2"]], ospf: {networks: ["172.16.0.0/30", "10.2.0.0/24"]}, ...opts.r2}});

test("OSPF forms a point-to-point adjacency over the tunnel at cost 1000", () => {
  const net = boot(routed()), seen = tap(net); later(net, 30);
  const o = net.node("R1").ospf;
  assert.deepEqual(o.neighbors().map(n => `${n.state} ${n.iface}`), ["Full Tunnel0"]);
  const i = o.interfaces().find(x => x.iface === "Tunnel0");
  assert.equal(i.type, "point-to-point"); assert.equal(i.cost, 1000);
  assert.equal(net.node("R1").route("10.2.0.10").iface, "Tunnel0");
  assert.equal(ping(net, "H1", "10.2.0.10").ok, true);
  later(net, 11);
  const hello = seen.find(x => x.f.ip?.gre?.inner?.ospf?.type === "hello").f.ip.gre.inner;
  assert.equal(hello.dst, "224.0.0.5"); assert.equal(hello.ttl, 1);
});

for (const [name, cfg] of [["EIGRP", {eigrp: {asn: 1, networks: ["10.0.0.0/8", "172.16.0.0/30"]}}], ["RIP", {rip: {networks: ["10.0.0.0/8", "172.16.0.0/30"]}}]]) {
  test(`${name} runs over the tunnel`, () => {
    const net = boot(vpn({r1: {routes: [["0.0.0.0/0", "203.0.113.2"]], ...cfg}, r2: {routes: [["0.0.0.0/0", "198.51.100.2"]], ...cfg}}));
    later(net, 40);
    assert.equal(net.node("R1").route("10.2.0.10")?.iface, "Tunnel0");
    assert.equal(ping(net, "H1", "10.2.0.10").ok, true);
  });
}

test("learning the tunnel destination through the tunnel is recursive routing: it goes down, says so, and tries again", () => {
  const spec = routed({r2: {ospf: {networks: ["172.16.0.0/30", "10.2.0.0/24", "198.51.100.0/30"]}}});
  const net = boot(spec); const lines = [];
  net.logbus = {emit: (d, m) => lines.push(`${d} ${m.facility}-${m.mnemonic} ${m.text}`), onTrace() {}, packet() {}, linkState() {}, ospfNeighbor() {}, silent: 0};
  later(net, 30);
  assert.ok(lines.some(l => /R1 TUN-RECURDOWN Tunnel0 temporarily disabled due to recursive routing/.test(l)), lines.join("\n"));
  assert.equal(tun(net, "R1").up, false); assert.match(tun(net, "R1").reason, /recursive/);
  const before = lines.filter(l => /RECURDOWN/.test(l)).length;
  later(net, 120);
  assert.ok(lines.filter(l => /RECURDOWN/.test(l)).length > before, "it comes back and fails again");
});

test("the tunnel MTU: a large packet is fragmented and reassembled, or refused when it may not be", () => {
  const net = boot(vpn()), seen = tap(net);
  assert.equal(ping(net, "H1", "10.2.0.10", {size: 1472}).ok, true);
  const frags = seen.filter(x => x.from === "R1:eth1" && x.f.ip?.gre?.inner?.icmp);
  assert.equal(frags.length, 2);
  assert.deepEqual(frags.map(x => [x.f.ip.gre.inner.frag.offset, x.f.ip.gre.inner.frag.bytes, x.f.ip.gre.inner.frag.more]), [[0, 1456, true], [1456, 24, false]]);
  assert.equal(frameBytes(frags[0].f), 14 + 20 + 4 + 20 + 1456);
  const r = ping(net, "H1", "10.2.0.10", {size: 1472, df: true});
  assert.deepEqual({ok: r.ok, from: r.from, error: r.error}, {ok: false, from: "10.1.0.1", error: "fragmentation needed"});
  assert.equal(ping(net, "H1", "10.2.0.10", {size: 1448, df: true}).ok, true, "1476 bytes just fit");
  assert.equal(ping(net, "R1", "10.2.0.10", {size: 1472, df: true}).error, "fragmentation needed", "the router's own ping too");
  const small = boot(vpn({t1: {mtu: 600}})), wire = tap(small);
  assert.equal(ping(small, "H1", "10.2.0.10", {size: 1000}).ok, true);
  assert.equal(wire.filter(x => x.from === "R1:eth1" && x.f.ip?.gre).length, 2);
  const srv = vpn(); srv.nodes[4].services = {tcp: {7: "echo"}};
  assert.equal(tcpRequest(boot(srv), "H1", "10.2.0.10", 7, {size: 5000}).ok, true, "a TCP transfer gets through too");
});

test("changes apply to the running routers: tunnel settings, address, shutdown, a new tunnel and its removal", () => {
  const spec = routed(), net = boot(spec); later(net, 30);
  const r1 = net.node("R1"), proc = r1.ospf;
  const change = fn => { const s = structuredClone(net.spec); fn(s.nodes[1], s); const r = applySpec(net, s); assert.ok(r.ok, r.reason); assert.deepEqual(r.swapped, []); later(net, 1); return r; };
  change(n => { n.tunnels.Tunnel0.destination = "198.51.100.9"; });
  assert.equal(net.node("R1"), r1); assert.equal(r1.ospf, proc);
  later(net, 45); assert.deepEqual(r1.ospf.neighbors(), []);
  change(n => { n.tunnels.Tunnel0.destination = "198.51.100.1"; }); later(net, 30);
  assert.equal(r1.ospf.neighbors()[0].state, "Full");
  change(n => { n.shutdown = ["Tunnel0"]; }); assert.equal(tun(net, "R1").up, false);
  change(n => { delete n.shutdown; }); assert.equal(tun(net, "R1").up, true);
  change(n => { n.ifaces.Tunnel1 = "172.16.1.1/30"; n.tunnels.Tunnel1 = {source: "eth1", destination: "198.51.100.1", key: 1}; });
  assert.equal(r1.route("172.16.1.2").iface, "Tunnel1");
  change(n => { n.ifaces.Tunnel1 = "172.16.2.1/30"; });
  assert.equal(r1.route("172.16.2.2").iface, "Tunnel1");
  change(n => { delete n.ifaces.Tunnel1; delete n.tunnels.Tunnel1; });
  assert.equal(r1.ifaces.Tunnel1, undefined); assert.equal(r1.route("172.16.2.2").iface, "eth1");
  assert.equal(net.node("R1"), r1);
});
