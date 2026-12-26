// Link State Requests (RFC 2328 10.9), timed as ospfd 8.4 sends them: seen with two ospfd at MTU 576, one of them
// with 100 redistributed routes, where the requests held 26, then (5 s later) 44 and 31 headers.
import test from "node:test";
import assert from "node:assert/strict";
import {Network} from "../src/index.js";

const at = (net, t) => { net.run(t); if (net.time < t) net.time = t; };
const ifc = {hello: 1, dead: 4, type: "point-to-point"};

/** Routers joined point to point; `statics`: how many routes each one redistributes. */
function build(links, statics = {}) {
  const names = [...new Set(links.flat())].sort();
  const nodes = names.map(name => {
    const k = +name.slice(1), ifaces = {eth9: `10.${k}.0.1/24`}, interfaces = {};
    links.forEach(([a, b], n) => {
      if (a !== name && b !== name) return;
      const port = `eth${n}`; ifaces[port] = `10.100.${n}.${a === name ? 1 : 2}/24`; interfaces[port] = ifc;
    });
    const routes = Array.from({length: statics[name] || 0}, (_, j) => [`172.${16 + k}.${j}.0/24`, `10.${k}.0.2`]);
    return {name, kind: "router", ifaces, ...(routes.length ? {routes} : {}),
      ospf: {routerId: `${k}.${k}.${k}.${k}`, networks: [{network: "10.100.0.0/16", area: 0}], interfaces, ...(routes.length ? {redistribute: [{source: "static"}]} : {})}};
  });
  const hosts = names.map(name => ({name: "H" + name.slice(1), kind: "host", ifaces: {eth0: `10.${name.slice(1)}.0.2/24`}}));
  return Network.fromSpec({version: 1, name: "t", nodes: [...nodes, ...hosts],
    links: [...links.map(([a, b], n) => [`${a}:eth${n}`, `${b}:eth${n}`, 1]), ...names.map(n => [`${n}:eth9`, `H${n.slice(1)}:eth0`, 1])]});
}
/** MTU 576, as in the recording: 26 headers in a Database Description, 44 requests in a Link State Request. */
const smallMtu = net => { for (const n of net.nodes.values()) if (n.ospf) n.ospf._room = () => 576 - 44; };
function tap(net) {
  const seen = [];
  net.taps.add((node, port, f) => { const o = f.ip?.ospf; if (o && o.type !== "hello") seen.push({t: net.time, from: node.name, port, o}); });
  return seen;
}
const lsrs = (seen, from) => seen.filter(p => p.from === from && p.o.type === "lsr");
const adj = (net, r, rid) => [...net.node(r).ospf.ifs.values()].flatMap(i => [...i.nbrs.values()]).find(n => n.rid === rid);
const lsdb = (net, r) => net.node(r).ospf.database().map(l => `${l.type} ${l.id} ${l.adv} ${l.seq}`).sort();

/** R1 - R2 with the cable joined at 10 s, when both databases are filled. */
function pair(statics) {
  const net = build([["R1", "R2"]], statics); smallMtu(net);
  net.setLink("R1:eth0", false); at(net, 10);
  const seen = tap(net); net.setLink("R1:eth0", true);
  return {net, seen};
}

for (const [asker, other] of [["R2", "R1"], ["R1", "R2"]]) {
  test(`${asker === "R1" ? "slave" : "master"}: asks during Exchange, one packet at a time, the next after 5 s or when the last one asked for arrives`, () => {
    const {net, seen} = pair({[other]: 100});
    at(net, 25);
    const reqs = lsrs(seen, asker);
    assert.deepEqual(reqs.map(p => p.o.requests.length), [26, 44, 31]);
    assert.ok(reqs[0].t < seen.filter(p => p.o.type === "dd").at(-1).t, "the first request leaves before the exchange is over");
    assert.ok(Math.abs(reqs[1].t - reqs[0].t - 5) < 1e-6, `second request ${reqs[1].t - reqs[0].t} s after the first`);
    assert.ok(reqs[2].t - reqs[1].t < 0.1, "the third follows the answer at once");
    assert.equal(adj(net, asker, other === "R1" ? "1.1.1.1" : "2.2.2.2").state, "Full");
    assert.deepEqual(lsdb(net, "R1"), lsdb(net, "R2"));
  });
}

test("everything asked for arrived before the exchange ended: Full without Loading", () => {
  const {net, seen} = pair({R1: 100});
  at(net, 25);
  assert.equal(lsrs(seen, "R1").length, 1);
  assert.ok(net.trace.some(t => t.node === "R1" && /Exchange → Full/.test(t.detail) && t.t > 10));
  assert.ok(!net.trace.some(t => t.node === "R1" && /→ Loading/.test(t.detail) && t.t > 10));
});

// R1's 10 external LSAs reach R2 only when asked for (its router LSA would also arrive by flooding).
for (const [what, router, method] of [["request", "R1", "_onLsr"], ["answer", "R2", "_onLsu"]]) {
  test(`a lost ${what}: the request is sent again after the retransmit interval`, () => {
    const {net, seen} = pair({R1: 10});
    const o = net.node(router).ospf, real = o[method]; let lost = 0;
    o[method] = function (i, n, body) { if (!lost && (method === "_onLsr" || body.lsas.some(l => l.type === 5))) { lost++; return; } return real.call(this, i, n, body); };
    at(net, 25);
    const reqs = lsrs(seen, "R2");
    assert.equal(lost, 1);
    assert.equal(reqs.length, 2);
    assert.ok(Math.abs(reqs[1].t - reqs[0].t - 5) < 1e-6);
    assert.equal(adj(net, "R2", "1.1.1.1").state, "Full");
    assert.deepEqual(lsdb(net, "R1"), lsdb(net, "R2"));
  });
}

