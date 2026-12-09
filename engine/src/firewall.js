// The FW device: a firewall between zones, with connection tracking and a small intrusion detector.
//
//   "firewall": {
//     "zones": {"GigabitEthernet0/0": "inside", "GigabitEthernet0/1": "outside", "GigabitEthernet0/2": "dmz"},   // an interface is in one zone
//     "stateful": true,                                    // false: every packet is judged alone (default true)
//     "policy": [{"from": "outside", "to": "dmz", "rules": [{"action": "permit", "proto": "tcp", "dst": "10.2.0.10", "dport": 80}]}],
//     "ids": {"threshold": 10, "window": 10, "mode": "alert", "blockTime": 60}     // absent: no detector
//   }
//
// Zones. A packet the firewall forwards must arrive on and leave through zoned interfaces. Traffic inside one zone is
// let through; traffic between two zones is judged by the policy of that direction, first matching rule wins, and a
// direction with no rule that matches is dropped (default deny). A packet to or from an interface in no zone is dropped.
// Packets for the firewall itself and routing protocols are not filtered (the firewall is the router's forward path).
// A drop is silent: no ICMP error goes back, so a blocked port looks "filtered", not "closed".
//
// Rules use the fields of an IPv4 access list (acl.js): action, proto ("ip" = any | icmp | tcp | udp), src, dst, sport,
// dport, icmpType, established. Every rule counts the packets it decided.
//
// Stateful mode (default). The first packet of a flow (TCP SYN, any UDP datagram, ICMP echo request) is judged by the
// policy; if it is permitted a table entry remembers the flow, and every packet of it in either direction passes, so the
// return traffic needs no rule. A TCP segment that is not an opening SYN and belongs to no entry is dropped, as is an
// echo reply nobody asked for. ICMP errors that quote a flow in the table pass too. Entries expire like Linux
// conntrack (nat.js timeoutOf: UDP 30 s unanswered / 120 s, ICMP 30 s, TCP 120 s while opening or closing, 5 days when
// established, 10 s after a reset). Stateless mode skips the table: each packet is judged on its own, so the reverse
// direction needs rules of its own (permit tcp ... established is the usual one).
//
// Intrusion detection (teaching model: Linux has no equivalent to compare with). The detector counts the packets that start
// a flow (TCP SYN, UDP, ICMP echo request) arriving on any interface, per source, over a sliding window of `window`
// seconds. A source that touches `threshold` different ports of one host raises a "port-scan" alert; one that touches
// `threshold` different hosts raises a "host-sweep" alert. The same source and kind alert once per window. In mode
// "alert" that is all; in mode "block" (the IPS) the source is also dropped on arrival for `blockTime` seconds.
// Not modelled: application-layer inspection (the firewall judges addresses, ports and TCP state, never payloads),
// fragments, TCP sequence checking, IDS signatures.
import {Acl} from "./acl.js";
import {tuple, tracked, reverse, same, timeoutOf} from "./nat.js";

export const IDS_DEFAULTS = {threshold: 10, window: 10, mode: "alert", blockTime: 60};
const ALERT_LIMIT = 200;
const DROP = 0, ADMIT = 1, JUDGE = 2;
const pairKey = (from, to) => `${from}>${to}`;
const flowText = t => t.proto === "icmp" ? `icmp ${t.src} → ${t.dst}` : `${t.proto} ${t.src}:${t.sport} → ${t.dst}:${t.dport}`;

/** Does this packet start a flow (the thing a scan sends and a policy judges)? */
const opening = p => p.proto === "udp" || (p.proto === "tcp" && /S/.test(p.tcp.flags) && !/A/.test(p.tcp.flags)) || (p.proto === "icmp" && p.icmp.type === 8);

