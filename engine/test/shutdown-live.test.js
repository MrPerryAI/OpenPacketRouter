// `shutdown` in the spec (SVIs, port-channels, router/host interfaces, subinterfaces) and applying a changed spec to a running network (live.js).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {loadSpec, validateSpec, applySpec, ping} from "../src/index.js";

const clone = o => JSON.parse(JSON.stringify(o));
const load = name => JSON.parse(fs.readFileSync(new URL(`../../examples/${name}/spec.json`, import.meta.url), "utf8"));
const up = (net, a, b) => { net.flushCaches(); return ping(net, a, b).ok; };
const start = spec => { const net = loadSpec(spec); net._start(); net.run(40); return net; };

test("shutdown validates: unknown names and switch ports are refused", () => {
  const s = load("l3-switch");
  const bad = clone(s); bad.nodes.find(n => n.name === "SW1").shutdown = ["nope"];
  assert.ok(validateSpec(bad).errors.some(e => /not an interface/.test(e.message)));
  const port = clone(s), sw = port.nodes.find(n => n.name === "SW1"); sw.shutdown = [sw.ifaces && Object.keys(sw.ifaces)[0], "p1"];
  assert.ok(validateSpec(port).errors.some(e => /blocked/.test(e.message)));
  const ok = clone(s); ok.nodes.find(n => n.name === "SW1").shutdown = [Object.keys(sw.ifaces)[0]];
  assert.deepEqual(validateSpec(ok).errors, []);
});

test("shutdown on an SVI stops routing through it", () => {
  const s = load("l3-switch"), sw = s.nodes.find(n => n.name === "SW1");
  assert.ok(up(start(s), "A", "10.0.20.12"), "routed before");
  const down = clone(s); down.nodes.find(n => n.name === "SW1").shutdown = ["vlan20"];
  const net = start(down);
  assert.equal(up(net, "A", "10.0.20.12"), false);
  assert.equal(up(net, "SW1", "10.0.20.12"), false);
});

test("shutdown on a router interface takes the cable down for both ends", () => {
  const s = load("nat-lab"), r = s.nodes.find(n => n.name === "R");
  const out = Object.keys(r.ifaces)[1];
  const down = clone(s); down.nodes.find(n => n.name === "R").shutdown = [out];
  const net = start(down);
  const link = net.node("R").ifaces[out].link;
  assert.equal(link.up, false);
  assert.equal(net.node("R").routingTable().some(x => x.iface === out), false);
  assert.equal(up(net, "A", "203.0.113.50"), false);
});

test("a changed spec applies to a running network: state survives, a route does not restart either device", () => {
  const s = load("nat-lab"), net = start(s);
  net.flushCaches();
  assert.ok(ping(net, "B", "203.0.113.50").ok);
  const before = net.node("R").nat.table().length, time = net.time, frames = net.counters.size;
  assert.ok(before > 0);
  const next = clone(s); next.nodes.find(n => n.name === "S").about = "touched"; next.nodes.find(n => n.name === "A").routes = [...(next.nodes.find(n => n.name === "A").routes || []), ["198.51.100.0/24", "10.1.0.1"]];
  const r = applySpec(net, next);
  assert.ok(r.ok);
  assert.deepEqual(r.swapped, []);
  assert.deepEqual(r.patched, ["A"], "S only got a new note (about): nothing about it restarts");
  assert.equal(net.node("R").nat.table().length, before, "the router's NAT table is untouched");
  assert.equal(net.time, time, "the clock did not restart");
  assert.ok(net.counters.size >= frames);
  assert.ok(net.node("R").arp.size > 0, "the router kept its ARP cache");
  assert.ok(ping(net, "B", "203.0.113.50").ok, "traffic still works");
});

