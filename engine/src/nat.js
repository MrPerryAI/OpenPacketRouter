// Network address translation on routers: source NAT with port overload ("PAT") and static 1:1 / port forwarding,
// with a connection-tracking table, modelled on Linux netfilter so the frames match.
//
//   "nat": {
//     "inside": ["eth0"], "outside": ["eth1"],
//     "overload": {"src": "10.1.0.0/24"},        // true or {src}: inside hosts share the address of the outside interface
//     "static": [{"inside": "10.1.0.10", "outside": "203.0.113.10"},                       // 1:1, both directions
//                {"proto": "tcp", "inside": "10.1.0.11", "insidePort": 80, "outside": "203.0.113.10", "outsidePort": 8080}]
//   }
//
// Where it acts (the hooks netfilter uses):
//   prerouting  (before the route lookup): replies to translated flows get their destination put back; packets that
//               arrive on an outside interface for a static outside address get their destination rewritten (dnat);
//   postrouting (after the route lookup, ACL out, TTL decrement): packets from an inside interface leaving an outside
//               interface get their source rewritten (snat: static first, then the overload address).
// Only forwarded packets are translated; packets the router sends or receives for itself are left alone, except that
// replies to translated flows are un-translated before the router decides whether they are for it.
//
// Connection tracking: the first packet of a flow (TCP, UDP, ICMP echo, keyed by the 5-tuple, or the echo id) creates an
// entry; its reply tuple is what the packet looks like after translation, reversed. Every later packet in either
// direction is translated from the entry. ICMP errors about a translated flow (time exceeded, unreachable) are
// matched to it through the packet they quote and get the same translation. Overload keeps the source port when it is
// free; on a clash it takes the next free port in the same range (Linux picks a random one: the port number differs,
// the frames do not). Idle timeouts follow Linux: UDP 30 s unanswered / 120 s, ICMP 30 s, TCP 120 s while opening or
// closing, 5 days established, 10 s after a reset.
//
// Not modelled: translating errors about flows that were destination-translated, hairpin NAT (an inside host reaching
// another inside host through the outside address), protocols other than TCP, UDP and ICMP.
import {parseCidr, inSubnet, ipToInt, intToIp} from "./addr.js";

const tracked = p => p.proto === "tcp" || p.proto === "udp" || (p.proto === "icmp" && (p.icmp.type === 8 || p.icmp.type === 0));
const ports = p => p.proto === "tcp" ? [p.tcp.sport, p.tcp.dport] : p.proto === "udp" ? [p.udp.sport, p.udp.dport] : [p.icmp.id, p.icmp.id];

/** The packet as a flow tuple. */
export const tuple = p => { const [sport, dport] = ports(p); return {proto: p.proto, src: p.src, sport, dst: p.dst, dport}; };
const reverse = t => ({proto: t.proto, src: t.dst, sport: t.dport, dst: t.src, dport: t.sport});
const same = (a, b) => a.proto === b.proto && a.src === b.src && a.sport === b.sport && a.dst === b.dst && a.dport === b.dport;

/** A copy of p with the given part of tuple t written in: "dst" = destination address and port, "src" = source. */
function rewrite(p, t, part) {
  const q = {...p};
  if (part === "dst") q.dst = t.dst; else q.src = t.src;
  const f = part === "dst" ? "dport" : "sport";
  if (p.proto === "tcp") q.tcp = {...p.tcp, [f]: t[f]};
  else if (p.proto === "udp") q.udp = {...p.udp, [f]: t[f]};
  else q.icmp = {...p.icmp, id: t[f]};
  return q;
}

/** Idle timeout in seconds for a connection in its current state. */
function timeoutOf(c) {
  if (c.proto === "icmp") return 30;
  if (c.proto === "udp") return c.replied ? 120 : 30;
  if (c.closing) return c.closing === "R" ? 10 : 120;
  return c.replied ? 432000 : 120;
}

// Teaching model: follows the published standard / documented behaviour, not compared frame-for-frame with real equipment.
export const NAT_TIMEOUTS = {
  timeout: 86400, "tcp-timeout": 86400, "udp-timeout": 300, "icmp-timeout": 60,
  "finrst-timeout": 60, "syn-timeout": 60, "dns-timeout": 60,
};
export const NAT_MAX_TIMEOUT = 2147483647;

