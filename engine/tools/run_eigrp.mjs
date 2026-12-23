// Run EIGRP steps on a spec; print each router's EIGRP neighbors, topology table and installed routes (every equal-cost successor) at every snapshot.
//   node tools/run_eigrp.mjs spec.json steps.json
// steps: {"wait": s} run s simulated seconds; {"snapshot": label}; {"ping": [src, dst]};
//        {"linkDown": "node:iface"} / {"linkUp": "node:iface"} (carrier lost / back on both ends).
// Output: {"steps": [{t, snapshot, routers: {name: {neighbors, topology, routes}}} | {t, ping, result}]}
// validate/eigrp/run_kernel_eigrp.py reads this; keep it bare JSON.
import fs from "node:fs";
import {Network, ping} from "../src/index.js";
import {eigrpLength} from "../src/wire-routing.js";

const [specFile, stepsFile] = process.argv.slice(2);
const net = Network.fromSpec(JSON.parse(fs.readFileSync(specFile, "utf8")));
const steps = JSON.parse(fs.readFileSync(stepsFile, "utf8"));
const out = [];
let clock = 0;
const largestUpdate = {};   // cable -> the largest update datagram on it, in bytes
net.taps.add((n, i, f) => {
  const m = f.type === "ipv4" && f.ip.eigrp;
  if (!m || m.op !== "update") return;
  const cable = `${n.name}:${i}>${n.ifaces[i].peer.node.name}:${n.ifaces[i].peer.name}`;
  largestUpdate[cable] = Math.max(largestUpdate[cable] || 0, 20 + eigrpLength(m));
});
for (const s of steps) {
  if (s.wait !== undefined) { clock += s.wait; net.run(clock); if (net.time < clock) net.time = clock; }
  else if (s.linkDown) net.setLink(s.linkDown, false);
  else if (s.linkUp) net.setLink(s.linkUp, true);
  else if (s.ping) {
    net.flushCaches();
    const r = ping(net, s.ping[0], s.ping[1], {timeout: 2});
    clock = Math.max(clock, net.time);
    out.push({t: net.time, ping: s.ping, result: r});
  } else if (s.snapshot) {
    const routers = {};
    for (const n of net.nodes.values()) if (n.eigrp) routers[n.name] = {
      neighbors: n.eigrp.neighbors().map(x => x.address).sort(),
      topology: n.eigrp.topology().map(t => ({prefix: t.prefix, state: t.state, fd: t.fd, paths: t.paths.map(p => ({via: p.via, metric: p.metric, reported: p.reported}))})),
      routes: n.eigrp.describe().map(r => ({network: r.network, via: r.nextHop, dev: r.iface})).sort((a, b) => a.network < b.network ? -1 : a.network > b.network ? 1 : a.via < b.via ? -1 : 1)};   // every installed successor, as eigrpd installs a multipath route
    out.push({t: net.time, snapshot: s.snapshot, routers});
  }
}
process.stdout.write(JSON.stringify({steps: out, largestUpdate}, null, 1));
