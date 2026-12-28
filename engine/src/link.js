// Link capacity, queues and drops: a token-bucket shaper on an interface's egress, modeled on Linux's
// `tbf` qdisc (net/sched/sch_tbf.c, with its default bfifo child), so that storms and congestion have
// physical limits. Validated frame for frame against `tc qdisc add dev X root tbf rate R burst B limit L`
// on veth links in validate/links/.
//
//   rate   bits per second the bucket refills at (the link's capacity)
//   burst  bytes of tokens the bucket holds (how much may leave back to back)
//   limit  bytes the queue may hold while frames wait for tokens; a frame that would overflow it is dropped
//
// Like the kernel, every frame is first offered to the queue (dropped if backlog + len > limit), then the
// queue is drained in order while the bucket has tokens for the head frame; otherwise a timer fires when it
// will. Tokens are kept as time (seconds of transmission at `rate`), capped at burst/rate.
import {espLength} from "./ipsec.js";
import {pppoeTags, pppBody} from "./wire-ppp.js";
import {pagpLength, vtpLength} from "./wire-link.js";
import {ClassQueues} from "./qos.js";

// Non-IP protocols. Linux hands the qdisc an skb of Ethernet header + (802.3 LLC for spanning tree) + PDU, no FCS.
// Every frame type that can be on a cable has an entry here (test/link.test.js checks the sources against it).
const tagOf = f => f.vlan !== undefined ? 4 : 0;
const serialBytes = f => f.ppp ? pppBody(f.ppp).length + 6 : frameBytes({type: f.proto, ip: f.ip, ip6: f.ip6}) - 14 + 6;   // serial framing (a teaching model, network.js): 4 header bytes + the IP packet + 2 FCS, no Ethernet header
const SIZES = {
  "802.11": f => f.wifi.bytes.length / 2 + (f.payload ? frameBytes(f.payload) - 14 : 0),
  hdlc: serialBytes, ppp: serialBytes,
  pppoed: f => 14 + 6 + pppoeTags(f.pppoe),
  pppoes: f => f.ppp ? 14 + 8 + pppBody(f.ppp).length : ipv4Bytes(f) + 8,
  arp: () => 42,
  eapol: f => f.size ?? 60,
  bpdu: f => 14 + tagOf(f) + 3 + (f.bpdu.tcn ? 4 : f.bpdu.version === 2 ? 36 : 35),   // 3 LLC + BPDU: config 35, RSTP 36, TCN 4 bytes
  lacpdu: f => 14 + tagOf(f) + 110,                         // slow-protocols subtype + LACPDU, fixed 110 bytes
  pagp: f => 14 + tagOf(f) + pagpLength(f.pagp),
  lldp: f => {                                  // TLVs: chassis (MAC) 9, port (MAC) 9, TTL 4, description TLVs, capabilities 8, end 2
    const l = f.lldp, t = x => 2 + String(x ?? "").length;
    return 14 + tagOf(f) + 9 + 9 + 4 + t(l.portDescr) + t(l.sysName) + t(l.sysDescr) + 8 + 2;
  },
  dtp: f => 14 + tagOf(f) + 8 + 1 + (4 + (f.dtp.domain || "").length) + 5 + 5 + 10,   // LLC/SNAP + version + domain, status, type and sender TLVs (teaching model, dtp.js)
  vtp: f => 14 + tagOf(f) + vtpLength(f.vtp),
  cdp: f => {                                   // LLC/SNAP + header + TLVs: device ID, address, port ID, capabilities, version, platform, (native VLAN, duplex) (teaching model, cdp.js)
    const c = f.cdp, t = x => 4 + String(x ?? "").length;
    return 14 + tagOf(f) + 8 + 4 + t(c.deviceId) + 17 + t(c.portId) + 8 + t(c.version) + t(c.platform) + (c.nativeVlan !== undefined ? 6 : 0) + (c.duplex ? 5 : 0);
  },
  ipv6: f => {
    const p = f.ip6;
    let l4;
    if (p.proto === "icmp6") {
      const t = p.icmp.type;
      if (t === 135 || t === 136) l4 = 8 + 16 + 8;          // NS/NA: target address + one link-layer address option
      else if (t === 128 || t === 129) l4 = 8 + (p.icmp.size ?? 16);
      else l4 = 8 + 40 + 8;                                 // error: the original IPv6 header + 8 bytes
    } else if (p.proto === "udp") l4 = 8 + (p.udp.size ?? JSON.stringify(p.udp.payload ?? null).length);
    else if (p.proto === "tcp") l4 = 20 + (p.tcp.len || 0);
    else if (p.proto === "ospf6") l4 = p.ospf6.size;
    else l4 = 0;
    return 14 + tagOf(f) + 40 + l4;
  },
  ipv4: f => ipv4Bytes(f),
};
export const SIZED_FRAMES = Object.keys(SIZES);

