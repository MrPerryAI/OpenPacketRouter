// IGMPv2 and IGMP snooping, modeled on the Linux kernel (validated against real bridges in validate/igmp).
//
// Hosts (IgmpHost): `igmpJoin` sends two unsolicited reports (to the group), `igmpLeave` one leave (to 224.0.0.2), and a member answers a query
// with a report to the group after a delay inside the query's maximum response time (the kernel picks a random one; the engine uses half of it).
// A pending answer is cancelled when another member's report for the group is heard (report suppression).
//
// Switches (Snoop, option `igmp` on a switch): a Linux bridge with `mcast_snooping 1` (and `mcast_querier 1` when `querier` is true):
//   - A report adds the port to the group; a leave or query for the group does nothing to the table of a bridge that is not the querier,
//     except that a group-specific query shortens every member port's timer to the query's maximum response time.
//   - A port that hears a general query becomes a router port. Another bridge's querier counts as existing only once the query's
//     maximum response time has passed (the kernel's delay_timer); an enabled own querier always counts.
//   - Until a querier exists, everything is flooded. Once one does: IGMP reports go to router ports only; queries and leaves
//     (control traffic) are flooded; link-local multicast (224.0.0.x) is flooded; other multicast goes to the group's member ports plus
//     router ports, and an unknown group goes to router ports only.
//   - The bridge itself is a member of 224.0.0.106 (all snoopers): it reports once after it comes up and again after every general query,
//     from source 0.0.0.0, and those reports are switched like a host's.
//   - A querier sends a general query at start (`startupQueryCount` of them, `startupQueryInterval` apart, then every `queryInterval`), and on a leave
//     for a group in its table it sends `lastMemberCount` group-specific queries `lastMemberInterval` apart on the port the leave came in on, drops that
//     port's entry after the last interval, and sends one general query then.
// Not modeled: IGMPv3, other queriers' election (two queriers on one segment both keep querying), fast leave, static router/group entries, VLAN-aware
// switches (snooping needs a VLAN-unaware one), per-port `multicast_router` settings.
// Times are seconds, like the kernel's tunables divided by their unit (`mcast_query_interval` is in centiseconds there).

export const IGMP_ALL_HOSTS = "224.0.0.1", IGMP_ALL_ROUTERS = "224.0.0.2", IGMP_SNOOPERS = "224.0.0.106";
export const mcastMac = ip => "01:00:5e:" + [ip.split(".")[1] & 127, +ip.split(".")[2], +ip.split(".")[3]].map(x => (+x).toString(16).padStart(2, "0")).join(":");
export const isMulticastIp = ip => (+ip.split(".")[0] & 0xf0) === 224;
export const isLocalMulticast = ip => ip.startsWith("224.0.0.");
export const isMulticastMac = mac => mac.startsWith("01:00:5e:");
const UNSOLICITED = 2, UNSOLICITED_GAP = 0.001;   // two reports on a join, 1 ms apart (the validator pins igmpv2_unsolicited_report_interval=1)

const igmpFrame = (src, srcIp, dstIp, igmp) => ({src, dst: mcastMac(dstIp), type: "ipv4", ip: {src: srcIp, dst: dstIp, ttl: 1, proto: "igmp", igmp}});

