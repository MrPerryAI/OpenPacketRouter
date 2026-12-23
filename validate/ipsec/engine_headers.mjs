// The engine's side of validate/ipsec: the same actions with the security associations installed by hand, as the kernel side installs them.
//   node validate/ipsec/engine_headers.mjs spec.json actions.json   -> [{result, frames, headers: [line, ...], mtu}] per action
import fs from "node:fs";
import {loadSpec, ACTIONS} from "../../engine/src/spec.js";
import {ipLength} from "../../engine/src/gre.js";
import {espLength} from "../../engine/src/ipsec.js";

const [specFile, actionsFile] = process.argv.slice(2);
const spec = JSON.parse(fs.readFileSync(specFile, "utf8")), actions = JSON.parse(fs.readFileSync(actionsFile, "utf8"));
const ends = {R1: {local: "203.0.113.1", peer: "198.51.100.1", out: "eth1", spiIn: 0x2002, spiOut: 0x1001},
  R2: {local: "198.51.100.1", peer: "203.0.113.1", out: "eth0", spiIn: 0x1001, spiOut: 0x2002}};

const net = loadSpec(spec, {autoDhcp: false});
net._start();
for (const [name, e] of Object.entries(ends)) {
  const ipsec = net.node(name).ipsec, cfg = ipsec.cfg;
  let want;
  if (cfg.profiles) want = ipsec.tunnelWant("Tunnel0", "PROT", e.local, e.peer);
  else {
    const entry = ipsec.entries(e.out)[0], r = ipsec.rules(entry.acl)[0].r;
    want = {iface: e.out, entry, proxy: {src: r.src, dst: r.dst, proto: r.proto}};
  }
  ipsec.addSa({local: e.local, peer: e.peer, version: 1}, {want, spiIn: e.spiIn, spiOut: e.spiOut, transform: cfg.transformSets.TS});
}

let headers = [], frames = {}, mtu = null;
net.taps.add((node, ifname, f) => {
  const peer = node.ifaces[ifname].peer;
  if (peer) frames[`${node.name}:${ifname}>${peer.node.name}:${peer.name}`] = (frames[`${node.name}:${ifname}>${peer.node.name}:${peer.name}`] || 0) + 1;
  if (f.type !== "ipv4") return;
  if (f.ip.icmp?.type === 3 && f.ip.icmp.code === 4) mtu = f.ip.icmp.mtu;
  const p = f.ip;
  if (p.proto === "esp" && (node.name === "ISP" && ifname === "eth0" || peer?.node.name === "ISP" && peer.name === "eth0"))
    headers.push(`${p.src}>${p.dst} ttl=${p.ttl} esp spi=${p.esp.spi} seq=${p.esp.seq} len=${20 + espLength(p.esp)}`);
});
const out = actions.map(a => {
  net.flushCaches(); headers = []; frames = {}; mtu = null;
  const result = ACTIONS[a.do].run(net, a);
  net.run(net.time + 1);
  return {result, headers, frames, mtu};
});
process.stdout.write(JSON.stringify(out));