/** Bytes a frame occupies at the qdisc (Ethernet header + payload, no FCS), as Linux counts skb->len. A type with no entry counts as a minimum frame. */
export function frameBytes(f) { return Object.hasOwn(SIZES, f.type) ? SIZES[f.type](f) : 60; }

function ipv4Bytes(f) {
  const tag = tagOf(f), p = f.ip;
  if (p.frag) return 14 + tag + 20 + p.frag.bytes;          // one IPv4 fragment
  let l4;
  if (p.proto === "gre") return 14 + tag + 20 + 4 + (p.gre.key !== undefined ? 4 : 0) + (p.gre.inner ? frameBytes({type: "ipv4", ip: p.gre.inner}) - 14 : 0);   // GRE header, then the packet it carries (a keepalive's reply carries none)
  if (p.proto === "esp") return 14 + tag + 20 + espLength(p.esp);
  if (p.proto === "igmp") return 14 + tag + 24 + 8;   // IPv4 header with the router-alert option, IGMPv2 message
  if (p.proto === "ospf") return 14 + tag + 20 + p.ospf.size;
  if (p.proto === "eigrp") return 14 + tag + 20 + 20 + 28 * (p.eigrp.entries?.length ?? 0);   // 20-byte EIGRP header, about 28 bytes per route
  if (p.proto === "tcp") return 14 + tag + 20 + (p.tcp.flags === "S" || p.tcp.flags === "SA" ? 40 : p.tcp.flags[0] === "R" ? 20 : 32) + (p.tcp.len || 0);   // Linux options: SYNs 40 bytes, resets none, the rest timestamps
  if (p.proto === "udp") l4 = 8 + (p.udp.size ?? JSON.stringify(p.udp.payload ?? null).length);
  else if (p.proto === "hsrp") l4 = 8 + 20;                // UDP + the HSRP hello
  else if (p.proto === "vrrp") l4 = 8 + 4 * p.vrrp.ips.length + 8;
  else if (!p.icmp) l4 = p.size ?? 0;
  else if (p.icmp.type === 0 || p.icmp.type === 8) l4 = 8 + (p.icmp.size ?? 16);
  else l4 = 8 + 28;                                        // ICMP error: original IP header + 8 bytes
  return 14 + tag + 20 + l4;
}

const UNITS = {"": 1, bit: 1, kbit: 1e3, mbit: 1e6, gbit: 1e9, bps: 8, kbps: 8e3, mbps: 8e6};
/** "100kbit" / "1mbit" / 1e6 → bits per second (tc's units: kbit = 1000 bit/s, kbps = 1000 bytes/s). */
export function parseRate(r) {
  if (typeof r === "number") return r;
  const m = /^(\d+(?:\.\d+)?)\s*([a-z]*)$/i.exec(String(r).trim());
  if (!m || !(m[2].toLowerCase() in UNITS)) throw new Error(`bad rate ${r} (use bits/s or e.g. "100kbit", "1mbit")`);
  return +m[1] * UNITS[m[2].toLowerCase()];
}

