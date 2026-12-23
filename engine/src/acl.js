// IPv4 access lists on routers: stateless packet filters bound to an interface, in or out.
//
//   "acl": {
//     "lists": {"WEB-ONLY": [{"action": "permit", "proto": "tcp", "src": "10.1.0.0/24", "dst": "10.2.0.10", "dport": 80},
//                            {"action": "permit", "proto": "icmp"}]},
//     "bind": {"eth0": {"in": "WEB-ONLY"}, "eth1": {"out": "OTHER"}}
//   }
//
// A list is checked top to bottom; the first rule that matches decides. A packet nothing matches is denied
// (the implicit deny at the end of every bound list). A denied packet is dropped and the router answers the
// sender with ICMP "destination unreachable, administratively prohibited" (type 3, code 13), like a Linux
// `reject with icmp type admin-prohibited`.
//
// Where it acts (the same places as Linux netfilter, so frames match):
//   in  - every IPv4 packet that arrives on the interface, before any routing decision (netfilter prerouting):
//         transit packets and packets for the router itself;
//   out - packets the router forwards out of the interface (netfilter forward), after the TTL check and the
//         route lookup. Packets the router itself originates are never filtered.
// Multicast (224.0.0.0/4) and the limited broadcast 255.255.255.255 are never filtered, so routing protocols,
// DHCP and similar keep working whatever the lists say.
//
// Rule fields: action ("permit" | "deny"), proto ("ip" = any, default; "icmp" | "tcp" | "udp" | "gre" (47) | "esp" (50)), src and dst
// ("any", an address, or a prefix like 10.0.0.0/24; default any), sport and dport (a port number or "lo-hi";
// tcp and udp only), icmpType and icmpCode (numbers; icmp only), log (true: say so in the log when a packet matches), established (true: tcp segments with ACK or RST set),
// seq (the entry's sequence number, 1 to 2147483647, strictly increasing down the list; an entry without one takes the
// previous number plus 10, so an unnumbered list is 10, 20, 30, ...). Every explicit rule counts the packets it matched.
import {ipToInt, parseCidr, inSubnet} from "./addr.js";

import {parseCidr6, inSubnet6} from "./addr6.js";

export const ACL_REJECT = {type: 3, code: 13};

/** "any" | "10.0.0.5" | "10.0.0.0/24" → {net, mask} or null (any). */
export function parseAddr(x) {
  if (x === undefined || x === "any") return null;
  const c = parseCidr(String(x).includes("/") ? x : `${x}/32`);
  return {net: c.net, mask: c.mask};
}

export function parsePort(x) {
  if (x === undefined) return null;
  if (typeof x === "number") return [x, x];
  const m = /^(\d+)-(\d+)$/.exec(String(x));
  return m ? [+m[1], +m[2]] : null;
}

const inRange = (r, v) => r === null || (v >= r[0] && v <= r[1]);
const inNet = (n, ip) => n === null || inSubnet(ip, n.net, n.mask);

export const SEQ_STEP = 10, SEQ_MAX = 2147483647;

/**
 * Sequence numbers of a list's entries (rules and remarks), in order. An entry may carry "seq"; one without takes the
 * previous entry's number plus 10 (the first takes 10), so a list written without numbers is 10, 20, 30, ...
 * Returns null when the numbers do not strictly increase or run past 2147483647.
 */
export function effectiveSeqs(rules) {
  const out = [];
  let prev = 0;
  for (const r of rules) {
    const n = r.seq !== undefined ? r.seq : prev + SEQ_STEP;
    if (!Number.isInteger(n) || n <= prev || n > SEQ_MAX) return null;
    out.push(n); prev = n;
  }
  return out;
}

