import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {Network, ping, validateSpec} from "../src/index.js";

const load = n => JSON.parse(fs.readFileSync(new URL(`../../validate/bgp/${n}.net`, import.meta.url)));
const at = (net, t) => { net.run(t); if (net.time < t) net.time = t; };
const best = (net, r) => net.node(r).bgp.describe().filter(x => x.best).map(x => `${x.prefix} from ${x.from} path [${x.asPath}] nh ${x.nextHop}`);
const up = (net, r) => net.node(r).bgp.neighbors().map(n => `${n.ip} ${n.state}`);

test("bgp specs pass the spec check without warnings", () => {
  for (const n of ["bgp-chain", "bgp-ibgp", "bgp-paths", "bgp-localpref", "bgp-med"]) { const v = validateSpec(load(n)); assert.ok(v.ok, JSON.stringify(v.errors)); assert.deepEqual(v.warnings, []); }
});

test("the spec check catches bad bgp settings", () => {
  const s = load("bgp-chain");
  s.nodes[0].bgp = {asn: 0, routerId: "1.1", networks: ["10.0.0.0/40"], timers: {hold: 2, bogus: 1}, neighbors: [{ip: "10.1", remoteAs: 70000, localPref: 1.5, extra: 1}], what: 1};
  const paths = validateSpec(s).errors.map(e => e.path);
  for (const p of ["asn", "routerId", "networks", "timers.hold", "timers.bogus", "neighbors[0].ip", "neighbors[0].remoteAs", "neighbors[0].localPref", "neighbors[0].extra", "what"])
    assert.ok(paths.includes(`$.nodes[0].bgp.${p}`), p);
});

test("eBGP chain: sessions come up, every AS learns every prefix with the AS path, pings cross three ASes", () => {
  const net = Network.fromSpec(load("bgp-chain"));
  at(net, 25);
  assert.deepEqual(up(net, "R2"), ["10.12.0.1 Established", "10.23.0.3 Established"]);
  assert.deepEqual(best(net, "R1"), ["10.1.0.0/24 from local path [] nh 0.0.0.0", "10.2.0.0/24 from 10.12.0.2 path [65002] nh 10.12.0.2", "10.3.0.0/24 from 10.12.0.2 path [65002 65003] nh 10.12.0.2"]);
  assert.ok(ping(net, "H1", "10.3.0.10", {timeout: 2}).ok);
  net.setLink("R2:eth1", false); at(net, 50);                                  // eBGP ends with the carrier; the far prefixes go
  assert.deepEqual(up(net, "R3"), ["10.23.0.2 Active"]);
  assert.deepEqual(best(net, "R1"), ["10.1.0.0/24 from local path [] nh 0.0.0.0", "10.2.0.0/24 from 10.12.0.2 path [65002] nh 10.12.0.2"]);
  net.setLink("R2:eth1", true); at(net, 90);
  assert.equal(best(net, "R1").length, 3);
  assert.ok(ping(net, "H1", "10.3.0.10", {timeout: 2}).ok);
});

test("a reachable next hop wakes an active peer before its connect-retry timer", () => {
  const net = Network.fromSpec(load("bgp-chain"));
  at(net, 25);
  net.setLink("R2:eth1", false);
  at(net, 27); // The one-second start timer has expired, but there is no route.
  assert.deepEqual(up(net, "R2"), ["10.12.0.1 Established", "10.23.0.3 Active"]);
  net.setLink("R2:eth1", true);
  at(net, 27.1);
  assert.deepEqual(up(net, "R2"), ["10.12.0.1 Established", "10.23.0.3 Established"]);
});

test("BGP connection collision keeps the TCP connection opened by the higher router ID", () => {
  const spec = load("bgp-chain");
  const link = ["10.12.0.1", "10.12.0.2"];
  delete spec.nodes.find(n => n.name === "R2").bgp.neighbors.find(p => p.ip === link[0]).passive;
  const net = Network.fromSpec(spec);
  const dialed = new Set();
  net.taps.add((node, iface, frame) => {
    if (frame.ip?.tcp?.flags === "S" && frame.ip.tcp.dport === 179 && link.includes(frame.ip.dst)) dialed.add(frame.ip.src);
  });
  at(net, 25);
  assert.deepEqual([...dialed].sort(), link);
  const r1 = net.node("R1").bgp.peers.get(link[1]), r2 = net.node("R2").bgp.peers.get(link[0]);
  assert.deepEqual([r1.state, r2.state], ["Established", "Established"]);
  assert.deepEqual([r1.cur.role, r2.cur.role], ["in", "out"]);
});

