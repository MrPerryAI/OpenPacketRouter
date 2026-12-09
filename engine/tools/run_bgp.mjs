// Run BGP steps on a spec; print the BGP state at each snapshot and every BGP message on every cable.
//   node tools/run_bgp.mjs spec.json steps.json [replay.json]
// steps: {"wait": s}; {"snapshot": label}; {"ping": [src, dst]}; {"linkDown": "node:iface"} / {"linkUp": "node:iface"}.
// Output: {"steps": [{t, snapshot, routers: {name: {neighbors, routes}}, packets} | {t, ping, result}],
//          "packets": [{t, cable: "A:if>B:if", src, dst, type, ...}]}
// validate/bgp/run_kernel_bgp.py reads this; keep it bare JSON.
import fs from "node:fs";
import {Network, ping} from "../src/index.js";

const ipNum = c => c.split("/")[0].split(".").reduce((a, o) => a * 256 + +o, 0);
const [specFile, stepsFile, replayFile] = process.argv.slice(2);
const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
const spec = read(specFile), steps = read(stepsFile);
const replay = replayFile ? read(replayFile) : null;
const net = Network.fromSpec(spec);
if (replay) {
  for (const {name, bgp} of spec.nodes) {
    if (!bgp) continue;
    const peerStarts = replay.starts[name], node = net.node(name);
    for (const {ip} of bgp.neighbors) {
      const time = peerStarts?.[ip];
      if (!Number.isFinite(time) || time < 0) throw new Error(`Missing BGP activation time for ${name} neighbor ${ip}`);
    }
    net._forDevice(node, () => node.bgp.start({stagger: 0, peerStarts}));
  }
}
const packets = [], out = [];
let clock = 0, stepIndex = 0, pending = 0;
const at = time => {
  if (!Number.isFinite(time) || time < net.time) throw new Error(`Invalid replay time ${time} at ${net.time}`);
  net.run(time);
  if (net.time < time) net.time = time;
};
net.taps.add((n, i, f) => {
  const cable = `${n.name}:${i}>${n.ifaces[i].peer.node.name}:${n.ifaces[i].peer.name}`, t = net.time;
  const m = f.type === "ipv4" && f.ip.tcp && f.ip.tcp.data && f.ip.tcp.data.bgp;
  if (!m) return;
  const p = {t, cable, src: f.ip.src, dst: f.ip.dst, type: m.type};
  if (m.type === "keepalive") p.sent = m.sentAt;   // when bgp sent it: the wire time can be later (an ARP request first); the validator measures keepalive gaps from this
  if (m.type === "open") Object.assign(p, {as: m.as, hold: m.hold, routerId: m.routerId});
  if (m.type === "notification") Object.assign(p, {code: m.code, sub: m.sub});
  if (m.type === "update") Object.assign(p, {nlri: [...m.nlri].sort(), withdrawn: [...m.withdrawn].sort(), ...(m.attrs ? {asPath: m.attrs.asPath.join(" "), nextHop: m.attrs.nextHop, origin: m.attrs.origin, ...(m.attrs.localPref !== undefined ? {localPref: m.attrs.localPref} : {})} : {})});
  packets.push(p);
});
for (const s of steps) {
  if (s.wait !== undefined) {
    if (!replay) { clock += s.wait; at(clock); }
    continue;
  }
  const link = s.linkDown ?? s.linkUp;
  const recorded = replay?.steps[stepIndex++];
  if (replay) {
    if (!recorded || recorded.snapshot !== s.snapshot || recorded.link !== link || JSON.stringify(recorded.ping) !== JSON.stringify(s.ping))
      throw new Error(`Replay step ${stepIndex} does not match the BGP scenario`);
    at(s.ping ? recorded.start : recorded.t);
  }
  if (link) {
    net.setLink(link, !!s.linkUp);
    out.push({t: net.time, link});
  }
  else if (s.ping) {
    net.flushCaches();
    if (replay) {   // the ping runs in the background; its entry is completed when its reply or timeout arrives, later steps keep their recorded instants
      const entry = {t: net.time, ping: s.ping, result: null};
      out.push(entry); pending++;
      ping(net, s.ping[0], s.ping[1], {timeout: 2, later: r => { entry.t = net.time; entry.result = r; pending--; }});
    } else {
      const r = ping(net, s.ping[0], s.ping[1], {timeout: 2});
      clock = Math.max(clock, net.time);
      out.push({t: net.time, ping: s.ping, result: r});
    }
  } else if (s.snapshot) {
    const routers = {};
    for (const n of net.nodes.values()) if (n.bgp) routers[n.name] = {neighbors: n.bgp.neighbors().map(x => ({ip: x.ip, remoteAs: x.remoteAs, up: x.state === "Established", routerId: x.state === "Established" ? x.routerId : null})),
      routes: n.bgp.describe(), fib: n.bgp.fib().map(r => ({network: r.cidr, gw: r.gw, iface: r.iface})).sort((a, b) => ipNum(a.network) - ipNum(b.network))};
    out.push({t: net.time, snapshot: s.snapshot, routers, packets: packets.length});
  }
}
if (replay && stepIndex !== replay.steps.length) throw new Error("Replay has extra BGP steps");
if (pending) net.run(net.time + 2, () => !pending);
process.stdout.write(JSON.stringify({steps: out, packets}, null, 1));
