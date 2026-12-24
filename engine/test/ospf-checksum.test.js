// Two copies of an LSA with the same sequence number and different contents: a router that restarted can reach a number it used before.
import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {Network} from "../src/index.js";

const T = {hello: 1, dead: 4, type: "point-to-point"};
const v2 = {version: 1, name: "restart", nodes: ["1", "2", "3"].map((n, i, all) => ({name: "R" + n, kind: "router",
  ifaces: {lan: `10.0.${n}.1/24`, ...(i > 0 ? {left: `10.1.${i}.2/24`} : {}), ...(i < all.length - 1 ? {right: `10.1.${i + 1}.1/24`} : {})},
  ospf: {routerId: `${n}.${n}.${n}.${n}`, networks: [{network: "10.0.0.0/8", area: 0}], interfaces: {...(i > 0 ? {left: T} : {}), ...(i < 2 ? {right: T} : {})}}})),
links: [["R1:right", "R2:left"], ["R2:right", "R3:left"]]};
const v3 = JSON.parse(fs.readFileSync(new URL("../../validate/ospf6/ospf6-chain.net", import.meta.url)));

for (const [name, spec, cable, get] of [["OSPFv2", v2, "R2:right", n => n.ospf], ["OSPFv3", v3, "R2:eth1", n => n.ospf6]]) test(`${name}: every router ends with the same copy when two with one sequence number differ`, () => {
  for (const heavier of [true, false]) {   // whichever of the two has the larger checksum
    const net = Network.fromSpec(structuredClone(spec)); net.run(30);
    const o = r => get(net.node(r)), own = r => [...o(r).lsdb].find(([, l]) => l.adv === "1.1.1.1" && (l.type === 1 || l.type === 0x2001));
    assert.ok(own("R3"), "R3 knows R1");
    // R3 holds a copy from before R1 restarted: the same sequence number, other costs. Then the link between them comes back.
    const [k, l] = own("R3"), cost = b => ({...b, links: b.links.map(x => ({...x, metric: x.metric + (heavier ? 7 : 3000)}))});
    net.setLink(cable, false); net.run(net.time + 10);
    o("R3").lsdb.set(k, {...l, body: cost(l.body)});
    assert.equal(own("R1")[1].seq, l.seq, "the same sequence number on both sides");
    net.setLink(cable, true); net.run(net.time + 60);
    const said = ["R1", "R2", "R3"].map(r => { const x = own(r)[1]; return JSON.stringify([x.seq, x.body]); });
    assert.equal(said[1], said[0], "R2 has what R1 says"); assert.equal(said[2], said[0], "R3 has what R1 says");
  }
});

test("OSPFv3: a newer copy within a second of the last one is dropped without an answer; an acknowledgment waits three seconds", () => {
  const net = Network.fromSpec(structuredClone(v3)); net.run(30);
  const o = net.node("R2").ospf6, n = [...o.ifs.values()].flatMap(i => [...i.nbrs.values()].map(n => ({i, n}))).find(x => x.n.rid === "1.1.1.1");
  const [k, l] = [...o.lsdb].find(([, x]) => x.adv === "1.1.1.1" && x.type === 0x2001), sent = [];
  const send = o._send; o._send = function (i, to, m, ...rest) { if (m.type === "ack") sent.push([+(net.time - at).toFixed(3), m.headers.map(h => h.seq)]); return send.call(this, i, to, m, ...rest); };
  const at = net.time, copy = d => ({type: l.type, id: l.id, adv: l.adv, seq: l.seq + d, age: 1, body: l.body});
  o._onLsu(n.i, n.n, {lsas: [copy(1)]});
  assert.equal(o.lsdb.get(k).seq, l.seq + 1);
  net.run(net.time + 0.5); o._onLsu(n.i, n.n, {lsas: [copy(2)]});
  assert.equal(o.lsdb.get(k).seq, l.seq + 1, "too soon");
  net.run(net.time + 4);
  const own = sent.filter(([, s]) => s.includes(l.seq + 1) || s.includes(l.seq + 2));
  assert.deepEqual(own.map(([t]) => t), [3], "one, after three seconds");
});