/** The IGMP side of a host: groups joined per interface, and the report timers. */
export class IgmpHost {
  constructor(node) { this.node = node; this.groups = new Map(); this.timers = new Map(); }   // "iface|group" -> {iface, group}
  joined(iface, group) { return this.groups.has(iface + "|" + group); }
  accepts(iface, mac) { return mac === mcastMac(IGMP_ALL_HOSTS) || [...this.groups.values()].some(g => g.iface === iface && mcastMac(g.group) === mac); }
  _report(iface, group) { const i = this.node.ifaces[iface]; this.node.send(iface, igmpFrame(i.mac, i.ip, group, {type: "report", group})); }
  join(iface, group) {
    const k = iface + "|" + group; if (this.groups.has(k)) return false;
    this.groups.set(k, {iface, group});
    this.node.log("igmp", `joined ${group} on ${iface}: ${UNSOLICITED} unsolicited reports`);
    this._report(iface, group);
    for (let n = 1; n < UNSOLICITED; n++) this.node.net._after(UNSOLICITED_GAP * n, () => { if (this.groups.has(k)) this._report(iface, group); });
    return true;
  }
  leave(iface, group) {
    const k = iface + "|" + group; if (!this.groups.delete(k)) return false;
    this.timers.delete(k);
    const i = this.node.ifaces[iface];
    this.node.log("igmp", `left ${group} on ${iface}: leave to ${IGMP_ALL_ROUTERS}`);
    this.node.send(iface, igmpFrame(i.mac, i.ip, IGMP_ALL_ROUTERS, {type: "leave", group}));
    return true;
  }
  receive(iface, p) {
    const m = p.igmp;
    if (m.type === "report") { this.timers.delete(iface + "|" + m.group); return; }   // someone else answered: suppress ours
    if (m.type !== "query") return;
    for (const g of this.groups.values()) {
      if (g.iface !== iface || (m.group !== "0.0.0.0" && m.group !== g.group) || isLocalMulticast(g.group)) continue;
      const k = iface + "|" + g.group, delay = (m.maxResp / 10) / 2, token = {};
      if (this.timers.has(k)) continue;
      this.timers.set(k, token);
      this.node.net._after(delay, () => { if (this.timers.get(k) === token) { this.timers.delete(k); this._report(iface, g.group); } });
    }
  }
}
export const hostIgmp = node => node.igmpHost || (node.igmpHost = new IgmpHost(node));

/** Send `count` UDP datagrams to a multicast group out `iface` (IP_MULTICAST_IF); no routing, TTL as the sender sets it (kernel default for a socket: 1). */
export function sendMulticast(node, iface, group, {port, count = 1, size = 20, ttl = 1} = {}) {
  const i = node.ifaces[iface]; let sent = 0;
  for (let n = 0; n < count; n++) { node.send(iface, {src: i.mac, dst: mcastMac(group), type: "ipv4", ip: {src: i.ip, dst: group, ttl, proto: "udp", udp: {sport: node.nextPort++, dport: port, payload: null, size}}}); sent++; }
  return sent;
}