test("shutdown applied to a running network cuts traffic, and no shutdown brings it back", () => {
  const s = load("l3-switch"), net = start(s);
  assert.ok(up(net, "A", "10.0.20.12"));
  const down = clone(s); down.nodes.find(n => n.name === "SW1").shutdown = ["vlan20"];
  assert.ok(applySpec(net, down).ok);
  net.run(net.time + 5);
  assert.equal(up(net, "A", "10.0.20.12"), false);
  assert.ok(applySpec(net, s).ok);
  net.run(net.time + 5);
  assert.ok(up(net, "A", "10.0.20.12"));
  const r = clone(load("nat-lab")), live = start(r), out = Object.keys(r.nodes.find(n => n.name === "R").ifaces)[1];
  const off = clone(r); off.nodes.find(n => n.name === "R").shutdown = [out];
  assert.ok(applySpec(live, off).ok);
  assert.equal(live.node("R").ifaces[out].link.up, false);
  assert.equal(live.node("B").ifaces[Object.keys(live.node("B").ifaces)[0]].link.up, true);
  assert.ok(applySpec(live, r).ok);
  assert.equal(live.node("R").ifaces[out].link.up, true);
});

test("applySpec refuses a changed shape and a rename is followed", () => {
  const s = load("nat-lab"), net = start(s);
  const fewer = clone(s); fewer.nodes.pop();
  assert.equal(applySpec(net, fewer).ok, false);
  const named = clone(s); named.nodes.find(n => n.name === "A").name = "AA"; named.links = named.links.map(l => l.map(x => typeof x === "string" && x.startsWith("A:") ? "AA" + x.slice(1) : x));
  assert.ok(applySpec(net, named).ok);
  assert.ok(net.node("AA") && net.node("A") === net.node("AA"));
});

test("ping options: size changes the frame bytes (both ways), source picks the address the reply comes back to", async () => {
  const {frameBytes} = await import("../src/link.js");
  const s = load("nat-lab"), net = start(s);
  const sizes = [];
  net.taps.add((node, ifname, f) => { if (f.type === "ipv4" && f.ip.proto === "icmp" && [0, 8].includes(f.ip.icmp.type)) sizes.push(frameBytes(f)); });
  net.flushCaches();
  assert.ok(ping(net, "B", "203.0.113.50", {size: 500}).ok);
  assert.ok(sizes.length >= 2 && sizes.every(x => x >= 500 + 8 + 20 + 14), sizes.join(","));
  const own = s.nodes.find(n => n.name === "B").ifaces.eth0.split("/")[0];
  assert.ok(ping(net, "B", "203.0.113.50", {source: own}).ok);
  assert.equal(ping(net, "B", "203.0.113.50", {source: "10.9.9.9"}).ok, false);
  assert.match(ping(net, "B", "203.0.113.50", {source: "10.9.9.9"}).error, /is not an address of B/);
});

test("router advertisement lifetimes expire: the learned address and default route go away without a newer advertisement", () => {
  const s = load("ipv6-autoconfig"), r = s.nodes.find(n => n.kind === "router");
  for (const x of Object.values(r.ra)) { x.routerLifetime = 30; x.validLifetime = 40; x.preferredLifetime = 20; x.interval = 1000; }
  const net = loadSpec(s); net._start(); net.run(15);
  const host = s.nodes.find(n => n.slaac).name, learned = () => net.node(host).v6.learned();
  assert.ok(learned().addresses.length && learned().routes.length, "learned at first");
  net.run(net.time + 25);   // past the router lifetime (30 s after the advertisement), before the valid lifetime (40 s)
  assert.equal(learned().routes.length, 0, "default router gone");
  assert.ok(learned().addresses.length, "address still valid");
  net.run(net.time + 30);
  assert.equal(learned().addresses.length, 0, "address gone after its valid lifetime");
});

