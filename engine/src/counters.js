// Interface counters, taken from what really happens on the cable (network.js calls countSent / countReceived as a frame goes on a cable and
// arrives). Octets count the frame as a capture file writes it (pcap.js) plus its check sequence: at least 64 on Ethernet. Rates are averages over the last 30 seconds of network time.
// CRC errors, runts and collisions come from half duplex and duplex mismatch (duplex.js); output drops from a full queue or a loss setting
// (link.js). Nothing in this model makes a giant frame or an input drop, so those stay 0.
// Counters are kept by device and port name, so a live settings change keeps them; a reload clears them.
import {frameBytes} from "./link.js";
import {wireLength} from "./pcap.js";

export const RATE_WINDOW = 30;
// wireless frames are never in a capture file, so they keep the size the radio model gives them
export function wireOctets(frame) {
  // spanning tree and ARP frames are all shorter than the smallest Ethernet frame, and most of what an idle network sends
  if (frame.type === "bpdu" || frame.type === "arp") return 64;
  if (frame.type === "tunnel") return frame.ip.frag ? 20 + frame.ip.frag.bytes : wireLength({type: "ipv4", ip: frame.ip}) - 14;   // a tunnel has no Ethernet header: the packet itself
  if (frame.type === "802.11") return Math.max(frameBytes(frame) + 4, 64);
  return frame.type === "ppp" || frame.type === "hdlc" ? wireLength(frame) + 2 : Math.max(wireLength(frame) + 4, 64);
}

// Every frame on every cable is counted twice, so counting is kept to a few additions: the counters of a port are found once, and the last
// seconds for the rates are a ring of fixed size (one slot a second, more slots than the rate window needs).
const SLOTS = 32, IN = 0, OUT = 1, FOUND = Symbol("counters");   // an interface remembers its own counters
function entry(net, device, port) {
  const key = `${device}:${port}`;
  let s = (net.ifStats ||= new Map()).get(key);
  if (!s) net.ifStats.set(key, s = {net, gone: false, mark: null, inOctets: 0, inPackets: 0, outOctets: 0, outPackets: 0,
    ring: new Array(SLOTS * 5).fill(-1)});   // per slot: the second, octets in and out, frames in and out
  return s;
}
function add(net, node, port, way, octets) {
  const i = node.ifaces[port];
  let s = i && i[FOUND];
  if (s === undefined || s.net !== net || s.gone) { s = entry(net, node.name, port); if (i) i[FOUND] = s; }
  const second = Math.floor(net.time), slot = second % SLOTS;
  if (way === OUT) { s.outOctets += octets; s.outPackets++; } else { s.inOctets += octets; s.inPackets++; }
  const ring = s.ring, at = slot * 5;
  if (ring[at] !== second) { ring[at] = second; ring[at + 1] = ring[at + 2] = ring[at + 3] = ring[at + 4] = 0; }
  ring[at + 1 + way] += octets; ring[at + 3 + way]++;
}
/** Returns the frame's size on the cable, for the port at the other end to count. */
export const countSent = (net, node, port, frame) => { const octets = wireOctets(frame); add(net, node, port, OUT, octets); return octets; };
export const countReceived = (net, node, port, octets) => add(net, node, port, IN, octets);
/** A reload starts the device's counters again. */
export function forgetCounters(net, device) {
  for (const [key, s] of net.ifStats ?? []) if (key.startsWith(device + ":")) { s.gone = true; net.ifStats.delete(key); }
  net.node(device).qos?.clearCounters();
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
  for (let at = 0; s && at < SLOTS * 5; at += 5) if (s.ring[at] >= from && s.ring[at] < now) {
    sum.in += s.ring[at + 1 + IN]; sum.out += s.ring[at + 1 + OUT]; sum.inP += s.ring[at + 3 + IN]; sum.outP += s.ring[at + 3 + OUT];
  }
  return {...out, giants: 0, inDrops: 0, inErrors: out.crc + out.runts,
    inRate: Math.round(sum.in * 8 / span), outRate: Math.round(sum.out * 8 / span), inPps: Math.round(sum.inP / span), outPps: Math.round(sum.outP / span)};
}
/** `clear counters`: what show prints starts again from here. SNMP keeps counting up, as agents do. */
export function markCounters(net, device) {
  const node = net.node(device), owner = node.bridge || node;
  node.qos?.clearCounters();
  for (const port of Object.keys(owner.ifaces)) {
    const s = entry(net, owner.name, port);
    s.mark = raw(net, device, port); s.ring.fill(-1);
    const i = owner.ifaces[port]; if (i.errors) i.errorsMark = {...i.errors};
  }
}
