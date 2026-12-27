import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {Network, ping, validateSpec, applySpec} from "../src/index.js";

// The validator's specs (they carry an `.net` extension so the CLI's round-trip test, which reads every *.json, leaves them alone).
const load = n => JSON.parse(fs.readFileSync(new URL(`../../validate/ospf/${n}.net`, import.meta.url)));
const at = (net, t) => { net.run(t); if (net.time < t) net.time = t; };
const nbrs = (net, r) => net.node(r).ospf.neighbors().map(n => `${n.routerId} ${n.state}/${n.role}`);
const roles = (net, r) => net.node(r).ospf.interfaces().map(i => `${i.iface} ${i.state} dr=${i.dr} bdr=${i.bdr}`);
const routes = (net, r) => net.node(r).ospf.describe().map(x => `${x.network} cost ${x.cost} via ${x.via.map(v => v.gw).join(",")}`);

test("ospf specs pass the spec check without warnings", () => {
  for (const n of ["ospf-p2p", "ospf-lan", "ospf-priority", "ospf-mixed"]) {
    const v = validateSpec(load(n));
    assert.ok(v.ok, JSON.stringify(v.errors)); assert.deepEqual(v.warnings, []);
  }
});

test("the spec check catches bad ospf settings", () => {
  const s = load("ospf-p2p");
  s.nodes[0].ospf = {routerId: "1.1.1", networks: ["eth9", "10.0.0.0/33"], passive: ["eth7"], interfaces: {eth7: {}, eth0: {type: "ring", priority: 300, hello: 5, dead: 5, cost: 0, bogus: 1}}, area: 1};
  const paths = validateSpec(s).errors.map(e => e.path);
  for (const p of ["routerId", "networks[0]", "networks[1]", "passive", "interfaces.eth7", "interfaces.eth0.type", "interfaces.eth0.priority", "interfaces.eth0.cost", "interfaces.eth0.bogus", "interfaces.eth0.dead", "area"])
    assert.ok(paths.includes(`$.nodes[0].ospf.${p}`), p);
});

test("point-to-point triangle: all adjacencies Full, SPF picks the cheaper two-hop path, pings get through", () => {
  const net = Network.fromSpec(load("ospf-p2p"));
  at(net, 22);
  assert.deepEqual(nbrs(net, "R1"), ["2.2.2.2 Full/-", "3.3.3.3 Full/-"]);
  assert.deepEqual(routes(net, "R1"), ["10.3.0.0/24 cost 30 via 10.12.0.2", "10.23.0.0/24 cost 20 via 10.12.0.2"]);
  assert.deepEqual(routes(net, "R3"), ["10.1.0.0/24 cost 30 via 10.23.0.2", "10.12.0.0/24 cost 20 via 10.23.0.2"]);
  assert.equal(ping(net, "H1", "10.3.0.10").ok, true);
  assert.deepEqual(net.node("R1").ospf.interfaces().map(i => i.state), ["Point-To-Point", "Point-To-Point", "DR"]);
});

test("every router ends up with the same link state database", () => {
  const net = Network.fromSpec(load("ospf-lan"));
  at(net, 22);
  const dbs = ["R1", "R2", "R3"].map(r => net.node(r).ospf.database().map(l => `${l.type} ${l.id} ${l.adv} seq ${l.seq}`));
  assert.deepEqual(dbs[0], dbs[1]); assert.deepEqual(dbs[1], dbs[2]);
  assert.equal(dbs[0].length, 4);                                    // three router LSAs + one network LSA (from the DR)
  const net_ = net.node("R1").ospf.database().find(l => l.type === "network");
  assert.deepEqual([net_.id, net_.adv, net_.mask, net_.attached], ["10.0.0.3", "3.3.3.3", "255.255.255.0", ["1.1.1.1", "2.2.2.2", "3.3.3.3"]]);
});

test("broadcast LAN: highest router ID is DR, next is BDR, the rest DROther", () => {
  const net = Network.fromSpec(load("ospf-lan"));
  at(net, 22);
  assert.deepEqual(roles(net, "R3").slice(0, 1), ["eth0 DR dr=10.0.0.3 bdr=10.0.0.2"]);
  assert.deepEqual(roles(net, "R2"), ["eth0 Backup dr=10.0.0.3 bdr=10.0.0.2"]);
  assert.deepEqual(roles(net, "R1").slice(0, 1), ["eth0 DROther dr=10.0.0.3 bdr=10.0.0.2"]);
  assert.deepEqual(nbrs(net, "R1"), ["2.2.2.2 Full/Backup", "3.3.3.3 Full/DR"]);
  assert.equal(ping(net, "H1", "10.3.0.10").ok, true);
});

test("a DR election waits for the dead interval; the DR is alone on its host LAN", () => {
  const net = Network.fromSpec(load("ospf-lan"));
  at(net, 2);
  assert.deepEqual(net.node("R1").ospf.interfaces().map(i => i.state), ["Waiting", "Waiting"]);
  at(net, 5);
  assert.deepEqual(net.node("R1").ospf.interfaces().map(i => i.state), ["DROther", "DR"]);
});

test("priority beats router ID; priority 0 never becomes DR or BDR", () => {
  const net = Network.fromSpec(load("ospf-priority"));
  at(net, 22);
  assert.deepEqual(roles(net, "R1").slice(0, 1), ["eth0 DR dr=10.0.0.1 bdr=10.0.0.2"]);
  assert.deepEqual(roles(net, "R3").slice(0, 1), ["eth0 DROther dr=10.0.0.1 bdr=10.0.0.2"]);
});