function raLab(port, extra = {}) {
  const svi = port === "vlan1";
  const spec = {nodes: [
    {name: "R", kind: port === "eth0" ? "router" : "switch", ipv6UnicastRouting: true,
      linkLocal6: {[port]: "fe80::1"}, ...extra},
    {name: "H", kind: "host", slaac: ["eth0"]}],
    links: [["R:" + (svi ? "p1" : port), "H:eth0"]]};
  if (svi) spec.nodes[0].vlans = {p1: {mode: "access", access: 1}};
  const net = start(clone(spec)), host = net.node("H").v6, frames = [];
  const gateways = () => host.learned().routes.map(r => r.via);
  assert.deepEqual(gateways(), ["fe80::1"]);
  const receive = host.onRa.bind(host);
  host.onRa = (iface, packet) => {
    frames.push([packet.src, packet.icmp.routerLifetime]);
    return receive(iface, packet);
  };
  const edit = (changes, wait = true) => {
    Object.assign(spec.nodes[0], changes);
    assert.ok(applySpec(net, clone(spec)).ok);
    if (wait) net.run(net.time + 2);
  };
  return {net, host, gateways, frames, edit};
}

for (const port of ["eth0", "vlan1", "p1"]) {
  test(port + " changes its advertised gateway and withdraws before shutdown", () => {
    const {edit, gateways, frames} = raLab(port, {ifaces6: {[port]: "2001:db8::1/64"}});
    edit({linkLocal6: {[port]: "fe80::2"}});
    assert.deepEqual(frames[0], ["fe80::1", 0]);
    assert.deepEqual(gateways(), ["fe80::2"]);
    edit({linkLocal6: undefined});
    assert.equal(gateways().length, 1);
    assert.notEqual(gateways()[0], "fe80::2");
    edit({linkLocal6: {[port]: "fe80::3"}});
    assert.deepEqual(gateways(), ["fe80::3"]);
    const key = port === "p1" ? "blocked" : "shutdown";
    edit({[key]: [port]});
    assert.deepEqual(gateways(), []);
    frames.length = 0;
    edit({[key]: []});
    assert.deepEqual(frames, [["fe80::3", 1800]]);
    assert.deepEqual(gateways(), ["fe80::3"]);
  });
}

test("removing a link-local-only SVI withdraws its gateway", () => {
  const {edit, gateways} = raLab("vlan1");
  edit({linkLocal6: undefined});
  assert.deepEqual(gateways(), []);
});

test("a pulled cable leaves the gateway until timeout", () => {
  const {net, gateways, frames} = raLab("eth0");
  net.setLink("R:eth0", false);
  net.run(net.time + 5);
  assert.deepEqual(gateways(), ["fe80::1"]);
  assert.deepEqual(frames, []);
  net.run(net.time + 2000);
  assert.deepEqual(gateways(), []);
});

test("removing an explicit prefix and readdressing a routed port retain valid SLAAC addresses", () => {
  // Default radvd stops listing removed prefixes. Without a shorter lifetime in a prefix
  // option the host keeps each address until the last advertised valid lifetime expires.
  const settings = {validLifetime: 100, preferredLifetime: 50, interval: 90};
  const {net, host, edit} = raLab("p1", {ifaces6: {p1: "2001:db8:1::1/64"},
    ra: {p1: {...settings, prefix: "2001:db8:2::/64"}}});
  const prefixes = () => host.learned().addresses.map(a => a.address.split(":")[2]).sort();
  assert.deepEqual(prefixes(), ["1", "2"]);
  edit({ra: {p1: settings}});
  edit({ifaces6: {p1: "2001:db8:3::1/64"}});
  assert.deepEqual(prefixes(), ["1", "2", "3"]);
  net.run(net.time + 105);
  assert.deepEqual(prefixes(), ["3"]);
});

test("a subinterface coming up during a router swap announces once", () => {
  const spec = {nodes: [
    {name: "R", kind: "router", ipv6UnicastRouting: true, subifVlan: {"eth0.10": 10},
      ifaces: {"eth0.10": "10.0.10.1/24"}, ifaces6: {"eth0.10": "2001:db8:a::1/64"}, linkLocal6: {"eth0.10": "fe80::1"}},
    {name: "S", kind: "switch", vlans: {p1: {mode: "trunk"}, p2: {mode: "access", access: 10}}},
    {name: "H", kind: "host", slaac: ["eth0"]}],
    links: [["R:eth0", "S:p1"], ["S:p2", "H:eth0"]]};
  spec.nodes[0].shutdown = ["eth0.10"];
  const net = start(clone(spec)), host = net.node("H").v6;
  const frames = [], receive = host.onRa.bind(host);
  host.onRa = (iface, packet) => {
    frames.push(packet.icmp.routerLifetime);
    return receive(iface, packet);
  };
  spec.nodes[0].shutdown = [];
  spec.nodes[0].ifaces.eth1 = "192.0.2.1/24";
  assert.deepEqual(applySpec(net, clone(spec)).swapped, ["R"]);
  net.run(net.time + 20);
  assert.deepEqual(frames, [1800]);
});

