// IGMPv2 and IGMP snooping, modeled on the Linux kernel bridge (compare with real bridges: validate/igmp).
//
// Hosts (IgmpHost): joining sends two unsolicited reports (to the group), leaving one leave (to 224.0.0.2), and a member answers a query
// with a report to the group after a delay inside the query's maximum response time (the kernel picks a random one; the engine uses half
// of it). A pending answer is cancelled when another member's report for the group is heard (report suppression). The groups a PC or
// server keeps in `services.multicast` are joined when it starts.
//
// Switches (Snoop, spec key `igmp`): a Linux bridge with `mcast_snooping 1`, per VLAN as with `mcast_vlan_snooping 1`. Every VLAN has its
// own table, router ports and querier; a VLAN-unaware switch has one (kept as VLAN 0, shown as VLAN 1).
//   - A report adds the port to the group; a group-specific query shortens every member port's timer to its maximum response time.
//   - A port that hears a general query becomes a router port. Another switch's querier counts as existing only once the query's maximum
//     response time has passed (the kernel's delay_timer); an enabled own querier always counts.
//   - Until a querier exists, everything is flooded. Once one does: reports go to router ports only; queries and leaves are flooded;
//     224.0.0.x is flooded; other multicast goes to the group's member ports plus router ports, an unknown group to router ports only.
//   - The bridge itself is a member of 224.0.0.106 (all snoopers): in VLAN 1 it reports once after it comes up and again after every
//     general query, from source 0.0.0.0, and those reports are switched like a host's.
//   - A querier sends a general query at start (`startupQueryCount` of them, `startupQueryInterval` apart, then every `queryInterval`),
//     one on a port that comes up, and on a leave for a group in its table `lastMemberCount` group-specific queries `lastMemberInterval`
//     apart on the port the leave came in on; the port's entry goes after the last interval, and one general query follows.
//   - Two queriers in one VLAN: the one with the lower MAC address stays the querier and the other keeps quiet while it hears it (a real
//     switch compares IP addresses; a querier here has none).
// Not modeled: IGMPv3, fast leave, static router and group entries, IPv6 MLD, routing of multicast.
// Times are seconds, like the kernel's tunables divided by their unit (`mcast_query_interval` is in centiseconds there).
import {portConfig, ALL_VLANS} from "./dtp.js";
import {BUILTIN_VLANS} from "./vlandb.js";

export const IGMP_ALL_HOSTS = "224.0.0.1", IGMP_ALL_ROUTERS = "224.0.0.2", IGMP_SNOOPERS = "224.0.0.106";
const octets = ip => typeof ip === "string" && /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) ? ip.split(".").map(Number) : null;
export const mcastMac = ip => { const o = octets(ip); return "01:00:5e:" + [o[1] & 127, o[2], o[3]].map(x => x.toString(16).padStart(2, "0")).join(":"); };
export const isMulticastIp = ip => { const o = octets(ip); return !!o && o.every(x => x <= 255) && (o[0] & 0xf0) === 224; };
export const isLocalMulticast = ip => ip.startsWith("224.0.0.");
export const isMulticastMac = mac => mac.startsWith("01:00:5e:");
/** Why `group` cannot be joined, as a plain sentence, or null. */
export const groupProblem = group => !isMulticastIp(group) ? `${group} is not a multicast group (224.0.0.0 to 239.255.255.255)`
  : isLocalMulticast(group) ? `${group} is reserved for the network itself: pick a group from 224.0.1.0 up, like 239.1.1.1` : null;
const UNSOLICITED = 2, UNSOLICITED_GAP = 0.001;   // two reports on a join, 1 ms apart (the validator pins igmpv2_unsolicited_report_interval=1)

const igmpFrame = (src, srcIp, dstIp, igmp) => ({src, dst: mcastMac(dstIp), type: "ipv4", ip: {src: srcIp, dst: dstIp, ttl: 1, proto: "igmp", igmp}});

