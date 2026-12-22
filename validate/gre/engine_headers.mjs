// The GRE packets of each action as the engine puts them on the ISP's first cable, in the words validate/gre/run_kernel_gre.py uses for tcpdump's.
//   node validate/gre/engine_headers.mjs spec.json actions.json   -> [{headers: [line, ...], mtu}] per action, then {keepalive: [line, ...]}
import fs from "node:fs";
import {loadSpec, ACTIONS} from "../../engine/src/spec.js";
import {ipLength} from "../../engine/src/gre.js";

const [specFile, actionsFile] = process.argv.slice(2);
const spec = JSON.parse(fs.readFileSync(specFile, "utf8")), actions = JSON.parse(fs.readFileSync(actionsFile, "utf8"));
const hex = n => "0x" + n.toString(16).padStart(4, "0");

function line(p) {
  const length = p.frag ? 20 + p.frag.bytes : ipLength(p);
  if (p.proto === "gre") {
    const g = p.gre, inner = g.inner ? " | " + line(g.inner) : "";
    const error = [3, 11].includes(g.inner?.icmp?.type);
    return `${p.src}>${p.dst} ttl=${p.ttl} gre ${hex(g.protocol)}${g.key !== undefined ? ` key=${g.key}` : ""}${error ? "" : ` len=${length}`}${inner}`;
  }
  const head = `${p.src}>${p.dst} ttl=${p.ttl}`;
  if (p.frag) return `${head} fragment offset=${p.frag.offset} more=${p.frag.more} len=${length}`;
  const t = p.icmp.type;
  return `${head} icmp ${t}${t === 0 || t === 8 ? ` len=${length}` : ""}`;
}

const net = loadSpec(spec, {autoDhcp: false});
let headers = [], mtu = null;
net.taps.add((node, ifname, f) => {
  if (f.type !== "ipv4") return;
  if (f.ip.icmp?.type === 3 && f.ip.icmp.code === 4) mtu = f.ip.icmp.mtu;
  const peer = node.ifaces[ifname].peer;
  if (f.ip.proto === "gre" && (node.name === "ISP" && ifname === "eth0" || peer?.node.name === "ISP" && peer.name === "eth0")) headers.push(line(f.ip));
});
const out = actions.map(a => {
  net.flushCaches(); headers = []; mtu = null;
  ACTIONS[a.do].run(net, a);
  return {headers, mtu};
});
// One keepalive from R1, as a router with `keepalive` configured sends it (Linux has no sender: the validator builds the same bytes itself).
const tunnel = net.node("R1").ifaces.Tunnel0;
if (tunnel.tunnel.cfg.key === undefined && net.node("R2").ifaces.Tunnel0) {
  net.flushCaches(); headers = [];
  tunnel.tunnel.cfg = {...tunnel.tunnel.cfg, keepalive: {seconds: 30, retries: 3}}; tunnel.tunnel.next = 0;
  net.node("R1").tunnels._keepalive(tunnel);
  net.run(net.time + 1);
  out.push({keepalive: headers});
}
process.stdout.write(JSON.stringify(out));
