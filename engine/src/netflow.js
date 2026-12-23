// NetFlow version 9 (RFC 3954). A router with `ip flow ingress` or `egress` on an interface keeps one cache entry for each conversation it sees
// (management.flow), and sends finished or long-running entries to the collector over UDP. A server with services.netflow adds them up.
import {CAPTURE_EPOCH} from "./wire-bytes.js";
import {wireLength} from "./pcap.js";
import {snmpPorts} from "./snmp.js";

export const FLOW_PORT = 2055;
const IDLE = 15, ACTIVE = 30, TICK = 5, PER_PACKET = 24, TEMPLATE = 256;
// field type and length, in record order (RFC 3954 section 8)
export const FIELDS = [["src", 8, 4], ["dst", 12, 4], ["sport", 7, 2], ["dport", 11, 2], ["proto", 4, 1], ["direction", 61, 1], ["inIndex", 10, 2], ["outIndex", 14, 2],
  ["packets", 2, 4], ["bytes", 1, 4], ["first", 22, 4], ["last", 21, 4]];
const PROTOCOLS = {icmp: 1, tcp: 6, udp: 17, ospf: 89, eigrp: 88, esp: 50};

const be = (value, n) => Array.from({length: n}, (_, i) => Math.floor(value / 256 ** (n - 1 - i)) % 256);
/** One export packet: header, the template, then the records. */
export function encodeFlows(m) {
  const template = [...be(0, 2), ...be(8 + FIELDS.length * 4, 2), ...be(TEMPLATE, 2), ...be(FIELDS.length, 2), ...FIELDS.flatMap(([, type, len]) => [...be(type, 2), ...be(len, 2)])];
  const records = m.records.flatMap(r => FIELDS.flatMap(([key, , len]) => key === "src" || key === "dst" ? String(r[key]).split(".").map(Number) : be(r[key] ?? 0, len)));
  while (records.length % 4) records.push(0);
  return Uint8Array.from([...be(9, 2), ...be(m.records.length + 1, 2), ...be(m.upTime, 4), ...be(m.seconds, 4), ...be(m.sequence, 4), ...be(0, 4),
    ...template, ...be(TEMPLATE, 2), ...be(4 + records.length, 2), ...records]);
}

/** The cache as `show ip cache flow` lists it, biggest first. */
export const flowCache = node => [...(node.flows?.values() ?? [])].map(f => ({...f})).sort((a, b) => b.bytes - a.bytes);

function exportDue(node) {
  const net = node.net, cfg = node.management?.flow, due = [];
  for (const [key, f] of node.flows) if (net.time - f.lastAt >= IDLE || net.time - f.firstAt >= ACTIVE) { node.flows.delete(key); due.push(f); }
  if (!cfg?.destination || !due.length) return;
  const index = new Map(snmpPorts(node).map(p => [p.name, p.index])), up = t => Math.round((t - node.bootTime) * 1000);
  for (let i = 0; i < due.length; i += PER_PACKET) {
    const records = due.slice(i, i + PER_PACKET).map(f => ({src: f.src, dst: f.dst, sport: f.sport, dport: f.dport, proto: f.protocol, direction: f.direction === "egress" ? 1 : 0,
      inIndex: index.get(f.inIf.split(".")[0]) ?? 0, outIndex: index.get(f.outIf.split(".")[0]) ?? 0, packets: f.packets, bytes: f.bytes, first: up(f.firstAt), last: up(f.lastAt)}));
    const message = {version: 9, upTime: up(net.time), seconds: CAPTURE_EPOCH + Math.floor(net.time), sequence: node.flowSequence = (node.flowSequence ?? 0) + 1, records};
    node.sendIp({dst: cfg.destination, ttl: 64, proto: "udp", udp: {sport: 49000, dport: cfg.port ?? FLOW_PORT, size: encodeFlows(message).length, payload: {netflow: message}}});
  }
}
function arm(node) {
  if (node.flowTimer) return;
  node.flowTimer = true;
  node.net._after(TICK, () => { node.flowTimer = false; exportDue(node); if (node.flows.size) arm(node); }, true);
}

/** A packet the router is about to forward from `inIf` out of `outIf` (network.js). */
export function flowSee(node, inIf, outIf, p) {
  const on = node.management.flow.interfaces || {};
  for (const [direction, iface] of [["ingress", inIf], ["egress", outIf]]) {
    if (!on[iface]?.includes(direction)) continue;
    const l4 = p.udp || p.tcp || {}, sport = l4.sport ?? 0, dport = l4.dport ?? (p.icmp ? p.icmp.type * 256 + (p.icmp.code ?? 0) : 0);
    const protocol = PROTOCOLS[p.proto] ?? 255, key = `${direction}|${p.src}|${p.dst}|${protocol}|${sport}|${dport}|${inIf}`;
    let f = (node.flows ||= new Map()).get(key);
    if (!f) node.flows.set(key, f = {src: p.src, dst: p.dst, protocol, proto: protocol, sport, dport, inIf, outIf, direction, packets: 0, bytes: 0, firstAt: node.net.time, lastAt: node.net.time});
    f.packets++; f.bytes += wireLength({type: "ipv4", ip: p}) - 14; f.lastAt = node.net.time;
    arm(node);
  }
}

export function flowCollector(node) {
  return (payload, packet) => {
    const m = payload?.netflow;
    if (!m?.records) return undefined;
    const data = node.flowData ||= {packets: 0, totals: new Map(), top: []};
    data.packets++;
    for (const r of m.records) {
      const key = `${packet.src}|${r.direction}|${r.src}|${r.dst}|${r.proto}|${r.dport}`;
      const t = data.totals.get(key) || {exporter: packet.src, src: r.src, dst: r.dst, proto: r.proto, dport: r.dport, packets: 0, bytes: 0};
      t.packets += r.packets; t.bytes += r.bytes; data.totals.set(key, t);
    }
    // a conversation two routers (or both directions of one) report is listed once, with the largest figure
    const once = new Map();
    for (const t of data.totals.values()) {
      const key = `${t.src}|${t.dst}|${t.proto}|${t.dport}`, seen = once.get(key);
      if (!seen || t.bytes > seen.bytes) once.set(key, t);
    }
    data.top = [...once.values()].sort((a, b) => b.bytes - a.bytes).slice(0, 20);
    return undefined;
  };
}
export const protocolName = n => Object.keys(PROTOCOLS).find(k => PROTOCOLS[k] === n)?.toUpperCase() ?? String(n);