/** The IGMP side of a host: groups joined per interface, and the report timers. */
export class IgmpHost {
  constructor(node) { this.node = node; this.groups = new Map(); this.timers = new Map(); }   // "iface|group" -> {iface, group, saved}
  joined(iface, group) { return this.groups.has(iface + "|" + group); }
  accepts(iface, mac) { return mac === mcastMac(IGMP_ALL_HOSTS) || [...this.groups.values()].some(g => g.iface === iface && mcastMac(g.group) === mac); }
  _send(iface, dst, type, group) {
    const i = this.node.ifaces[iface];
    if (i && !i.adminDown) this.node.send(iface, igmpFrame(i.mac, i.ip || "0.0.0.0", dst, {type, group}));
  }
  join(iface, group, saved = false) {
    const k = iface + "|" + group, old = this.groups.get(k);
    if (old) { old.saved ||= saved; return false; }
    const entry = {iface, group, saved};
    this.groups.set(k, entry);
    this.node.log("igmp", `joined ${group} on ${iface}: ${UNSOLICITED} unsolicited reports`);
    this._send(iface, group, "report", group);
    for (let n = 1; n < UNSOLICITED; n++) this.node.net._after(UNSOLICITED_GAP * n, () => { if (this.groups.get(k) === entry) this._send(iface, group, "report", group); });
    return true;
  }
  leave(iface, group) {
    const k = iface + "|" + group; if (!this.groups.delete(k)) return false;
    this.timers.delete(k);
    this.node.log("igmp", `left ${group} on ${iface}: leave to ${IGMP_ALL_ROUTERS}`);
    this._send(iface, IGMP_ALL_ROUTERS, "leave", group);
    return true;
  }
  receive(iface, p) {
    const m = p.igmp;
    if (m.type === "report") { this.timers.delete(iface + "|" + m.group); return; }   // someone else answered: suppress ours
    if (m.type !== "query") return;
    for (const g of this.groups.values()) {
      if (g.iface !== iface || (m.group !== "0.0.0.0" && m.group !== g.group)) continue;
      const k = iface + "|" + g.group, token = {};
      if (this.timers.has(k)) continue;
      this.timers.set(k, token);
      this.node.net._after((m.maxResp / 10) / 2, () => { if (this.timers.get(k) === token) { this.timers.delete(k); this._send(iface, g.group, "report", g.group); } });
    }
  }
}
export const hostIgmp = node => node.igmpHost || (node.igmpHost = new IgmpHost(node));
/** The interface a PC or server uses for multicast when none is named: its first one with an address, else its first one. */
export const groupInterface = node => {
  const real = Object.values(node.ifaces).filter(i => !i.parent && i.mac);
  return (real.find(i => i.ip) || real[0])?.name ?? null;
};
/** Join the groups in `services.multicast`, and leave the saved ones that are no longer there. */
export function syncGroups(node) {
  const wanted = node.services?.multicast || [], iface = groupInterface(node);
  if (!wanted.length && !node.igmpHost) return;
  for (const g of [...(node.igmpHost?.groups.values() || [])]) if (g.saved && (!wanted.includes(g.group) || g.iface !== iface)) node.igmpHost.leave(g.iface, g.group);
  if (iface) for (const group of wanted) hostIgmp(node).join(iface, group, true);
}

/** Send `count` UDP datagrams to a multicast group out `iface` (IP_MULTICAST_IF); no routing, TTL 1 as a Linux socket has it by default. */
export function sendMulticast(node, iface, group, {port, count = 1, size = 20, ttl = 1, payload = null, allow = () => true} = {}) {
  const i = node.ifaces[iface]; let sent = 0;
  if (!i || i.adminDown || node.off) return 0;
  for (let n = 0; n < count; n++) {
    const p = {src: i.ip || "0.0.0.0", dst: group, ttl, proto: "udp", udp: {sport: 30000, dport: port, payload, size}};
    if (!allow(p)) continue;
    node.send(iface, {src: i.mac, dst: mcastMac(group), type: "ipv4", ip: p}); sent++;
  }
  return sent;
}

const NAMED_MAX = 64;       // a longer allowed list means "nearly all", not VLANs someone created
const SOLICIT_DELAY = 1;    // seconds
const settings = (o = {}) => {
  const qi = o.queryInterval ?? 125, qri = o.queryResponseInterval ?? 10;
  return {querier: !!o.querier, off: new Set(o.vlansOff || []), queryInterval: qi, queryResponseInterval: qri,
    membershipInterval: o.membershipInterval ?? 2 * qi + qri, querierInterval: o.querierInterval ?? 2 * qi + qri / 2,
    lastMemberInterval: o.lastMemberInterval ?? 1, lastMemberCount: o.lastMemberCount ?? 2,
    startupQueryCount: o.startupQueryCount ?? 2, startupQueryInterval: o.startupQueryInterval ?? qi / 4};
};

