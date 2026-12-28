import test from "node:test";
import assert from "node:assert/strict";
import {Network, ping, traceroute} from "../src/index.js";

const at = (net, t) => { net.run(t); if (net.time < t) net.time = t; };
const ALL = [{network: "10.0.0.0", wildcard: "0.255.255.255"}];
const router = (name, ifaces, eigrp = {}, extra = {}) => ({name, kind: "router", ifaces, ethernet: Object.fromEntries(Object.keys(ifaces).map(n => [n, {speed: 100}])), eigrp: {asn: 1, networks: ALL, ...eigrp}, ...extra});
const host = (name, ip, gw) => ({name, kind: "host", ifaces: {eth0: ip}, gw});

// H1 - R1, then R2 and R3 side by side to R4 - H4
const diamond = (r1 = {}, extra = {}) => ({version: 1, name: "diamond", nodes: [
  router("R1", {eth0: "10.12.0.1/24", eth1: "10.13.0.1/24", eth2: "10.1.0.1/24"}, {passive: ["eth2"], ...r1}, extra),
  router("R2", {eth0: "10.12.0.2/24", eth1: "10.24.0.2/24"}),
  router("R3", {eth0: "10.13.0.3/24", eth1: "10.34.0.3/24"}),
  router("R4", {eth0: "10.24.0.4/24", eth1: "10.34.0.4/24", eth2: "10.4.0.1/24"}, {passive: ["eth2"]}),
  host("H1", "10.1.0.10/24", "10.1.0.1"), host("H4", "10.4.0.10/24", "10.4.0.1")],
  links: [["R1:eth0", "R2:eth0", 1], ["R1:eth1", "R3:eth0", 1], ["R2:eth1", "R4:eth0", 1], ["R3:eth1", "R4:eth1", 1], ["R1:eth2", "H1:eth0", 1], ["R4:eth2", "H4:eth0", 1]]});
// the second path slower: metric 110080 against 33280
const unequal = (r1 = {}) => diamond({interfaces: {eth1: {bandwidth: 25000}}, ...r1});
const up = spec => { const net = Network.fromSpec(spec); at(net, 20); return net; };

/** The interfaces R takes to many destinations: {eth0: n, eth1: n} */
const spread = (net, r = "R1", n = 200) => {
  const got = {};
  for (let i = 0; i < n; i++) { const d = net.node(r); const h = (d.l3 ?? d).route(`10.4.0.${i % 250 + 2}`, false, {src: `10.1.${i >> 4}.${i % 200 + 2}`, proto: "icmp"}); got[h.iface] = (got[h.iface] || 0) + 1; }
  return got;
};
/** Echo requests on R1's two uplinks while H1 pings many addresses of the far LAN. */
const sent = net => {
  const got = {eth0: 0, eth1: 0};
  const tap = (n, i, f) => { if (n.name === "R1" && i in got && f.ip?.icmp?.type === 8) got[i]++; };
  net.taps.add(tap);
  for (let i = 20; i < 44; i++) ping(net, "H1", `10.4.0.${i}`, {timeout: 0.2});
  net.taps.delete(tap);
  return got;
};

test("two equal paths both carry traffic", () => {
  const net = up(diamond());
  const got = sent(net);
  assert.ok(got.eth0 >= 5 && got.eth1 >= 5, JSON.stringify(got));
  assert.ok(ping(net, "H1", "10.4.0.10", {timeout: 2}).ok);
});

test("one flow stays on one path, whatever its ports and protocol, and traceroute shows it", () => {
  const net = up(diamond()), r1 = net.node("R1");
  for (let i = 2; i < 30; i++) {
    const src = `10.1.0.${i}`, pick = p => r1.route("10.4.0.10", false, {src, ...p}).iface;
    assert.equal(new Set([pick({proto: "icmp"}), pick({proto: "tcp", tcp: {sport: 1000 + i, dport: 80}}), pick({proto: "tcp", tcp: {sport: 2000, dport: 22}}), pick({proto: "udp", udp: {sport: i, dport: 53}})]).size, 1);
  }
  const hops = () => traceroute(net, "H1", "10.4.0.10").hops.map(h => h.from);
  const first = hops();
  assert.equal(first.length, 4);
  assert.deepEqual(hops(), first);
  assert.ok(["10.12.0.2", "10.13.0.3"].includes(first[1]));
});

test("the remaining path carries everything when a line fails, and both again when it returns", () => {
  const net = up(diamond());
  net.setLink("R1:eth0", false); at(net, 21);
  assert.deepEqual(Object.keys(spread(net)), ["eth1"]);
  assert.deepEqual(sent(net), {eth0: 0, eth1: 24});
  net.setLink("R1:eth0", true); at(net, 60);
  const got = spread(net);
  assert.ok(got.eth0 > 50 && got.eth1 > 50, JSON.stringify(got));
});

test("a line that fails further along moves its traffic too", () => {
  const net = up(diamond());
  net.setLink("R2:eth1", false); at(net, 25);
  assert.deepEqual(Object.keys(spread(net)), ["eth1"]);
});

