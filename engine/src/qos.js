// Quality of service on routers: traffic classes, marking, policing and output queues.
//
//   "qos": {
//     "classMaps": {"VOICE": {"match": "any", "rules": [{"dscp": [46]}, {"acl": "101"}, {"protocol": "icmp"}]}},
//     "policyMaps": {"WAN": {"classes": [{"name": "VOICE", "priority": 64},
//                                        {"name": "BULK", "bandwidth": 32, "police": {"rate": 32000}, "setDscp": 10}]}},
//     "bind": {"Serial0/0/0": {"out": "WAN"}, "GigabitEthernet0/0": {"in": "MARK"}}
//   }
//
// `priority` and `bandwidth` are kbit/s; a police rate is bit/s (burst in bytes).
//
// A packet belongs to the first class of the policy that matches it, else to class-default. An input policy marks and
// polices as the packet arrives (after the inbound access list). An output policy marks and polices as the frame is
// handed to the port, and on a port with a line rate (a serial line, a shaped cable) it also decides what leaves next:
//   - the priority class first. Its rate is enforced only while the line is congested;
//   - the other classes take turns by deficit round robin (Linux `drr`), in proportion to `bandwidth` (the largest
//     turn is one full frame, so a round takes a few frames); classes with neither share the class-default queue;
//   - every queue holds up to the line's queue limit in bytes (tail drop).
//
// What keeps a neighbor or a route alive is never dropped by a policy, policed or tail-dropped, though its class still
// counts it: ARP and the other frames that carry no IP packet, routing protocols (OSPF, EIGRP, RIP, RIPng, BGP), the
// backup gateway hellos (HSRP, VRRP), IPv6 neighbor discovery and GRE keepalives, also when carried in a GRE or IPsec
// tunnel. IKE (the key exchange of a VPN) is not among them: a tight policy can delay a VPN coming up.
//
// A teaching model: that rule (real routers protect some of this traffic when queueing, and their policers can drop it,
// depending on platform), and how the rest is combined. Strict priority over deficit round robin is compared with Linux `tbf` + `prio` + `drr`, and the
// policer with `tc ... police`, in validate/links/. How a router combines them (the priority rate only under
// congestion, the default bursts, the shares worked out from `bandwidth`) has no Linux counterpart.
import {Police, frameBytes} from "./link.js";
import {priority as dscpOf, innerPacket} from "./gre.js";

export const DSCP_NAMES = {default: 0, ef: 46, cs1: 8, cs2: 16, cs3: 24, cs4: 32, cs5: 40, cs6: 48, cs7: 56,
  af11: 10, af12: 12, af13: 14, af21: 18, af22: 20, af23: 22, af31: 26, af32: 28, af33: 30, af41: 34, af42: 36, af43: 38};
export const MATCH_PROTOCOLS = ["dns", "ftp", "http", "icmp", "rtp"];
export const CLASS_DEFAULT = "class-default";
const MTU_FRAME = 1514;

/** Default policer bursts in bytes: 250 ms of traffic (police), 200 ms of it (priority); never less than one full frame. */
export const policeBurst = bps => Math.max(1600, Math.floor(bps / 32));
export const priorityBurst = kbps => Math.max(1600, kbps * 25);

const usesPort = (p, port) => p && (p.dport === port || p.sport === port);
/** Is the packet the routers' own neighbor or routing traffic (see the head of this file)? */
const keeps4 = outer => {
  const p = innerPacket(outer);   // a tunnel hides nothing here
  return ["ospf", "eigrp", "vrrp", "hsrp"].includes(p.proto) || p.udp?.dport === 520 || (p.proto === "tcp" && usesPort(p.tcp, 179)) ||
    (p.proto === "gre" && p.gre.protocol === 0);   // a GRE keepalive (gre.js): the reply it carries, or that reply on its way back
};
const keeps = frame => frame.ip ? keeps4(frame.ip) : !frame.ip6 || frame.ip6.proto === "ospf6" || frame.ip6.udp?.dport === 521 || (frame.ip6.proto === "icmp6" && frame.ip6.icmp.type >= 133 && frame.ip6.icmp.type <= 137);
const PROTOCOL_TESTS = {
  icmp: p => p.proto === "icmp",
  http: p => p.proto === "tcp" && usesPort(p.tcp, 80),
  ftp: p => p.proto === "tcp" && (usesPort(p.tcp, 21) || usesPort(p.tcp, 20)),
  dns: p => (p.proto === "udp" && usesPort(p.udp, 53)) || (p.proto === "tcp" && usesPort(p.tcp, 53)),
  rtp: p => p.proto === "udp" && p.dscp === DSCP_NAMES.ef,   // told apart by the mark the phones put on their voice
};

