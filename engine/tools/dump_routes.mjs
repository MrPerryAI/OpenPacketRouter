// Print every host's and router's IPv4 routing table (connected and static routes) as the engine holds it.
//   node tools/dump_routes.mjs spec.json
// Output: {"R1": [{"dst": "10.0.0.0/24", "via": null, "dev": "eth0"}, {"dst": "default", "via": "10.0.0.254", "dev": "eth0"}]}, rows sorted.
// A static route whose next hop is on no connected subnet is left out: Linux refuses to install it too.
// validate/frr-static/run_frr_static.py compares this with the kernel's table after FRR's staticd installed the routes.
import fs from "node:fs";
import {Network, ping} from "../src/index.js";
import {intToIp} from "../src/addr.js";

// With a second argument (a cable end, "R-ZME:to-eld"): the same tables in three phases, {"base", "cut", "restored"}: before the cable is cut, while it is
// down (both ends lose carrier), and after it is back. Rows come from the engine itself (Node.linkUp, Node.activeStatic: the rules its route lookup uses).
const net = Network.fromSpec(JSON.parse(fs.readFileSync(process.argv[2], "utf8")));
const text = (n, prefix) => prefix === 0 ? "default" : prefix === 32 ? intToIp(n) : `${intToIp(n)}/${prefix}`;
const dump = () => {
  const out = {};
  for (const [name, node] of net.nodes) {
    if (!node.routes || !node.ifaces) continue;
    const rows = Object.values(node.ifaces).filter(i => i.ip && node.linkUp(i)).map(i => ({dst: text(i.net, i.prefix), via: null, dev: i.name}));   // the engine's own rules (Node.activeStatic)
    const active = node.activeStatic(), best = new Map();   // like zebra: only the routes with the lowest distance for a prefix are installed, a floating route waits
    for (const {route: r} of active) best.set(`${r.net}/${r.prefix}`, Math.min(best.get(`${r.net}/${r.prefix}`) ?? 255, r.distance ?? 1));
    for (const {route: r, iface: o} of active) if ((r.distance ?? 1) === best.get(`${r.net}/${r.prefix}`)) rows.push({dst: text(r.net, r.prefix), via: r.via, dev: o.name});
    out[name] = rows.sort((a, b) => (a.dst < b.dst ? -1 : a.dst > b.dst ? 1 : 0) || String(a.via).localeCompare(String(b.via)));
  }
  return out;
};
// Pings across the cut ("pings": [[src, dst], ...] in the third argument, a JSON file) are run in each phase with the engine's own forwarding.
if (process.argv[3]) {
  const pings = process.argv[4] ? JSON.parse(fs.readFileSync(process.argv[4], "utf8")) : [];
  const run = () => { net.flushCaches(); return pings.map(([s, d]) => { const r = ping(net, s, d, {timeout: 2}); return {src: s, dst: d, ok: r.ok, from: r.from || null, error: r.error || null}; }); };
  const base = dump(), pb = run(); net.setLink(process.argv[3], false); const cut = dump(), pc = run(); net.setLink(process.argv[3], true); const restored = dump(), pr = run();
  console.log(JSON.stringify({base, cut, restored, pings: {base: pb, cut: pc, restored: pr}}));
} else console.log(JSON.stringify(dump()));
