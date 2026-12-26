// A steady traffic generator on a PC or server (services.traffic = [{to, rate, size}]): UDP datagrams to the discard port 9 (RFC 863), `size`
// bytes of data each, `rate` bits of data per second, until the entry is removed. The limits keep a class-size network quick to simulate.
import {isMulticastIp, groupInterface} from "./igmp.js";
export const DISCARD_PORT = 9;
export const MAX_RATE = 2_000_000, MAX_PPS = 100, MAX_STREAMS = 4;

export function streamProblem({rate, size = 1000} = {}) {
  if (!(Number.isInteger(size) && size >= 64 && size <= 1472)) return "The size is 64 to 1472 bytes of data";
  if (!(Number.isFinite(rate) && rate >= 1000 && rate <= MAX_RATE)) return "The rate is 1 kbit to 2 Mbit per second";
  if (rate / (size * 8) > MAX_PPS) return `That is more than ${MAX_PPS} packets a second: use a lower rate or a bigger size`;
  return null;
}

function run(node, to) {
  const net = node.net, loops = node.trafficLoops;
  const tick = () => {
    const cfg = node.services.traffic?.find(t => t.to === to);
    if (!cfg || loops.get(to) !== tick) { if (loops.get(to) === tick) loops.delete(to); return; }
    const size = cfg.size ?? 1000, sent = (node.trafficSent ||= {})[to] ||= {packets: 0, bytes: 0};
    if (isMulticastIp(to)   // a group is sent straight out the interface: no route, no ARP
      ? node.sendGroup(groupInterface(node), to, {port: DISCARD_PORT, size, payload: {traffic: true}})
      : node.sendIp({dst: to, ttl: 64, proto: "udp", udp: {sport: 30000, dport: DISCARD_PORT, size, payload: {traffic: true}}})) { sent.packets++; sent.bytes += size; }
    net._after(size * 8 / cfg.rate, tick, true);
  };
  loops.set(to, tick);
  net._after(1, tick, true);
}
/** Start whatever is configured and not yet running. */
export function startTraffic(node) {
  for (const t of node.services.traffic || []) if (!(node.trafficLoops ||= new Map()).has(t.to)) run(node, t.to);
}