const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
const whole = (v, low, high) => Number.isInteger(v) && v >= low && v <= high;
const onlyKeys = (o, keys) => Object.keys(o).every(k => keys.includes(k));

/** Spec validation of a router's `qos`. */
export function checkQos(n, p, err) {
  const q = n.qos, bad = (at, text) => err(`${p}.qos${at}`, `node "${n.name}": ${text}`);
  if (!isObj(q) || !onlyKeys(q, ["classMaps", "policyMaps", "bind"]) || Object.values(q).some(v => !isObj(v))) return bad("", "qos holds classMaps, policyMaps and bind");
  const classMaps = q.classMaps ?? {}, policyMaps = q.policyMaps ?? {};
  for (const [name, c] of Object.entries(classMaps)) {
    if (name === CLASS_DEFAULT || !isObj(c) || !onlyKeys(c, ["match", "rules"]) || !["any", "all"].includes(c.match) || !Array.isArray(c.rules)) { bad(`.classMaps.${name}`, `class map ${name} takes a match of any or all and a list of rules (class-default is built in)`); continue; }
    for (const r of c.rules) {
      const [key, ...more] = isObj(r) ? Object.keys(r) : [];
      const ok = !more.length && (key === "dscp" ? Array.isArray(r.dscp) && r.dscp.length > 0 && r.dscp.every(v => whole(v, 0, 63)) : key === "acl" ? typeof r.acl === "string" && !!r.acl : key === "protocol" && MATCH_PROTOCOLS.includes(r.protocol));
      if (!ok) bad(`.classMaps.${name}`, `class map ${name}: a rule is {"dscp": [0 to 63]}, {"acl": name} or {"protocol": ${MATCH_PROTOCOLS.join(" | ")}}`);
    }
  }
  for (const [name, m] of Object.entries(policyMaps)) {
    const at = `.policyMaps.${name}`;
    if (!isObj(m) || !onlyKeys(m, ["classes"]) || !Array.isArray(m.classes)) { bad(at, `policy map ${name} takes a list of classes`); continue; }
    const seen = new Set();
    for (const c of m.classes) {
      if (!isObj(c) || typeof c.name !== "string" || !onlyKeys(c, ["name", "priority", "bandwidth", "police", "setDscp"])) { bad(at, `policy map ${name}: a class takes name, priority, bandwidth, police and setDscp`); continue; }
      if (c.name !== CLASS_DEFAULT && !Object.hasOwn(classMaps, c.name)) bad(at, `policy map ${name} uses class ${c.name}, which is not a class map here`);
      if (seen.has(c.name)) bad(at, `policy map ${name} lists class ${c.name} twice`);
      seen.add(c.name);
      for (const key of ["priority", "bandwidth"]) if (c[key] !== undefined && !whole(c[key], 1, 10000000)) bad(at, `policy map ${name}, class ${c.name}: ${key} is a whole number of kbit/s`);
      if (c.priority !== undefined && c.bandwidth !== undefined) bad(at, `policy map ${name}, class ${c.name}: a class takes priority or bandwidth, not both`);
      if (c.priority !== undefined && c.name === CLASS_DEFAULT) bad(at, `policy map ${name}: class-default cannot be a priority class`);
      if (c.setDscp !== undefined && !whole(c.setDscp, 0, 63)) bad(at, `policy map ${name}, class ${c.name}: setDscp is 0 to 63`);
      if (c.police !== undefined && !(isObj(c.police) && onlyKeys(c.police, ["rate", "burst"]) && whole(c.police.rate, 8000, 10000000000) && (c.police.burst === undefined || whole(c.police.burst, 1000, 512000000)))) bad(at, `policy map ${name}, class ${c.name}: police takes a rate of at least 8000 bit/s and an optional burst of at least 1000 bytes`);
    }
  }
  for (const [port, dirs] of Object.entries(q.bind ?? {})) {
    if (/[.]|^(Tunnel|Loopback|Dialer|Virtual|vlan)/i.test(port)) bad(`.bind.${port}`, `a service policy goes on a router port or serial line, not on ${port}`);
    else if (!isObj(dirs) || !onlyKeys(dirs, ["in", "out"]) || Object.values(dirs).some(v => !Object.hasOwn(policyMaps, v))) bad(`.bind.${port}`, `${port}: in and out name a policy map of this router`);
  }
}

/** Does the access list permit the packet? (Looking does not count as a match on the list.) */
function listPermits(acl, name, p) {
  const rules = acl?.lists[name]; if (!rules) return false;
  const rule = rules.find(r => r && acl.matches(r, p));
  return !!rule && rule.permit;
}