/** IGMP snooping (and optionally the querier) of one switch. */
export class Snoop {
  constructor(sw, o = {}) {
    this.sw = sw; this.cfg = settings(o); this.started = false;
    this.vlans = new Map();   // VLAN -> {vid, groups: group -> Map(port -> expires), routers: port -> expires, other, gen, startupSent, report}
  }
  get now() { return this.sw.net.time; }
  /** The bridge's own address: its Layer 3 address, else the lowest of its ports'. */
  get mac() { return this.sw.l3mac || Object.values(this.sw.ifaces).map(i => i.mac).filter(Boolean).sort()[0] || "02:00:00:00:00:00"; }
  on(vid) { return !this.cfg.off.has(vid || 1); }
  /** The VLANs snooping runs in now (0 alone on a VLAN-unaware switch): those that exist for this switch and that a port carries. A trunk
   *  that allows every VLAN creates none of them: a VLAN exists through a port's access, voice or native VLAN, a short allowed list,
   *  `vlan N` or a VLAN database, an interface of the switch, or a frame that has arrived in it. */
  vids() {
    const sw = this.sw;
    if (!sw.vlans) return this.on(0) ? [0] : [];
    const exist = new Set([...sw.seenVlans, ...sw.vlanHints]), carriers = [];
    for (const i of Object.values(sw.l3?.ifaces || {})) if (i.vid) exist.add(i.vid);
    for (const v of sw.vlanDb?.list() || []) if (v.status === "active" && (v.id === 1 || !BUILTIN_VLANS[v.id])) exist.add(v.id);   // 1002-1005 are there for FDDI and token ring only
    for (const p of new Set([...sw.bridgePorts(), ...Object.keys(sw.vlans).filter(p => !sw.memberOf.has(p))])) {
      const c = sw.vcfg(p);
      if (sw.ifaces[p]) carriers.push(c.member);
      if (c.access) { for (const v of c.member) exist.add(v); continue; }
      if (c.pvid !== null) exist.add(c.pvid);
      const named = portConfig(sw.vlans[p], sw.defaultMode).trunk;
      if (named && named !== ALL_VLANS && named.length <= NAMED_MAX) for (const v of named) exist.add(v);
    }
    return [...exist].filter(v => this.on(v) && sw.vlanActive(v) && carriers.some(m => m.has(v))).sort((a, b) => a - b);
  }
  _vlan(vid) {
    let v = this.vlans.get(vid);
    if (!v) {
      this.vlans.set(vid, v = {vid, groups: new Map(), routers: new Map(), other: {until: -1, delayUntil: -1, port: null, mac: null}, gen: 0, startupSent: 0, report: null});
      if (this.started && this.cfg.querier) this._queryTimer(v, 0);
    }
    return v;
  }
  querierExists(vid) {
    const o = this.vlans.get(vid)?.other || {until: -1, delayUntil: -1};
    return !(this.now < o.delayUntil) && (this.cfg.querier || this.now < o.until);
  }
  _routers(v) { return [...v.routers].filter(([, t]) => this.now < t).map(([p]) => p); }
  _members(v, group) { return [...(v.groups.get(group) || [])].filter(([, t]) => this.now < t).map(([p]) => p); }

  /** What `bridge mdb show` and the router-port flags show, per VLAN. `querier` is "self", {port, mac} of another switch, or null. */
  describe() {
    return {snooping: true, querier: this.cfg.querier, off: [...this.cfg.off].sort((a, b) => a - b), vlans: this.vids().map(vid => {
      const v = this.vlans.get(vid), groups = {};
      for (const g of v ? [...v.groups.keys()].sort() : []) { const m = this._members(v, g).sort(); if (m.length) groups[g] = m; }
      const other = v && this.now < v.other.until ? {port: v.other.port, mac: v.other.mac} : null;
      return {vlan: vid || 1, querier: other || (this.cfg.querier ? "self" : null), routers: v ? this._routers(v).sort() : [], groups};
    })};
  }

