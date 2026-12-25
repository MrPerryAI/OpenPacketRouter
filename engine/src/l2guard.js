// DHCP snooping bindings, Dynamic ARP Inspection and IP Source Guard on a switch.
//
// Teaching model: follows the published standard / documented behaviour, not compared frame-for-frame with real equipment. (The one thing in
// DHCP snooping that IS validated against Linux, dropping DHCP server messages on untrusted ports, is in Switch.receive in network.js and is
// not touched by this file: everything here only watches frames that pass, or drops extra ones when the extra features are configured.)
//
// Spec (all inside `dhcpSnooping`, which turns the whole group on):
//   dhcpSnooping: {trusted: [ports], vlans?: [ids], rateLimit?: {port: packetsPerSecond},
//                  arpInspection?: {vlans: [ids], trusted?: [ports], limit?: {port: pps}, validate?: ["src-mac"|"dst-mac"|"ip"],
//                                   acls?: {NAME: [{action: "permit"|"deny", ip: "A.B.C.D"|"any", mac: "aa:bb:cc:dd:ee:ff"|"any"}]},
//                                   filters?: {"10": {acl: NAME, static?: true}}},
//                  ipSourceGuard?: [ports], option82?: bool, option82AllowUntrusted?: bool}
//
//  - Bindings: a DHCP ACK that comes through the switch toward a client (from a trusted port) creates a binding {mac, ip, lease, vlan, port}, the port
//    being where the switch learned the client's MAC in that VLAN. It lives for the lease (a lease of 0xffffffff never expires) and is removed when the
//    client sends RELEASE or DECLINE from that port, or the lease runs out. A client that gets a new ACK replaces its old binding.
//    `vlans` limits snooping to those VLANs (absent: every VLAN, which is what the validated scenario does).
//  - Option 82 (RFC 3046; our own encoding; teaching model: follows the published standard and Cisco's documented behaviour, not compared frame-for-frame with
//    real equipment). Two independent settings. `option82: true` (insertion): a client DHCP message (DISCOVER, REQUEST, RELEASE, DECLINE) that arrives on an
//    untrusted port in a snooped VLAN gets `relayInfo: {circuitId, remoteId}` added: circuit ID = sub-option 1 (01 04, VLAN, port number), remote ID =
//    sub-option 2 (02 08 00 06, the switch's base MAC), as colon-separated hex. A client message that arrives on an untrusted port already carrying option 82
//    is dropped (counted) unless `option82AllowUntrusted: true`, whether or not this switch inserts option 82 (insertion off still drops by default).
//    The server's reply carries it back (RFC 3046) and an inserting switch removes it before the frame goes on to the client. A spec with neither key
//    (every older spec, and the Linux-validated snooping scenario) never touches option 82 at all: no insertion, nothing dropped (so those specs stay
//    frame-for-frame what they were); the CLI shows such a spec as insertion off plus allow-untrusted.
//  - Rate limit: more than N DHCP packets (UDP ports 67/68) in one second from an untrusted port err-disables it (cause dhcp-rate-limit).
//  - Dynamic ARP Inspection: in an inspected VLAN, an ARP packet from an untrusted port is forwarded only when its sender MAC and sender IP match a
//    binding for that VLAN on that port; otherwise it is dropped and counted. Trusted ports are not checked. More than `limit` (default 15) ARP
//    packets in one second from an untrusted port err-disables it (cause arp-inspection).
//  - Static ARP ACLs (`arp access-list`, `ip arp inspection filter NAME vlan N [static]`), as documented for real gear: a VLAN can have one filter. The ARP
//    packet's sender IP and sender MAC are matched against the ACL's entries top to bottom, first match wins. A permit lets the packet through on an untrusted
//    port even with no binding. Without `static`, anything the ACL does not permit (a deny entry, or no match) falls back to the binding check; with
//    `static` the ACL is the only check (bindings are not consulted) and anything it does not permit is dropped (implicit deny). The rate limit still applies first.
//    A filter may name a list that is not defined (it was deleted): the list then matches nothing, so the bindings decide, or with `static` every ARP
//    packet on an untrusted port is dropped. (Cisco's guides do not spell out the undefined-list case: this follows the owner's decision.)
//  - Validation (`ip arp inspection validate`), on untrusted ports of inspected VLANs, before any list or binding: "src-mac" the Ethernet source must be
//    the ARP sender MAC (requests and replies), "dst-mac" the Ethernet destination of a reply must be its target MAC, "ip" the sender address (and a
//    reply's target address) must not be 0.0.0.0, 255.255.255.255 or multicast. With "ip" a DHCP client's ARP probe (sender 0.0.0.0) is dropped too.
//  - IP Source Guard: on a listed port (not trusted, in a snooped VLAN) an IPv4 packet is forwarded only if its source address is bound to that port.
//    A DHCP client's own messages (source 0.0.0.0, UDP port 68) always pass, so a client can still get an address. Dropped packets are counted.