function matches(classMap, acl, p) {
  if (!classMap?.rules?.length) return false;
  const test = r => r.dscp ? r.dscp.includes(dscpOf(p).dscp ?? 0) : r.acl !== undefined ? listPermits(acl, r.acl, p) : !!PROTOCOL_TESTS[r.protocol]?.(p);
  return classMap.match === "all" ? classMap.rules.every(test) : classMap.rules.some(test);
}

/** The classes of a policy in matching order, class-default last whether or not it is written. */
export function policyClasses(policy) {
  const listed = policy?.classes ?? [], rest = listed.find(c => c.name === CLASS_DEFAULT) ?? {name: CLASS_DEFAULT};
  return [...listed.filter(c => c.name !== CLASS_DEFAULT), rest];
}

/** Queue shares of a policy on a line of `lineKbit` (kbit/s, 0 if unlimited): the queue of each class and the bytes it may send per turn. */
export function queuePlan(policy, lineKbit) {
  const classes = policyClasses(policy), dflt = classes.at(-1);
  const taken = classes.reduce((sum, c) => sum + (c.priority ?? 0) + (c.name === CLASS_DEFAULT ? 0 : c.bandwidth ?? 0), 0);
  const shares = new Map([[CLASS_DEFAULT, dflt.bandwidth ?? Math.max((lineKbit || 0) - taken, (lineKbit || 0) / 100, 1)]]);
  for (const c of classes) if (c.name !== CLASS_DEFAULT && c.bandwidth) shares.set(c.name, c.bandwidth);
  const most = Math.max(...shares.values()), shared = shares.size > 1;
  return classes.map(c => {
    if (c.priority) return {queue: c.name, priority: true, quantum: 0};
    const queue = shares.has(c.name) ? c.name : CLASS_DEFAULT;
    return {queue, priority: false, shared, quantum: Math.ceil(MTU_FRAME * shares.get(queue) / most)};
  });
}

/** The output queues of a port under a policy: the priority queue, then the others. With one other queue its frames
 *  count against it until they are sent (Linux `bfifo` under `prio`). With several, a frame round robin has chosen is set
 *  aside and no longer counts against its queue, but a priority frame still passes it (Linux `drr` under `prio`). */
export class ClassQueues {
  constructor() { this.first = []; this.firstBytes = 0; this.queues = new Map(); this.active = []; this.chosen = null; this.size = 0; this.shared = false; }
  /** False when the frame's queue has no room for it. */
  push(item, limit) {
    const cls = item.cls;
    if (cls?.priority) {
      if (!cls.keep && this.firstBytes + item.len > limit) return false;
      this.first.push(item); this.firstBytes += item.len; this.size++; return true;
    }
    if (cls?.shared !== undefined) this.shared = cls.shared;
    const key = cls?.queue ?? CLASS_DEFAULT;
    let q = this.queues.get(key);
    if (!q) this.queues.set(key, q = {items: [], bytes: 0, quantum: MTU_FRAME, deficit: 0});
    if (cls?.quantum) q.quantum = cls.quantum;
    if (!cls?.keep && q.bytes + item.len > limit) return false;
    if (!q.items.length) { q.deficit = q.quantum; this.active.push(q); }
    q.items.push(item); q.bytes += item.len; this.size++; return true;
  }
  /** The frame that leaves next, or null. */
  peek() {
    if (this.first.length) return this.first[0];
    if (!this.chosen && !this.shared && this.active.length === 1) return this.active[0].items[0];
    while (!this.chosen && this.active.length) {
      const q = this.active[0], head = q.items[0];
      if (head.len <= q.deficit) {
        q.deficit -= head.len; q.items.shift(); q.bytes -= head.len; this.chosen = head;
        if (!q.items.length) this.active.shift();
      } else { q.deficit += q.quantum; this.active.push(this.active.shift()); }
    }
    return this.chosen;
  }
  /** Take the frame `peek` returned. */
  pop() {
    if (this.first.length) this.firstBytes -= this.first.shift().len;
    else if (this.chosen) this.chosen = null;
    else { const q = this.active[0]; q.bytes -= q.items.shift().len; if (!q.items.length) this.active.shift(); }
    this.size--;
  }
  /** Every frame still waiting. */
  items() { return [...this.first, ...(this.chosen ? [this.chosen] : []), ...[...this.queues.values()].flatMap(q => q.items)]; }
}

const newStats = () => ({packets: 0, bytes: 0, sent: 0, dropped: 0, policed: 0});

