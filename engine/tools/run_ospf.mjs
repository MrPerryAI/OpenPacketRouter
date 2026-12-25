// Run OSPF steps on a spec; print the OSPF state at each snapshot and every OSPF packet on every cable.
//   node tools/run_ospf.mjs spec.json steps.json
// steps: {"wait": s} run s simulated seconds; {"snapshot": label}; {"ping": [src, dst]};
//        {"linkDown": "node:iface"} / {"linkUp": "node:iface"} (carrier lost / back on both ends);
//        {"shutdown": "node:iface"} / {"noShutdown": "node:iface"} and {"addLoopback": "node:iface", "address": cidr}: configuration
//        changes made while the network runs.
// Output: {"steps": [{t, snapshot, routers: {name: {neighbors, interfaces, routes, database}}, packets} | {t, ping, result}],
//          "packets": [{t, cable: "A:if>B:if", src, dst, ttl, type, routerId, ...hello fields}]}
// validate/ospf/run_kernel_ospf.py reads this; keep it bare JSON.
import fs from "node:fs";
import {Network, applySpec, ping} from "../src/index.js";

const [specFile, stepsFile, phaseFile] = process.argv.slice(2);
let spec = JSON.parse(fs.readFileSync(specFile, "utf8"));
const net = Network.fromSpec(spec);
/** One edit of one node's settings, applied live; a device that restarted would not be what is being compared. */
function change(ref, edit) {
  const [name, iface] = ref.split(":"), next = JSON.parse(JSON.stringify(spec));
  edit(next.nodes.find(n => n.name === name), iface);
  const r = applySpec(net, JSON.parse(JSON.stringify(next)));
  if (!r.ok || r.swapped.length) throw new Error(`${ref}: not applied live: ${r.reason || "restarted " + r.swapped.join(", ")}`);
  spec = next;
}
net.kernelRoutes = true;   // compared with ospfd on Linux, where the kernel deletes static routes when a cable goes (network.js)
net.frrLoopback = true;   // and ospfd's loopback: metric 0, and the router installs its own host route (ospf.js)
const steps = JSON.parse(fs.readFileSync(stepsFile, "utf8"));
const packets = [], out = [];
let clock = 0, linkN = -1;
const ospfOf = n => (n.l3 || n).ospf;   // a Layer 3 switch runs it on its routing side
net.taps.add((n, i, f) => {
  const cable = `${n.name}:${i}>${n.ifaces[i].peer.node.name}:${n.ifaces[i].peer.name}`, t = net.time;
  const o = f.type === "ipv4" && f.ip.ospf;
  if (!o) return;
  const p = {t, cable, src: f.ip.src, dst: f.ip.dst, ttl: f.ip.ttl, type: o.type, routerId: o.routerId};
  if (o.type === "hello") Object.assign(p, {authType: o.auth?.type === "md5" ? 2 : o.auth ? 1 : 0, keyId: o.auth?.keyId ?? null, mask: o.mask, helloInterval: o.helloInterval, deadInterval: o.deadInterval, options: o.options,
    priority: o.priority, dr: o.dr, bdr: o.bdr, neighbors: [...o.neighbors].sort()});
  if (o.type === "lsu") p.lsas = o.lsas.map(l => `${l.type}:${l.id}/${l.adv}#${(l.seq & 0xff).toString(16)}`);   // for debugging a mismatch; only `type` is compared
  if (o.type === "dd") p.lsas = (o.headers || []).map(l => `${l.type}:${l.id}/${l.adv}#${(l.seq & 0xff).toString(16)}`);
  if (o.type === "ack") p.lsas = o.headers.map(l => `${l.type}:${l.id}/${l.adv}#${(l.seq & 0xff).toString(16)}`);
  packets.push(p);
});
// Optional third argument: {router: start-up arming time of ospfd's MaxAge remover in seconds after the start, or null for "not armed at start-up"}.
// ospfd arms that timer on its first MaxAge LSA; whether that happens during start-up is a race of its own, so the validator reads it from ospfd's debug log
// (every later pass is the engine's own 60 s rule). Output "removerPasses": {router: [pass times]}, and "linkTimes" for event-relative comparison.
const phase = phaseFile ? JSON.parse(fs.readFileSync(phaseFile, "utf8")) : null, linkTimes = [];
// phase._replay (validation only): {links: [s], snapshots: [s], reads: [{router: s}]}, the seconds after the start at which the ospfd run really changed each
// cable, took each snapshot (its packets end there) and asked each router for its state (one after another). Its pings take real time, so its cable events come later than the steps say; the engine does them at the same seconds, so timers armed at
// start-up (the MaxAge remover above) sit at the same distance from each cable event in both runs. Without it the steps' own times are used.
// A wait that ends in a snapshot ends at that snapshot's second: ospfd's waits run on their own schedule, so reading one snapshot slowly leaves less than
// the step's wait between the cable change after it and the next snapshot.
// _replay.starts {router ID: s}: when ospfd was given each router's configuration (its first Hello), a little before the run's clock starts. The engine starts each
// router's OSPF then: retransmissions tick from the adjacency's start, so a router started late by this much resends late by it too. The engine's clock starts
// at the earliest of them (`lead` seconds before the run's), and every time read from or written to the run is moved by `lead`.
const given = phase?._replay || null, starts = given?.starts || {}, lead = -Math.min(0, ...Object.values(starts));
const later = t => t + lead, replay = given && {links: given.links.map(later), snapshots: given.snapshots.map(later),
  reads: given.reads?.map(r => Object.fromEntries(Object.entries(r).map(([n, t]) => [n, later(t)])))};