test("DR cable cut: the BDR takes over, and the old DR does not take the job back (no preemption)", () => {
  const net = Network.fromSpec(load("ospf-lan"));
  at(net, 22); net.setLink("SW:p3", false); at(net, 47);
  assert.deepEqual(nbrs(net, "R1"), ["2.2.2.2 Full/DR"]);
  assert.deepEqual(roles(net, "R2"), ["eth0 DR dr=10.0.0.2 bdr=10.0.0.1"]);
  assert.deepEqual(nbrs(net, "R3"), []);
  assert.equal(ping(net, "H1", "10.3.0.10").ok, false);                          // R3's LAN is unreachable: no route
  net.setLink("SW:p3", true); at(net, 72);
  assert.deepEqual(roles(net, "R2"), ["eth0 DR dr=10.0.0.2 bdr=10.0.0.1"]);
  assert.deepEqual(roles(net, "R3").slice(0, 1), ["eth0 DROther dr=10.0.0.2 bdr=10.0.0.1"]);
  assert.equal(ping(net, "H1", "10.3.0.10").ok, true);
});

test("a cut link: neighbors die after the dead interval, SPF reroutes, the route returns on repair", () => {
  const net = Network.fromSpec(load("ospf-p2p"));
  at(net, 22); net.setLink("R1:eth0", false); at(net, 47);
  assert.deepEqual(nbrs(net, "R1"), ["3.3.3.3 Full/-"]);
  assert.deepEqual(routes(net, "R1"), ["10.3.0.0/24 cost 60 via 10.13.0.3", "10.23.0.0/24 cost 60 via 10.13.0.3"]);
  assert.equal(ping(net, "H1", "10.3.0.10").ok, true);
  net.setLink("R1:eth0", true); at(net, 72);
  assert.deepEqual(routes(net, "R1"), ["10.3.0.0/24 cost 30 via 10.12.0.2", "10.23.0.0/24 cost 20 via 10.12.0.2"]);
});

test("OSPF packets: protocol 89, TTL 1, multicast to 224.0.0.5 for hellos, hello fields", () => {
  const net = Network.fromSpec(load("ospf-lan")); const seen = [];
  net.taps.add((n, i, f) => { if (f.ip?.ospf) seen.push({cable: `${n.name}:${i}`, f}); });
  at(net, 22);
  const h = seen.filter(p => p.cable === "R2:eth0" && p.f.ip.ospf.type === "hello").at(-1).f;
  assert.equal(h.dst, "01:00:5e:00:00:05"); assert.equal(h.ip.dst, "224.0.0.5"); assert.equal(h.ip.ttl, 1); assert.equal(h.ip.proto, "ospf");
  assert.deepEqual([h.ip.ospf.routerId, h.ip.ospf.dr, h.ip.ospf.bdr, h.ip.ospf.priority, h.ip.ospf.helloInterval, h.ip.ospf.deadInterval], ["2.2.2.2", "10.0.0.3", "10.0.0.2", 1, 1, 4]);
  assert.deepEqual(h.ip.ospf.neighbors.slice().sort(), ["1.1.1.1", "3.3.3.3"]);
  const types = new Set(seen.map(p => p.f.ip.ospf.type));
  for (const t of ["hello", "dd", "lsr", "lsu", "ack"]) assert.ok(types.has(t), t);
  // database exchange packets between routers on a LAN are unicast to the neighbor
  assert.ok(seen.some(p => p.f.ip.ospf.type === "dd" && p.f.ip.dst !== "224.0.0.5" && p.f.ip.dst !== "224.0.0.6"));
});

test("a hello with different timers or a different mask is not accepted", () => {
  const s = load("ospf-p2p");
  s.nodes[1].ospf.interfaces.eth0.hello = 2; s.nodes[1].ospf.interfaces.eth0.dead = 8;
  const net = Network.fromSpec(s);
  at(net, 20);
  assert.deepEqual(nbrs(net, "R1"), ["3.3.3.3 Full/-"]);
  assert.ok(net.trace.some(t => t.event === "ospf-drop" && /timers 2\/8/.test(t.detail)));
});

test("a router without ospf ignores OSPF multicast; hosts are not routers", () => {
  const s = load("ospf-lan");
  delete s.nodes.find(n => n.name === "R3").ospf;
  const net = Network.fromSpec(s);
  at(net, 22);
  assert.deepEqual(nbrs(net, "R1"), ["2.2.2.2 Full/DR"]);
  assert.deepEqual(roles(net, "R2")[0], "eth0 DR dr=10.0.0.2 bdr=10.0.0.1");
});

test("passive interfaces: their subnet is advertised, but they send and accept no OSPF packets", () => {
  const net = Network.fromSpec(load("ospf-p2p")); const seen = [];
  net.taps.add((n, i, f) => { if (f.ip?.ospf) seen.push(`${n.name}:${i}`); });
  at(net, 22);
  assert.ok(!seen.includes("R1:eth2") && !seen.includes("R3:eth2"));
  const i = net.node("R1").ospf.interfaces().find(x => x.iface === "eth2");
  assert.deepEqual([i.passive, i.state, i.dr], [true, "DR", "10.1.0.1"]);       // a lone broadcast interface elects itself after the wait
  assert.ok(routes(net, "R3").includes("10.1.0.0/24 cost 30 via 10.23.0.2"));   // R1's passive LAN is in everyone's table
  assert.equal(ping(net, "H1", "10.3.0.10").ok, true);
});