export class Nat {
  constructor(node, cfg) {
    this.node = node;
    this.inside = new Set(cfg.inside || []);
    this.outside = new Set(cfg.outside || []);
    const ov = cfg.overload === true ? {} : cfg.overload;
    this.overload = ov ? {acl: ov.acl, interface: ov.interface, src: ov.src && ov.src !== "any" ? (c => ({net: c.net, mask: c.mask}))(parseCidr(String(ov.src).includes("/") ? ov.src : `${ov.src}/32`)) : null} : null;
    this.static = (cfg.static || []).map(s => ({proto: s.proto || null, inside: s.inside, outside: s.outside,
      insidePort: s.insidePort ?? null, outsidePort: s.outsidePort ?? null}));
    this.pools = new Map(Object.entries(cfg.pools || {}).map(([name, p]) =>
      [name, {...p, low: ipToInt(p.start), high: ipToInt(p.end)}]));
    this.rules = cfg.rules || [];
    this.timeouts = cfg.timeouts || {};
    // Pool PAT always uses the teaching timers. Interface PAT opts in through an explicit PAT timeout.
    // Existing validated specs omit those timers and keep the original Linux conntrack behaviour.
    this.teachingPat = Object.keys(this.timeouts).some(k => k !== "timeout");
    this.bindings = [];
    this.conns = [];
    this.hits = 0; this.misses = 0; this.expired = 0;
  }

  now() { return this.node.net.time; }
  timeout(c) {
    if (c.kind === "simple") return this.timeouts.timeout ?? NAT_TIMEOUTS.timeout;
    if (!c.pool && (!this.teachingPat || c.static)) return timeoutOf(c);
    const value = key => this.timeouts[key] ?? NAT_TIMEOUTS[key];
    if (c.proto === "icmp") return value("icmp-timeout");
    if (c.proto === "tcp") {
      if (c.closing === "R" || (c.finOrig && c.finReply)) return value("finrst-timeout");
      if (c.opening) return value("syn-timeout");
    }
    const portTimeout = this.timeouts[`${c.proto}:${c.orig.dport}`]
      ?? this.timeouts[`${c.proto}:${c.orig.sport}`];
    if (portTimeout !== undefined) return portTimeout;
    if (c.orig.dport === 53 || c.orig.sport === 53) return value("dns-timeout");
    return this.timeouts["port-timeout"] ?? value(`${c.proto}-timeout`);
  }

  prune() {
    const alive = c => {
      if (c.dead) return false;
      if (this.now() < c.last + this.timeout(c)) return true;
      this.expired++;
      return false;
    };
    this.bindings = this.bindings.filter(alive);
    this.conns = this.conns.filter(alive);
  }

  table() { this.prune(); return this.conns; }
  clear() {
    this.prune();
    const count = this.bindings.length + this.conns.length;
    this.bindings = [];
    this.conns = [];
    return count;
  }
  clearStatistics() { this.prune(); this.hits = this.misses = this.expired = 0; }

  inherit(old) {
    old.prune();
    const keep = c => {
      const p = this.pools.get(c.pool);
      const previous = old.pools.get(c.pool);
      return p && p.low === previous.low && p.high === previous.high && p.prefix === previous.prefix &&
        this.inside.has(c.ingress) && this.outside.has(c.egress) &&
        this.rules.some(r => r.pool === c.pool && r.acl === c.acl && !!r.overload === (c.kind !== "simple"));
    };
    this.bindings = old.bindings.filter(keep);
    this.conns = old.conns.filter(c => !c.pool || keep(c));
    this.hits = old.hits; this.misses = old.misses; this.expired = old.expired;
  }

  proxies(ifname, ip) {
    if (!this.outside.has(ifname)) return false;
    if (this.static.some(s => s.outside === ip)) return true;
    if (!this.pools.size) return false;
    const iface = this.node.ifaces[ifname];
    if (!iface.ip || !inSubnet(ip, iface.net, iface.mask)) return false;
    this.prune();
    return this.bindings.some(c => c.global === ip) || this.conns.some(c => c.pool && c.reply.dst === ip);
  }