export class Firewall {
  constructor(node, cfg) {
    this.node = node;
    this.zones = {...(cfg.zones || {})};
    this.stateful = cfg.stateful !== false;
    this.policy = (cfg.policy || []).map(g => ({from: g.from, to: g.to, rules: g.rules || []}));
    this.acl = new Acl({lists: Object.fromEntries(this.policy.map(g => [pairKey(g.from, g.to), g.rules])), bind: {}});
    this.ids = cfg.ids ? {...IDS_DEFAULTS, ...cfg.ids} : null;
    this.conns = [];
    this.stats = {permitted: 0, dropped: 0, noZone: 0, defaultDeny: 0, invalid: 0, blocked: 0};
    this.seen = new Map();      // source -> [{t, dst, dport}]
    this.alerts = [];
    this.barred = new Map();    // source -> time the block ends
    this.lastAlert = new Map(); // `${src}|${kind}` -> time
  }

  now() { return this.node.net.time; }
  alive(c) { return !c.dead && this.now() - c.last < timeoutOf(c); }
  /** Live table entries, oldest first (expired ones are dropped here). */
  table() { this.conns = this.conns.filter(c => this.alive(c)); return this.conns; }
  clearSessions() { const k = this.table().length; this.conns = []; return k; }
  clearAlerts() { const k = this.alerts.length + this.barred.size; this.alerts = []; this.barred.clear(); this.seen.clear(); this.lastAlert.clear(); return k; }

  find(t) {
    for (const c of this.table()) {
      if (same(c.orig, t)) return {c, dir: "orig"};
      if (same(reverse(c.orig), t)) return {c, dir: "reply"};
    }
    return null;
  }
  touch(c, dir, p) {
    if (dir === "reply" && c.proto === "tcp" && !c.replied && /R/.test(p.tcp.flags)) c.dead = true;   // a refused connection leaves nothing behind
    c.last = this.now();
    if (dir === "reply") c.replied = true;
    if (c.proto === "tcp") { const f = p.tcp.flags; if (/R/.test(f)) c.closing = "R"; else if (/F/.test(f) && c.closing !== "R") c.closing = "F"; }
  }

  drop(from, to, p, why) {
    this.stats.dropped++;
    const t = p.proto === "icmp" ? {proto: "icmp", src: p.src, dst: p.dst} : tuple(p);
    this.node.log("firewall-drop", `${flowText(t)}: ${from ? `${from} to ${to ?? "no zone"}` : "no zone"}, ${why}`);
    return false;
  }

  /** Called for every IPv4 packet that arrives, before routing. False: the packet is dropped (its source is blocked). */
  ingress(ifname, p) {
    if (!this.ids) return true;
    const until = this.barred.get(p.src);
    if (until !== undefined) {
      if (this.now() < until) { this.stats.blocked++; this.node.log("firewall-drop", `${p.proto} from ${p.src} to ${p.dst}: source blocked by the intrusion prevention`); return false; }
      this.barred.delete(p.src);
    }
    if (!opening(p)) return true;
    const t = this.now(), list = (this.seen.get(p.src) || []).filter(x => t - x.t < this.ids.window);
    list.push({t, dst: p.dst, dport: p.proto === "icmp" ? 0 : tuple(p).dport});
    this.seen.set(p.src, list);
    const ports = new Set(list.filter(x => x.dst === p.dst && x.dport).map(x => x.dport)), hosts = new Set(list.map(x => x.dst));
    let hit = null;
    if (ports.size >= this.ids.threshold) hit = {kind: "port-scan", target: p.dst, count: ports.size};
    else if (hosts.size >= this.ids.threshold) hit = {kind: "host-sweep", target: null, count: hosts.size};
    if (!hit) return true;
    const key = `${p.src}|${hit.kind}`, last = this.lastAlert.get(key);
    if (last !== undefined && t - last < this.ids.window) return !(this.ids.mode === "block" && this.barred.has(p.src));
    this.lastAlert.set(key, t);
    const block = this.ids.mode === "block";
    if (this.alerts.length >= ALERT_LIMIT) this.alerts.shift();
    this.alerts.push({time: t, source: p.src, kind: hit.kind, target: hit.target, count: hit.count, interface: ifname, action: block ? "blocked" : "alert"});
    this.node.log("ids-alert", `${hit.kind} from ${p.src}${hit.target ? ` against ${hit.target}` : ""}: ${hit.count} ${hit.kind === "port-scan" ? "ports" : "hosts"} in ${this.ids.window} s (arrived on ${ifname})${block ? `; source blocked for ${this.ids.blockTime} s` : ""}`);
    if (block) { this.barred.set(p.src, t + this.ids.blockTime); return false; }
    return true;
  }

