// Interface counters, taken from what really happens on the cable (network.js calls countSent / countReceived as a frame goes on a cable and
// arrives). Octets count the frame as a capture file writes it (pcap.js) plus its check sequence: at least 64 on Ethernet. Rates are averages over the last 30 seconds of network time.
// CRC errors, runts and collisions come from half duplex and duplex mismatch (duplex.js); output drops from a full queue or a loss setting
// (link.js). Nothing in this model makes a giant frame or an input drop, so those stay 0.
// Counters are kept by device and port name, so a live settings change keeps them; a reload clears them.
import {frameBytes} from "./link.js";
import {wireLength} from "./pcap.js";

export const RATE_WINDOW = 30;
// wireless frames are never in a capture file, so they keep the size the radio model gives them
const measured = new WeakMap();   // the same frame is counted as it is sent and again as it arrives
function wireOctets(frame) {
  if (frame.type === "802.11") return Math.max(frameBytes(frame) + 4, 64);
  let m = measured.get(frame);
  if (!m || m.vlan !== frame.vlan) measured.set(frame, m = {vlan: frame.vlan, length: wireLength(frame)});
  return frame.type === "ppp" || frame.type === "hdlc" ? m.length + 2 : Math.max(m.length + 4, 64);
}

function entry(net, device, port) {
  const key = `${device}:${port}`;
  let s = (net.ifStats ||= new Map()).get(key);
  if (!s) net.ifStats.set(key, s = {since: 0, inOctets: 0, inPackets: 0, outOctets: 0, outPackets: 0, seconds: new Map(), mark: null});
  return s;
}
function add(net, device, port, way, frame) {
  const s = entry(net, device, port), octets = wireOctets(frame), second = Math.floor(net.time);
  s[way + "Octets"] += octets; s[way + "Packets"]++;
  let b = s.seconds.get(second);
  if (!b) {
    for (const old of s.seconds.keys()) { if (old >= second - RATE_WINDOW) break; s.seconds.delete(old); }
    s.seconds.set(second, b = {in: 0, out: 0, inP: 0, outP: 0});
  }
  b[way] += octets; b[way + "P"]++;
}
export const countSent = (net, node, port, frame) => add(net, node.name, port, "out", frame);
export const countReceived = (net, node, port, frame) => add(net, node.name, port, "in", frame);
/** A reload starts the device's counters again. */
export function forgetCounters(net, device) {
  for (const key of net.ifStats?.keys() ?? []) if (key.startsWith(device + ":")) net.ifStats.delete(key);
  for (const i of Object.values(net.node(device).ifaces)) { delete i.errors; delete i.errorsMark; if (i.shaper) i.shaper.dropped = 0; }
}

const errorsOf = i => ({crc: i?.errors?.crc ?? 0, runts: i?.errors?.runts ?? 0, collisions: i?.errors?.collisions ?? 0,
  lateCollisions: i?.errors?.lateCollisions ?? 0, excessiveCollisions: i?.errors?.excessiveCollisions ?? 0, outDrops: i?.shaper?.dropped ?? 0});

function raw(net, device, port) {
  const node = net.node(device), owner = node.bridge || node, i = owner.ifaces[port];
  const s = net.ifStats?.get(`${owner.name}:${port}`);
  return {inOctets: s?.inOctets ?? 0, inPackets: s?.inPackets ?? 0, outOctets: s?.outOctets ?? 0, outPackets: s?.outPackets ?? 0, ...errorsOf(i)};
}

/** Counters and rates of one physical port. `sinceClear` counts from the last `clear counters`. */
export function portStats(net, device, port, {sinceClear = false} = {}) {
  const owner = net.node(device).bridge || net.node(device);
  const s = net.ifStats?.get(`${owner.name}:${port}`);
  const out = raw(net, device, port);
  if (sinceClear && s?.mark) for (const k of Object.keys(out)) out[k] = Math.max(0, out[k] - s.mark[k]);
  const now = Math.floor(net.time), from = Math.max(0, now - RATE_WINDOW), span = Math.max(1, now - from);
  const sum = {in: 0, out: 0, inP: 0, outP: 0};
  // only whole seconds, so a rate does not dip while the current second is filling
  for (const [second, b] of s?.seconds ?? []) if (second >= from && second < now) for (const k in sum) sum[k] += b[k];
  return {...out, giants: 0, inDrops: 0, inErrors: out.crc + out.runts,
    inRate: Math.round(sum.in * 8 / span), outRate: Math.round(sum.out * 8 / span), inPps: Math.round(sum.inP / span), outPps: Math.round(sum.outP / span)};
}
/** `clear counters`: what show prints starts again from here. SNMP keeps counting up, as agents do. */
export function markCounters(net, device) {
  const node = net.node(device), owner = node.bridge || node;
  for (const port of Object.keys(owner.ifaces)) {
    const s = entry(net, owner.name, port);
    s.mark = raw(net, device, port); s.seconds.clear();
    const i = owner.ifaces[port]; if (i.errors) i.errorsMark = {...i.errors};
  }
}