test("a passive interface drops a hello that arrives on it", () => {
  const s = load("ospf-lan");
  s.nodes.find(n => n.name === "R1").ospf.passive = ["eth0"];       // R1's LAN port is passive: it forms no adjacencies
  const net = Network.fromSpec(s);
  at(net, 22);
  assert.deepEqual(nbrs(net, "R1"), []);
  assert.ok(net.trace.some(t => t.node === "R1" && t.event === "ospf-drop" && /passive/.test(t.detail)));
  assert.deepEqual(nbrs(net, "R2"), ["3.3.3.3 Full/DR"]);
});

test("LSAs flood across several routers: point-to-point, then a LAN, then point-to-point again", () => {
  const net = Network.fromSpec(load("ospf-mixed"));
  at(net, 22);
  const dbs = ["R1", "R2", "R3", "R4", "R5"].map(r => net.node(r).ospf.database().map(l => `${l.type} ${l.id} ${l.adv} seq ${l.seq}`).join("|"));
  for (const d of dbs) assert.equal(d, dbs[0]);
  assert.equal(net.node("R1").ospf.database().length, 6);                         // five router LSAs + the LAN's network LSA
  assert.deepEqual(routes(net, "R1"), ["10.0.0.0/24 cost 25 via 10.12.0.2", "10.5.0.0/24 cost 42 via 10.12.0.2", "10.45.0.0/24 cost 32 via 10.12.0.2"]);
  assert.equal(ping(net, "H1", "10.5.0.10").ok, true);
});

test("three areas: ABRs summarize each area into the others, inter-area routes carry the ABR's cost", () => {
  const net = Network.fromSpec(load("ospf-areas"));
  at(net, 25);
  assert.deepEqual(routes(net, "R1"), ["10.0.0.0/24 cost 25 via 10.12.0.2", "10.3.0.0/24 cost 35 via 10.12.0.2", "10.5.0.0/24 cost 42 via 10.12.0.2", "10.45.0.0/24 cost 32 via 10.12.0.2"]);
  assert.deepEqual(net.node("R1").ospf.describe().map(r => r.type), ["inter", "inter", "inter", "inter"]);
  assert.deepEqual(net.node("R2").ospf.describe().filter(r => r.type === "intra").map(r => r.network), ["10.1.0.0/24", "10.3.0.0/24"]);
  assert.equal(ping(net, "H1", "10.5.0.10").ok, true);
  assert.equal(ping(net, "H3", "10.1.0.10").ok, true);
  // area 1 has its own database: R1 knows nothing of the other areas' router LSAs, only their summaries
  const db = net.node("R1").ospf.database();
  assert.deepEqual([...new Set(db.map(l => l.area))], ["0.0.0.1"]);
  assert.deepEqual(db.filter(l => l.type === "summary").map(l => `${l.id}/${l.adv} ${l.metric}`), ["10.0.0.0/2.2.2.2 20", "10.3.0.0/2.2.2.2 30", "10.5.0.0/2.2.2.2 37", "10.45.0.0/2.2.2.2 27"]);
  // an interface in the wrong area forms no adjacency
  const bad = load("ospf-areas"); bad.nodes.find(n => n.name === "R5").ospf.networks = [{network: "10.0.0.0/8", area: 3}];
  const n2 = Network.fromSpec(bad); at(n2, 25);
  assert.equal(n2.node("R5").ospf.neighbors().length, 0);
});

test("an ABR that loses the backbone stops being one: its summaries stay in the database but give no routes", () => {
  const net = Network.fromSpec(load("ospf-areas"));
  at(net, 25);
  const before = net.node("R4").ospf.database().filter(l => l.type === "summary" && l.area === "0.0.0.2" && l.adv === "4.4.4.4").map(l => l.id).sort();
  net.setLink("SW:p3", false); at(net, 50);
  assert.deepEqual(routes(net, "R1"), ["10.0.0.0/24 cost 25 via 10.12.0.2", "10.3.0.0/24 cost 35 via 10.12.0.2"]);
  assert.deepEqual(routes(net, "R5"), []);
  const left = net.node("R4").ospf.database().filter(l => l.type === "summary" && l.area === "0.0.0.2" && l.adv === "4.4.4.4");
  assert.deepEqual(left.map(l => l.id).sort(), before);   // no backbone port: nothing is flushed
  assert.ok(before.includes("10.0.0.0"), before.join());
  net.setLink("SW:p3", true); at(net, 75);
  assert.equal(ping(net, "H1", "10.5.0.10").ok, true);
});

test("an ABR advertises its backbone LAN into its other area before any backbone neighbor is Full; routes from other areas need a Full one", () => {
  const net = Network.fromSpec(load("ospf-areas"));
  at(net, 2);                                                       // the backbone LAN is still electing its DR
  const o = net.node("R4").ospf, backbone = () => [...o.ifs.get("eth0").nbrs.values()];
  const own = () => [...o.lsdb.values()].filter(l => l.type === 3 && l.area === "0.0.0.2" && l.adv === "4.4.4.4" && !l.maxAge).map(l => l.id).sort();
  assert.ok(!backbone().some(n => n.state === "Full"), backbone().map(n => n.state).join());
  assert.deepEqual(own(), ["10.0.0.0"]);
  at(net, 25);
  assert.deepEqual(own(), ["10.0.0.0", "10.1.0.0", "10.12.0.0", "10.3.0.0"]);
  for (const n of backbone()) n.state = "ExStart";
  o._originateSummaries();
  assert.deepEqual(own(), ["10.0.0.0", "10.3.0.0"]);              // area 0's own networks only
});