  /** Called for a packet about to be forwarded from `inIf` out of `outIf`. False: dropped. */
  forward(inIf, outIf, p) {
    const from = this.zones[inIf], to = this.zones[outIf];
    if (!from || !to) { this.stats.noZone++; return this.drop(from, to, p, `${!from ? inIf : outIf} is in no zone`); }
    if (from === to) { this.stats.permitted++; return true; }
    if (this.stateful) {
      const v = this.tracking(from, to, p);
      if (v === DROP) return false;
      if (v === ADMIT) { this.stats.permitted++; return true; }
    }
    const v = this.acl.checkList(pairKey(from, to), p);
    if (!v.permit) { this.stats.defaultDeny++; return this.drop(from, to, p, v.rule === -1 ? "no rule permits it" : `denied by rule ${v.seq}`); }
    if (this.stateful && tracked(p)) this.open(from, to, p);
    this.stats.permitted++;
    return true;
  }

  /** Stateful part: DROP (already logged), ADMIT (the table lets the packet through) or JUDGE (the policy decides). */
  tracking(from, to, p) {
    if (p.proto === "icmp" && (p.icmp.type === 3 || p.icmp.type === 11) && p.icmp.orig) {   // an error about a flow: pass if the table knows the flow
      const o = p.icmp.orig, t = {proto: o.proto, src: o.src, sport: o.proto === "icmp" ? o.id : o.sport, dst: o.dst, dport: o.proto === "icmp" ? o.id : o.dport};
      if (this.find(t)) return ADMIT;
      this.stats.invalid++; this.drop(from, to, p, "ICMP error about a flow it does not know"); return DROP;
    }
    if (!tracked(p)) return JUDGE;
    const hit = this.find(tuple(p));
    if (hit) { this.touch(hit.c, hit.dir, p); return ADMIT; }
    if (p.proto === "icmp" && p.icmp.type === 0) { this.stats.invalid++; this.drop(from, to, p, "an echo reply nobody asked for"); return DROP; }
    if (p.proto === "tcp" && !opening(p)) { this.stats.invalid++; this.drop(from, to, p, "not part of a connection it has seen"); return DROP; }
    return JUDGE;
  }

  open(from, to, p) {
    this.conns.push({proto: p.proto, orig: tuple(p), from, to, last: this.now(), replied: false, closing: null});
    this.node.log("firewall", `new ${flowText(tuple(p))} (${from} to ${to})`);
  }

  /** `show firewall sessions`: one row per live entry. */
  sessions() {
    return this.table().map(c => ({proto: c.proto, source: c.orig.src, sourcePort: c.proto === "icmp" ? null : c.orig.sport, destination: c.orig.dst, destinationPort: c.proto === "icmp" ? null : c.orig.dport,
      from: c.from, to: c.to, state: c.closing ? "closing" : c.replied ? "established" : "opening", secondsLeft: Math.max(0, Math.round(timeoutOf(c) - (this.now() - c.last)))}));
  }

  /** `show firewall policy`: zones, the mode, and each direction's rules with how many packets they decided. */
  describe() {
    const counts = this.acl.counters();
    return {stateful: this.stateful, zones: {...this.zones}, stats: {...this.stats},
      policy: this.policy.map(g => ({from: g.from, to: g.to, rules: g.rules.map((r, i) => ({...r, seq: this.acl.seqs[pairKey(g.from, g.to)][i], matches: counts[pairKey(g.from, g.to)][i]?.matches ?? 0}))}))};
  }

  /** `show ids alerts`. */
  alertState() {
    const t = this.now();
    return {enabled: !!this.ids, settings: this.ids ? {...this.ids} : null, alerts: this.alerts.map(a => ({...a})),
      blocked: [...this.barred].filter(([, until]) => until > t).map(([source, until]) => ({source, secondsLeft: Math.max(0, Math.round(until - t))}))};
  }
}