test("parent shutdown withdraws the VLAN gateway and bringing it up announces once", () => {
  const spec = {nodes: [
    {name: "R", kind: "router", ipv6UnicastRouting: true, subifVlan: {"eth0.10": 10},
      ifaces: {"eth0.10": "10.0.10.1/24"}, ifaces6: {"eth0.10": "2001:db8:a::1/64"}, linkLocal6: {"eth0.10": "fe80::1"}},
    {name: "S", kind: "switch", vlans: {p1: {mode: "trunk"}, p2: {mode: "access", access: 10}}},
    {name: "H", kind: "host", slaac: ["eth0"]}],
    links: [["R:eth0", "S:p1"], ["S:p2", "H:eth0"]]};
  const net = start(clone(spec)), host = net.node("H").v6;
  const gateways = () => host.learned().routes.map(r => r.via);
  const frames = [], receive = host.onRa.bind(host);
  host.onRa = (iface, packet) => {
    frames.push(packet.icmp.routerLifetime);
    return receive(iface, packet);
  };
  assert.deepEqual(gateways(), ["fe80::1"]);
  for (const shutdown of [["eth0"], []]) {
    spec.nodes[0].shutdown = shutdown;
    assert.ok(applySpec(net, clone(spec)).ok);
    net.run(net.time + 20);
    assert.deepEqual(gateways(), shutdown.length ? [] : ["fe80::1"]);
  }
  assert.deepEqual(frames, [0, 1800]);
});

test("a changed gateway waits for duplicate address detection", () => {
  const {net, edit, frames} = raLab("vlan1", {dad: true});
  const at = net.time, times = [];
  const host = net.node("H").v6, receive = host.onRa.bind(host);
  host.onRa = (iface, packet) => {
    times.push(net.time - at);
    return receive(iface, packet);
  };
  edit({linkLocal6: {vlan1: "fe80::2"}});
  assert.deepEqual(frames, [["fe80::1", 0], ["fe80::2", 1800]]);
  assert.ok(times[1] >= 1);
});

for (const port of ["vlan1", "eth0"]) {
  test("DAD keeps a waiting announcement across replacement on " + port, () => {
    const {edit, frames, gateways, net} = raLab(port, {dad: true});
    const at = net.time;
    edit({linkLocal6: {[port]: "fe80::2"}}, false);
    if (port === "eth0") net.run(net.time + 0.5);
    edit({ifaces6: {[port === "eth0" ? "eth1" : "vlan20"]: "2001:db8:20::1/64"}}, false);
    net.run(at + 0.99);
    assert.deepEqual(frames, [["fe80::1", 0]]);
    net.run(at + 1.1);
    assert.deepEqual(frames, [["fe80::1", 0], ["fe80::2", 1800]]);
    net.run(at + 20);
    assert.deepEqual(frames, [["fe80::1", 0], ["fe80::2", 1800]]);
    assert.deepEqual(gateways(), ["fe80::2"]);
  });
}

test("DAD keeps an unchanged gateway usable for immediate withdrawal", () => {
  const {edit, frames, gateways} = raLab("vlan1", {dad: true});
  edit({ifaces6: {vlan20: "2001:db8:20::1/64"}}, false);
  edit({shutdown: ["vlan1"]});
  assert.deepEqual(frames, [["fe80::1", 0]]);
  assert.deepEqual(gateways(), []);
});