export class Acl {
  constructor(cfg, ipv6 = false) {
    this.ipv6 = ipv6;
    const address = ipv6 ? x => x === undefined || x === "any" ? null : parseCidr6(x.includes("/") ? x : `${x}/128`) : parseAddr;
    this.lists = Object.create(null);
    this.seqs = Object.create(null);   // per list: the sequence number of every entry (same order as lists[name])
    for (const [name, rules] of Object.entries(cfg.lists || {})) {
      this.seqs[name] = effectiveSeqs(rules) || rules.map((r, i) => (i + 1) * SEQ_STEP);
      this.lists[name] = rules.map(r => r.remark !== undefined ? null : ({
        permit: r.action === "permit", proto: r.proto || "ip", src: address(r.src), dst: address(r.dst),
        sport: parsePort(r.sport), dport: parsePort(r.dport), icmpType: r.icmpType, icmpCode: r.icmpCode, established: !!r.established, log: !!r.log, hits: 0,
      }));
    }
    this.bind = cfg.bind || {};
  }

  /** Match counters, as `show access-lists` prints them: {NAME: [{seq, matches}]} for the explicit rules (remarks have none; the implicit deny is not counted). */
  counters(only) {
    const out = {};
    for (const [name, rules] of Object.entries(this.lists)) {
      if (only && name !== only) continue;
      out[name] = rules.map((r, i) => r ? {seq: this.seqs[name][i], matches: r.hits} : null).filter(Boolean);
    }
    return out;
  }

  /** `clear access-list counters [NAME]`: how many counters were non-zero. */
  clearCounters(only) {
    let k = 0;
    for (const [name, rules] of Object.entries(this.lists)) if (!only || name === only) for (const r of rules) if (r) { if (r.hits) k++; r.hits = 0; }
    return k;
  }

  /** Carry the counters of an older instance over to the rules that kept their list name and sequence number. */
  carryCounters(old) {
    const signature = r => JSON.stringify({...r, hits: 0}, (_, value) => typeof value === "bigint" ? value.toString() : value);
    for (const [name, rules] of Object.entries(this.lists)) {
      const was = old.lists[name]; if (!was) continue;
      const at = new Map(old.seqs[name].map((s, i) => [s, i]));
      rules.forEach((r, i) => { const j = at.get(this.seqs[name][i]); if (r && j !== undefined && was[j] && signature(was[j]) === signature(r)) r.hits = was[j].hits; });
    }
  }

  matches(rule, p) {
    if (rule.proto !== "ip" && rule.proto !== p.proto) return false;
    const contains = this.ipv6 ? (net, ip) => net === null || inSubnet6(ip, net.net, net.mask) : inNet;
    if (!contains(rule.src, p.src) || !contains(rule.dst, p.dst)) return false;
    if (rule.proto === "tcp" && (!inRange(rule.sport, p.tcp.sport) || !inRange(rule.dport, p.tcp.dport))) return false;
    if (rule.proto === "tcp" && rule.established && !/[AR]/.test(p.tcp.flags)) return false;
    if (rule.proto === "udp" && (!inRange(rule.sport, p.udp.sport) || !inRange(rule.dport, p.udp.dport))) return false;
    if ((rule.proto === "icmp" || rule.proto === "icmp6") && rule.icmpType !== undefined && (p.icmp.type !== rule.icmpType || (rule.icmpCode !== undefined && p.icmp.code !== rule.icmpCode))) return false;
    return true;
  }

  /** {permit, list, rule}: rule is the index of the deciding rule, -1 for the implicit deny, null if nothing is bound. */
  check(dir, ifname, p) {
    const name = this.bind[ifname]?.[dir];
    if (!name || !this.lists[name]) return {permit: true, list: null, rule: null};
    if (!this.ipv6 && (p.dst === "255.255.255.255" || (ipToInt(p.dst) >>> 28) === 14)) return {permit: true, list: name, rule: null};
    return this.checkList(name, p);
  }

  /** Match a list without binding it to an interface (for NAT selection). */
  checkList(name, p) {
    const rules = this.lists[name] || [];
    for (let i = 0; i < rules.length; i++) if (rules[i] && this.matches(rules[i], p)) { rules[i].hits++; return {permit: rules[i].permit, list: name, rule: i, seq: this.seqs[name][i], ...(rules[i].log ? {log: true} : {})}; }
    return {permit: false, list: name, rule: -1};
  }
}