  start() {
    this.started = true;
    this.sw.net._after(0.5, () => this._bridgeReport(this.sw.vlans ? 1 : 0), true);   // the bridge joins 224.0.0.106 when it comes up
    this.sync();
    for (const v of this.vlans.values()) if (this.cfg.querier && !v.gen) this._queryTimer(v, 0);
  }
  /** VLANs came or went: a querier starts in a new one, and nothing is kept for one that is gone. */
  sync() {
    const now = this.vids(), ports = new Set(this.sw.bridgePorts());
    for (const v of this.vlans.values()) {   // a port that joined a port-channel (or was given an address) is no bridge port any more
      for (const p of v.routers.keys()) if (!ports.has(p)) v.routers.delete(p);
      for (const m of v.groups.values()) for (const p of m.keys()) if (!ports.has(p)) m.delete(p);
    }
    for (const [vid, v] of this.vlans) if (!now.includes(vid)) { v.gen++; v.report = null; this.vlans.delete(vid); }
    if (this.started && this.cfg.querier) for (const vid of now) this._vlan(vid);
  }
  /** Change the settings of a running switch: learned groups and router ports stay. */
  configure(o) {
    const old = this.cfg; this.cfg = settings(o);
    for (const v of this.vlans.values()) {
      if (old.querier && !this.cfg.querier) v.gen++;
      else if (this.cfg.querier && !old.querier) { v.startupSent = 0; if (this.started) this._queryTimer(v, 0); }
      else if (this.cfg.querier && old.queryInterval !== this.cfg.queryInterval && this.started) this._queryTimer(v, this.cfg.queryInterval);
    }
    this.sync();
  }
  stop() { for (const v of this.vlans.values()) { v.gen++; v.report = null; } this.vlans.clear(); this.started = false; }

  linkChange(port, up) {
    if (up) return this.portUp(port);
    for (const v of this.vlans.values()) { v.routers.delete(port); for (const m of v.groups.values()) m.delete(port); }
  }
  /** A querier asks at once on a port that has just come up. */
  portUp(port) {
    this.sync();
    if (!this.started || !this.cfg.querier) return;
    for (const v of this.vlans.values()) if (v.gen && this._ports(v.vid).includes(port) && !(this.now < v.other.until)) this._sendQuery(v, [port], null, this.cfg.queryResponseInterval);
  }

  /** Spanning tree opened a port, so frames may take a new path. The kernel arms the port's queries again then (br_port_state_selection
   *  -> br_multicast_enable_port -> br_multicast_port_query_expired), which covers a querier's own port. A change further off is what
   *  IOS covers: the switch asks the querier to query (an IGMP leave for 0.0.0.0, `ip igmp snooping tcn query solicit`). */
  treeForwarding(port, edge) {
    if (this.started && this.cfg.querier) this.portUp(port);
    if (edge || !this.started || this.asking) return;
    this.asking = true;
    this.sw.net._after(SOLICIT_DELAY, () => {   // the ports that open together are answered once, when the far ends are open too
      this.asking = false;
      if (!this.started) return;
      this.sync();
      for (const vid of this.vids()) {
        const v = this._vlan(vid);
        if (this.cfg.querier && !(this.now < v.other.until)) this._ask(v);
        else this._out(v, this._ports(vid), igmpFrame(this.mac, "0.0.0.0", IGMP_ALL_ROUTERS, {type: "leave", group: "0.0.0.0"}), "spanning tree opened a port: asking the querier to query");
      }
    }, true);
  }
  /** A general query on every port, once however many switches ask at the same moment. */
  _ask(v) {
    if (this.now - (v.asked ?? -Infinity) < SOLICIT_DELAY) return;
    v.asked = this.now;
    this._sendQuery(v, this._ports(v.vid), null, this.cfg.queryResponseInterval);
  }

