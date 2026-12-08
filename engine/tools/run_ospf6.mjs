// Run OSPFv3 steps on a spec; print neighbors, interfaces, routes and database at each snapshot and every OSPFv3 packet on every cable.
//   node tools/run_ospf6.mjs spec.net steps.json
// steps: {"wait": s} run s simulated seconds; {"snapshot": label}; {"ping": [src, dst]};
//        {"until": s} run to the absolute time s;
//        {"linkDown": "node:iface"} / {"linkUp": "node:iface"} (carrier lost / back on both ends).
// validate/ospf6/run_kernel_ospf6.py reads this; keep it bare JSON.
import fs from "node:fs";
import {Network, ping} from "../src/index.js";

const [specFile, stepsFile] = process.argv.slice(2);
const net = Network.fromSpec(JSON.parse(fs.readFileSync(specFile, "utf8")));
const steps = JSON.parse(fs.readFileSync(stepsFile, "utf8"));
const packets = [], out = [];
let clock = 0;
const lsaHdr = l => ({type: l.type, id: l.id, adv: l.adv, seq: l.seq});
net.taps.add((n, i, f) => {
  const cable = `${n.name}:${i}>${n.ifaces[i].peer.node.name}:${n.ifaces[i].peer.name}`, t = net.time;
  if (f.type !== "ipv6" || f.ip6.proto !== "ospf6") return;
  const o = f.ip6.ospf6, p = {t, cable, src: f.ip6.src, dst: f.ip6.dst, hl: f.ip6.hl, dmac: f.dst, type: o.type, rid: o.routerId, area: o.area};
  if (o.type === "hello") Object.assign(p, {ifid: o.ifid, pri: o.priority, hello: o.helloInterval, dead: o.deadInterval, dr: o.dr, bdr: o.bdr, neighbors: o.neighbors});
  else if (o.type === "dd") Object.assign(p, {flags: o.flags, lsas: o.headers.map(lsaHdr)});
  else if (o.type === "lsr") p.reqs = o.requests.map(x => ({type: x.type, id: x.id, adv: x.adv}));
  else if (o.type === "lsu") p.lsas = o.lsas.map(l => ({...lsaHdr(l), age: l.age}));
  else if (o.type === "ack") p.lsas = o.headers.map(lsaHdr);
  packets.push(p);
});
for (const s of steps) {
  if (s.wait !== undefined) { clock += s.wait; net.run(clock); if (net.time < clock) net.time = clock; }
  else if (s.until !== undefined) { clock = Math.max(clock, s.until); net.run(clock); if (net.time < clock) net.time = clock; }   // an absolute time (the kernel run's ping takes real time)
  else if (s.linkDown) net.setLink(s.linkDown, false);
  else if (s.linkUp) net.setLink(s.linkUp, true);
  else if (s.ping) {
    net.flushCaches();
    const r = ping(net, s.ping[0], s.ping[1], {timeout: 2});
    clock = Math.max(clock, net.time);
    out.push({t: net.time, ping: s.ping, result: r});
  } else if (s.snapshot) {
    const routers = {};
    for (const n of net.nodes.values()) if (n.ospf6) routers[n.name] = {neighbors: n.ospf6.neighbors(), interfaces: n.ospf6.interfaces(), routes: n.ospf6.describe(), database: n.ospf6.database()};
    out.push({t: net.time, snapshot: s.snapshot, routers, packets: packets.length});
  }
}
const ll = {};
for (const n of net.nodes.values()) if (n.v6) for (const i of Object.keys(n.ifaces)) ll[n.v6.linkLocal(i)] = `${n.name}:${i}`;
process.stdout.write(JSON.stringify({steps: out, packets, ll}, (k, v) => typeof v === "bigint" ? v.toString() : v, 1));