export class TokenBucket {
  constructor({rate, burst, limit}) {
    this.rate = parseRate(rate); this.burst = burst; this.limit = limit;
    this.buffer = burst * 8 / this.rate;                   // seconds of tokens when full
    this.tokens = this.buffer; this.tc = 0;               // tokens as of time tc
    this.queue = []; this.backlog = 0; this.timer = false;
    this.sent = 0; this.dropped = 0;
  }
  flush() {}                                               // queues and tokens are physics, not caches
  /** Is anything waiting? (qos.js polices its priority class only then.) */
  congested() { return this.queue.length > 0 || !!this.cq?.size; }
  /** Offer a frame. `wire(frame)` puts it on the cable; `cls` is its class under an output policy (qos.js). */
  enqueue(net, frame, wire, who, cls) {
    const len = frameBytes(frame);
    if (cls || this.cq?.size) return this.enqueueClass(net, {frame, len, wire, cls}, who);
    if (this.backlog + len > this.limit) {
      this.dropped++; net.log(who, "queue-drop", `queue full (${this.backlog}+${len} > ${this.limit} bytes): dropped a frame`);
      return;
    }
    this.queue.push({frame, len}); this.backlog += len;
    this.dequeue(net, wire, who);
  }
  enqueueClass(net, item, who) {
    this.cq ||= new ClassQueues();
    for (const waiting of this.queue.splice(0)) { this.cq.push({...waiting, wire: item.wire}, this.limit); this.backlog -= waiting.len; }   // frames from before the policy
    if (!this.cq.push(item, this.limit)) return classDrop(net, this, item, who);
    this.dequeueClass(net);
  }
  dequeueClass(net) {
    for (let item; (item = this.cq.peek());) {
      const toks = Math.min(this.buffer, this.tokens + (net.time - this.tc)) - item.len * 8 / this.rate;
      if (toks < -1e-12) {
        const due = net.time - toks;
        if (!(this.due <= due + 1e-12)) {   // no timer yet, or a frame that passed the one it was set for needs less
          this.due = due; const turn = this.turn = (this.turn ?? 0) + 1;
          afterOnPort(net, -toks, () => { if (turn !== this.turn) return; this.due = undefined; this.dequeueClass(net); });
        }
        return;
      }
      this.cq.pop(); this.tokens = Math.max(0, toks); this.tc = net.time; this.sent++;
      finish(item);
    }
  }
  dequeue(net, wire, who) {
    if (this.cq?.size) return this.dequeueClass(net);
    while (this.queue.length) {
      const {frame, len} = this.queue[0];
      const toks = Math.min(this.buffer, this.tokens + (net.time - this.tc)) - len * 8 / this.rate;
      if (toks < -1e-12) {
        if (!this.timer) {
          this.timer = true;
          net._after(-toks, () => { this.timer = false; this.dequeue(net, wire, who); });
        }
        return;
      }
      this.queue.shift(); this.backlog -= len; this.tokens = Math.max(0, toks); this.tc = net.time; this.sent++;
      wire(frame);
    }
  }
}

/** A serial line's transmitter (a teaching model: Linux has no HDLC): frames leave one at a time, each taking its length / rate
 *  to serialize, in order, with a queue of `limit` bytes in front (frames that would overflow it are dropped). Unlike the token
 *  bucket there is no burst allowance, so even the first frame after a pause takes its full serialization time. It sits in
 *  `iface.shaper` like the other egress models, so queue drops and stats work the same way. */
export class LineRate {
  constructor({rate, limit}) { this.rate = parseRate(rate); this.limit = limit; this.queue = []; this.backlog = 0; this.busy = false; this.sent = 0; this.dropped = 0; }
  flush() {}
  congested() { return this.busy || this.queue.length > 0 || !!this.cq?.size; }
  enqueue(net, frame, wire, who, cls) {
    const len = frameBytes(frame);
    if (cls || this.cq?.size) return this.enqueueClass(net, {frame, len, wire, cls}, who);
    if (this.backlog + len > this.limit) { this.dropped++; net.log(who, "queue-drop", `queue full (${this.backlog}+${len} > ${this.limit} bytes): dropped a frame`); return; }
    this.queue.push({frame, len}); this.backlog += len;
    this.pump(net, wire);
  }
  pump(net, wire) {
    if (this.busy || !this.queue.length) return;
    const {frame, len} = this.queue[0]; this.busy = this.plain = true;
    this.plainOwner = net.timerOwner;
    net._after(len * 8 / this.rate, () => { this.queue.shift(); this.backlog -= len; this.sent++; this.busy = this.plain = false; wire(frame); if (this.cq?.size) this.pumpClass(net); else this.pump(net, wire); });
  }
  enqueueClass(net, item, who) {
    this.cq ||= new ClassQueues();
    for (const waiting of this.queue.splice(this.plain ? 1 : 0)) { this.cq.push({...waiting, wire: item.wire}, this.limit); this.backlog -= waiting.len; }   // frames from before the policy (not the one being sent)
    if (!this.cq.push(item, this.limit)) return classDrop(net, this, item, who);
    this.pumpClass(net);
  }
  pumpClass(net) {
    const item = !this.busy && this.cq.peek();
    if (!item) return;
    this.cq.pop(); this.busy = true; this.sending = item;
    afterOnPort(net, item.len * 8 / this.rate, () => {
      this.busy = false; this.sending = undefined; this.sent++;
      finish(item);
      if (this.cq.size) this.pumpClass(net); else this.pump(net, item.wire);
    });
  }
}
/** Put a queued frame on the cable and count it for its class: `wire` says false when the cable was pulled under it. */
function finish(item) {
  const lost = item.wire(item.frame) === false;
  if (item.cls) item.cls.stats[lost ? "dropped" : "sent"]++;
}