  _ports(vid, except = null) {
    const sw = this.sw;
    return sw.bridgePorts().filter(p => p !== except && sw._fwd(p, vid) && sw.ifaces[p].link && (!sw.vlans || sw.vcfg(p).member.has(vid)));
  }
  _out(v, ports, f, why) {
    this.sw.log("igmp", `${why}${v.vid ? ` [VLAN ${v.vid}]` : ""} → ${ports.join(", ") || "nowhere"}`);
    for (const p of ports) this.sw._emit(p, {...f}, v.vid);
  }
  _bridgeReport(vid) {
    if (!this.started || !this.vids().includes(vid)) return;
    const v = this._vlan(vid), f = igmpFrame(this.mac, "0.0.0.0", IGMP_SNOOPERS, {type: "report", group: IGMP_SNOOPERS});
    const routers = this._routers(v), ports = this._ports(vid);
    this._out(v, this.querierExists(vid) ? ports.filter(p => routers.includes(p)) : ports, f, `the switch's own report for ${IGMP_SNOOPERS}`);
  }
  // --- the querier ---
  _queryTimer(v, delay) {
    const g = ++v.gen;
    this.sw.net._after(delay, () => { if (v.gen === g) this._generalQuery(v); }, true);
  }
  _generalQuery(v) {
    const c = this.cfg;
    if (!(this.now < v.other.until)) this._sendQuery(v, this._ports(v.vid), null, c.queryResponseInterval);   // quiet while a better querier is heard
    v.startupSent++;
    this._queryTimer(v, v.startupSent < c.startupQueryCount ? c.startupQueryInterval : c.queryInterval);
  }
  _sendQuery(v, ports, group, resp) {
    const f = igmpFrame(this.mac, "0.0.0.0", group || IGMP_ALL_HOSTS, {type: "query", group: group || "0.0.0.0", maxResp: Math.round(resp * 10)});
    this._out(v, ports, f, `querier: ${group ? "group-specific query for " + group : "general query"}`);
  }
  // --- receive path ---
  /** Called for every IPv4 multicast frame that enters on `port` in VLAN `vid`: learns from IGMP, then says where it goes. Returns the
   *  ports to send it to, or null to flood it like any other frame. */
  ingress(port, f, vid) {
    if (!this.on(vid)) return null;
    const ip = f.ip, v = this._vlan(vid);
    if (ip.proto === "igmp") {
      const m = ip.igmp;
      if (m.type === "report") this._onReport(v, port, m.group);
      else if (m.type === "leave") this._onLeave(v, port, m.group);
      else if (m.type === "query") this._onQuery(v, port, m, f.src);
      if (m.type !== "report" || !this.querierExists(vid)) return null;
      const routers = this._routers(v);
      return this._ports(vid, port).filter(p => routers.includes(p));
    }
    if (isLocalMulticast(ip.dst) || !this.querierExists(vid)) return null;
    const to = new Set([...this._members(v, ip.dst), ...this._routers(v)]);
    return this._ports(vid, port).filter(p => to.has(p));
  }
  _onReport(v, port, group) {
    if (isLocalMulticast(group)) return;
    if (!v.groups.has(group)) v.groups.set(group, new Map());
    v.groups.get(group).set(port, this.now + this.cfg.membershipInterval);
  }
  _onQuery(v, port, m, src) {
    if (m.group !== "0.0.0.0") {   // group-specific: every member port is shortened to the maximum response time
      const e = v.groups.get(m.group);
      for (const [p, t] of e || []) e.set(p, Math.min(t, this.now + m.maxResp / 10));
      return;
    }
    if (this.cfg.querier && src >= this.mac) return;   // we have the lower address: we stay the querier
    const o = v.other;
    if (!(this.now < o.until)) o.delayUntil = this.now + m.maxResp / 10;
    o.until = this.now + this.cfg.querierInterval; o.port = port; o.mac = src;
    v.routers.set(port, this.now + this.cfg.querierInterval);
    if (!v.report && (v.vid || 1) === 1) {
      const token = v.report = {};
      this.sw.net._after(m.maxResp / 20, () => { if (v.report === token) { v.report = null; this._bridgeReport(v.vid); } }, true);
    }
  }
  _onLeave(v, port, group) {
    const c = this.cfg;
    if (group === "0.0.0.0") { if (c.querier && !(this.now < v.other.until)) this._ask(v); return; }   // a switch asks for a query (treeForwarding)
    if (isLocalMulticast(group)) return;
    const e = v.groups.get(group); if (!e || this.now < v.other.until) return;   // the other querier handles it
    if (e.has(port)) e.set(port, Math.min(e.get(port), this.now + c.lastMemberCount * c.lastMemberInterval));
    if (!c.querier) return;
    for (let n = 0; n < c.lastMemberCount; n++) {
      const send = () => this._sendQuery(v, this._ports(v.vid).filter(p => p === port), group, c.lastMemberInterval);
      if (n === 0) send(); else this.sw.net._after(n * c.lastMemberInterval, send, true);
    }
    this._queryTimer(v, c.lastMemberCount * c.lastMemberInterval);   // the kernel re-arms the own-query timer: one general query then
  }
}