test("redistribution: ASBRs originate type 5 LSAs; E1 adds the path to the ASBR, E2 only its metric; type 4 LSAs carry ASBRs across areas", () => {
  const net = Network.fromSpec(load("ospf-redist"));
  net.kernelRoutes = true;   // this follows the Linux run of validate/ospf
  at(net, 25);
  assert.deepEqual(routes(net, "R1"), ["10.23.0.0/24 cost 15 via 10.12.0.2", "10.24.0.0/24 cost 20 via 10.12.0.2", "10.30.0.0/24 cost 45 via 10.12.0.2", "10.40.0.0/24 cost 20 via 10.12.0.2", "10.98.0.0/24 cost 20 via 10.12.0.2", "10.99.0.0/24 cost 10 via 10.12.0.2"]);
  assert.deepEqual(net.node("R1").ospf.describe().map(r => r.type), ["inter", "inter", "e1", "e2", "e2", "e2"]);
  const db = net.node("R1").ospf.database();
  assert.deepEqual(db.filter(l => l.type === "asbr-summary").map(l => `${l.id} via ${l.adv} ${l.metric}`), ["3.3.3.3 via 2.2.2.2 10", "4.4.4.4 via 2.2.2.2 15"]);
  assert.deepEqual(db.filter(l => l.type === "external").map(l => `${l.id}/${l.adv} E${l.eType} ${l.metric}`), ["10.30.0.0/3.3.3.3 E1 30", "10.40.0.0/4.4.4.4 E2 20", "10.98.0.0/3.3.3.3 E2 20", "10.99.0.0/3.3.3.3 E2 20", "10.99.0.0/4.4.4.4 E2 10"]);
  assert.equal(ping(net, "H1", "10.40.0.2").ok, true);
  net.setLink("R3:eth1", false); at(net, 50);
  assert.deepEqual(routes(net, "R1"), ["10.23.0.0/24 cost 15 via 10.12.0.2", "10.24.0.0/24 cost 20 via 10.12.0.2", "10.40.0.0/24 cost 20 via 10.12.0.2", "10.99.0.0/24 cost 10 via 10.12.0.2"]);
  net.setLink("R3:eth1", true); at(net, 75);   // zebra keeps the static route that OSPF also had a route for (10.99.0.0/24), not the other one
  const ext = net.node("R1").ospf.database().filter(l => l.type === "external" && l.adv === "3.3.3.3").map(l => l.id);
  assert.deepEqual(ext, ["10.30.0.0", "10.99.0.0"]);
});

test("the spec check catches bad redistribute settings", () => {
  const s = load("ospf-redist"); s.nodes[2].ospf.redistribute = [{source: "isis"}, {source: "static", metricType: 3, metric: -1, x: 1}];
  const paths = validateSpec(s).errors.map(e => e.path);
  for (const p of ["[0].source", "[1].metricType", "[1].metric", "[1].x"]) assert.ok(paths.includes(`$.nodes[2].ospf.redistribute${p}`), p);
});

test("SPF throttle: idle runs immediately, successive holds grow by 50 ms and quiet resets them", () => {
  const net = Network.fromSpec(load("ospf-p2p"));
  at(net, 60);                                      // let the network settle so the node's own SPFs are done
  const o = net.node("R1").ospf, runs = [];
  o._runSpf = () => runs.push(+net.time.toFixed(3));
  o.spfLast = null; o.spfHold = null;
  for (const t of [100, 100.01, 100.06, 100.16, 110, 110.01]) {
    at(net, t); o._spf();
  }
  at(net, 111);
  assert.deepEqual(runs, [100, 100.05, 100.15, 100.3, 110, 110.05]);
});
test("area range: the ABR advertises one summary for the prefix at the largest cost inside it, and withdraws it with the last route", () => {
  const net = Network.fromSpec(load("ospf-ranges"));
  at(net, 25);
  const sums = () => net.node("R3").ospf.database().filter(l => l.type === "summary" && l.id.startsWith("10.1.")).map(l => `${l.id} ${l.metric}`);
  assert.deepEqual(sums(), ["10.1.0.0 15"]);
  assert.equal(ping(net, "H3", "10.1.2.10").ok, true);
  net.setLink("R1:eth0", false); at(net, 50);
  assert.deepEqual(net.node("R3").ospf.describe().map(r => r.network), []);
});
test("the spec check catches bad ospf ranges", () => {
  const s = load("ospf-ranges"); s.nodes[1].ospf.ranges = [{network: "nope", x: 1}, {area: 1, network: "10.1.0.0/16", notAdvertise: 3}];
  const paths = validateSpec(s).errors.map(e => e.path);
  for (const p of ["[0].area", "[0].network", "[0].x", "[1].notAdvertise"]) assert.ok(paths.includes(`$.nodes[1].ospf.ranges${p}`), p);
});
test("ABR: the originator keeps its flushed summary LSA until the remover timer (ospfd held it 25 s later), so the new instance is #2; it returns on an ABR task tick", () => {
  const net = Network.fromSpec(load("ospf-areas"));
  at(net, 25);
  const r2 = net.node("R2").ospf, get = (o, id) => [...o.lsdb.values()].find(l => l.type === 3 && l.id === id && l.adv === "2.2.2.2" && l.area === "0.0.0.1");
  assert.equal(get(r2, "10.5.0.0").maxAge, false);
  net.setLink("SW:p3", false); at(net, 40);
  assert.equal(get(r2, "10.5.0.0")?.maxAge, true, "R2 flushed it and still holds the MaxAge copy");
  net.setLink("SW:p3", true);
  // ospfd 8.4.4, 12 runs of this repair: R2 has the route again after about 5.5 s in some runs and about 11 s or 15 s in others (whether a
  // second router LSA lands within MinLSArrival of the first). The engine takes the 11 s path.
  at(net, 55);
  assert.equal(net.node("R2").ospf.describe().some(r => r.network === "10.5.0.0/24"), true, "R2 has the route again");
  at(net, 70);
  const l = get(r2, "10.5.0.0");
  assert.equal(l.maxAge, false);
  assert.equal(l.seq & 0xff, 2, "the new instance follows the flushed one");
});
test("ABR task: an ABR that loses and regains the backbone keeps one timer (no event storm)", () => {
  const net = Network.fromSpec(load("ospf-areas"));
  at(net, 25); net.setLink("SW:p3", false); at(net, 50); net.setLink("SW:p3", true); at(net, 75);
  assert.ok(net.events < 200000, `events ${net.events}`);
});
test("every validate/ospf steps file runs to the end without an event storm", () => {
  for (const name of ["ospf-areas", "ospf-redist", "ospf-ranges", "ospf-lan", "ospf-p2p"]) {
    const net = Network.fromSpec(load(name)), steps = JSON.parse(fs.readFileSync(new URL(`../../validate/ospf/${name}.steps.json`, import.meta.url)));
    let clock = 0;
    for (const s of steps) {
      if (s.wait !== undefined) { clock += s.wait; net.run(clock); if (net.time < clock) net.time = clock; }
      else if (s.linkDown) net.setLink(s.linkDown, false);
      else if (s.linkUp) net.setLink(s.linkUp, true);
      else if (s.ping) { net.flushCaches(); ping(net, s.ping[0], s.ping[1]); }
    }
    assert.ok(net.events < 3e6, `${name}: ${net.events} events`);
  }
});
test("ABR: a flushed summary still held is flooded once by the pass that flushes it, not again by 5 s ticks; a later event pass floods it once more", () => {
  const net = Network.fromSpec(load("ospf-areas"));
  at(net, 25);
  const r2 = net.node("R2").ospf, orig = r2._flood.bind(r2), seen = [];
  r2._flood = (l, from) => { if (l.type === 3 && l.maxAge) seen.push(net.time); return orig(l, from); };
  net.setLink("SW:p3", false); at(net, 40);
  const n1 = seen.length;
  assert.ok(n1 >= 1, "the flush went out");
  at(net, 50);
  assert.equal(seen.length, n1, "ticks (every 5 s) do not repeat the flush");
});