  find(t, ifname) {
    for (const c of this.conns) {
      if (c.pool && !this.inside.has(ifname) && !this.outside.has(ifname)) continue;
      if ((!c.pool || this.inside.has(ifname)) && same(c.orig, t)) return {c, dir: "orig"};
      if ((!c.pool || this.outside.has(ifname)) && same(c.reply, t)) return {c, dir: "reply"};
    }
    return null;
  }

  touch(c, dir, p) {
    // Linux kills the entry when the very first answer to the opening SYN is a reset (a refused connection leaves nothing behind).
    if (dir === "reply" && c.proto === "tcp" && !c.replied && !c.pool && (!this.teachingPat || c.static) && /R/.test(p.tcp.flags)) c.dead = true;
    c.last = this.now();
    if (dir === "reply") c.replied = true;
    if (c.proto === "tcp") {
      const f = p.tcp.flags;
      if (f.includes("R")) c.closing = "R";
      if (f.includes("F")) {
        c[dir === "orig" ? "finOrig" : "finReply"] = true;
        if (c.closing !== "R") c.closing = "F";
      }
      if (f.includes("A") || !f.includes("S")) c.opening = false;
    }
  }

  /** Prerouting. Returns {p, ct}: the packet to route and the tracking entry it belongs to (or null). */
  pre(ifname, p) {
    this.prune();
    const outside = this.outside.has(ifname);
    if (outside) {
      const binding = this.bindings.find(c => c.global === p.dst);
      if (binding) {
        this.hits++;
        binding.last = this.now();
        const quote = p.proto === "icmp" && p.icmp.orig?.src === p.dst;
        const q = quote ? {...p, icmp: {...p.icmp, orig: {...p.icmp.orig, src: binding.local}}} : p;
        return {p: {...q, dst: binding.local}, ct: null};
      }
    }
    if (p.proto === "icmp" && (p.icmp.type === 3 || p.icmp.type === 11) && p.icmp.orig) {
      const q = this.preError(p, outside);
      if (q !== p) return {p: q, ct: null};
    }
    const t = tracked(p) ? tuple(p) : null, hit = t && this.find(t, ifname);
    if (hit) {
      this.hits++; this.touch(hit.c, hit.dir, p);
      const target = hit.dir === "orig" ? reverse(hit.c.reply) : reverse(hit.c.orig);
      const portChanged = (!hit.c.pool || p.proto !== "icmp" || hit.dir === "reply") && target.dport !== t.dport;
      return {p: target.dst !== p.dst || portChanged ? rewrite(p, target, "dst") : p, ct: hit};
    }
    if (t) this.misses++;
    if (!outside) return {p, ct: null};
    const s = t && this.static.find(x => x.outside === p.dst && (!x.proto || (x.proto === p.proto && (x.outsidePort === null || x.outsidePort === t.dport))));
    if (!s) {
      // An upstream neighbor may still have an ARP entry after the translation has expired.
      if (this.poolAddress(p.dst) && !this.node.owns(p.dst)) {
        this.node.log("drop", `NAT: no translation for pool destination ${p.dst}`);
        return {p: null, ct: null};
      }
      return {p, ct: null};
    }
    const toPort = s.insidePort !== null && s.outsidePort !== null ? s.insidePort : t.dport;
    const reply = {proto: t.proto, src: s.inside, sport: toPort, dst: t.src, dport: t.sport};
    const c = {proto: p.proto, kind: "dnat", orig: t, reply, last: this.now(), replied: false, closing: null, static: true};
    this.conns.push(c); this.node.log("nat", `new ${p.proto} flow ${t.src}:${t.sport} → ${t.dst}:${t.dport}: destination becomes ${reply.src}:${reply.sport}`);
    return {p: rewrite(p, reverse(reply), "dst"), ct: {c, dir: "orig"}};
  }