export class Qos {
  constructor(node, cfg) {
    this.node = node; this.cfg = cfg;
    this.stats = new Map();   // "port direction class" -> counters
    this.policers = new Map();
  }
  stat(port, dir, name) {
    const key = `${port} ${dir} ${name}`;
    let s = this.stats.get(key);
    if (!s) this.stats.set(key, s = newStats());
    return s;
  }
  policy(port, dir) {
    const name = this.cfg.bind?.[port]?.[dir];
    return name === undefined ? null : this.cfg.policyMaps?.[name] ?? null;
  }
  classOf(policy, p) {
    const classes = policyClasses(policy);
    const at = p ? classes.findIndex(c => c.name !== CLASS_DEFAULT && matches(this.cfg.classMaps?.[c.name], this.node.acl, p)) : -1;
    const index = at < 0 ? classes.length - 1 : at;
    return {index, c: classes[index]};
  }
  policer(key, rate, burst, header) {
    let police = this.policers.get(key);
    if (!police) this.policers.set(key, police = new Police({rate, burst, header}));
    return police;
  }
  drop(s, port, dir, name) {
    s.policed++;
    this.node.net.log(this.node.name, "qos-police", `${port} ${dir}: class ${name} is over its rate, dropped a packet`);
  }
  /** A packet arrived on `ifname`: the packet to go on with (marked, perhaps), or null when a policer dropped it.
   *  An IPv6 packet (`six`) is always class-default and is not marked. */
  ingress(ifname, p, six = false) {
    const port = this.node.ifaces[ifname]?.parent ?? ifname, policy = this.policy(port, "in");
    if (!policy) return p;
    const {c} = this.classOf(policy, six ? undefined : p), s = this.stat(port, "in", c.name);
    const frame = six ? {type: "ipv6", ip6: p} : {type: "ipv4", ip: p}, size = frameBytes(frame);
    s.packets++; s.bytes += size;
    if (c.police && !keeps(frame) && !this.policer(`${port} in ${c.name}`, c.police.rate, c.police.burst ?? policeBurst(c.police.rate), 14).admit(this.node.net, frame)) { this.drop(s, port, "in", c.name); return null; }
    s.sent++;
    return c.setDscp === undefined || six ? p : {...p, dscp: c.setDscp};
  }
  /** A frame is about to leave by `port`: {frame, cls} to carry on with, or null when a policer dropped it. */
  egress(port, frame) {
    const policy = this.policy(port, "out");
    if (!policy) return {frame};
    const {index, c} = this.classOf(policy, frame.ip), s = this.stat(port, "out", c.name), net = this.node.net;
    s.packets++; s.bytes += frameBytes(frame);
    const keep = keeps(frame);
    if (c.police && !keep && !this.policer(`${port} out ${c.name}`, c.police.rate, c.police.burst ?? policeBurst(c.police.rate), 0).admit(net, frame)) { this.drop(s, port, "out", c.name); return null; }
    if (c.setDscp !== undefined && frame.ip) frame = {...frame, ip: {...frame.ip, dscp: c.setDscp}};
    const shaper = this.node.ifaces[port]?.shaper;
    if (!shaper?.congested) { s.sent++; return {frame}; }   // no line rate (or a loss model): nothing waits
    if (c.priority && !keep && shaper.congested() && !this.policer(`${port} priority ${c.name}`, c.priority * 1000, priorityBurst(c.priority), 0).admit(net, frame)) { this.drop(s, port, "out", c.name); return null; }
    const plan = queuePlan(policy, shaper.rate / 1000)[index];
    return {frame, cls: {...plan, name: c.name, stats: s, ...(keep ? {keep} : {})}};
  }
  /** `clear counters`. */
  clearCounters() { for (const s of this.stats.values()) Object.assign(s, newStats()); }   // in place: waiting frames point here
  /** Keep the counters of the instance this one replaces. */
  carry(old) { this.stats = old.stats; }
}

/** What a router's policies are doing: [{port, direction, policy, queued, classes: [{name, packets, bytes, sent, dropped, policed, waiting, ...settings}]}].
 *  `queued` says whether the port has a line rate, without which nothing ever waits. */
export function qosReport(net, device) {
  const node = net.node(device), qos = node.qos, out = [];
  if (!qos) return out;
  for (const [port, dirs] of Object.entries(qos.cfg.bind ?? {})) for (const direction of ["in", "out"]) {
    const name = dirs[direction], policy = qos.policy(port, direction);
    if (!policy) continue;
    const shaper = direction === "out" ? node.ifaces[port]?.shaper : null;
    const waiting = [...(shaper?.cq?.items() ?? []), ...(shaper?.sending ? [shaper.sending] : [])];   // the frame on its way out counts as waiting
    out.push({port, direction, policy: name, queued: !!shaper?.congested, ...(shaper?.rate ? {rate: shaper.rate} : {}), classes: policyClasses(policy).map(c => {
      const s = qos.stats.get(`${port} ${direction} ${c.name}`) ?? newStats();
      return {...c, ...s, waiting: waiting.filter(x => x.cls?.stats === s).length};
    })});
  }
  return out;
}