/** IGMP snooping (and optionally the querier) of one switch. */
export class Snoop {
  constructor(sw, o = {}) {
    const qi = o.queryInterval ?? 125, qri = o.queryResponseInterval ?? 10;
    this.sw = sw; this.querier = !!o.querier;
    this.queryInterval = qi; this.queryResponseInterval = qri;
    this.membershipInterval = o.membershipInterval ?? 2 * qi + qri;
    this.querierInterval = o.querierInterval ?? 2 * qi + qri / 2;
    this.lastMemberInterval = o.lastMemberInterval ?? 1; this.lastMemberCount = o.lastMemberCount ?? 2;
    this.startupQueryCount = o.startupQueryCount ?? 2; this.startupQueryInterval = o.startupQueryInterval ?? qi / 4;
    this.groups = new Map();    // group -> Map(port -> expires)
    this.routers = new Map();   // port -> expires
    this.other = {until: -1, delayUntil: -1};   // another bridge's querier: heard until, and not trusted before
    this.mac = sw.net._mac();
    this.startupSent = 0; this.gen = 0; this.report = null; this.reports = 0; this.queries = 0;
  }
  get now() { return this.sw.net.time; }
  querierExists() { const o = this.other; return !(this.now < o.delayUntil) && (this.querier || this.now < o.until); }
  otherKnown() { return this.now < this.other.until; }
  routerPorts() { return [...this.routers].filter(([, t]) => this.now < t).map(([p]) => p); }
  members(group) { return [...(this.groups.get(group) || [])].filter(([, t]) => this.now < t).map(([p]) => p); }
  /** What `bridge mdb show` and the router-port flags show: {groups: {group: [ports]}, routers: [ports]}. */
  describe() {
    const groups = {}; for (const g of [...this.groups.keys()].sort()) { const m = this.members(g).sort(); if (m.length) groups[g] = m; }
    return {snooping: true, querier: this.querier, querierExists: this.querierExists(), groups, routers: this.routerPorts().sort()};
  }
  start() {
    this.sw.net._after(0.5, () => this._bridgeReport(), true);   // the bridge joins 224.0.0.106 when it comes up (the kernel waits a random time up to a second)
    if (this.querier) this._queryTimer(0);
  }
  _ports(except = null) { return this.sw.bridgePorts().filter(p => p !== except && this.sw._fwd(p) && this.sw.ifaces[p].link); }
  _out(ports, f, why) { this.sw.log("igmp", `${why} → ${ports.join(", ") || "nowhere"}`); for (const p of ports) this.sw.send(p, {...f}); }
  _bridgeReport() {
    const f = igmpFrame(this.mac, "0.0.0.0", IGMP_SNOOPERS, {type: "report", group: IGMP_SNOOPERS});
    this.reports++;
    this._out(this.querierExists() ? this.routerPorts().filter(p => this._ports().includes(p)) : this._ports(), f, `bridge's own report for ${IGMP_SNOOPERS}`);
  }
  // --- the querier ---
  _queryTimer(delay) {
    const g = ++this.gen;
    this.sw.net._after(delay, () => { if (this.gen === g) this._generalQuery(); }, true);
  }
  _generalQuery() {
    this._sendQuery(this._ports(), null, this.queryResponseInterval);
    this.startupSent++;
    this._queryTimer(this.startupSent < this.startupQueryCount ? this.startupQueryInterval : this.queryInterval);
  }
  _sendQuery(ports, group, resp) {
    const f = igmpFrame(this.mac, "0.0.0.0", group || IGMP_ALL_HOSTS, {type: "query", group: group || "0.0.0.0", maxResp: Math.round(resp * 10)});
    this.queries++;
    this._out(ports, f, `querier: ${group ? "group-specific" : "general"} query${group ? " for " + group : ""}`);
  }
  // --- receive path ---
  /** Called for every IPv4 frame to a multicast MAC that enters on `port`: learns from IGMP, then says where it goes. Returns the ports to send it to, or
   *  null to flood it like any other frame. (`port` is null for a frame the bridge itself sends.) */
  ingress(port, f) {
    const ip = f.ip;
    if (ip.proto === "igmp") {
      const m = ip.igmp;
      if (port !== null) {
        if (m.type === "report") this._onReport(port, m.group);
        else if (m.type === "leave") this._onLeave(port, m.group);
        else if (m.type === "query") this._onQuery(port, m);
      }
      if (m.type === "report" && this.querierExists()) return this._ports(port).filter(p => this.routerPorts().includes(p));
      return null;
    }
    if (isLocalMulticast(ip.dst) || !this.querierExists()) return null;
    const to = new Set([...this.members(ip.dst), ...this.routerPorts()]);
    return this._ports(port).filter(p => to.has(p));
  }
  _onReport(port, group) {
    if (isLocalMulticast(group)) return;
    if (!this.groups.has(group)) this.groups.set(group, new Map());
    this.groups.get(group).set(port, this.now + this.membershipInterval);
  }
  _onQuery(port, m) {
    if (m.group === "0.0.0.0") {   // general: note the querier, mark the router port, and answer for the bridge itself
      const o = this.other;
      if (!(this.now < o.until)) o.delayUntil = this.now + m.maxResp / 10;
      o.until = this.now + this.querierInterval;
      this.routers.set(port, this.now + this.querierInterval);
      if (!this.report) { const token = this.report = {}; this.sw.net._after(m.maxResp / 20, () => { if (this.report === token) { this.report = null; this._bridgeReport(); } }, true); }
      return;
    }
    const e = this.groups.get(m.group); if (!e) return;   // group-specific: every member port is shortened to the maximum response time
    for (const [p, t] of e) e.set(p, Math.min(t, this.now + m.maxResp / 10));
  }
  _onLeave(port, group) {
    if (isLocalMulticast(group)) return;
    const e = this.groups.get(group); if (!e || this.otherKnown()) return;   // another querier handles it
    const last = this.now + this.lastMemberCount * this.lastMemberInterval;
    if (e.has(port)) e.set(port, Math.min(e.get(port), last));
    if (!this.querier) return;
    for (let n = 0; n < this.lastMemberCount; n++) {
      const send = () => this._sendQuery(this._ports().filter(p => p === port), group, this.lastMemberInterval);
      if (n === 0) send(); else this.sw.net._after(n * this.lastMemberInterval, send, true);
    }
    this._queryTimer(this.lastMemberCount * this.lastMemberInterval);   // the kernel re-arms the own-query timer: one general query then
  }
}