for (const o of [...net.nodes.values()].map(ospfOf).filter(Boolean)) {
  const t = starts[o.routerId()]; if (t === undefined) continue;
  const start = o.start.bind(o); let waiting = false;
  o.start = () => { if (waiting) return start(); waiting = true; net._after(later(t), start, true); };
}
let snapN = -1; clock = lead;
if (phase) for (const [r, t] of Object.entries(phase)) if (r !== "_replay") ospfOf(net.node(r)).removerStartup(t === null ? null : later(t));
const at = t => { if (t !== undefined && t > net.time) net.run(t); if (net.time < t) net.time = t; clock = Math.max(clock, net.time); };
const cableEvent = () => { linkTimes.push(net.time); if (phase && linkN === 0) for (const r of Object.keys(phase)) if (r !== "_replay") ospfOf(net.node(r)).removerRelease(); };
for (const [n, s] of steps.entries()) {
  if (s.wait !== undefined) { clock = (steps[n + 1]?.snapshot && replay?.snapshots[snapN + 1]) || clock + s.wait; if (clock > net.time) net.run(clock); if (net.time < clock) net.time = clock; }
  else if (s.linkDown) { linkN++; if (replay) at(replay.links[linkN]); net.setLink(s.linkDown, false); cableEvent(); }
  else if (s.linkUp) { linkN++; if (replay) at(replay.links[linkN]); net.setLink(s.linkUp, true); cableEvent(); }
  else if (s.shutdown) change(s.shutdown, (n, i) => { n.shutdown = [...(n.shutdown || []), i]; });
  else if (s.noShutdown) change(s.noShutdown, (n, i) => { n.shutdown = (n.shutdown || []).filter(x => x !== i); });
  else if (s.addLoopback) change(s.addLoopback, (n, i) => { n.ifaces[i] = s.address; });
  else if (s.ping) {
    net.flushCaches();
    const r = ping(net, s.ping[0], s.ping[1], {timeout: 2});
    clock = Math.max(clock, net.time);
    out.push({t: net.time, ping: s.ping, result: r});
  } else if (s.snapshot) {
    snapN++; if (replay) at(replay.snapshots[snapN]);
    const t = net.time, seen = packets.length, read = replay?.reads?.[snapN] || {};
    const asked = [...net.nodes.values()].filter(n => ospfOf(n)), routers = Object.fromEntries(asked.map(n => [n.name, null]));
    for (const n of asked.sort((a, b) => (read[a.name] ?? t) - (read[b.name] ?? t))) {
      at(read[n.name]);
      const o = ospfOf(n); routers[n.name] = {neighbors: o.neighbors(), interfaces: o.interfaces(), routes: o.describe(), database: o.database()};
    }
    // Carry the prior window's Hello timer phase forward on active interfaces.
    // Link changes still cancel and restart timers in the engine.
    for (const n of asked) {
      const o = ospfOf(n);
      for (const i of o.ifs.values()) {
        const last = given?.helloStarts?.[snapN]?.[n.name + ":" + i.name];
        if (!i.tHello || last == null || later(last) + i.hello <= t) continue;
        const delay = i.hello - (net.time - later(last)) % i.hello;
        o._off(i.tHello);
        i.tHello = o._after(delay, () => o._helloTick(i));
      }
    }
    out.push({t, snapshot: s.snapshot, routers, packets: seen});
  }
}
const removerPasses = {}; for (const n of net.nodes.values()) if (ospfOf(n)) removerPasses[n.name] = ospfOf(n).removerPasses;
for (const x of [...out, ...packets]) x.t -= lead;   // back to the run's clock
for (const [r, ts] of Object.entries(removerPasses)) removerPasses[r] = ts.map(t => t - lead);
process.stdout.write(JSON.stringify({steps: out, packets, removerPasses, linkTimes: linkTimes.map(t => t - lead)}, null, 1));
