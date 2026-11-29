// Run OSPF steps on a spec; print the OSPF state at each snapshot and every OSPF packet on every cable.
//   node tools/run_ospf.mjs spec.json steps.json
// steps: {"wait": s} run s simulated seconds; {"snapshot": label}; {"ping": [src, dst]};
//        {"linkDown": "node:iface"} / {"linkUp": "node:iface"} (carrier lost / back on both ends).
// Output: {"steps": [{t, snapshot, routers: {name: {neighbors, interfaces, routes, database}}, packets} | {t, ping, result}],
//          "packets": [{t, cable: "A:if>B:if", src, dst, ttl, type, routerId, ...hello fields}]}
// validate/ospf/run_kernel_ospf.py reads this; keep it bare JSON.
import fs from "node:fs";
import {Network, ping} from "../src/index.js";

const [specFile, stepsFile, phaseFile] = process.argv.slice(2);
const net = Network.fromSpec(JSON.parse(fs.readFileSync(specFile, "utf8")));
const steps = JSON.parse(fs.readFileSync(stepsFile, "utf8"));
const packets = [], out = [];
let clock = 0, linkN = -1;
// Optional third argument: {router: start-up arming time of ospfd's MaxAge remover in seconds after the start, or null for "not armed at start-up"}.
// ospfd arms that timer on its first MaxAge LSA; whether that happens during start-up is a race of its own, so the validator reads it from ospfd's debug log
// (every later pass is the engine's own 60 s rule). Output "removerPasses": {router: [pass times]}, and "linkTimes" for event-relative comparison.
const phase = phaseFile ? JSON.parse(fs.readFileSync(phaseFile, "utf8")) : null, linkTimes = [];
if (phase) for (const [r, t] of Object.entries(phase)) net.node(r).ospf.removerStartup(t);
const cableEvent = () => { linkTimes.push(net.time); if (phase && linkN === 0) for (const r of Object.keys(phase)) net.node(r).ospf.removerRelease(); };
for (const s of steps) {
  if (s.wait !== undefined) { clock += s.wait; net.run(clock); if (net.time < clock) net.time = clock; }
  else if (s.linkDown) { net.setLink(s.linkDown, false); linkN++; cableEvent(); }
  else if (s.linkUp) { net.setLink(s.linkUp, true); linkN++; cableEvent(); }
  else if (s.ping) {
    net.flushCaches();
    const r = ping(net, s.ping[0], s.ping[1], {timeout: 2});
    clock = Math.max(clock, net.time);
    out.push({t: net.time, ping: s.ping, result: r});
  } else if (s.snapshot) {
    const routers = {};
    for (const n of net.nodes.values()) if (n.ospf) routers[n.name] = {neighbors: n.ospf.neighbors(), interfaces: n.ospf.interfaces(), routes: n.ospf.describe(), database: n.ospf.database()};
    out.push({t: net.time, snapshot: s.snapshot, routers, packets: packets.length});
  }
}
const removerPasses = {}; for (const n of net.nodes.values()) if (n.ospf) removerPasses[n.name] = n.ospf.removerPasses;
process.stdout.write(JSON.stringify({steps: out, packets, removerPasses, linkTimes}, null, 1));