const INFINITE = 0xffffffff;
const DEFAULT_ARP_LIMIT = 15;

export class L2Guard {
  /** sw: the Switch (uses sw.snooping.trusted). cfg: the dhcpSnooping spec object. */
  constructor(sw, cfg) {
    this.sw = sw; this.net = sw.net;
    this.vlans = cfg.vlans ? new Set(cfg.vlans) : null;                       // null: every VLAN
    this.rateLimit = cfg.rateLimit || {};
    this.dai = cfg.arpInspection ? {vlans: new Set(cfg.arpInspection.vlans || []), trusted: new Set(cfg.arpInspection.trusted || []), limit: cfg.arpInspection.limit || {},
      validate: new Set(cfg.arpInspection.validate || []), acls: cfg.arpInspection.acls || {}, filters: new Map(Object.entries(cfg.arpInspection.filters || {}).map(([v, f]) => [+v, f]))} : null;
    this.ipsg = new Set(cfg.ipSourceGuard || []);
    // Option 82 handling is "modelled" once the spec says anything about it. A spec with neither key (every older spec and the Linux-validated snooping
    // scenario) never touches option 82: insertion off, and nothing dropped (the same as allow-untrusted). Once modelled, the two settings are independent:
    // insertion is `option82 === true`, and a client message that already carries option 82 is dropped on an untrusted port unless `option82AllowUntrusted`.
    this.opt82Modelled = cfg.option82 !== undefined || cfg.option82AllowUntrusted !== undefined;
    this.opt82 = cfg.option82 === true; this.allowUntrusted = !this.opt82Modelled || cfg.option82AllowUntrusted === true;
    this.opt82Stats = {inserted: 0, dropped: 0, removed: 0};
    this.table = new Map();                                                   // "vlan|mac" -> binding
    this.rate = new Map();                                                    // "kind|port" -> {start, count}
    this.stats = {dhcp: {rateDropped: 0}, arp: new Map(), ipsg: new Map()};  // arp: vlan -> {forwarded, dropped}; ipsg: port -> dropped
  }
  covers(vid) { return !this.vlans || this.vlans.has(vid); }
  trusted(port) { return this.sw.snooping.trusted.has(port); }
  /** The bindings, oldest first: [{mac, ip, vlan, port, lease, remaining}] (remaining: seconds, null for a lease that never ends). */
  bindings() {
    return [...this.table.values()].map(b => ({mac: b.mac, ip: b.ip, vlan: b.vlan, port: b.port, lease: b.lease >= INFINITE ? null : b.lease, remaining: b.expires === Infinity ? null : Math.max(0, Math.round((b.expires - this.net.time) * 10) / 10), type: "dhcp-snooping"}));
  }
  _count(kind, port, limit) {   // packets per one-second window; true when the limit is exceeded
    const k = kind + "|" + port, now = this.net.time; let w = this.rate.get(k);
    if (!w || now - w.start >= 1) { w = {start: now, count: 0}; this.rate.set(k, w); }
    return ++w.count > limit;
  }
  /** Look at a frame that arrived on `port` in VLAN `vid` (after the VLAN check, before the switch learns anything). True means drop it. */
  inspect(port, f, rawVid) {
    const vid = rawVid || 1;   // (a switch without VLAN configuration is all VLAN 1; its MAC table keys use 0)
    const dhcp = f.type === "ipv4" && f.ip.proto === "udp" && f.ip.udp.payload?.dhcp ? f.ip.udp : null;
    if (dhcp) {
      const m = dhcp.payload, snooped = this.covers(vid);
      if (snooped && !this.trusted(port) && this.rateLimit[port] !== undefined && this._count("dhcp", port, this.rateLimit[port])) {
        this.stats.dhcp.rateDropped++;
        this.sw.log("dhcp-snooping", `${port}: more than ${this.rateLimit[port]} DHCP packets in a second, port err-disabled (dhcp-rate-limit)`);
        this.sw.errdisable(port, "dhcp-rate-limit"); return true;
      }
      if (snooped && this.opt82Modelled) {
        if (["discover", "request", "release", "decline", "inform"].includes(m.dhcp) && !this.trusted(port)) {
          if (m.relayInfo) {
            if (!this.allowUntrusted) {
              this.opt82Stats.dropped++;
              this.sw.log("dhcp-snooping", `${m.dhcp.toUpperCase()} from ${m.chaddr} on untrusted ${port} already carries option 82: dropped (ip dhcp snooping information option allow-untrusted lets it through)`); return true;
            }
          } else if (this.opt82) {
            const relayInfo = this._relayInfo(port, vid);
            f.ip = {...f.ip, udp: {...dhcp, payload: {...m, relayInfo}}}; this.opt82Stats.inserted++;
            this.sw.log("dhcp-snooping", `${m.dhcp.toUpperCase()} from ${m.chaddr} on ${port}: option 82 added (circuit ${relayInfo.circuitId}, remote ${relayInfo.remoteId})`);
          }
        } else if (this.opt82 && ["offer", "ack", "nak"].includes(m.dhcp) && m.relayInfo) {
          const {relayInfo, ...rest} = m; f.ip = {...f.ip, udp: {...dhcp, payload: rest}}; this.opt82Stats.removed++;
          this.sw.log("dhcp-snooping", `${m.dhcp.toUpperCase()} for ${m.chaddr}: option 82 removed before it goes to the client`);
        }
      }
      if (snooped && m.dhcp === "ack" && dhcp.sport === 67) this._bind(m, vid, rawVid);
      else if (snooped && (m.dhcp === "release" || m.dhcp === "decline") && dhcp.sport === 68) {
        const b = this.table.get(vid + "|" + m.chaddr);
        if (b && b.port === port) { this.table.delete(vid + "|" + m.chaddr); this.sw.log("dhcp-snooping", `binding of ${b.ip} for ${b.mac} removed (${m.dhcp})`); }
      }
    }
    if (f.type === "arp" && this.dai && this.dai.vlans.has(vid) && !this.dai.trusted.has(port)) return this._arp(port, f, vid);
    if (this.ipsg.has(port) && f.type === "ipv4" && !this.trusted(port) && this.covers(vid)) return this._source(port, f, vid);
    return false;
  }
  /** The option 82 sub-options for a client on `port` in `vid` (teaching model encoding of RFC 3046; see the header). */
  _relayInfo(port, vid) {
    const hex = bytes => bytes.map(b => b.toString(16).padStart(2, "0")).join(":");
    const names = this.sw.bridgePorts(), n = +(port.match(/(\d+)$/)?.[1] ?? names.indexOf(port) + 1);
    const mac = this.sw.stp?.mac || this.sw.ifaces[[...names].sort()[0]]?.mac || "00:00:00:00:00:00";
    return {circuitId: hex([1, 4, vid >> 8, vid & 255, n >> 8, n & 255]), remoteId: hex([2, 8, 0, 6, ...mac.split(":").map(x => parseInt(x, 16))])};
  }
  _bind(m, vid, rawVid) {
    const port = this.sw.table.get(rawVid + "|" + m.chaddr);
    if (!port || this.trusted(port)) return;                                   // the client's port is not known (yet), or it sits behind a trusted port: no binding
    const key = vid + "|" + m.chaddr, lease = m.lease ?? 3600;
    const b = {mac: m.chaddr, ip: m.yiaddr, vlan: vid, port, lease, expires: lease >= INFINITE ? Infinity : this.net.time + lease};
    this.table.set(key, b); this.sw.log("dhcp-snooping", `binding: ${b.ip} is ${b.mac} on ${port} (VLAN ${vid}), lease ${lease >= INFINITE ? "infinite" : lease + " s"}`);
    if (b.expires !== Infinity) this.net._after(lease, () => { if (this.table.get(key) === b) { this.table.delete(key); this.sw.log("dhcp-snooping", `binding of ${b.ip} for ${b.mac} expired`); } }, true);
  }
  _arp(port, f, vid) {
    const st = this.stats.arp.get(vid) || this.stats.arp.set(vid, {forwarded: 0, dropped: 0, aclPermits: 0, aclDrops: 0, dhcpPermits: 0, dhcpDrops: 0}).get(vid);
    const limit = this.dai.limit[port] ?? DEFAULT_ARP_LIMIT;
    if (this._count("arp", port, limit)) {
      this.sw.log("arp-inspection", `${port}: more than ${limit} ARP packets in a second, port err-disabled (arp-inspection)`);
      this.sw.errdisable(port, "arp-inspection"); st.dropped++; return true;
    }
    const a = f.arp, filter = this.dai.filters.get(vid);
    const wrong = this._invalid(f);
    if (wrong) {
      st.dropped++; st[wrong[0]] = (st[wrong[0]] || 0) + 1;
      this.sw.log("arp-inspection", `ARP from ${a.sha} claiming ${a.spa} on ${port} (VLAN ${vid}): ${wrong[1]}, dropped`);
      return true;
    }
    if (a.spa === "0.0.0.0" && a.op === "request") return false;   // an ARP probe claims no address (a DHCP client checking its new one)
    if (filter) {   // a static ARP ACL on this VLAN (teaching model: documented behaviour)
      const hit = (this.dai.acls[filter.acl] || []).find(r => (r.ip === "any" || r.ip === a.spa) && (r.mac === "any" || r.mac === a.sha));
      if (hit?.action === "permit") { st.forwarded++; st.aclPermits++; return false; }
      if (filter.static) {
        st.dropped++; st.aclDrops++;
        this.sw.log("arp-inspection", `ARP from ${a.sha} claiming ${a.spa} on ${port} (VLAN ${vid}): ${hit ? `denied by ARP access list ${filter.acl}` : `not permitted by ARP access list ${filter.acl} (static)`}, dropped`);
        return true;
      }
    }
    const b = this.table.get(vid + "|" + a.sha);
    if (b && b.ip === a.spa && b.port === port) { st.forwarded++; st.dhcpPermits++; return false; }
    st.dropped++; st.dhcpDrops++;
    this.sw.log("arp-inspection", `ARP from ${a.sha} claiming ${a.spa} on ${port} (VLAN ${vid}): ${b ? (b.port !== port ? `bound to port ${b.port}` : `bound to ${b.ip}`) : "no binding"}, dropped`);
    return true;
  }
  /** `ip arp inspection validate` (teaching model: documented behaviour): [counter, reason] for an ARP packet that fails one of the named checks. */
  _invalid(f) {
    const a = f.arp, on = this.dai.validate, reply = a.op === "reply";
    if (on.has("src-mac") && f.src !== a.sha) return ["srcMacDrops", `the frame's source MAC ${f.src} is not the sender MAC`];
    if (on.has("dst-mac") && reply && f.dst !== a.tha) return ["dstMacDrops", `the frame's destination MAC ${f.dst} is not the target MAC ${a.tha}`];
    const bad = ip => ip === "0.0.0.0" || ip === "255.255.255.255" || (+ip.split(".")[0] >= 224 && +ip.split(".")[0] <= 239);
    if (on.has("ip") && (bad(a.spa) || (reply && bad(a.tpa)))) return ["ipDrops", `${bad(a.spa) ? `sender address ${a.spa}` : `target address ${a.tpa}`} cannot be a host's address`];
    return null;
  }
  _source(port, f, vid) {
    const src = f.ip.src, udp = f.ip.proto === "udp" ? f.ip.udp : null;
    if (src === "0.0.0.0" && udp?.sport === 68) return false;                  // a DHCP client asking for an address
    if ([...this.table.values()].some(b => b.vlan === vid && b.port === port && b.ip === src)) return false;
    this.stats.ipsg.set(port, (this.stats.ipsg.get(port) || 0) + 1);
    this.sw.log("ip-source-guard", `${src} is not bound to ${port} (VLAN ${vid}), dropped`);
    return true;
  }
  /** Everything a show command needs. */
  state() {
    return {
      bindings: this.bindings(), vlans: this.vlans ? [...this.vlans].sort((a, b) => a - b) : null, rateLimit: {...this.rateLimit},
      arpInspection: this.dai && {vlans: [...this.dai.vlans].sort((a, b) => a - b), trusted: [...this.dai.trusted].sort(), limit: {...this.dai.limit}, defaultLimit: DEFAULT_ARP_LIMIT,
        acls: JSON.parse(JSON.stringify(this.dai.acls)), filters: Object.fromEntries([...this.dai.filters].sort((a, b) => a[0] - b[0]).map(([v, f]) => [v, {acl: f.acl, static: !!f.static}])),
        ...(this.dai.validate.size ? {validate: [...this.dai.validate]} : {}),
        counters: Object.fromEntries([...this.dai.vlans].sort((a, b) => a - b).map(v => [v, {forwarded: 0, dropped: 0, aclPermits: 0, aclDrops: 0, dhcpPermits: 0, dhcpDrops: 0,
          ...(this.dai.validate.size ? {srcMacDrops: 0, dstMacDrops: 0, ipDrops: 0} : {}), ...this.stats.arp.get(v)}]))},
      ipSourceGuard: [...this.ipsg].sort().map(p => ({port: p, dropped: this.stats.ipsg.get(p) || 0})),
      rateDropped: this.stats.dhcp.rateDropped,
      option82: {insertion: this.opt82, allowUntrusted: this.allowUntrusted, ...this.opt82Stats},
    };
  }
}