/** A timer of the transmitter rather than of the device: a new configuration replaces the device, not what is on its way out. */
function afterOnPort(net, dt, fn) {
  const owner = net.timerOwner; net.timerOwner = null;
  try { net._after(dt, fn); } finally { net.timerOwner = owner; }
}

/** A new configuration gives an end a new transmitter (`next`). Frames waiting under a policy stay: the old one carries on at the new
 *  rate. With nothing to take its place they are lost, and counted as dropped. Returns the transmitter to use. */
export function handover(net, old, next) {
  if (!old?.cq?.size && !old?.sending) return next;
  if (next?.constructor === old.constructor) {
    for (const k of ["rate", "limit", "burst", "buffer"]) if (next[k] !== undefined) old[k] = next[k];
    // A frame from before the policy whose timer belongs to the replaced device is gone. When the far end is the one replaced,
    // the timer still runs and the line stays busy until it fires.
    if (old.plain && old.plainOwner?.retired) { old.plain = old.busy = false; old.queue.shift(); old.backlog = old.queue.reduce((n, x) => n + x.len, 0); }
    old.timer = false;
    if (old instanceof LineRate) old.pumpClass(net); else old.dequeueClass(net);
    return old;
  }
  for (const item of [...old.cq.items(), ...(old.sending ? [old.sending] : [])]) if (item.cls) { item.cls.stats.dropped++; item.cls = undefined; }
  old.cq = new ClassQueues();
  return next;
}
function classDrop(net, shaper, item, who) {
  shaper.dropped++;
  if (item.cls) item.cls.stats.dropped++;
  net.log(who, "queue-drop", `queue of class ${item.cls?.name ?? "class-default"} full (no room for ${item.len} more bytes, limit ${shaper.limit}): dropped a frame`);
}
/** Put a serial line's transmitter on the egress of `ref` ("node:iface"). */
export function lineRate(net, ref, params) {
  const [n, i] = ref.split(":"); const iface = net.node(n).ifaces[i];
  if (!iface) throw new Error(`${ref}: no such interface`);
  iface.shaper = new LineRate(params);
  return iface.shaper;
}

/** Shape the egress of `ref` ("node:iface"): {rate, burst, limit}. */
/** Deterministic frame loss on an interface's egress, modeled on Linux's `tc qdisc ... netem loss gemodel P R 1-H 1-K` (net/sched/sch_netem.c,
 *  loss_gilb_ell) with every probability either 0 or 1, so no random numbers are involved and the pattern is exact:
 *  a two-state Gilbert-Elliott chain that starts in the good state. For every frame, in the state it starts in:
 *    good: with probability toBad the chain moves to bad; the frame is lost with probability inGood
 *    bad:  with probability toGood the chain moves to good; the frame is lost with probability inBad
 *  (all four are 0 or 1). Examples: {toBad: 1, toGood: 1, inBad: 1, inGood: 0} loses every second frame, starting with the second;
 *  {toBad: 0, toGood: 0, inBad: 0, inGood: 1} loses everything. Validated in validate/netem/ (the probabilities in between are random in Linux,
 *  so the engine rejects them). */