test("a restart drops the outstanding request and its timer", () => {
  const {net, seen} = pair({R1: 100});
  at(net, 12);
  const n = adj(net, "R2", "1.1.1.1"), o = net.node("R2").ospf;
  assert.equal(n.state, "Loading");
  const before = lsrs(seen, "R2").length;
  o._seqMismatch(n.i, n, "test");
  at(net, 35);
  assert.equal(adj(net, "R2", "1.1.1.1").state, "Full");
  const after = lsrs(seen, "R2").slice(before);
  // both start again from ExStart, where the first DD is lost on a neighbor that has not restarted yet: 5 s
  assert.ok(after[0].t > 17, "nothing is asked until the new exchange, not even by the old timer");
  assert.deepEqual(lsdb(net, "R1"), lsdb(net, "R2"));
});

test("routes withdrawn while Loading: the MaxAge copies answer the requests", () => {
  const {net, seen} = pair({R1: 100});
  at(net, 12);
  assert.equal(adj(net, "R2", "1.1.1.1").state, "Loading");
  const o = net.node("R1").ospf; o.redist = []; o._originateExternals(); o._gcMaxAge();
  at(net, 14);
  assert.equal(adj(net, "R2", "1.1.1.1").state, "Full");
  at(net, 25);
  assert.equal(lsrs(seen, "R2").length, 1);
  assert.deepEqual(lsdb(net, "R1"), lsdb(net, "R2"));
});

test("another neighbor delivers what was asked for: the adjacency still becomes Full", () => {
  const net = build([["R1", "R2"], ["R1", "R3"], ["R2", "R3"]], {R1: 100}); smallMtu(net);
  net.setLink("R1:eth0", false); net.setLink("R2:eth2", false); at(net, 10);
  net.setLink("R1:eth0", true); at(net, 11.5);
  assert.equal(adj(net, "R2", "1.1.1.1").state, "Loading");
  const r1 = net.node("R1").ospf, answer = r1._onLsr;   // R1 never answers R2: everything has to come from R3
  r1._onLsr = function (i, n, body) { if (n.rid !== "2.2.2.2") answer.call(this, i, n, body); };
  net.setLink("R2:eth2", true); at(net, 25);
  assert.equal(adj(net, "R2", "1.1.1.1").state, "Full");
  assert.deepEqual(lsdb(net, "R1"), lsdb(net, "R2"));
});

test("DD reply omits entries the neighbor already described at the same sequence", () => {
  const net = build([["R1", "R2"], ["R2", "R3"], ["R3", "R1"]]);
  net.setLink("R1:eth0", false); at(net, 20);
  const seen = tap(net); net.setLink("R1:eth0", true); at(net, 24);
  const described = r => seen.filter(p => p.from === r && p.port === "eth0" && p.o.type === "dd")
    .flatMap(p => p.o.headers).some(h => h.adv === "3.3.3.3");
  assert.equal(described("R1"), true);
  assert.equal(described("R2"), false);
  assert.equal(adj(net, "R2", "1.1.1.1").state, "Full");
});

test("a retransmission tick includes an LSA exactly one interval old", () => {
  const net = build([["R1", "R2"]]); at(net, 20);
  const o = net.node("R1").ospf, n = adj(net, "R1", "2.2.2.2");
  n.tRxmt = o._off(n.tRxmt);
  const [k, l] = o.lsdb.entries().next().value;
  n.rxmt.set(k, {...l, rcvd: net.time});
  const seen = tap(net);
  o._armRxmt(n.i, n);
  at(net, 20 + n.i.rxmt);
  assert.ok(seen.some(p => p.from === "R1" && p.o.type === "lsu"));
});

test("on a LAN the answer to a Link State Request goes to the group address, as ospfd sends it; the request itself goes to the neighbor", () => {
  const net = Network.fromSpec({version: 1, name: "lan", nodes: [{name: "SW", kind: "switch"}, ...[1, 2, 3, 4].map(k => ({name: `R${k}`, kind: "router", ifaces: {eth0: `10.0.0.${k}/24`},
    ospf: {routerId: `${k}.${k}.${k}.${k}`, networks: [{network: "10.0.0.0/24", area: 0}], interfaces: {eth0: {hello: 1, dead: 4}}}}))], links: [1, 2, 3, 4].map(k => [`R${k}:eth0`, `SW:p${k}`, 1])});
  const seen = [];
  net.taps.add((node, port, f) => { if (/^R/.test(node.name) && ["lsr", "lsu"].includes(f.ip?.ospf?.type)) seen.push({t: net.time, from: node.name, role: node.ospf.ifs.get("eth0").state, src: f.ip.src, dst: f.ip.dst, mac: f.dst, o: f.ip.ospf}); });
  at(net, 20);
  const asked = seen.filter(p => p.o.type === "lsr"); let answers = 0;
  assert.ok(asked.length >= 4);
  for (const q of asked) {
    assert.match(q.dst, /^10\.0\.0\.\d$/);
    const a = seen.find(p => p.o.type === "lsu" && p.src === q.dst && p.t >= q.t && p.t < q.t + 0.02);   // the first one; later ones may be newer copies sent back
    if (a) {
      const leads = a.role === "DR" || a.role === "Backup"; answers++;
      assert.deepEqual([a.dst, a.mac], leads ? ["224.0.0.5", "01:00:5e:00:00:05"] : ["224.0.0.6", "01:00:5e:00:00:06"], `${a.from} ${a.role} at ${a.t}`);
    }
  }
  assert.ok(answers >= 4);
  assert.equal(new Set([1, 2, 3, 4].map(k => lsdb(net, `R${k}`).join())).size, 1);
});