test("iBGP: next hop stays unless next-hop-self; an iBGP session ends on the hold timer, not on carrier loss", () => {
  const net = Network.fromSpec(load("bgp-ibgp"));
  at(net, 25);
  assert.deepEqual(best(net, "R1"), ["10.1.0.0/24 from local path [] nh 0.0.0.0", "10.3.0.0/24 from 10.12.0.2 path [65002] nh 10.12.0.2"]);   // next-hop-self on R2
  assert.deepEqual(best(net, "R2"), ["10.1.0.0/24 from 10.12.0.1 path [] nh 10.12.0.1", "10.3.0.0/24 from 10.23.0.3 path [65002] nh 10.23.0.3"]);
  net.setLink("R1:eth0", false); at(net, 26);
  assert.deepEqual(up(net, "R2"), ["10.12.0.1 Established", "10.23.0.3 Established"]);   // still up: no hold timer expiry yet
  at(net, 40);
  assert.deepEqual(up(net, "R2")[0], "10.12.0.1 Active");
});

test("path selection: the shorter AS path wins; a higher local preference beats a shorter AS path", () => {
  const a = Network.fromSpec(load("bgp-paths")); at(a, 25);
  assert.deepEqual(best(a, "R4").filter(x => x.startsWith("10.1.")), ["10.1.0.0/24 from 10.24.0.2 path [65002 65001] nh 10.24.0.2"]);
  a.setLink("R2:eth1", false); at(a, 50);
  assert.deepEqual(best(a, "R4").filter(x => x.startsWith("10.1.")), ["10.1.0.0/24 from 10.45.0.5 path [65005 65003 65001] nh 10.45.0.5"]);
  assert.ok(ping(a, "H4", "10.1.0.10", {timeout: 2}).ok);
  const b = Network.fromSpec(load("bgp-localpref")); at(b, 25);
  assert.deepEqual(best(b, "R4").filter(x => x.startsWith("10.1.")), ["10.1.0.0/24 from 10.45.0.5 path [65005 65003 65001] nh 10.45.0.5"]);
});

test("eBGP: a route learned from a peer is also announced back to it (bgpd does; the peer drops it as a loop)", () => {
  const net = Network.fromSpec(load("bgp-chain"));
  at(net, 40);
  const sent = [...net.node("R1").bgp.peers.get("10.12.0.2").adjOut.keys()].sort();
  assert.deepEqual(sent, ["10.1.0.0/24", "10.2.0.0/24", "10.3.0.0/24"]);
  assert.ok(best(net, "R2").some(x => x.startsWith("10.2.0.0/24 from local")));
});

test("eBGP: a route sent back to its source carries our own address as next hop, not the peer's", () => {
  const net = Network.fromSpec(load("bgp-chain"));
  at(net, 40);
  const adj = net.node("R1").bgp.peers.get("10.12.0.2").adjOut;
  for (const c of ["10.2.0.0/24", "10.3.0.0/24"]) assert.equal(JSON.parse(adj.get(c)).nextHop, "10.12.0.1");
});