  /** An ICMP error that quotes a translated packet: put the quoted packet and the destination back. */
  preError(p, outside) {
    const o = p.icmp.orig, op = o.proto === "icmp" ? [o.id, o.id] : [o.sport, o.dport];
    if (!["tcp", "udp", "icmp"].includes(o.proto)) return p;
    const t = {proto: o.proto, src: o.src, sport: op[0], dst: o.dst, dport: op[1]};
    for (const c of this.conns) {
      if (c.kind !== "snat" || (c.pool && !outside) || !same(reverse(c.reply), t)) continue;
      if (c.pool) { c.last = this.now(); this.hits++; }
      const back = c.orig;
      this.node.log("nat", `ICMP error about ${t.src}:${t.sport} → ${t.dst}:${t.dport}: translated back to ${back.src}:${back.sport}`);
      const quote = {...o, src: back.src};
      if (o.proto === "icmp") quote.id = back.sport; else { quote.sport = back.sport; }
      return {...p, dst: back.src, icmp: {...p.icmp, orig: quote}};
    }
    return p;
  }

  /** Postrouting: p left the ACL and routing; `out` is the egress interface. Returns the packet to send. */
  post(ct, ifname, out, p) {
    if (ct) {
      const target = ct.dir === "orig" ? reverse(ct.c.reply) : reverse(ct.c.orig);
      const portChanged = (!ct.c.pool || p.proto !== "icmp" || ct.dir === "orig") && target.sport !== ports(p)[0];
      return target.src !== p.src || portChanged ? rewrite(p, target, "src") : p;
    }
    if (!this.inside.has(ifname) || !this.outside.has(out)) return p;
    const t = tracked(p) ? tuple(p) : null;
    // Direct postrouting callers can also exercise allocation without a prerouting lookup.
    this.prune();
    let to = null;
    const st = this.static.find(x => !x.proto && x.inside === p.src);
    if (st && t) to = st.outside;
    if (!st) {
      const binding = this.bindings.find(c => c.local === p.src);
      if (binding) {
        this.hits++;
        binding.last = this.now();
        return {...p, src: binding.global};
      }
      const rule = this.rules.find(r => this.node.acl?.checkList(r.acl, p).permit);
      if (rule && (!rule.overload || t)) return this.fromPool(rule, ifname, out, p, t);
    }
    if (!to && t && this.overload && (!this.overload.src || inSubnet(p.src, this.overload.src.net, this.overload.src.mask)) &&
      (!this.overload.acl || this.node.acl?.checkList(this.overload.acl, p).permit) &&
      (!this.overload.interface || this.overload.interface === out)) to = this.node.ifaces[out].ip;
    if (!to) return p;
    const gp = this.freePort(t, to);
    return this.trackSource(p, t, to, gp, {static: !!st});
  }

  trackSource(p, t, to, gp, extra) {
    const reply = {proto: t.proto, src: t.dst, sport: extra.pool && t.proto === "icmp" ? gp : t.dport, dst: to, dport: gp};
    const c = {proto: p.proto, kind: "snat", orig: t, reply, last: this.now(), replied: false, closing: null, opening: p.tcp?.flags.includes("S") && !p.tcp.flags.includes("A"), ...extra};
    this.conns.push(c);
    this.node.log("nat", `new ${p.proto} flow ${t.src}:${t.sport} → ${t.dst}:${t.dport}: source becomes ${to}:${gp}`);
    return rewrite(p, reverse(reply), "src");
  }

  poolAddress(ip) {
    const addr = ipToInt(ip);
    return [...this.pools.values()].some(p => addr >= p.low && addr <= p.high);
  }

  fromPool(rule, ingress, egress, p, t) {
    const pool = this.pools.get(rule.pool);
    const exclusive = new Set(this.bindings.map(c => c.global));
    const staticAddresses = new Set(this.static.filter(s => !rule.overload || !s.proto).map(s => s.outside));
    const patAddresses = new Set(this.conns.map(c => c.kind === "snat" ? c.reply.dst : c.orig.dst));
    for (let addr = pool.low; addr <= pool.high; addr++) {
      const global = intToIp(addr);
      if (exclusive.has(global) || staticAddresses.has(global) || this.node.owns(global)) continue;
      const source = {pool: rule.pool, acl: rule.acl, ingress, egress};
      if (!rule.overload) {
        if (patAddresses.has(global)) continue;
        this.bindings.push({kind: "simple", local: p.src, global, last: this.now(), ...source});
        this.node.log("nat", `Pool ${rule.pool} assigned ${global} to ${p.src}`);
        return {...p, src: global};
      }
      const port = this.poolPort(t, global);
      if (port !== null) return this.trackSource(p, t, global, port, source);
    }
    // Prerouting already counted an attempted tracked lookup. Count failures for other IPv4 traffic here.
    if (!t) this.misses++;
    this.node.log("drop", `NAT pool ${rule.pool} has no free ${rule.overload ? "address and port" : "address"}`);
    return null;
  }