export class LossModel {
  constructor({toBad, toGood, inBad, inGood}) {
    this.toBad = toBad; this.toGood = toGood; this.inBad = inBad; this.inGood = inGood;
    this.bad = false; this.sent = 0; this.dropped = 0;
  }
  flush() {}
  /** True when this frame is lost; advances the chain. */
  lose() {
    if (!this.bad) { if (this.toBad) this.bad = true; return !!this.inGood; }
    if (this.toGood) this.bad = false; return !!this.inBad;
  }
  enqueue(net, frame, wire, who) {
    if (this.lose()) { this.dropped++; net.log(who, "netem-loss", "frame lost on the link (loss model)"); return; }
    this.sent++; wire(frame);
  }
}

export function lossModel(net, ref, params) {
  const [n, i] = ref.split(":"); const iface = net.node(n).ifaces[i];
  if (!iface) throw new Error(`${ref}: no such interface`);
  if (iface.shaper) throw new Error(`${ref}: a link end can have a shaper or a loss model, not both (Linux: one root qdisc)`);
  iface.shaper = new LossModel(params);
  return iface.shaper;
}

export function shape(net, ref, params) {
  const [n, i] = ref.split(":"); const iface = net.node(n).ifaces[i];
  if (!iface) throw new Error(`${ref}: no such interface`);
  for (const k of ["rate", "burst", "limit"]) if (params[k] === undefined) throw new Error(`${ref}: shaping needs ${k}`);
  iface.shaper = new TokenBucket(params);
  return iface.shaper;
}

/** Per shaped interface: frames sent and dropped so far ({"A:eth0": {sent, dropped}}). */
export function queueStats(net) {
  const out = {};
  for (const node of net.nodes.values()) for (const i of Object.values(node.ifaces))
    if (i.shaper) out[`${node.name}:${i.name}`] = {sent: i.shaper.sent, dropped: i.shaper.dropped};
  for (const node of net.nodes.values()) for (const [p, c] of node.storm || []) if (c.broadcast) out[`${node.name}:${p}`] = {sent: c.broadcast.passed, dropped: c.broadcast.dropped};   // storm control policers
  return out;
}

/** Ingress policer, modeled on Linux's `tc ... action police rate R burst B conform-exceed drop` (net/sched/act_police.c).
 *  Same token bucket as above, but no queue: a frame either conforms (its tokens are taken) or is dropped, and a dropped
 *  frame takes no tokens. At the tc ingress hook the kernel has already pulled the Ethernet header, so a frame costs its
 *  length without the 14-byte header (`frameBytes(f) - 14`). Used by switch storm control (stormControl spec key). */
export class Police {
  constructor({rate, burst, percent, pps, header = 14}) {
    this.header = header;
    this.percent = percent;
    this.pps = pps;
    if (pps || percent !== undefined) {
      this.passed = this.dropped = 0;
      this.settings();
      return;
    }
    this.rate = parseRate(rate); this.burstBytes = burst; this.rateSpec = rate;
    this.buffer = burst * 8 / this.rate; this.tokens = this.buffer; this.tc = 0; this.passed = 0; this.dropped = 0;
  }
  flush() {}
  /** True if the frame conforms. */
  settings(speed = 1000) {
    if (!this.pps && this.percent === undefined) return {rate:this.rateSpec, burst:this.burstBytes};
    this.speed = speed;
    const rate = this.pps || speed * 10000 * this.percent;
    const burst = this.pps ? Math.ceil(rate / 10) : Math.max(1500, Math.ceil(rate / 80));
    if (rate !== this.rate) {
      this.rate = rate;
      this.buffer = rate ? burst * (this.pps ? 1 : 8) / rate : 0;
      this.tokens = this.buffer;
      this.tc = 0;
    }
    return this.pps ? {pps:rate, burst} : {percent:this.percent, rate, burst};
  }
  admit(net, frame, speed) {
    if (this.percent !== undefined && this.speed !== speed) this.settings(speed);
    if (!this.rate) { this.dropped++; return false; }
    const cost = this.pps ? 1 : (frameBytes(frame) - this.header) * 8;
    const toks = Math.min(this.buffer, this.tokens + (net.time - this.tc)) - cost / this.rate;
    if (toks < -1e-12) { this.dropped++; return false; }
    this.tokens = Math.max(0, toks); this.tc = net.time; this.passed++; return true;
  }
}