test("the log says an external LSA is AS-wide, never 'in area null'", () => {
  const net = Network.fromSpec(load("ospf-redist")); at(net, 25);
  const origin = net.trace.filter(e => e.event === "ospf-lsa" && /originate external/.test(e.detail)).map(e => e.detail);
  assert.ok(origin.length > 0 && origin.every(d => d.includes("AS-wide") && !d.includes("null")), origin[0]);
  assert.ok(net.trace.filter(e => e.event === "ospf-lsa" && /originate (router|network|summary)/.test(e.detail)).every(e => / in area \d/.test(e.detail)));
});

test("remover phase: whether the remover was armed at start-up decides if R2 still holds its MaxAge copy when it re-originates (seq 2) or restarts at seq 1 and R1 returns the MaxAge copy (13.1)", () => {
  const run = startup => {
    const net = Network.fromSpec(load("ospf-areas")), back = [];
    for (const r of ["R1", "R2"]) net.node(r).ospf.removerStartup(startup);
    net.taps.add((n, i, f) => { const o = f.type === "ipv4" && f.ip.ospf; if (o && o.type === "lsu" && n.name === "R1" && i === "eth0" && net.time > 100) back.push(o.lsas.map(l => `${l.type}:${l.id}#${l.seq & 255}`).join(" ")); });
    at(net, 25); for (const r of ["R1", "R2"]) net.node(r).ospf.removerRelease();   // the first cable event
    net.setLink("R1:eth0", false); at(net, 50); net.setLink("R1:eth0", true); at(net, 75);
    net.setLink("SW:p3", false); at(net, 100); net.setLink("SW:p3", true); at(net, 125);
    return {back, passes: net.node("R2").ospf.removerPasses.map(t => Math.round(t))};
  };
  // not armed at start-up: the first flush (cable cut at 25 s) arms it, it runs at ~85 s, six seconds after R4's cut flushed 10.5 and 10.45: R2 has lost them
  const b = run(null);
  assert.ok(b.back.some(t => t.includes("3:10.5.0.0#1")), "R1 sends the MaxAge seq 1 copy back: " + b.back);
  assert.ok(b.passes.some(t => t >= 84 && t <= 86), "pass at ~85 s: " + b.passes);
  // armed at start-up (3.7 s): ran at 63.7 s, re-armed by R4's flush at 79 s (runs at ~139 s, after the scenario): R2 still holds its copy and continues at seq 2
  const a = run(3.7);
  assert.ok(!a.back.some(t => t.includes("3:10.5.0.0#1")), "nothing comes back: " + a.back);
  assert.ok(a.passes.length === 1 && a.passes[0] >= 63 && a.passes[0] <= 64, "passes: " + a.passes);
});

test("run_ospf tool: the ospf-areas run records OSPF packets per cable (the validator compares them)", async () => {
  const {execFileSync} = await import("node:child_process"), d = new URL("../../validate/ospf/", import.meta.url).pathname;
  const out = JSON.parse(execFileSync("node", [new URL("../tools/run_ospf.mjs", import.meta.url).pathname, d + "ospf-areas.net", d + "ospf-areas.steps.json"], {maxBuffer: 1 << 28}));
  assert.ok(out.packets.length > 100, "packets: " + out.packets.length);
  for (const t of ["hello", "dd", "lsr", "lsu", "ack"]) assert.ok(out.packets.some(p => p.type === t), "has " + t);
});