test("path selection: the lower MED from the same neighbor AS wins over a lower router ID; fall back and return", () => {
  const a = Network.fromSpec(load("bgp-med")); at(a, 25);
  const r4 = () => best(a, "R4").filter(x => x.startsWith("10.1."));
  assert.deepEqual(r4(), ["10.1.0.0/24 from 10.34.0.3 path [65002 65001] nh 10.34.0.3"]);
  assert.ok(ping(a, "H4", "10.1.0.10", {timeout: 2}).ok);
  a.setLink("R3:eth1", false); at(a, 50);
  assert.deepEqual(r4(), ["10.1.0.0/24 from 10.24.0.2 path [65002 65001] nh 10.24.0.2"]);
  a.setLink("R3:eth1", true); at(a, 90);
  assert.deepEqual(r4(), ["10.1.0.0/24 from 10.34.0.3 path [65002 65001] nh 10.34.0.3"]);
  // MED is not passed to another AS: R1 sees every path with MED 0
  assert.ok(a.node("R1").bgp.describe().every(x => x.med === 0));
  assert.deepEqual(a.node("R4").bgp.describe().filter(x => x.prefix === "10.1.0.0/24").map(x => `${x.from} med ${x.med}`), ["10.24.0.2 med 50", "10.34.0.3 med 10"]);;
});

const wire = net => { const out = []; net.taps.add((n, i, f) => { const m = f.type === "ipv4" && f.ip.tcp?.data?.bgp; if (m) out.push({t: net.time, cable: `${n.name}:${i}`, ...m}); }); return out; };

test("a new best path from another neighbor is announced again even when the attributes sent are unchanged", () => {
  const net = Network.fromSpec(load("bgp-med")), sent = wire(net);
  at(net, 25); net.setLink("R3:eth1", false); const cut = net.time; at(net, 30);
  assert.equal(sent.filter(m => m.t > cut && m.cable === "R4:eth0" && m.type === "update" && m.nlri.includes("10.1.0.0/24")).length, 1);   // R4 tells R2 10.1.0.0/24 again: now its best path comes from R2
});

test("a router whose neighbor is still shut down accepts the connection, receives the OPEN and closes it", () => {
  const spec = load("bgp-chain"), sent = [];
  const net = Network.fromSpec(spec);
  net.taps.add((n, i, f) => { const m = f.type === "ipv4" && f.ip.tcp?.data?.bgp; if (m) sent.push({t: net.time, cable: `${n.name}:${i}`, ...m}); });
  at(net, 0.5);
  for (const p of net.node("R2").bgp.peers.values()) p.enabledAt = 5;   // R2's neighbors stay shut down until 5 s
  at(net, 4);
  assert.ok(sent.some(m => m.type === "open" && m.cable === "R1:eth0"));   // R1 dials R2: the OPEN goes out and R2 answers with none
  assert.ok(!sent.some(m => m.cable === "R2:eth0" && m.type === "open"));
  at(net, 25);
  assert.deepEqual(up(net, "R2"), ["10.12.0.1 Established", "10.23.0.3 Established"]);
});

test("an iBGP session that expires with the cable out sends nothing when the cable returns", () => {
  const net = Network.fromSpec(load("bgp-ibgp")), sent = wire(net);
  at(net, 25); net.setLink("R1:eth0", false); at(net, 50); net.setLink("R1:eth0", true); const back = net.time; at(net, 60);
  assert.deepEqual(sent.filter(m => m.t >= back && m.type === "notification"), []);
  assert.equal(sent.filter(m => m.t >= back && m.type === "update" && m.withdrawn.length && m.cable.endsWith("eth0") && m.cable.startsWith("R1")).length, 0);
});

test("BGP: a connection whose handshake was never finished does not keep the session down for good", () => {
  const nb = (ip, remoteAs, more = {}) => ({timers: {keepalive: 1, hold: 3, connect: 5}, neighbors: [{ip, remoteAs, ...more}]});
  const net = Network.fromSpec({version: 1, nodes: [
    {name: "A", kind: "router", ifaces: {g0: "10.0.0.1/24"}, bgp: {asn: 65001, routerId: "1.1.1.1", ...nb("10.0.0.2", 65002, {passive: true})}},
    {name: "B", kind: "router", ifaces: {g0: "10.0.0.2/24"}, bgp: {asn: 65002, routerId: "2.2.2.2", ...nb("10.0.0.1", 65001)}}], links: [["A:g0", "B:g0"]]});
  net.dropSynAck = new Set(["A:g0"]);
  net.run(20);
  net.dropSynAck.clear();
  net.run(120);
  for (const name of ["A", "B"]) assert.equal(net.node(name).bgp.neighbors()[0].state, "Established", name);
});