  poolPort(t, ip) {
    const busy = new Set();
    for (const s of this.static) if (s.outside === ip && s.proto === t.proto) {
      if (s.outsidePort === null) return null;
      busy.add(s.outsidePort);
    }
    for (const c of this.conns) if (c.proto === t.proto && c.kind === "snat" && c.reply.dst === ip) busy.add(c.reply.dport);
    const [lo, hi] = t.sport < 512 ? [t.proto === "icmp" ? 0 : 1, 511] : t.sport < 1024 ? [512, 1023] : [1024, 65535];
    if (t.sport >= lo && !busy.has(t.sport)) return t.sport;
    for (let port = lo; port <= hi; port++) if (!busy.has(port)) return port;
    return null;
  }

  poolsStatus() {
    this.prune();
    const allocated = new Map();
    for (const c of [...this.bindings, ...this.conns]) if (c.pool) {
      if (!allocated.has(c.pool)) allocated.set(c.pool, new Set());
      allocated.get(c.pool).add(c.global ?? c.reply.dst);
    }
    return [...this.pools].map(([name, p]) => ({name, start: p.start, end: p.end, prefix: p.prefix,
      total: p.high - p.low + 1, allocated: allocated.get(name)?.size ?? 0}));
  }

  /** The source port to use: the original one if the reply tuple is free, else the next free one in its range. */
  freePort(t, to) {
    const busy = port => this.conns.some(c => same(c.reply, {proto: t.proto, src: t.dst, sport: t.dport, dst: to, dport: port}));
    if (!busy(t.sport)) return t.sport;
    const [lo, hi] = t.sport < 512 ? [1, 511] : t.sport < 1024 ? [600, 1023] : [1024, 65535];
    for (let k = 1; k <= hi - lo; k++) {
      const port = lo + ((t.sport - lo + k) % (hi - lo + 1));
      if (!busy(port)) return port;
    }
    return t.sport;
  }

  /** The live entries as Linux conntrack lists them: original and reply tuples (validate/nat compares them with /proc/net/nf_conntrack). */
  conntrack() { return this.table().map(c => ({proto: c.proto, orig: {...c.orig}, reply: {...c.reply}})); }

  /** `show ip nat translations`: one row per live entry. */
  translations() {
    const rows = this.static.filter(s => !s.proto).map(s => ({proto: "---", insideGlobal: s.outside, insideLocal: s.inside, outsideLocal: "---", outsideGlobal: "---", static: true}));
    for (const s of this.static.filter(x => x.proto)) rows.push({proto: s.proto, insideGlobal: `${s.outside}:${s.outsidePort ?? "*"}`, insideLocal: `${s.inside}:${s.insidePort ?? "*"}`, outsideLocal: "---", outsideGlobal: "---", static: true});
    const ep = (ip, port) => `${ip}:${port}`;
    this.prune();
    const leftOf = c => Math.ceil(c.last + this.timeout(c) - this.now());
    for (const c of this.bindings) rows.push({proto: "---", insideGlobal: c.global, insideLocal: c.local,
      outsideLocal: "---", outsideGlobal: "---", secondsLeft: leftOf(c), pool: c.pool});
    for (const c of this.conns) {
      const o = c.orig, r = c.reply;
      const left = leftOf(c);
      if (c.kind === "snat") rows.push({proto: c.proto, insideGlobal: ep(r.dst, r.dport), insideLocal: ep(o.src, o.sport), outsideLocal: ep(o.dst, o.dport), outsideGlobal: ep(r.src, c.pool && c.proto === "icmp" ? o.dport : r.sport), secondsLeft: left, ...(c.pool ? {pool: c.pool} : {})});
      else rows.push({proto: c.proto, insideGlobal: ep(o.dst, o.dport), insideLocal: ep(r.src, r.sport), outsideLocal: ep(o.src, o.sport), outsideGlobal: ep(o.src, o.sport), secondsLeft: left});
    }
    return rows;
  }
}