test("the default cost follows the interface bandwidth against a 100 Mb/s reference: Ethernet 1, a serial line about 65, and `bandwidth` changes it", () => {
  const spec = (bandwidth = undefined) => ({version: 1, nodes: [
    {name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24", s0: "10.9.0.1/30"}, media: {s0: "serial"}, clockRate: {s0: 64000}, ...(bandwidth ? {bandwidth} : {}), ospf: {routerId: "1.1.1.1", networks: ["10.0.0.0/8"]}},
    {name: "R2", kind: "router", ifaces: {s0: "10.9.0.2/30"}, media: {s0: "serial"}, ospf: {routerId: "2.2.2.2", networks: ["10.0.0.0/8"]}},
    {name: "S1", kind: "switch"}],
    links: [["R1:s0", "R2:s0", 1, {cable: "serial", dce: "R1:s0"}], ["R1:eth0", "S1:p1"]]});
  const cost = (net, i) => net.node("R1").ospf.interfaces().find(x => x.iface === i).cost;
  const a = Network.fromSpec(spec()); a.run(5);
  assert.equal(cost(a, "eth0"), 1); assert.equal(cost(a, "s0"), 65);       // 100 / 1.544 = 64.8: the clock rate (64 kb/s) is not the interface bandwidth
  const b = Network.fromSpec(spec({s0: 64, eth0: 10000})); b.run(5);
  assert.equal(cost(b, "s0"), 1563); assert.equal(cost(b, "eth0"), 10);   // 10000 kb/s is 10 Mb/s
  const bad = spec({nope: 5}); assert.ok(!validateSpec(bad).ok);
});

// ospfd 8.4.4 around "R1-R2 restored" in ospf-areas (measured; times after the cable comes back):
//   R1's second router LSA reaches R2 within MinLSArrival of the first and is dropped. R1's retransmission timer has run
//   since the adjacency entered Exchange and resends only copies it has held for the whole interval, so the tick at +6 s
//   passes over it and R2 gets it at +11 s. Only then does R2 reach 10.1.0.0/24 again.
const restored = startup => {
  const net = Network.fromSpec(load("ospf-areas")), floods = [];
  for (const n of net.nodes.values()) if (n.ospf) n.ospf.removerStartup(n.name === "R2" ? startup : null);
  net.taps.add((n, i, f) => {
    const o = f.type === "ipv4" && f.ip.ospf;
    if (o && o.type === "lsu" && n.name === "R2" && i === "eth1") for (const l of o.lsas) if (l.type === 3 && l.id === "10.1.0.0" && l.age < 3600) floods.push([net.time, l.seq & 255]);
  });
  at(net, 28.6); for (const n of net.nodes.values()) if (n.ospf) n.ospf.removerRelease();
  net.setLink("R1:eth0", false); at(net, 57.6); floods.length = 0; net.setLink("R1:eth0", true); at(net, 82);
  return floods.map(([t, seq]) => [t - 57.6, seq]);
};

test("retransmission: a timer running since Exchange resends only what it has held for the whole interval, so R2 reaches R1's LAN again 11 s after the repair", () => {
  const floods = restored(null);                                     // R2 still holds its flushed copy: the new instance is #2
  assert.ok(floods.length, "10.1.0.0 is advertised again");
  assert.ok(floods[0][0] > 10 && floods[0][0] < 12, "at +11 s: " + JSON.stringify(floods));
  assert.equal(floods[0][1], 2);
});

test("a flushed summary of ours that comes back is replaced by the ABR task 7 s later, not at once", () => {
  const floods = restored(3.3);                                      // R2's remover ran at +5.7 s: #1 again, and R3 returns the MaxAge #1
  const one = floods.find(f => f[1] === 1), two = floods.find(f => f[1] === 2);
  assert.ok(one && one[0] > 10 && one[0] < 12, "#1 at +11 s: " + JSON.stringify(floods));
  assert.ok(two && two[0] - one[0] > 6.9 && two[0] - one[0] < 7.2, "#2 7 s later: " + JSON.stringify(floods));
});

test("an ABR that reloads gets its old summaries back and keeps refreshing them, so inter-area routes outlive LSA MaxAge", () => {
  const net = Network.fromSpec(load("ospf-areas"));
  const routes = name => net.node(name).ospf.describe().map(r => r.network).sort();
  at(net, 60); net.reload("R4"); at(net, 200);
  const before = {R3: routes("R3"), R5: routes("R5")};
  assert.ok(before.R5.includes("10.0.0.0/24") && before.R3.includes("10.45.0.0/24"));
  const timed = [...net.node("R4").ospf.lsdb.values()].filter(l => l.type === 3 && l.adv === net.node("R4").ospf.routerId() && !l.maxAge);
  assert.ok(timed.length && timed.every(l => l.tRefresh), "every summary of its own has a refresh timer");
  at(net, 4300);
  assert.deepEqual({R3: routes("R3"), R5: routes("R5")}, before);
});

test("a router that reloads while it is cut off from the backbone lets its old summaries age out", () => {
  const net = Network.fromSpec(load("ospf-areas"));
  at(net, 60); net.setLink("R4:eth0", false); at(net, 105); net.reload("R4"); at(net, 200);
  assert.ok([...net.node("R4").ospf.lsdb.values()].some(l => l.type === 3 && l.adv === net.node("R4").ospf.routerId()), "its old summaries came back");
  at(net, 4300);
  const o = net.node("R4").ospf;
  assert.deepEqual([...o.lsdb.values()].filter(l => l.type === 3 && l.adv === o.routerId() && !l.maxAge && !l.tRefresh && net.time - l.t0 + l.age0 >= 3600), []);
});

test("a reloaded ABR that is cut off for longer than the refresh time still refreshes its summaries once the backbone is back", () => {
  const net = Network.fromSpec(load("ospf-areas"));
  at(net, 60); net.setLink("R4:eth0", false); at(net, 105); net.reload("R4"); at(net, 2105); net.setLink("R4:eth0", true); at(net, 2300);
  const routes = () => net.node("R3").ospf.describe().map(r => r.network).sort(), before = routes();
  assert.ok(before.includes("10.45.0.0/24"));
  at(net, 6700); assert.deepEqual(routes(), before);
});

for (const authentication of ["simple","md5"]) test(authentication+" stub adjacency, default and bad key", () => {
 const spec=load("ospf-stub");
 for (const n of spec.nodes.slice(1,3)) {
   n.ospf.areas["0.0.0.1"].authentication=authentication;
   n.ospf.interfaces.eth0.authenticationKey="testkey";
 }
 const net=Network.fromSpec(spec); at(net,25);
 assert.deepEqual(net.node("R1").ospf.describe().map(r=>r.network),["0.0.0.0/0"]);
 Object.assign(spec.nodes[1].ospf.interfaces.eth0,{authenticationKey:"wrong",messageDigestKeys:{1:"wrong"}});
 const bad=Network.fromSpec(spec); at(bad,25);
 assert.equal(nbrs(bad,"R1").length,0);
 assert.ok(bad.trace.some(t=>t.event==="ospf-drop" && /mismatch/.test(t.detail)));
});

test("OSPF ECMP keeps a flow together and uses both equal paths",()=>{
 const net=Network.fromSpec(load("ospf-equal"));at(net,25);
 const r=net.node("R1"), route=r.ospf.routes.find(r=>r.cidr==="10.3.0.0/24");
 assert.equal(route.hops.length,2);
 const pick=sport=>r.route(route.cidr.split("/")[0],false,{src:"10.0.0.3",proto:"tcp",tcp:{sport,dport:80}}).iface;
 const flows=[1,2,3,4,5,6,7,8];
 assert.equal(pick(1),pick(1));assert.equal(new Set(flows.map(pick)).size,2);
 r.ospf.maximumPaths=1;assert.equal(new Set(flows.map(pick)).size,1);
});

test("a live area type mismatch takes down neighbors and records the reason",()=>{
 const spec=load("ospf-stub"), net=Network.fromSpec(spec);at(net,25);
 const next=structuredClone(spec);
 delete next.nodes[1].ospf.areas["0.0.0.1"].type;
 assert.ok(applySpec(net,next).ok);at(net,55);
 const fresh=Network.fromSpec(next);at(fresh,30);
 assert.deepEqual(nbrs(net,"R2"),nbrs(fresh,"R2"));
 assert.deepEqual(nbrs(net,"R1"),[]);
 assert.ok(net.trace.some(t=>t.event==="ospf-drop" && /stub area/.test(t.detail)));
 assert.ok(applySpec(net,spec).ok);at(net,85);
 assert.deepEqual(nbrs(net,"R1"),["2.2.2.2 Full/-"]);
});

// RFC 2328 13 (5)(a): the MinLSArrival rule has no exception for a flushed copy. Seen with ospfd 8.4 in ospf-areas: R4 got back a MaxAge summary
// and the new instance 0.8 s later, dropped the second without acknowledging it, and took it from the retransmission.
test("a newer instance that follows a flushed (MaxAge) copy within MinLSArrival is dropped, and taken a second later", () => {
  const net = Network.fromSpec(load("ospf-p2p"));
  at(net, 30);
  const r2 = net.node("R2").ospf, i = r2.ifs.get("eth0"), n = [...i.nbrs.values()][0];
  const held = () => [...r2.lsdb.values()].find(l => l.type === 1 && l.adv === "1.1.1.1");
  const copy = {...held()}, send = lsa => r2._onLsu(i, n, {lsas: [lsa]});
  send({...copy, age: 3600});
  assert.equal(held().maxAge, true, "the flushed copy is installed");
  at(net, 30.8);
  send({...copy, seq: copy.seq + 1, age: 1});
  assert.equal(held().seq, copy.seq, "too soon: not installed");
  at(net, 31.1);
  send({...copy, seq: copy.seq + 1, age: 1});
  assert.equal(held().seq, copy.seq + 1);
});

// ospfd sends its delayed acknowledgments on a one second tick that runs from when the interface came up (or left Waiting), not one second
// after the first LSA to acknowledge. In ospf-areas a cable is cut a few hundred milliseconds after a retransmission: ospfd's ack was already out.
test("delayed acknowledgments leave on the interface's own one second tick", () => {
  const net = Network.fromSpec(load("ospf-p2p")), acks = [];
  at(net, 30);
  const r2 = net.node("R2").ospf, i = r2.ifs.get("eth0"), n = [...i.nbrs.values()][0];
  const held = [...r2.lsdb.values()].find(l => l.type === 1 && l.adv === "1.1.1.1");
  net.taps.add((node, ifname, f) => { if (node.name === "R2" && ifname === "eth0" && f.ip?.ospf?.type === "ack" && f.ip.ospf.headers.some(h => h.adv === "1.1.1.1" && h.seq === held.seq + 1 && h.age === 1)) acks.push(net.time); });
  at(net, 30.4);
  r2._onLsu(i, n, {lsas: [{...held, seq: held.seq + 1, age: 1}]});
  at(net, 33);
  assert.ok(Math.abs(acks[0] - 31) < 0.01, `acknowledged at ${acks[0]}`);
});

test("a cable of one area that goes and comes back refreshes only that area's router LSA", () => {
  // ospfd: ospf_router_lsa_update_area(oi->area) from the interface and neighbor state machines
  const net = Network.fromSpec(load("ospf-areas"));
  net.run(40);
  const own = area => [...net.node("R2").ospf.lsdb.values()].find(l => l.type === 1 && l.area === area && l.adv === "2.2.2.2").seq;
  const [backbone, one] = [own("0.0.0.0"), own("0.0.0.1")];
  net.setLink("R1:eth0", false); net.run(65); net.setLink("R1:eth0", true); net.run(90);
  assert.equal(own("0.0.0.0"), backbone, "nothing changed in area 0");
  assert.ok(own("0.0.0.1") > one);
});

test("an idle ABR refreshes the connected summary in its first SPF after link-up", () => {
  const net = Network.fromSpec(load("ospf-areas"));
  at(net, 30);
  net.setLink("R1:eth0", false);
  at(net, 50);
  const r2 = net.node("R2").ospf;
  const summary = () => [...r2.lsdb.values()].find(l => l.type === 3 && l.id === "10.12.0.0" && l.adv === "2.2.2.2");
  const flushed = summary();
  const updates = [];
  net.taps.add((n, i, f) => {
    const o = f.ip?.ospf;
    if (n.name === "R2" && i === "eth1" && o?.type === "lsu") updates.push(o.lsas.map(l => [l.id, l.seq & 255]));
  });
  assert.ok(flushed.maxAge);
  net.setLink("R1:eth0", true);
  at(net, 50.01);
  assert.equal(summary().seq, flushed.seq + 1);
  assert.deepEqual(updates, [[["10.12.0.0", 2], ["10.1.0.0", 1]]]);
  at(net, 51.5);
  assert.deepEqual(updates.slice(1), [[["10.1.0.0", 1]]]);
});

test("a static route cannot send SPF ahead of the ABR's new links", () => {
  const spec = load("ospf-areas");
  spec.nodes.find(n => n.name === "R2").routes = [["192.168.99.0/24", "10.0.0.3"]];
  const net = Network.fromSpec(spec);
  at(net, 30);
  net.setLink("R1:eth0", false);
  at(net, 50);
  net.setLink("R1:eth0", true);
  at(net, 50.01);
  assert.ok([...net.node("R2").ospf.lsdb.values()].some(l => l.type === 3 && l.id === "10.12.0.0" && !l.maxAge));
});

test("an unchanged router LSA skips SPF on an ABR", () => {
  const net = Network.fromSpec(load("ospf-areas"));
  at(net, 30);
  net.setLink("R1:eth0", false);
  at(net, 50);
  const o = net.node("R2").ospf, last = o.spfLast;
  o._lsas();
  at(net, 51);
  assert.equal(o.spfLast, last);
});

test("a peer withdrawal triggers another flood even with no change to the ABR routes", () => {
  const net = Network.fromSpec(load("ospf-areas"));
  at(net, 30);
  net.setLink("R1:eth0", false);
  at(net, 50);
  const o = net.node("R2").ospf;
  const withdrawn = [...o.lsdb.values()].find(l => l.type === 3 && l.id === "10.1.0.0" && l.maxAge);
  // A second ABR's summary in a non-backbone area cannot change our routes.
  const peer = {type: 3, area: "0.0.0.1", adv: "9.9.9.9", id: withdrawn.id, seq: withdrawn.seq, body: withdrawn.body};
  o._install({...peer, age: 1}, false);
  at(net, 52);
  const before = o.describe(), sent = [];
  net.taps.add((n, i, f) => {
    const p = f.ip?.ospf;
    if (n.name === "R2" && p?.type === "lsu" && p.lsas.some(l => l.id === withdrawn.id && l.age === 3600)) sent.push(net.time);
  });
  o._install({...peer, age: 3600}, false);
  at(net, 53);
  assert.deepEqual(o.describe(), before);
  assert.deepEqual(sent, [52]);
  assert.equal(withdrawn.rcvd, 52);
});

test("a passive broadcast interface waits one dead interval before electing itself", () => {
  const spec = load("ospf-p2p");
  delete spec.nodes.find(n => n.name === "R1").ospf.interfaces.eth2;
  const net = Network.fromSpec(spec);
  const state = () => net.node("R1").ospf.interfaces().find(i => i.iface === "eth2").state;
  at(net, 25);
  assert.equal(state(), "Waiting");
  at(net, 41);
  assert.equal(state(), "DR");
});

test("a neighbor naming us as both DR and backup makes our Hello announce no backup until it corrects its claim", () => {
  const net = Network.fromSpec(load("ospf-areas"));
  at(net, 20);
  const router = net.node("R3").ospf, lan = router.ifs.get("eth0");
  const peer = [...lan.nbrs.values()][0], backup = lan.bdr;
  assert.equal(lan.dr, lan.ip);
  assert.notEqual(backup, "0.0.0.0");
  const hellos = [];
  router._send = (_iface, _dst, packet) => hellos.push(packet);
  peer.dr = peer.bdr = lan.ip;
  router._sendHello(lan);
  assert.equal(hellos[0].bdr, "0.0.0.0");
  assert.equal(lan.bdr, backup);
  peer.bdr = backup;
  router._sendHello(lan);
  assert.equal(hellos[1].bdr, backup);
});
