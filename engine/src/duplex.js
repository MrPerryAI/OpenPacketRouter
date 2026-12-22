// Half duplex, collisions and duplex mismatch (a teaching model: a veth pair cannot collide, so none of this is compared with Linux).
//
// A cable is half duplex when one end is a hub or an end is set to `duplex half`. All such cables joined through hubs are one collision
// domain. A station (a port that is not a hub's) sends one frame at a time and occupies the domain for the frame's length in bits.
//   - Half duplex: it waits while it hears another frame. Two that start within one slot time (512 bit times) cannot hear each other:
//     they collide, stop, and each waits a number of slot times before it tries again (binary exponential backoff, at most 16 tries).
//   - Full duplex on a half-duplex cable (a mismatch): it never waits. A half-duplex sender that hears it while sending counts a
//     collision (early) or a late collision (after the first 64 bytes; the frame is then not sent again), and the full-duplex end
//     receives a broken frame: a runt or a CRC error.
// The number of slot times comes from a hash of the port's address and its attempt count, so every run is the same.
import {frameBytes} from "./link.js";

const SLOT_BITS = 512, GAP_BITS = 96, JAM_BITS = 32, ATTEMPTS = 16, QUEUE = 1000, EPS = 1e-12;

const isHub = end => end?.node.kind === "hub";   // (a port-channel has no cable ends of its own)
export const isHalf = l => isHub(l.a) || isHub(l.b) || l.a?.ethernet?.duplex === "half" || l.b?.ethernet?.duplex === "half";

/** Is port `name` of switch `sw` on a half-duplex cable (not point-to-point, so spanning tree treats it as shared)? */
export const sharedPort = (sw, name) => { const l = sw.ifaces[name]?.link; return !!l && isHalf(l); };

/** The duplex an end of cable `l` runs at: a hub is half; a configured setting wins; "auto" opposite a hub settles on half, else full. */
export function duplexOf(l, end) {
  if (isHub(end)) return "half";
  return end.ethernet?.duplex ?? (isHub(end === l.a ? l.b : l.a) ? "half" : "full");
}

/** The error counters of a port (made when the first error happens, so a clean network has none). */
const errors = iface => iface.errors ||= {collisions: 0, lateCollisions: 0, excessiveCollisions: 0, crc: 0, runts: 0};

/** The same number every run for the same inputs (FNV-1a, then mixed). */
function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Every cable of the collision domain `link` belongs to. */
function domainOf(link) {
  const seen = new Set([link]);
  for (const l of seen) for (const end of [l.a, l.b]) if (isHub(end))
    for (const i of Object.values(end.node.ifaces)) if (i.link && i.link.up !== false) seen.add(i.link);
  return seen;
}

export class Medium {
  constructor(net) { this.net = net; this.air = []; }

  /** A station has a frame for the cable. */
  send(node, ifname, frame) {
    const i = node.ifaces[ifname], st = i.station ||= {queue: [], busy: false, attempts: 0, total: 0};
    if (st.queue.length >= QUEUE) { this.net.log(node.name, "queue-drop", `${ifname}: ${QUEUE} frames are already waiting to be sent: dropped a frame`); return; }
    st.queue.push(frame);
    if (!st.busy) { st.busy = true; st.attempts = 0; this.attempt(node, i); }
  }

  /** The head frame is done with (sent, or given up): take the next one after `wait` seconds. */
  next(node, i, wait) {
    const st = i.station;
    st.queue.shift(); st.attempts = 0;
    if (!st.queue.length) st.busy = false;
    else this.net._after(wait, () => this.attempt(node, i));
  }

  attempt(node, i) {
    const net = this.net, l = i.link, st = i.station;
    if (node.retired || !l || l.up === false || !st.queue.length) { st.queue = []; st.busy = false; return; }
    const now = net.time, speed = (l.ethernetSpeed ?? 1000) * 1e6, slot = SLOT_BITS / speed, full = duplexOf(l, i) === "full";
    const domain = domainOf(l);
    this.air = this.air.filter(t => t.end > now);
    const others = this.air.filter(t => t.iface !== i && domain.has(t.link));
    // a sender that started less than a slot ago is not heard yet, except a full-duplex one that this station has already collided with
    const unheard = t => now - t.start < slot - EPS && !(t.full && st.attempts > 0);
    if (!full && others.length && !others.every(unheard)) {   // carrier: wait for silence
      net._after(Math.max(...others.map(t => t.end)) + GAP_BITS / speed - now, () => this.attempt(node, i));
      return;
    }
    const frame = st.queue[0], time = Math.max(frameBytes(frame) + 4, 64) * 8 / speed;
    const tx = {node, iface: i, link: l, start: now, end: now + time, time, speed, full, lost: false, onLost: []};
    this.air.push(tx);
    net._wire(node, i.name, frame, tx);
    net._after(time, () => { if (!tx.aborted) this.next(node, i, GAP_BITS / speed); });
    if (others.length) this.clash(tx, others);
  }

  /** `tx` started while `others` were on the air: every frame involved is damaged. */
  clash(tx, others) {
    const net = this.net, all = [tx, ...others], sending = all.filter(t => !t.jam && !t.aborted);
    for (const t of sending) { t.lost = true; for (const fn of t.onLost) fn(); t.onLost = []; }
    const full = sending.filter(t => t.full);
    for (const t of full) net.log(t.node.name, "damaged", `${t.iface.name}: this full-duplex port sent while another device was sending: the frame was damaged and not delivered`);
    if (full.length > 1) for (const t of full) errors(t.iface).crc++;
    for (const t of sending.filter(t => !t.full)) this.collide(t, full);
  }

  /** A half-duplex sender stops and backs off (or, past the first 64 bytes, gives the frame up). */
  collide(tx, full) {
    const net = this.net, {node, iface: i, speed} = tx, st = i.station, slot = SLOT_BITS / speed, jam = JAM_BITS / speed;
    const age = net.time - tx.start, late = age >= slot - EPS;
    tx.aborted = true;
    this.air.splice(this.air.indexOf(tx), 1, {iface: i, link: tx.link, start: tx.start, end: net.time + jam, jam: true});   // the jam signal
    for (const f of full) errors(f.iface)[age * speed < SLOT_BITS - 1e-6 ? "runts" : "crc"]++;
    if (late) {
      errors(i).lateCollisions++;
      net.log(node.name, "late-collision", `${i.name}: a collision after the first 64 bytes of the frame (the other end does not wait its turn: duplex mismatch). The frame is lost and not sent again`);
      this.next(node, i, jam + GAP_BITS / speed);
      return;
    }
    errors(i).collisions++; st.attempts++; st.total++;
    if (st.attempts >= ATTEMPTS) {
      errors(i).excessiveCollisions++;
      net.log(node.name, "collision", `${i.name}: ${ATTEMPTS} collisions in a row, the frame is dropped`);
      this.next(node, i, jam + slot);
      return;
    }
    const slots = hash(`${i.mac}|${st.attempts}|${st.total}`) % (1 << Math.min(st.attempts, 10));
    net.log(node.name, "collision", `${i.name}: collision (another device sent at the same time). It stops, waits ${slots} slot time${slots === 1 ? "" : "s"} and sends again (try ${st.attempts + 1})`);
    net._after(jam + slots * slot, () => this.attempt(node, i));
  }
}