test("frames queued when the line goes are not sent the old way afterwards", () => {
  const net = up(diamond());
  for (let i = 20; i < 44; i++) net.node("H1").sendIp({dst: `10.4.0.${i}`, ttl: 64, proto: "icmp", icmp: {type: 8, code: 0, id: 1, seq: i}});
  net.setLink("R1:eth0", false); at(net, 30);
  assert.deepEqual(sent(net), {eth0: 0, eth1: 24});
});

test("maximum-paths 1 sends everything over the successor", () => {
  const net = up(diamond({maximumPaths: 1}));
  assert.deepEqual(spread(net), {eth0: 200});
  assert.equal(net.node("R1").route("10.4.0.10").nextHop, "10.12.0.2");
});

test("variance shares unequal paths by metric", () => {
  const net = up(unequal({variance: 4}));
  const paths = net.node("R1").routingTable().find(r => r.cidr === "10.4.0.0/24").paths;
  assert.deepEqual(paths.map(p => [p.gw, p.metric, p.share]), [["10.12.0.2", 33280, 3], ["10.13.0.3", 110080, 1]]);
  const got = spread(net, "R1", 2000);
  assert.ok(got.eth0 / got.eth1 > 2.4 && got.eth0 / got.eth1 < 3.7, JSON.stringify(got));
});

test("without variance the slower path carries nothing", () => {
  assert.deepEqual(spread(up(unequal())), {eth0: 200});
});

test("a path that is not a feasible successor carries nothing, however large the variance", () => {
  const spec = diamond({variance: 128});
  spec.nodes[2].eigrp.interfaces = {eth1: {delay: 250}};   // R3's own distance (34560) is above R1's (33280)
  const net = up(spec);
  assert.ok(net.node("R1").eigrp.topology(true).find(t => t.prefix === "10.4.0.0/24").paths.some(p => p.via === "10.13.0.3" && !p.feasible));
  assert.deepEqual(spread(net), {eth0: 200});
});

test("redistributed routes with two equal paths share them", () => {
  const spec = diamond();
  spec.nodes[3].eigrp.redistribute = [{source: "static", metric: [10000, 100, 255, 1, 1500]}];
  spec.nodes[3].routes = [["192.168.9.0/24", "10.4.0.10"]];
  const net = up(spec), r = net.node("R1").routingTable().find(x => x.cidr === "192.168.9.0/24");
  assert.equal(r.distance, 170);
  assert.deepEqual(r.paths.map(p => p.iface), ["eth0", "eth1"]);
});

test("an access list on one of the two lines drops only the flows that take it", () => {
  const net = up(diamond({}, {acl: {lists: {X: [{action: "deny", proto: "icmp", src: "10.1.0.0/24"}, {action: "permit"}]}, bind: {eth1: {out: "X"}}}}));
  let ok = 0, refused = 0;
  for (let i = 20; i < 44; i++) {
    const via = net.node("R1").route(`10.4.0.${i}`, false, {src: "10.1.0.10"}).iface, got = ping(net, "H1", `10.4.0.${i}`, {timeout: 0.2});
    if (got.error && /prohibited/.test(got.error)) { assert.equal(via, "eth1"); refused++; } else { assert.equal(via, "eth0"); ok++; }
  }
  assert.ok(ok && refused, `${ok} ${refused}`);
});

test("address translation on one of the two lines applies to the flows that take it", () => {
  const net = up(diamond({}, {nat: {inside: ["eth2"], outside: ["eth1"], overload: {src: "10.1.0.0/24"}}}));
  const seen = new Set();
  net.taps.add((n, i, f) => { if (n.name === "R1" && i !== "eth2" && f.ip?.icmp?.type === 8) seen.add(`${i} ${f.ip.src}`); });
  for (let i = 20; i < 44; i++) ping(net, "H1", `10.4.0.${i}`, {timeout: 0.2});
  assert.ok(ping(net, "H1", "10.4.0.10", {timeout: 2}).ok);
  assert.deepEqual([...seen].sort(), ["eth0 10.1.0.10", "eth1 10.13.0.1"]);
});

test("a layer 3 switch shares two routed ports", () => {
  const spec = diamond();
  spec.nodes[0] = {name: "R1", kind: "switch", model: "L3-24", ifaces: {"GigabitEthernet1/0/1": "10.12.0.1/24", "GigabitEthernet1/0/2": "10.13.0.1/24", "GigabitEthernet1/0/3": "10.1.0.1/24"},
    eigrp: {asn: 1, networks: ALL}};
  const name = l => l.replace(/^R1:eth(\d)/, (_, n) => `R1:GigabitEthernet1/0/${+n + 1}`);
  spec.links = spec.links.map(([a, b, c]) => [name(a), name(b), c]);
  const net = up(spec);
  const got = spread(net);
  assert.equal(Object.keys(got).length, 2, JSON.stringify(got));
  assert.ok(ping(net, "H1", "10.4.0.10", {timeout: 2}).ok);
});
