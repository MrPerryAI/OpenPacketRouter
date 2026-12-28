import {linkLocalsOf} from "./addr6.js";
import {hasLoop} from "./storm.js";
// OpenPacketRouter engine: a deterministic, packet-level network simulator.
//
// Devices:
//   Switch  - learning bridge: learns source MACs, forwards known unicast out one
//             port, floods broadcasts and unknown unicast. (No spanning tree here
//             yet; ports can be configured `blocked`.)
//   Router  - IPv4 forwarding: longest-prefix match over connected and static
//             routes, TTL decrement, ICMP time exceeded / unreachable. An interface
//             named "eth0.10" is an 802.1Q subinterface of eth0 in VLAN 10
//             (router-on-a-stick), like Linux `ip link add link eth0 name eth0.10 type vlan id 10`.
//   Host    - a client or server: one or more IPv4 interfaces, a default gateway,
//             ARP, ICMP echo, UDP services (e.g. DNS).
//
// Behaviour follows the Linux kernel's defaults where it affects which frames
// appear on which cable (validated frame-for-frame in validate/l3/):
//   - ARP: broadcast request, unicast reply; the target learns the sender from
//     the request; up to 3 requests one second apart before giving up. Entries
//     age (neigh.js): Linux's states on hosts and servers, 4 hours on routers.
//   - ICMP errors use the address of the interface that routes back to the
//     sender; no ICMP errors about ICMP errors; no ICMP redirects (Linux:
//     send_redirects=0 in the validation network).
//   - UDP to a closed port gets ICMP port unreachable from the destination.
//
// Every decision is written to `net.trace` with a plain-English reason.

import {respond} from "./dnsrecords.js";
import {Stp} from "./stp.js";
import {Snoop, syncGroups, sendMulticast, hostIgmp, isMulticastMac, isMulticastIp} from "./igmp.js";
import {Rstp} from "./rstp.js";
import {Pvst, PVST_MODES, PVST_MAC} from "./pvst.js";
import {L2Guard} from "./l2guard.js";
import {Dot1x, Supplicant, describeEapol} from "./dot1x.js";
import {Channel, LACP_MAC} from "./lacp.js";
import {Pagp, PAGP_MODES} from "./pagp.js";
import {dhcpPort67, startDhcpClients, dhcpClientFrame, dhcpLinkChange} from "./dhcp.js";
import {hostFirewallPasses} from "./hostwall.js";
import {Balancer} from "./webservices.js";
import {Broker} from "./mqtt.js";
import {Thing, isThing} from "./things.js";
import {tcpInput, tcpIcmpError} from "./tcp.js";
import {TFTP_PORT, tftpEnabled, tftpServerRequest} from "./tftp.js";
import {BROADCAST_MAC, ipToInt, intToIp, parseCidr, inSubnet, macFor, addressList, hasAddress, onLink, sourceFor} from "./addr.js";
import {ARP_TIMEOUT, nudState, nudUsed} from "./neigh.js";
import {shape, lineRate, parseRate, Police, lossModel, handover} from "./link.js";
import {analyzeCable, hasDetail, mediaOf, FIBER_SHAPE, SERIAL_QUEUE} from "./cable.js";
import {modelOf, nodeModelPorts, linkSpeed, defaultSwitchportMode, MODELS, isLayer2} from "./models.js";
import {isDefaultRoute} from "./layer2.js";
import {Bgp} from "./bgp.js";
import {Eigrp, EIGRP_GROUP, EIGRP_MAC} from "./eigrp.js";
import {Ospf, OSPF_ALL_SPF, OSPF_ALL_SPF_MAC, OSPF_ALL_DR, OSPF_ALL_DR_MAC} from "./ospf.js";
import {Acl, ACL_REJECT} from "./acl.js";
import {Nat} from "./nat.js";
import {Qos} from "./qos.js";
import {Firewall} from "./firewall.js";
import {ntpServer} from "./apps.js";
import {RipNg} from "./ripng.js";
import {Ospf6} from "./ospf6.js";
import {Rip, RIP_GROUP, RIP_MAC, RIP_PORT} from "./rip.js";
import {Vrrp, VRRP_GROUP} from "./vrrp.js";
import {Hsrp, HSRP_GROUP_V1, HSRP_GROUP_V2} from "./hsrp.js";
import {Lldp, LLDP_MAC} from "./lldp.js";
import {VlanDb} from "./vlandb.js";
import {Vtp} from "./vtp.js";
import {Dtp, portConfig, bundleCompatible} from "./dtp.js";
import {Cdp, cdpConfig} from "./cdp.js";
import {streamServices} from "./stream.js";
import {setDeviceClock, deviceTime} from "./device-clock.js";
import {acceptFtp} from "./ftp.js";
import {mailListener} from "./mail.js";
import {attachManagement, bootSpec, captureStartup, factoryNode, withFactoryDefaults, impliedVlanDb} from "./management.js";
import {Ip6} from "./ipv6.js";
import {RADIUS_PORT, RADIUS_ACCT_PORT, radiusReply, radiusAccounting} from "./radius.js";
import {TACACS_PORT, tacacsListener} from "./tacacs.js";
import {Wireless} from "./wireless.js";
import {phoneClass, PHONE_MODEL} from "./phone.js";
import {CallManager} from "./telephony.js";
import {reservedMacs, newMac, expandMacs} from "./macs.js";
import {Power} from "./poe.js";
import {countSent, countReceived, forgetCounters, linkTraps, flowSee, netmgmtService, discarded, startNetmgmtApps} from "./netmgmt.js";
import {Medium, isHalf, duplexOf} from "./duplex.js";
import {Tunnels, tunnelState} from "./gre.js";
import {Ipsec, IKE_PORT, spiText, ikeName, onWire} from "./ipsec.js";
import {makeBoxes, applyModems} from "./wan.js";
import {Pppoe} from "./pppoe.js";
import {serialKeepalive} from "./lcp-echo.js";
import {ipLength} from "./gre.js";

/** A layer 2 switch uses only a default route, for its own traffic. */
const ownRoutes = (n, routes) => (routes || []).filter(r => !isLayer2(n) || isDefaultRoute(r));

class Heap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(x) { const a = this.a; a.push(x); let i = a.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (Heap.lt(a[i], a[p])) { [a[i], a[p]] = [a[p], a[i]]; i = p; } else break; } }
  pop() { const a = this.a; const top = a[0]; const last = a.pop();
    if (a.length) { a[0] = last; let i = 0;
      for (;;) { const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < a.length && Heap.lt(a[l], a[m])) m = l; if (r < a.length && Heap.lt(a[r], a[m])) m = r;
        if (m === i) break; [a[i], a[m]] = [a[m], a[i]]; i = m; } }
    return top; }
  peek() { return this.a[0]; }
  static lt(x, y) { return x.t < y.t || (x.t === y.t && x.seq < y.seq); }
}

const tcpName = t => ({S: "SYN", SA: "SYN+ACK", A: "ACK", PA: "PSH+ACK", FA: "FIN+ACK", R: "RST", RA: "RST+ACK"})[t.flags] || t.flags;
/** The CDP settings of a spec node plus what its frames say about the device (cdp.js), or null when CDP is off. */
const cdpOpts = n => { const c = cdpConfig(n, !!n.model); return c && {...c, hostname: n.hostname ?? n.name, platform: MODELS[n.model]?.title ?? `OpenPacketRouter ${n.kind}`}; };
export const describe = f => f.type === "ppp" && f.ppp ? `PPP LCP ${f.ppp.code}` : f.type === "pppoed" ? `PPPoE ${f.pppoe.code}` : f.type === "pppoes" && f.ppp ? `PPPoE ${f.ppp.protocol.toUpperCase()} ${f.ppp.code}` : f.type === "eapol" ? describeEapol(f) : f.ip?.tcp?.data?.sccp ? `Call signalling: ${f.ip.tcp.data.sccp.type} ${f.ip.src} → ${f.ip.dst}` : f.ip?.udp?.payload?.rtp ? `Voice (RTP) ${f.ip.src} → ${f.ip.dst}` : f.type === "lacpdu" ? "LACP control frame" : f.type === "pagp" ? "PAgP control frame" : f.type === "hdlc" || f.type === "ppp" ? `${f.type.toUpperCase()} frame carrying ${describe({type: f.proto, ip: f.ip, ip6: f.ip6})}` : f.type === "ipv6" ? `IPv6 ${f.ip6.src} → ${f.ip6.dst} ${f.ip6.proto === "icmp6" ? `ICMPv6 type ${f.ip6.icmp.type}` : f.ip6.proto}` : f.type === "lldp" ? `LLDP from ${f.lldp.sysName} (${f.lldp.portDescr})` : f.type === "dtp" ? `DTP ${f.dtp.status} from ${f.src}` : f.type === "vtp" ? `VTP ${f.vtp.code}${f.vtp.domain ? `, domain ${f.vtp.domain}` : ""}${f.vtp.revision === undefined ? "" : `, revision ${f.vtp.revision}`}` : f.type === "cdp" ? `CDP from ${f.cdp.deviceId} (${f.cdp.portId})` : f.type === "bpdu" ? (f.bpdu.tcn ? "STP TCN" : `STP BPDU root ${f.bpdu.root[1]} cost ${f.bpdu.cost}${f.bpdu.tc ? " [topology change]" : ""}${f.bpdu.tca ? " [TC ack]" : ""}`) : f.ip?.udp?.payload?.rip ? `RIP ${f.ip.udp.payload.rip.command} ${f.ip.src} → ${f.ip.dst}` : f.ip?.esp ? `ESP ${f.ip.src} → ${f.ip.dst} SPI ${spiText(f.ip.esp.spi)} sequence ${f.ip.esp.seq}` : f.ip?.udp?.payload?.ike ? `${ikeName(onWire(f.ip.udp.payload.ike))} ${f.ip.src} → ${f.ip.dst}` : f.ip?.gre ? `GRE ${f.ip.src} → ${f.ip.dst} ${f.ip.gre.inner ? `carrying ${describe({type: "ipv4", ip: f.ip.gre.inner})}` : "keepalive"}` : f.ip?.vrrp ? `VRRP vrid ${f.ip.vrrp.vrid} priority ${f.ip.vrrp.priority} ${f.ip.src}` : f.ip?.eigrp ? `EIGRP ${f.ip.eigrp.op} ${f.ip.src} → ${f.ip.dst}` : f.ip?.hsrp ? `HSRP v${f.ip.hsrp.version} ${f.ip.hsrp.op} ${f.ip.hsrp.state} group ${f.ip.hsrp.group} priority ${f.ip.hsrp.priority} ${f.ip.src}` : f.ip?.igmp ? f.ip.igmp.type === "leave" && f.ip.igmp.group === "0.0.0.0" ? "IGMP request for a query" : `IGMP ${f.ip.igmp.type}${f.ip.igmp.group !== "0.0.0.0" ? " " + f.ip.igmp.group : ""}` : f.ip?.ospf ? `OSPF ${f.ip.ospf.type} ${f.ip.src} → ${f.ip.dst}` : f.type === "arp"
  ? (f.arp.op === "request" ? `ARP who-has ${f.arp.tpa} tell ${f.arp.spa}` : `ARP ${f.arp.spa} is-at ${f.arp.sha}`)
  : `IPv4 ${f.ip.src} → ${f.ip.dst} ttl ${f.ip.ttl} ${f.ip.proto === "icmp" ? icmpName(f.ip.icmp) : f.ip.proto === "tcp" ? `TCP ${f.ip.tcp.sport}→${f.ip.tcp.dport} ${tcpName(f.ip.tcp)}${f.ip.tcp.len ? ` ${f.ip.tcp.len}B` : ""}` : `UDP ${f.ip.udp.sport}→${f.ip.udp.dport}`}`;
const icmpName = i => ({0: "echo reply", 8: "echo request", 11: "time exceeded", 3: {0: "net unreachable", 1: "host unreachable", 2: "protocol unreachable", 3: "port unreachable", 4: "fragmentation needed", 13: "administratively prohibited"}[i.code] || "unreachable"})[i.type] || `icmp ${i.type}`;

class Device {
  constructor(net, name, kind) {
    this.net = net; this.bootTime = net.time; this.name = name; this.kind = kind; this.ifaces = {};
    this.macs = net.building; net.building = null;   // where -> address, when the project keeps this device's (macs.js)
  }
  /** The address of one place on this device (macs.js): the stored one, or a new one. A device with none stored is numbered in file order. */
  _mac(where, bssBlock) {
    if (!this.macs) return this.net._mac(bssBlock);
    return this.macs[where] ??= newMac(this.macs, where, this.net.reserved ??= new Set());
  }
  /** (an interface with `serial` is point-to-point and gets no MAC) */
  addIface(name, extra = {}) { const i = {name, node: this, link: null, ...extra, mac: extra.mac ?? (extra.serial || extra.tunnel || extra.ppp ? null : this._mac(extra.bssBlock ? `radio:${name}` : name, extra.bssBlock))}; this.ifaces[name] = i; return i; }
  send(ifname, frame) { this.net._transmit(this, ifname, frame); }
  log(event, detail) { this.net.log(this.name, event, detail); }
  flush() {}
  start() {}
  linkChange() {}
}

/** The protocol instances on a switch's Layer 3 side (to move them to another network). */
export const l3Units = node => node.l3 ? [node.l3.ospf, node.l3.rip, node.l3.eigrp, node.l3.vrrp, node.l3.hsrp] : [];

/** VLAN numbers a switch's description names on their own (`vlan N`, `name`). */
export const vlanHintsOf = n => [...(n.vlanIds || []), ...Object.keys(n.vlanNames || {})].map(Number);

export class Switch extends Device {
  /** opts: blocked: [ports]; stp: {priority, mac, hello, maxAge, forwardDelay, cost, portPriority} (spanning tree on);
   *  vlans: {port: {access: 10} | {trunk: [10, 20] | "all", native: 1}} (makes the switch VLAN-aware, like a kernel
   *  bridge with vlan_filtering; ports not listed are access ports in VLAN 1).
   *  ifaces: {"vlan10": "10.0.10.1/24"} gives a VLAN-aware switch switched virtual interfaces (SVIs) and makes it
   *  a Layer 3 switch: an IPv4 router whose interfaces sit inside the switch, like Linux vlan devices on a
   *  vlan_filtering bridge (`ip link add link br0 name vlan10 type vlan id 10`). routes/gw as for a router. */
  constructor(net, name, {blocked = [], stp = null, vlans = null, ifaces = null, ospf = null, rip = null, eigrp = null, vrrp = null, hsrp = null, bandwidth = null, slaac = null, ra = null, ipv6UnicastRouting = null, ifaces6 = null, linkLocal6 = null, routes6 = [], gw6 = null, dad = false, acl = null, acl6 = null, routes = [], gw = null, agingTime = 300, lldp = null, forwardLldp = false, portSecurity = null, errdisable = null, stormControl = null, portOptions = null, lacpPriority = null, monitor = null, dhcpSnooping = null, staticMacs = [], ports = [], ipRouting = true, services = {}, vtp = null, vlanDb = null, defaultMode = null, cdp = null, dot1x = null, arpTimeout = null, igmp = null, vlanHints = []} = {}) {
    super(net, name, "switch");
    this.igmp = igmp && !igmp.off ? new Snoop(this, igmp) : null;   // IGMP snooping and querier (igmp.js)
    this.vlanHints = vlanHints; this.seenVlans = new Set();   // VLANs named by `vlan N`, and those a frame has arrived in: what IGMP snooping covers
    /** Fixed MAC table entries (`mac address-table static`), "vlan|mac" -> port. Kept apart from the learned table, so nothing ages,
     *  clears or moves them. */
    this.staticFdb = new Map((staticMacs || []).map(e => [`${e.vlan}|${e.mac}`, e.port]));
    /** portSecurity: {port: {max: N, violation: "protect"|"restrict"|"shutdown"}}. The first N source MACs heard on the port are secured for good
     *  (they never age); a frame from any other MAC is a violation: dropped before the switch learns it (protect, restrict) and counted;
     *  shutdown also takes the port down (err-disabled) until `clearPortSecurity`. Linux reference: nftables bridge prerouting + dynamic set (validate/portsec). */
    this.portSec = new Map(Object.entries(portSecurity || {}).filter(([, c]) => c.enabled !== false).map(([p, c]) => {
      // configured = static secure addresses (`mac-address MAC`), sticky = addresses learned and kept (`mac-address sticky`); both are secured from the start and count toward max.
      const configured = new Set(c.addresses || []), sticky = new Set(c.stickyAddresses || []);
      // Aging (minutes; 0 or absent: none). times: address -> {born, seen}, filled in when the address is first looked at.
      return [p, {agingTime: c.agingTime || 0, agingType: c.agingType || "absolute", agingStatic: !!c.agingStatic, times: new Map(), max: c.max, violation: c.violation || "protect", configured, sticky, stickyOn: !!c.sticky, dynamic: new Set(), secure: new Set([...configured, ...sticky]), violations: 0, last: null}];
    }));
    /** Err-disable: one mechanism for every cause that takes a port down on its own (teaching model: follows the documented behaviour, not compared with real
     *  equipment; the port-security cause is also in the Linux-validated scenario). errdisabled: port -> {cause, since}. `errdisable` (spec) is {recovery: [cause...], interval: seconds}:
     *  a cause listed in `recovery` brings the port back after the interval (default 300 s); without it the port stays down until the administrator does
     *  shutdown then no shutdown. Causes so far: "psecure-violation"; a later cause (BPDU guard, loop guard...) calls errdisable(port, cause) the same way. */
    this.errdisableConfig = {recovery: new Set(errdisable?.recovery || []), interval: errdisable?.interval ?? 300};
    this.errdisabled = new Map();
    /** stormControl: {port: {broadcast: {rate: "100kbit", burst: 400}}}: a policer on the port's ingress for broadcast frames (a Linux
     *  `tc filter ... flower dst_mac ff:ff:ff:ff:ff:ff action police`, which runs before the bridge sees the frame). Frames over the rate are dropped. */
    this.portOptions = portOptions;
    this.lacpPriority = lacpPriority;
    this.storm = new Map(Object.entries(stormControl || {}).map(([p, c]) => [p, {broadcast: c.broadcast ? new Police(c.broadcast) : null}]));
    /** dhcpSnooping: {trusted: [ports]} turns DHCP snooping on: a DHCP server message (UDP source port 67, destination port 68) arriving on any port not
     *  listed as trusted is dropped before the switch learns or forwards it, and counted. Not modeled: the binding table, dynamic ARP inspection and IP
     *  source guard (Linux has no equivalent to validate against). Linux reference: nftables bridge prerouting `udp sport 67 udp dport 68 drop` (validate/dhcp-snooping). */
    if (dhcpSnooping?.off) dhcpSnooping = null;   // settings typed before `ip dhcp snooping`: kept in the spec, not in force
    this.snooping = dhcpSnooping ? {trusted: new Set(dhcpSnooping.trusted || []), dropped: new Map()} : null;
    this.guard = dhcpSnooping ? new L2Guard(this, dhcpSnooping) : null;   // bindings, dynamic ARP inspection, IP source guard (l2guard.js): they only act when configured
    this.lldp = lldp ? new Lldp(this, lldp) : null;
    this.forwardLldp = forwardLldp; this._setupMonitor(monitor); /* true: group_fwd_mask 0x4000, LLDP frames are forwarded like other multicast */ this.channels = new Map(); this.memberOf = new Map(); /* port-channels (lacp.js): name -> Channel, member port -> Channel */ this.table = new Map(); this.seen = new Map(); this.agingTime = agingTime; this.agingOverride = null; this.blocked = new Set(blocked);   // agingOverride: set while spanning tree has the topology-change flag
    if (stp) this.ownStpMac = this._mac(":stp");   // (taken even when stp.mac replaces it, as earlier versions numbered it)
    this.stp = stp ? new (PVST_MODES.includes(stp.mode) ? Pvst : stp.mode === "rstp" ? Rstp : Stp)(this, {mac: this.ownStpMac, ...stp}) : null;
    this.vlanDb = vlanDb ? new VlanDb(vlanDb) : null;   // vlandb.js: null = implicit database (every VLAN a port, SVI or label mentions exists and is active)
    this.defaultMode = defaultMode;                // the port mode a port with no setting has (a hardware model's, models.js: "dynamic-auto"); null = access, no DTP
    this.vlans = vlans ?? (vlanDb || defaultMode || vtp ? {} : null);   // an explicit VLAN database, VTP, or dynamic ports, make the switch VLAN-aware even when no port is configured
    this.dtp = this.vlans ? new Dtp(this, defaultMode) : null;   // dtp.js
    this.cdp = cdp ? new Cdp(this, cdp) : null;                  // cdp.js
    this.vtp = vtp ? new Vtp(this, vtp) : null;                  // vtp.js
    this.dot1x = dot1x ? new Dot1x(this, dot1x) : null;   // wired 802.1X (dot1x.js): ports it enforces stay closed until the device is authorized
    if (dot1x && !this.vlans) this.vlans = {};
    this._vc = new Map();                          // vcfg cache per port (the configuration does not change while this device lives)
    this.l3 = null;
    this.routed = new Set();                        // routed ports (`no switchport`): physical ports that are interfaces of the Layer 3 side, not bridge ports
    const layer3Ports = new Set([...Object.keys(ifaces || {}), ...Object.keys(ifaces6 || {}), ...Object.keys(linkLocal6 || {}), ...(slaac || [])]);
    if (layer3Ports.size || ospf || rip || eigrp || vrrp || hsrp) {
      const mac = this._mac(":bridge");             // every SVI uses the bridge's own MAC, as Linux vlan devices on br0 do
      const routing = ipRouting ? {ospf, rip, eigrp} : {};   // `no ip routing`: the switch runs no routing protocol
      this.l3 = new IpNode(net, name, "router", {routes, gw, services, acl, acl6, slaac, ra, ipv6UnicastRouting, ifaces6, linkLocal6, routes6, gw6, dad, ...routing, vrrp, hsrp, bandwidth, arpTimeout});
      this.l3.bridge = this;   // services: dhcp and dhcpRelay; an SVI in DHCP mode runs a client
      this.l3.forwarding = ipRouting;
      this.l3mac = mac;
      for (const n of layer3Ports) this.addL3Iface(n, ifaces?.[n] ?? null);
    }
    // ports: a hardware model's fixed ports (models.js [{name, media}]), made now so they exist cabled or not; with none, ports appear when a cable needs them
    for (const p of ports) this.addIface(p.name, {fixed: true, media: p.media});
  }
  /** Add the Layer 3 interface `n` (vlanN, or a physical port that becomes a routed port). A routed port is an addressed interface with its own
   *  MAC, like a Linux interface outside the bridge. */
  addL3Iface(n, cidr) {
    if (/^vlan\d+$/.test(n)) return this.l3.addAddr(n, cidr, {svi: this, vid: +n.slice(4), mac: this.l3mac});
    if (/^Loopback\d+$/.test(n)) return this.l3.addAddr(n, cidr);
    this.routed.add(n);
    const i = this.l3.addAddr(n, cidr, {routedOf: this, mac: this._mac(`routed:${n}`)});
    Object.defineProperty(i, "ethernet", {get: () => this.ifaces[n]?.ethernet, set() {}, enumerable: false, configurable: true});   // the port's speed, for routing costs
    return i;
  }
  /** A VLAN interface is up while a cabled, forwarding port carries its VLAN: tell the protocols when that changes. */
  syncSvis() {
    if (!this.l3 || !this.sviStarted || this.sviPending) return;
    const changed = () => Object.values(this.l3.ifaces).filter(i => i.svi && !!i.oper !== this.l3.linkUp(i));
    if (!changed().length) return;
    this.sviPending = true;   // later, so a spanning tree in the middle of a change has finished it
    this.net._after(0, () => {
      this.sviPending = false;
      for (const i of changed()) {
        i.oper = this.l3.linkUp(i);
        this.log("vlan-interface", `${i.name} is ${i.oper ? "up" : "down"}`);
        this.l3.linkChange(i.name, i.oper);
      }
    }, true);
  }
  /** The SVI for a VLAN, if this is a Layer 3 switch with one. */
  /** Bundle cabled ports into a port-channel (LACP, lacp.js): call after the cables exist. The channel is a port named `name`. */
  addChannel(name, ports, opts = {}) {
    for (const p of ports) { if (!this.ifaces[p]) throw new Error(`${this.name}: channel ${name}: no port ${p} (cable it first)`); if (this.memberOf.has(p)) throw new Error(`${this.name}: port ${p} is already in a channel`); }
    const ch = new (PAGP_MODES.includes(opts.mode) ? Pagp : Channel)(this, name, ports, opts); ch.balance = opts.balance; this.channels.set(name, ch); for (const p of ports) this.memberOf.set(p, ch);
    // a port-channel with no settings of its own takes them from its members when they all agree, as a new one copies its first port's
    const first = this.vlans?.[ports[0]];
    if (first && !this.vlans[name] && ports.every(p => this.vlans[p] && bundleCompatible(this.vlans[p], first, this.defaultMode))) { this.vlans = {...this.vlans, [name]: first}; this._vc.clear(); }
    this.checkBundles();
    return ch;
  }
  /** A member whose own VLAN settings differ from its port-channel's is suspended: the cable is up, but it is left out of the bundle. A member with no settings of its own follows the port-channel. */
  checkBundles() {
    for (const [name, ch] of this.channels) for (const m of ch.members) {
      const own = this.vlans?.[m.name];
      m.suspended = !!own && !bundleCompatible(own, this.vlans[name], this.defaultMode);
    }
    for (const ch of this.channels.values()) ch.refreshStatic();
  }
  /** Default spanning-tree path cost of port `name`. A port-channel is one logical port whose cost follows its bundle's bandwidth (teaching model: the cost of
   *  one member cable divided by the number of cables in the bundle, never below 1; it is fixed by the configured members, so a member failing does not change it
   *  and does not reconverge the tree). `def` is the cost of one plain cable in the running spanning-tree mode (19 classic, 20000 rapid). */
  portCostFor(name, def) { const ch = this.channels.get(name); return ch ? Math.max(1, Math.floor(def / ch.members.length)) : def; }
  /** Ports the bridge itself sees: every interface except the cables that belong to a channel (the channel stands for them). */
  bridgePorts() { return Object.keys(this.ifaces).filter(p => !this.memberOf.has(p) && !this.mirrorDest.has(p) && !this.routed.has(p)); }
  /** Port mirroring (SPAN): `monitor` is {"1": {destination: "p3", sources: {p1: "both", p2: "rx"}}}. Modeled on Linux
   *  `tc filter add dev SRC ingress|egress matchall action mirred egress mirror dev DST`: every frame a source port receives (rx)
   *  or sends (tx) is also sent out the destination port, which is no longer a bridge port. The copy is taken at the port itself:
   *  before the bridge decides anything on receive (so it includes frames the bridge then drops), and for every frame sent. */
  _setupMonitor(monitor) {
    this.monitor = monitor || {}; this.mirrorDest = new Set(); this.mirrorIn = new Map(); this.mirrorOut = new Map();
    const add = (m, k, d) => { if (!m.has(k)) m.set(k, []); m.get(k).push(d); };
    for (const s of Object.values(this.monitor)) {
      if (!s.destination) continue;
      this.mirrorDest.add(s.destination);
      for (const [port, dir] of Object.entries(s.sources || {})) { if (dir !== "tx") add(this.mirrorIn, port, s.destination); if (dir !== "rx") add(this.mirrorOut, port, s.destination); }
    }
  }
  _mirror(map, port, frame, verb) {
    for (const d of map.get(port) || []) {
      if (!this.ifaces[d]?.link?.up || this.blocked.has(d)) continue;
      this.log("mirror", `${describe(frame)}: copy of what ${port} ${verb}, out ${d}`);
      super.send(d, {...frame});
    }
  }
  send(ifname, frame) {
    if (this.mirrorDest.has(ifname)) return;
    const ch = this.channels.get(ifname); if (ch) return ch.transmit(frame); super.send(ifname, frame);
  }
  /** A cable was plugged into a port that did not exist yet (a live topology edit): let spanning tree know about it. */
  portAdded(name) { if (!this.mirrorDest.has(name) && this.stp?.addPort && !this.routed.has(name)) this.stp.addPort(name); }
  /** Spanning tree (any kind) moved a port to forwarding; `edge`: a port with only an end device behind it, which changes no path. */
  portForwarding(name, edge = false) { this.igmp?.treeForwarding(name, edge); }
  svi(vid) { return this.l3 ? Object.values(this.l3.ifaces).find(i => i.vid === vid) : null; }
  /** Is VLAN `id` usable on this switch: in its VLAN database and active (always true with an implicit database, vlandb.js)? */
  vlanActive(id) { return !this.vlanDb || this.vlanDb.active(id); }
  /** Replace the VLAN database while running (teaching/tests); null goes back to the implicit database. */
  setVlanDb(cfg) { this.vlanDb = cfg ? new VlanDb(cfg) : null; if (cfg && !this.vlans) this.vlans = {}; this._vc.clear(); this.flush(); this.dot1x?.checkVlans(); this.igmp?.sync(); }
  /** VTP took over another database: only the MAC entries of ports that lost the VLAN go. */
  applyVlanDb(cfg) {
    this.vlanDb = new VlanDb(cfg); this._vc.clear();
    for (const [key, port] of [...this.table]) if (!this.vcfg(port).member.has(+key.split("|")[0])) { this.table.delete(key); this.seen.delete(key); }
    this.dot1x?.checkVlans(); this.igmp?.sync();
    if (this.stp?.perVlan) this.stp.syncMembership();
    this.syncSvis();
  }
  /** {pvid, member: Set, untagged: Set, access: true on an access port} for a port of a VLAN-aware switch. A VLAN missing from the database (or suspended) is not a member. */
  vcfg(port) { let v = this._vc.get(port); if (!v) { v = this._vcfg(port); this._vc.set(port, v); } return v; }
  _vcfg(port) {
    const configured = portConfig(this.vlans?.[port], this.defaultMode), assigned = this.dot1x?.vlanOf(port);
    const c = assigned ? {...configured, access: assigned} : configured;
    const keep = set => { if (this.vlanDb) for (const v of [...set]) if (!this.vlanDb.active(v)) set.delete(v); return set; };
    const oper = this.dtp ? this.dtp.oper(port) : c.admin === "trunk" ? "trunk" : "access";
    if (oper === "access") return {access: true, pvid: c.access, member: keep(new Set([c.access, ...(c.voice ? [c.voice] : [])])), untagged: new Set([c.access])};   // a voice VLAN rides the access port tagged
    const native = c.native;   // untagged frames belong to the native VLAN; they cross only if it is on the allowed list, like any other VLAN
    return {pvid: native, member: keep(new Set(c.trunk || [])), untagged: new Set(native !== null ? [native] : [])};
  }
  /** Spanning-tree state of port p (in VLAN vid when the tree is per-VLAN): "forwarding" when there is no tree or it does not cover the port. */
  _stpState(p, vid) { return !this.stp ? "forwarding" : this.stp.perVlan ? this.stp.stateOf(p, vid) : (this.stp.ports.get(p)?.state ?? "forwarding"); }
  _fwd(p, vid) { return !this.blocked.has(p) && this._stpState(p, vid) === "forwarding" && (!this.dot1x || this.dot1x.open(p, vid)); }
  _staticPort(k) { if (!this.staticFdb.size) return undefined; const [vid, mac] = k.split("|"); return this.staticFdb.get(`${+vid || 1}|${mac}`); }
  /** Where the MAC table sends "vlan|mac": the fixed entry if there is one, else what was learned. */
  _lookup(k) { return this._staticPort(k) ?? this.table.get(k); }
  flushPort(p, vid) { for (const [k, v] of this.table) if (v === p && (vid === undefined || k.startsWith(vid + "|"))) { this.table.delete(k); this.seen.delete(k); } }
  /** MAC aging, modeled on the kernel bridge's garbage collector (br_fdb_cleanup): entries are NOT checked for expiry
   *  when a frame is forwarded; a collector removes those not refreshed for the aging time. It wakes when the
   *  earliest entry expires, or after one aging time if there is none, and never sooner than 10 ms. So an entry can
   *  outlive its aging time until the collector next runs (this matters when a topology change shortens the time). */
  /** Set the aging time (a kernel bridge's `ip link set br0 type bridge ageing_time`): also wakes the collector at once. */
  setAgingTime(seconds) { this.agingTime = seconds; this.agingOverride = null; this._gcArm(0); }
  _gcArm(delay) { const g = this._gcGen = (this._gcGen || 0) + 1; this.net._after(delay, () => { if (this._gcGen === g) this._gc(); }, true); }
  /** How long an entry lives without a frame from its MAC. Linux: while the topology-change flag is set, one forward delay. */
  holdTime() { return this.stp?.tc ? this.stp.curFwd : this.agingTime; }
  _gc() {
    const now = this.net.time, hold = this.holdTime(); let next = hold;
    for (const [k, t] of [...this.seen]) {
      if (t + hold > now) next = Math.min(next, t + hold - now);
      else { this.table.delete(k); this.seen.delete(k); this.log("age-out", `${k.split("|")[1]} aged out of the MAC table (not heard from for ${hold}s)`); }
    }
    this._gcArm(Math.max(next, 0.01));
  }
  /** The MAC address table: [{vlan, mac, port, age}] with age in seconds since the entry was last refreshed
   *  (entries past their aging time stay listed, marked `stale`, until the collector removes them, as `bridge fdb show` does). */
  macTable() {
    const out = [], now = this.net.time, hold = this.holdTime();
    for (const [k, port] of this.table) { const at = k.indexOf("|"), idle = now - this.seen.get(k); out.push({vlan: +k.slice(0, at), mac: k.slice(at + 1), port, age: Math.round(idle * 1000) / 1000, stale: idle >= hold}); }
    if (!this.staticFdb.size) return out;
    const fixed = [...this.staticFdb].map(([k, port]) => { const [vid, mac] = k.split("|"); return {vlan: this.vlans ? +vid : 0, mac, port, static: true}; });
    return [...fixed, ...out.filter(e => !this._staticPort(`${e.vlan}|${e.mac}`))];
  }
  /** Send `f` out port p in VLAN vid, tagged or untagged as the port is configured. False if p isn't in vid. */
  _emit(p, f, vid) {
    if (!this.vlans) { this.send(p, f); return true; }
    const c = this.vcfg(p); if (!c.member.has(vid)) return false;
    const g = {...f}; if (c.untagged.has(vid)) delete g.vlan; else g.vlan = vid;
    this.send(p, g); return true;
  }
  /** A frame the switch's own IP stack sends from an SVI (Linux br_dev_xmit): known unicast goes out the
   *  learned port, anything else floods every forwarding port in the VLAN. */
  fromStack(vid, f) {
    const out = f.dst === BROADCAST_MAC ? null : this._lookup(vid + "|" + f.dst);
    if (out) { if (this._fwd(out, vid)) this._emit(out, f, vid); return; }
    const ports = this.bridgePorts().filter(p => this._fwd(p, vid) && this.ifaces[p].link && this.vcfg(p).member.has(vid));
    for (const p of ports) this._emit(p, f, vid);
  }
  linkChange(ifname, up) {
    this.lldp?.linkChange(ifname, up);
    if (this.routed.has(ifname)) { this.cdp?.linkChange(ifname, up); return this.l3.linkChange(ifname, up); }
    const ch = this.memberOf.get(ifname); if (ch) ch.linkChange(ifname, up); if (this.dtp) this.dtp.linkChange(ifname, up); if (this.cdp) this.cdp.linkChange(ifname, up); if (this.stp) this.stp.linkChange(ifname, up); this.dot1x?.linkChange(ifname, up); this.vtp?.sync();
    this.l3?.hsrp?.linkChange(ifname, up);   // a backup gateway may track a switch port
    this.syncSvis();
    if (!this.memberOf.has(ifname)) this.igmp?.linkChange(ifname, up);
  }
  start() { this.igmp?.start(); this.lldp?.start(); if (this.stp) this.stp.start(); if (this.dtp) this.dtp.start(); if (this.cdp) this.cdp.start(); for (const c of this.channels.values()) c.start(); this.vtp?.start(); this.dot1x?.start(); this._gcArm(0.1); this.agePortSecurity(); if (this.l3) this.startL3(); }   // the kernel starts the collector 0.1 s after the bridge comes up

  startL3() {
    this.sviStarted = true;
    for (const i of Object.values(this.l3.ifaces)) if (i.svi) i.oper = this.l3.linkUp(i);
    this.l3.start();
  }
  /** DHCP snooping state: {trusted: [ports], dropped: {port: count}}, or null when snooping is off. */
  /** Snooping bindings, ARP inspection and IP source guard state (l2guard.js), or null when DHCP snooping is off. */
  l2guardState() { return this.guard ? this.guard.state() : null; }
  dhcpSnoopingState() { return this.snooping && {trusted: [...this.snooping.trusted].sort(), dropped: Object.fromEntries([...this.snooping.dropped].sort())}; }
  receive(ifname, f) {
    if (this.mirrorDest.has(ifname)) return;   // a monitor port is not a bridge port: nothing it hears is switched
    if (f.type === "lldp" && f.vlan === undefined) this.lldp?.receive(ifname,f);
    this._mirror(this.mirrorIn, ifname, f, "receives");
    if (this.routed.has(ifname)) {   // a routed port: straight up to the Layer 3 side
      if (this.blocked.has(ifname)) return;
      if (f.type === "cdp" && this.cdp) { if (f.vlan === undefined) this.cdp.receive(ifname, f); return; }
      return this.l3.receive(ifname, f);
    }
    const sc = this.storm.get(ifname);
    if (sc?.broadcast && f.dst === BROADCAST_MAC && !sc.broadcast.admit(this.net, f, this._stormSpeed(ifname))) {
      const action = this.portOptions?.[ifname]?.action;
      if (action === "shutdown") this.errdisable(ifname, "storm-control");
      if (action === "trap" && !(sc.nextWarning > this.net.time)) {
        sc.nextWarning = this.net.time + 1;
        this._warn("STORM", 4, "LIMIT", "Broadcast limit exceeded on " + ifname);
      }
      this.log("storm-control", `${describe(f)}: broadcast over the limit on ${ifname}, dropped`); return; }
    if (f.type === "cdp" && this.cdp) { if (f.vlan === undefined) this.cdp.receive(ifname, f); return; }   // a switch running CDP consumes it; one that does not (`no cdp run`, or a plain bridge) forwards it like any multicast, as a real switch does (cdp.js)
    const ch = this.memberOf.get(ifname);
    if (ch) { if (f.type === "lacpdu" || f.type === "pagp") return ch.receivePdu(ifname, f); if (!ch.collecting(ifname)) return; if (f.type === "bpdu" && ch.mode === "on" && this.stp) this._channelGuard(ch, ifname, f); ifname = ch.name; this._mirror(this.mirrorIn, ifname, f, "receives"); }   // a collecting member delivers as the channel
    else if (f.type === "lacpdu" || f.type === "pagp") return;   // slow-protocol frames are never bridged
    if (this.blocked.has(ifname)) return;
    if (f.type === "eapol") return this.dot1x?.receive(ifname, f);   // link-local: a switch consumes it or drops it, never forwards it
    if (this.dot1x && !this.dot1x.admit(ifname, f)) { this.log("dot1x", `${describe(f)}: ${ifname} is not authorized, dropped`); return; }
    if (this.snooping && !this.snooping.trusted.has(ifname) && f.type === "ipv4" && f.ip.proto === "udp" && f.ip.udp.sport === 67 && f.ip.udp.dport === 68) {
      this.snooping.dropped.set(ifname, (this.snooping.dropped.get(ifname) || 0) + 1); this.log("dhcp-snooping", `${describe(f)}: DHCP server message on untrusted port ${ifname}, dropped`); return;
    }
    if (f.type === "dtp" && this.dtp) { if (f.vlan === undefined) this.dtp.receive(ifname, f); return; }   // a switch with DTP (VLAN-aware) consumes it; a plain bridge forwards it like any multicast (dtp.js)
    if (f.type === "vtp" && this.vlans) { if (f.vlan === undefined || f.vlan === 1) this.vtp?.receive(ifname, f); return; }   // read or passed on by a switch with VTP set (vtp.js), dropped by one without
    if (f.type === "lldp" && !this.forwardLldp) {   // link-local: never forwarded (Linux still learns the sender, br_handle_local_finish)
      const vid = this.vlans ? this.vcfg(ifname).pvid : 0;
      const state = this._stpState(ifname, vid);
      if ((state === "learning" || state === "forwarding") && vid !== null && (!this.vlans || this.vcfg(ifname).member.has(vid)) && (!this.dot1x || this.dot1x.open(ifname))) { if (!this._staticPort(vid + "|" + f.src)) { this.table.set(vid + "|" + f.src, ifname); this.seen.set(vid + "|" + f.src, this.net.time); } }
      return;
    }
    if (this.stp && f.type === "bpdu" && (this.stp.perVlan || f.dst !== PVST_MAC)) {   // STP-enabled bridges consume BPDUs; others flood them like any multicast (a single-tree bridge floods the per-VLAN ones of PVST+)
      const vid = this.vlans ? this.vcfg(ifname).pvid : 0;
      const state = this.stp.perVlan ? this.stp.stateOf(ifname, vid || 1) : this.stp.ports.get(ifname)?.state;   // Linux still learns the sender's MAC from a BPDU (br_handle_local_finish), in the port's VLAN
      if ((state === "learning" || state === "forwarding") && vid !== null && (!this.vlans || this.vcfg(ifname).member.has(vid)) && (!this.dot1x || this.dot1x.open(ifname))) { if (!this._staticPort(vid + "|" + f.src)) { this.table.set(vid + "|" + f.src, ifname); this.seen.set(vid + "|" + f.src, this.net.time); } }   // nothing is learned from an unauthorized port
      return this.stp.receive(ifname, f);
    }
    // (a per-VLAN tree decides on the frame's VLAN: its state check comes once the VLAN is known, right after the port-security check below)
    const perVlan = !!this.stp?.perVlan;
    let st = perVlan ? null : this._stpState(ifname);
    if (perVlan) { const pre = this.vlans ? (f.vlan !== undefined ? f.vlan : this.vcfg(ifname).pvid) : 1; st = pre === null ? "forwarding" : this._stpState(ifname, pre); }
    if (st === "disabled" || st === "listening" || st === "blocking") return;
    const ps = this.portSec.get(ifname);
    if (ps && !ps.secure.has(f.src)) {   // (a broadcast source is never legal; kernel: the set is keyed on the source address as is)
      // (a typed address heard again after aging out is still the typed one)
      if (ps.secure.size < ps.max && f.src !== BROADCAST_MAC) { ps.secure.add(f.src); if (!ps.configured.has(f.src)) (ps.stickyOn ? ps.sticky : ps.dynamic).add(f.src); if (ps.agingTime) this.agePortSecurity(); }
      else {
        ps.violations++; ps.last = {mac: f.src, vlan: f.vlan ?? (this.vlans ? this.vcfg(ifname).pvid : 1)};
        this.log("port-security", `${describe(f)}: ${f.src} is not one of the ${ps.max} secured address(es) on ${ifname} (${ps.violation})`);
        if (ps.violation === "shutdown") this.errdisable(ifname, "psecure-violation");
        return;
      }
    }
    if (ps?.agingTime) { const at = ps.times.get(f.src); if (at) at.seen = this.net.time; }
    // VLAN classification
    let vid = 0;
    if (this.vlans) {
      const c = this.vcfg(ifname);
      vid = f.vlan !== undefined ? f.vlan : c.pvid;
      if (vid === null || !c.member.has(vid)) {
        const why = vid !== null && this.vlanDb && !this.vlanDb.active(vid) ? `VLAN ${vid} is ${this.vlanDb.exists(vid) ? "not active" : "not in the VLAN database"} on this switch` : `VLAN ${f.vlan ?? "untagged"} not allowed in on ${ifname}`;
        this.log("vlan-drop", `${describe(f)}: ${why}`); return;
      }
      if (!this.seenVlans.has(vid)) { this.seenVlans.add(vid); this.igmp?.sync(); }
    }
    if (this.guard && this.guard.inspect(ifname, f, vid)) return;   // DHCP snooping bindings / rate limit, ARP inspection, IP source guard (l2guard.js)
    const key = m => vid + "|" + m;
    if (f.src !== BROADCAST_MAC && !this._staticPort(key(f.src))) { const was = this.table.get(key(f.src)); if (was !== undefined && was !== ifname) this._macMoved(vid, f.src, was, ifname); this.table.set(key(f.src), ifname); this.seen.set(key(f.src), this.net.time); }
    if (st === "learning") return;
    const svi = this.vlans && this.l3 ? this.svi(vid) : null;
    if (svi && (f.dst === this.l3mac || (f.dst !== BROADCAST_MAC && !f.dst.startsWith("01:") && !f.dst.startsWith("33:") && this.l3.virtualAccepts(svi.name, f.dst)))) { const g = {...f}; delete g.vlan; return this.l3.receive(svi.name, g); }   // for the switch itself
    const isolated = p => this.portOptions?.[ifname]?.protected && this.portOptions[p]?.protected;
    // IGMP snooping: reports, queries and leaves update the tables; reports and data go only where they are wanted
    if (this.igmp && f.type === "ipv4" && isMulticastMac(f.dst) && !this._staticPort(key(f.dst))) {
      const ports = this.igmp.ingress(ifname, f, vid);
      if (ports) {
        this.log("igmp", `${describe(f)}${this.vlans ? ` [VLAN ${vid}]` : ""}: IGMP snooping sends it to ${ports.join(", ") || "nowhere"}`);
        for (const p of ports) if (!isolated(p)) this._emit(p, f, vid);
        if (svi && this.l3.multicastAccepts(svi.name, f.dst)) { const g = {...f}; delete g.vlan; this.l3.receive(svi.name, g); }
        return;
      }
    }
    const out = f.dst === BROADCAST_MAC ? null : this._lookup(key(f.dst));
    if (out && isolated(out)) { this.log("filter", `drop: ${ifname} and ${out} are both protected ports`); return; }
    if (out === ifname) { this.log("filter", `drop: ${f.dst} lives on the port it came in on (${ifname})`); return; }
    const emit = p => this._emit(p, f, vid);
    const vtag = this.vlans ? ` [VLAN ${vid}]` : "";
    if (out && !this._fwd(out, vid)) { this.log("filter", `drop: ${f.dst} is learned on ${out}, which is not forwarding`); return; }   // Linux drops these; it does not flood them
    if (out && this._fwd(out, vid)) { if (emit(out)) this.log("forward", `${describe(f)}${vtag}: ${f.dst} learned on ${out}`); else this.log("vlan-drop", `${describe(f)}: VLAN ${vid} not allowed out ${out}`); return; }
    const ports = this.bridgePorts().filter(p => p !== ifname && !isolated(p) && this._fwd(p, vid) && this.ifaces[p].link && (!this.vlans || this.vcfg(p).member.has(vid)));
    this.log("flood", `${describe(f)}${vtag}: ${f.dst === BROADCAST_MAC ? "broadcast" : "unknown destination " + f.dst} → ${ports.join(", ") || "nowhere"}`);
    for (const p of ports) emit(p);
    if (svi && (f.dst === BROADCAST_MAC || (f.type === "ipv6" && f.dst.startsWith("33:33:")) || (f.dst.startsWith("01:00:5e") && this.l3.multicastAccepts(svi.name, f.dst)))) { const g = {...f}; delete g.vlan; this.l3.receive(svi.name, g); }   // and up to the SVI
  }
  /** A static channel (mode on) has nobody to agree with, so spanning tree watches what comes through it: a BPDU sent by a single port of
   *  the far switch (or one of our own coming back) means that end did not bundle the cables. A real Catalyst's EtherChannel guard then
   *  err-disables the channel; here it is reported and left up, so configuring one end a while before the other does not leave it shut. */
  _channelGuard(ch, member, f) {
    if (ch.members.filter(m => m.up).length < 2) return;
    const far = this.ifaces[member].peer;
    const why = f.src === ch.iface.mac ? `this switch's own BPDU came back on ${member}` : far?.node.stp && !far.node.memberOf.has(far.name) && f.src === far.mac ? `the far end of ${member} is not in a port-channel` : null;
    if (!why) return;
    const again = this.net.time - (ch.mismatchAt ?? -Infinity) < 60;   // said once for as long as it goes on
    ch.mismatchAt = this.net.time;
    if (!again) this._warn("PM", 4, "CHANNEL_MISCONFIG", `channel-misconfig (STP) detected on ${ch.name}: ${why}, so these cables form a loop`);
  }
  _warn(facility, severity, mnemonic, text) {
    this.log("warning", text);
    this.net.logbus?.emit(this.name, {facility, severity, mnemonic, text});
  }
  /** One source address moving back and forth between ports: a loop (or two devices with one address). Reported, at most every 30 s. */
  _macMoved(vid, mac, from, to) {
    const now = this.net.time, seen = (this.moves ||= new Map()), key = vid + "|" + mac;
    const m = seen.get(key) || {times: [], told: -Infinity};
    m.times.push(now); if (m.times.length > 4) m.times.shift(); seen.set(key, m);   // only the last four moves matter (a storm moves it millions of times)
    if (m.times.length === 4 && now - m.times[0] < 10 && now - m.told >= 30) { m.told = now; this._warn("SW_MATM", 4, "MACFLAP_NOTIF", `Host ${mac}${vid ? ` in VLAN ${vid}` : ""} is flapping between port ${from} and port ${to}`); }
  }
  /** When a secure address runs out, or null: sticky ones never do, typed ones only with `aging static`. */
  _secureExpiry(c, mac) {
    if (!c.agingTime || c.sticky.has(mac) || c.configured.has(mac) && !c.agingStatic) return null;
    let at = c.times.get(mac);
    if (!at) c.times.set(mac, at = {born: this.net.time, seen: this.net.time});
    return (c.agingType === "inactivity" ? at.seen : at.born) + c.agingTime * 60;
  }
  /** Drop the secure addresses that have run out and wake again for the next one. An aged address leaves the MAC table too. */
  agePortSecurity() {
    const gen = this._ageGen = (this._ageGen || 0) + 1, now = this.net.time;
    let next = Infinity;
    for (const [port, c] of this.portSec) for (const mac of [...c.secure]) {
      const until = this._secureExpiry(c, mac);
      if (until === null) continue;
      if (until > now + 1e-6) { next = Math.min(next, until - now); continue; }
      c.secure.delete(mac); c.dynamic.delete(mac); c.times.delete(mac);
      for (const [key, on] of [...this.table]) if (on === port && key.endsWith(`|${mac}`)) { this.table.delete(key); this.seen.delete(key); }
      this.log("port-security", `${mac} aged out of the secure addresses of ${port}`);
    }
    if (next < Infinity) this.net._after(next, () => { if (this._ageGen === gen) this.agePortSecurity(); }, true);
  }
  /** Port-security state per port: [{port, max, violation, secured: [mac], violations, errdisabled}]. */
  portSecurity() { return [...this.portSec].map(([port, c]) => ({port, max: c.max, violation: c.violation, secured: [...c.secure], configured: [...c.configured], sticky: [...c.sticky], stickyOn: c.stickyOn, violations: c.violations, lastViolation: c.last, ...(c.agingTime ? {remaining: Object.fromEntries([...c.secure].flatMap(mac => { const until = this._secureExpiry(c, mac); return until === null ? [] : [[mac, Math.max(0, Math.ceil(until - this.net.time))]]; }))} : {}), errdisabled: this.errdisabled.has(port)})); }
  /** Forget a port's secured addresses (the configured ones stay) and violation count; bring an err-disabled port back up. */
  clearPortSecurity(port) {
    const c = this.portSec.get(port); if (!c) return;
    c.secure = new Set([...c.configured, ...c.sticky]); c.dynamic.clear(); c.times.clear(); c.violations = 0; c.last = null; this.agePortSecurity();
    this.errdisableRecover(port, "psecure-violation");
  }
  /** The cables behind a port: the port itself, or a port-channel's member cables (err-disabling a channel takes every member down). */
  _cables(port) { const ch = this.channels.get(port); return ch ? ch.members.map(m => m.name) : [port]; }
  /** Take a port down for `cause` (generic err-disable). The cable goes down; `shutdown` then `no shutdown` brings it back, or the cause's auto-recovery timer does. */
  errdisable(port, cause) {
    if (this.errdisabled.has(port)) return;
    const entry = {cause, since: this.net.time}; this.errdisabled.set(port, entry);
    for (const c of this._cables(port)) this.net._setLink(`${this.name}:${c}`, false);
    if (this.net.logbus) this.net.logbus.errdisabled(this.name, port, cause);
    this.net.syncPower();
    this._armErrdisable(port, entry, this.errdisableConfig.interval);
  }
  _armErrdisable(port, entry, delay) {
    if (!this.errdisableConfig.recovery.has(entry.cause)) return;
    entry.recoverAt = this.net.time + delay;
    this.net._after(delay, () => { if (this.errdisabled.get(port) === entry) this.errdisableRecover(port, entry.cause); }, true);
  }
  /** Bring an err-disabled port back (administrator or timer). A cause with state of its own cleans it up here. The port goes up again unless it is shut down by hand. */
  errdisableRecover(port, cause) {
    const entry = this.errdisabled.get(port); if (!entry || (cause && entry.cause !== cause)) return false;
    this.errdisabled.delete(port);
    if (entry.cause === "psecure-violation") { const c = this.portSec.get(port); if (c) { c.secure = new Set([...c.configured, ...c.sticky]); c.dynamic.clear(); c.times.clear(); this.agePortSecurity(); } }   // dynamic secured addresses are forgotten when the port goes down
    if (this.net.logbus) this.net.logbus.errdisableRecovered(this.name, port, entry.cause);
    for (const c of this._cables(port)) { const l = this.ifaces[c]?.link; if (l && !l.held) this.net._setLink(`${this.name}:${c}`, true); }
    this.net.syncPower();
    return true;
  }
  /** `shutdown` by the administrator: clears an err-disable (the port is now administratively down, no longer err-disabled), so `no shutdown` gives a fresh start. */
  adminShutdown(port) { const entry = this.errdisabled.get(port); if (entry) { this.errdisabled.delete(port); if (entry.cause === "psecure-violation") { const c = this.portSec.get(port); if (c) { c.secure = new Set([...c.configured, ...c.sticky]); c.dynamic.clear(); c.times.clear(); this.agePortSecurity(); } } } }
  /** Err-disabled ports: [{port, cause, since, recoversIn}] (recoversIn: seconds, or null when the cause has no auto-recovery). */
  errdisabledPorts() { return [...this.errdisabled].map(([port, e]) => ({port, cause: e.cause, since: e.since, recoversIn: e.recoverAt === undefined ? null : Math.max(0, e.recoverAt - this.net.time)})); }
  /** Storm control per port: [{port, broadcast: {rate, burst, passed, dropped}}]. */
  _stormSpeed(port) {
    const i = this.ifaces[port];
    return i?.link?.ethernetSpeed ?? i?.ethernet?.speed ?? (/^FastEthernet/.test(port) ? 100 : 1000);
  }
  stormControl() { return [...this.storm].map(([port, c]) => ({port, ...(c.broadcast ? {broadcast: {...c.broadcast.settings(this._stormSpeed(port)), passed: c.broadcast.passed, dropped: c.broadcast.dropped}} : {})})); }
  flush() { this.table.clear(); this.seen.clear(); if (this.l3) this.l3.flush(); }
}

/** A hub or repeater: what arrives on one port is repeated out of every other. No addresses are read, no table is kept and nothing is configured.
 *  The collision domain its ports share is duplex.js. */
export class Hub extends Device {
  constructor(net, name, {ports = []} = {}) { super(net, name, "hub"); for (const p of ports) this.addIface(p.name, {fixed: true, media: p.media}); }
  addIface(name) { const i = {name, node: this, link: null, fixed: true, mac: null}; this.ifaces[name] = i; return i; }
  receive(ifname, f) {
    const ports = Object.keys(this.ifaces).filter(p => p !== ifname && this.ifaces[p].link && this.ifaces[p].link.up !== false);
    this.log("repeat", `${describe(f)}: a hub reads no addresses, so it repeats the frame out of every other port → ${ports.join(", ") || "nowhere"}`);
    for (const p of ports) this.send(p, {...f});
  }
}

function flowHash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

export class IpNode extends Device {
  constructor(net, name, kind, {nativeSubinterfaces = [], subifVlan = {}, ifaces = {}, gw = null, routes = [], services = {}, ospf = null, rip = null, bgp = null, eigrp = null, ripng = null, ospf6 = null, acl = null, acl6 = null, nat = null, firewall = null, lldp = null, vrrp = null, hsrp = null, ipv6UnicastRouting = null, ifaces6 = null, routes6 = [], gw6 = null, ra = null, slaac = null, dhcp6 = null, dhcp6Pools = {}, linkLocal6 = null, dad = false, media = null, encapsulation = null, clockRate = null, bandwidth = null, ports = [], nameServer = null, cdp = null, tunnels = null, crypto = null, pppoeClient = null, dialers = null, pppoeServer = null, hostname = null, arpTimeout = null, qos = null} = {}) {
    super(net, name, kind);
    this.arpTimeout = arpTimeout || {};   // routers: {iface: seconds} (`arp timeout`), neigh.js
    this.nameServer = nameServer;      // the resolver (spec key nameServer; `ip name-server`): asked first, before a DNS server learned from DHCP
    this.forwarding = kind === "router";
    // ports: a hardware model's fixed ports (models.js [{name, media}]): they exist cabled or not, in the model's order; a serial one is point-to-point
    for (const p of ports) this.addIface(p.name, {fixed: true, media: p.media, bssBlock: p.bssBlock, ...(p.media === "serial" ? {serial: {encap: encapsulation?.[p.name] ?? "hdlc", clockRate: clockRate?.[p.name] ?? null, dce: false}} : {})});
    // media {"s0/0": "serial"}, encapsulation {"s0/0": "ppp"}, clockRate {"s0/0": 64000}: serial interfaces (cable.js, teaching model)
    if (kind !== "router") tunnels = null;   // only routers have tunnel interfaces
    this.nativeSubinterfaces = nativeSubinterfaces;
    this.subifVlan = subifVlan;
    for (const [n, cidr] of Object.entries(ifaces)) if (!dialers?.[n]) this.addAddr(n, cidr, tunnels?.[n] ? {tunnel: tunnelState(tunnels[n])} : media && media[n] === "serial" ? {serial: {encap: encapsulation?.[n] ?? "hdlc", clockRate: clockRate?.[n] ?? null, dce: false}} : {});
    for (const n of Object.keys(tunnels || {})) if (!this.ifaces[n]) this.addAddr(n, null, {tunnel: tunnelState(tunnels[n])});
    this.pppoe = kind === "router" && (dialers || pppoeServer) ? new Pppoe(this, {clients: pppoeClient || {}, dialers: dialers || {}, servers: pppoeServer || {}, hostname: hostname || name}) : null;   // PPPoE (pppoe.js)
    this.tunnels = kind === "router" ? new Tunnels(this) : null;   // GRE tunnel interfaces (gre.js)
    this.ipsec = kind === "router" ? new Ipsec(this, crypto) : null;   // IPsec VPNs (ipsec.js)
    this.routes = routes.map(([dst, target, distance, out]) => ({...parseCidr(dst), ...(/^\d+\.\d+\.\d+\.\d+$/.test(target) ? {via: target, ...(out ? {out} : {})} : {exit: target}), distance: distance ?? undefined}));   // [dst, next hop, distance?, exit interface?]: with an exit interface the route is fully specified and goes away with that interface
    if (gw) this.routes.push({...parseCidr("0.0.0.0/0"), via: gw});
    this.services = services;          // {dns: {"name": "ip"}, udp: {port: fn(payload) -> reply}}
    this.arp = new Map();              // ip -> {mac, iface, at: last ARP heard, confirmed?, checking?} (neigh.js)
    this.pending = new Map();          // next-hop ip -> {iface, frames: [ip packets], tries}
    this.balancer = services.balancer ? new Balancer(this) : null;   // load balancer (webservices.js)
    this.broker = services.mqtt ? new Broker(this) : null;   // MQTT broker (mqtt.js)
    this.nextPort = 33000;
    this.udpHandlers = new Map();
    this.tftpTransfers = new Map();
    this.tftpWrites = new Set();
    this.sockets = new Set();         // UDP ports a client app has open (no "port unreachable" for these)
    this.ospf = ospf ? new Ospf(this, ospf) : null;   // OSPFv2 (ospf.js)
    this.bgp = bgp ? new Bgp(this, bgp) : null;   // BGP-4 (bgp.js)
    this.eigrp = eigrp ? new Eigrp(this, eigrp) : null;   // EIGRP (eigrp.js)
    this.rip = rip ? new Rip(this, rip) : null;   // RIPv2 (rip.js)
    this.acl = acl ? new Acl(acl) : null;         // access lists (acl.js)
    this.nat = nat ? new Nat(this, nat) : null;   // address translation (nat.js)
    this.qos = qos && kind === "router" ? new Qos(this, qos) : null;   // classes, marking, policing and output queues (qos.js)
    this.firewall = firewall ? new Firewall(this, firewall) : null;   // zones, connection tracking, intrusion detection (firewall.js)
    this.lldp = lldp ? new Lldp(this, lldp) : null;   // LLDP (lldp.js)
    this.cdp = cdp ? new Cdp(this, cdp) : null;       // CDP (cdp.js; routers only)
    this.v6 = ifaces6 || linkLocal6 || slaac || dhcp6 ? new Ip6(this, {ifaces6: ifaces6 || {}, linkLocal6, routes6, gw6, ra, ipv6UnicastRouting, slaac, dhcp6, dhcp6Pools, dad, acl6}) : null;   // IPv6 (ipv6.js)
    if (this.v6) for (const name of this.v6.ifaceNames()) if (!this.ifaces[name]) this.addAddr(name, null);
    this.vrrp = vrrp ? new Vrrp(this, vrrp) : null;   // VRRP (vrrp.js)
    this.hsrp = hsrp ? new Hsrp(this, hsrp) : null;   // HSRP (hsrp.js)
    this.bandwidth = bandwidth || {};                  // {iface: kbit/s}: what routing protocols use for a cost (the `bandwidth` command), not a speed limit
    this.ripng = ripng && this.v6 ? new RipNg(this, ripng) : null;   // RIPng (ripng.js)
    this.ospf6 = ospf6 && this.v6 ? new Ospf6(this, ospf6) : null;   // OSPFv3 (ospf6.js)
  }
  start() { for (const i of Object.values(this.ifaces)) if (i.serial) serialKeepalive(this, i); this.pppoe?.start(); if (this.tunnels) this.tunnels.start(); this.supplicant?.start(); if (this.net.autoDhcp) startDhcpClients(this); if (this.ospf) this.ospf.start(); if (this.bgp) this.bgp.start(); if (this.eigrp) this.eigrp.start(); if (this.rip) this.rip.start(); if (this.ripng) this.ripng.start(); if (this.ospf6) this.ospf6.start(); if (this.lldp) this.lldp.start(); if (this.cdp) this.cdp.start(); if (this.vrrp) this.vrrp.start(); if (this.hsrp) this.hsrp.start(); if (this.v6) this.v6.start(); this.balancer?.start(); this.broker?.start(); this.thing?.start(); startNetmgmtApps(this); syncGroups(this); }
  linkChange(ifname, up) {
    if (up && this.v6?.ipv6UnicastRouting && this.v6.ra[ifname]) this.v6.announce(ifname);
    this.v6?.carrier(ifname, up);
    this.supplicant?.linkChange(ifname, up);
    if (!this.ifaces[ifname]?.ppp) this.pppoe?.linkChange(ifname, up);
    // A configured static route stays configured: it is out of the table while its next hop is unreachable (activeStatic) and
    // returns with it, as on a real router. The comparison with ospfd is different (net.kernelRoutes, set by tools/run_ospf.mjs):
    // there the Linux kernel deletes the static routes whose next hop is on an interface that loses carrier, and does not bring
    // them back. zebra (ospf-redist: R3's LAN restored) keeps one of them: a static route whose prefix also had an OSPF route when
    // the carrier went is only deactivated, and it comes back, and again beats OSPF, when the carrier does.
    if (this.ospf && this.net.kernelRoutes) {
      const i = this.ifaces[ifname];
      if (!up && i && i.ip && !i.tunnel) {   // (a tunnel going down takes its static routes out of the table, not out of the configuration)
        const dead = this.routes.filter(r => r.via && onLink(i, r.via) &&
          !(r.prefix === 0 && this.ospf.defaultOriginate) &&
          !this.routes.some(x => x.net === r.net && x.prefix === r.prefix && (x.distance !== undefined || x.exit)));
        this.routes = this.routes.filter(r => !dead.includes(r));
        this.parkedStatic = [...(this.parkedStatic || []), ...dead.filter(r => (this.ospf.table || []).some(o => ipToInt(o.net) === r.net && ipToInt(o.mask) === r.mask))];
      } else if (up && i && i.ip && this.parkedStatic) {
        const back = this.parkedStatic.filter(r => onLink(i, r.via));
        this.parkedStatic = this.parkedStatic.filter(r => !back.includes(r));
        for (const r of back) if (!this.routes.some(x => x.net === r.net && x.mask === r.mask && x.via === r.via)) this.routes.push(r);
      }
    }
    dhcpLinkChange(this, ifname, up);
    if (this.ospf) this.ospf.linkChange(ifname, up); if (this.bgp) this.bgp.linkChange(ifname, up); if (this.eigrp) this.eigrp.linkChange(ifname, up); if (this.rip) this.rip.linkChange(ifname, up); if (this.ripng) this.ripng.linkChange(ifname, up); if (this.ospf6) this.ospf6.linkChange(ifname, up); if (this.lldp) this.lldp.linkChange(ifname, up); if (this.cdp) this.cdp.linkChange(ifname, up); if (this.vrrp) this.vrrp.linkChange(ifname, up); if (this.hsrp) this.hsrp.linkChange(ifname, up);
    for (const i of Object.values(this.ifaces)) if (i.parent === ifname) this.linkChange(i.name, up && this.linkUp(i));   // its subinterfaces share the cable
    if (this.tunnels && !this.ifaces[ifname]?.tunnel) this.tunnels.refresh();   // a tunnel depends on the other interfaces and the routes through them
  }
  /** Add interface n with address cidr ("dhcp": the address comes from DHCP, dhcp.js). "eth0.10" is an
   *  802.1Q subinterface: it shares eth0's MAC and cable, and carries VLAN 10, untagged when configured as native. */
  addAddr(n, cidr, extra = {}) {
    if (this.kind === "router" && /^Loopback\d+$/.test(n)) extra.loopback = true;
    const addr = cidr === null || cidr === "negotiated" ? {} : cidr === "dhcp" ? {dhcp: true} : (c => ({ip: c.ip, prefix: c.prefix, net: c.net, mask: c.mask}))(parseCidr(cidr));
    const m = !extra.svi && n.match(/^([^.]+)\.(\d+)$/);
    if (m) { const parent = this.ifaces[m[1]] || this.addIface(m[1]); extra = {...extra, native: this.nativeSubinterfaces.includes(n), parent: m[1], vid: this.subifVlan[n] ?? +m[2], mac: parent.mac}; }
    else if (this.ifaces[n]) return Object.assign(this.ifaces[n], extra, addr);   // a parent created earlier for its subinterface
    return this.addIface(n, {...extra, ...addr});
  }
  /** Out a logical interface: subinterfaces tag onto their parent's cable; SVIs go into their switch. */
  send(ifname, f) {
    const i = this.ifaces[ifname];
    if (i.adminDown) return;
    if (i.tunnel) { if (f.type === "ipv4") this.tunnels.send(i, f.ip); return; }
    if (i.ppp) { if (f.type === "ipv4") this.pppoe.send(i, f.ip); return; }
    if (i.svi) return i.svi.fromStack(i.vid, f);
    if (i.routedOf) return i.routedOf.ifaces[ifname] ? i.routedOf.send(ifname, f) : undefined;   // a routed port with no cable yet has nowhere to send
    if (i.parent) return i.native ? super.send(i.parent, f) : i.vid ? super.send(i.parent, {...f, vlan: i.vid}) : undefined;   // VLAN 0: no encapsulation, nothing leaves
    if (i.serial) return this.serialOut(i, f);
    if (i.media === "wireless") return this.net.wireless.send(this, f);
    super.send(ifname, f);
  }
  /** A serial interface (a teaching model: Linux has no HDLC on veth): IP goes out, wrapped in the interface's framing, with no MAC and no ARP.
   *  HDLC and PPP carry the protocol number and either an ip or ip6 packet. */
  serialOut(i, f) {
    if (f.type === "ipv6") {
      const enc = i.serial.encap;
      const header = enc === "ppp" ? {address: "0xff", control: "0x03", protocol: "0x0057"}
        : {address: f.ip6.dst.startsWith("ff") ? "0x8f" : "0x0f", control: "0x00", protocol: "0x86dd"};
      this.log(enc, `${enc.toUpperCase()} frame out ${i.name}: ${describe(f)}`);
      return super.send(i.name, {type: enc, proto: "ipv6", header, ip6: f.ip6});
    }
    if (f.type !== "ipv4") return;
    const enc = i.serial.encap, dst = f.ip.dst, multi = dst === "255.255.255.255" || /^2(2[4-9]|3\d)\./.test(dst);
    const header = enc === "ppp" ? {address: "0xff", control: "0x03", protocol: "0x0021"} : {address: multi ? "0x8f" : "0x0f", control: "0x00", protocol: "0x0800"};
    this.log(enc, `${enc.toUpperCase()} frame out ${i.name}: ${describe(f)}`);
    super.send(i.name, {type: enc, proto: "ipv4", header, ip: f.ip});
  }
  /** An LCP echo or its reply on a serial line. */
  sendLcp(i, ppp) {
    this.log("ppp", `LCP ${ppp.code} out ${i.name}`);
    super.send(i.name, {type: "ppp", proto: "lcp", header: {address: "0xff", control: "0x03", protocol: "0xc021"}, ppp});
  }
  owns(ip) { return Object.values(this.ifaces).some(i => hasAddress(i, ip) && !i.adminDown) || !!(this.vrrp && this.vrrp.owns(ip)) || !!(this.hsrp && this.hsrp.owns(ip)); }
  flush() { this.arp.clear(); this.pending.clear(); if (this.v6) this.v6.flush(); }   // conntrack (nat.js) survives, like Linux

  loopbackId() {
    return Object.values(this.ifaces).filter(i => i.loopback && i.ip && this.linkUp(i))
      .map(i => i.ip).sort((a, b) => ipToInt(b) - ipToInt(a))[0];
  }
  /** An interface whose cable is down (administratively, on both ends) has no connected route, and the static routes through it are not installed (zebra
   *  withdraws them, they are back with the cable). */
  /** Does the interface have carrier, as routing protocols and backup gateways see it? A VLAN interface, a subinterface and a routed port of a switch
   *  have no cable of their own; a switch may also name one of its ports (a tracked interface). */
  carrier(name) {
    const i = this.ifaces[name];
    if (i?.loopback || i?.svi || i?.routedOf || i?.tunnel || i?.ppp || i?.parent) return this.linkUp(i);
    if (!i && this.bridge) { const p = this.bridge.ifaces[name]; return !!p?.link && p.link.up !== false && !this.bridge.blocked.has(name); }
    return !!(i?.link && i.link.up);
  }
  virtualAccepts(ifname, mac) { return !!(this.vrrp?.accepts(ifname, mac) || this.hsrp?.accepts(ifname, mac)); }
  multicastAccepts(ifname, mac) { return this.virtualAccepts(ifname, mac) || (mac === RIP_MAC && !!this.rip?.joined(ifname)) || (mac === EIGRP_MAC && !!this.eigrp?.joined(ifname)) ||
    (mac === OSPF_ALL_SPF_MAC && !!this.ospf?.joined(ifname, OSPF_ALL_SPF)) || (mac === OSPF_ALL_DR_MAC && !!this.ospf?.joined(ifname, OSPF_ALL_DR)); }
  linkUp(i) {
    if (!i || i.adminDown || (i.parent && this.ifaces[i.parent]?.adminDown)) return false;   // `shutdown` in the spec: down whatever the cable does
    if (i.loopback) return true;
    if (i.tunnel) return i.tunnel.up;
    if (i.ppp) return i.ppp.up;
    if (i.serial?.dead) return false;   // PPP keepalives unanswered (lcp-echo.js)
    if (i.routedOf) { const p = i.routedOf.ifaces[i.name]; return !!p?.link && p.link.up !== false && !i.routedOf.blocked.has(i.name); }
    if (i.svi) return i.svi.bridgePorts().some(p => i.svi.ifaces[p].link?.up && i.svi._fwd(p, i.vid) && i.svi.vcfg(p).member.has(i.vid));
    const port = i.parent ? this.ifaces[i.parent] : i;
    if (port.media === "wireless") return this.net.wireless.up(this);
    return port.link ? port.link.up !== false : !port.fixed;   // a fixed (model) port with no cable has no carrier; a dynamic interface with no cable counts as up, as it always did
  }
  /** Static candidates whose exit interface is up. Next-hop routes also require a connected subnet to the gateway. */
  activeStatic() {
    const out = [];
    for (const r of this.routes) {
      const i = r.exit ? this.ifaces[r.exit] : r.out ? (o => o && onLink(o, r.via) ? o : null)(this.ifaces[r.out]) : Object.values(this.ifaces).find(i => i.ip && this.linkUp(i) && (onLink(i, r.via) || i.ppp?.peer === r.via));
      if (i?.ip && this.linkUp(i)) out.push({route: r, iface: i});
    }
    // A router's next hop that is on no connected network is looked up in the other routes (IOS "recursive static route").
    if (this.kind === "router" || this.svis) {
      const waiting = this.routes.filter(r => r.via && !r.exit && !r.out && !out.some(x => x.route === r));
      for (let found = true; found && waiting.length;) {
        found = false;
        for (const r of [...waiting]) {
          const via = ipToInt(r.via);
          const by = out.filter(x => x.route.mask && ((via & x.route.mask) >>> 0) === x.route.net && !(x.route.net === r.net && x.route.mask === r.mask))
            .sort((a, b) => b.route.prefix - a.route.prefix)[0];
          if (!by) continue;
          out.push({route: r, iface: by.iface, gw: by.gw ?? by.route.via ?? r.via});
          waiting.splice(waiting.indexOf(r), 1); found = true;
        }
      }
    }
    return out;
  }
  /** The connected subnets that OSPF, EIGRP or RIP runs on here: on the course's routers they come along when that protocol is
   *  redistributed into another. (FRRouting leaves them to `redistribute connected`; BGP's own networks are not included on either.) */
  subnetsOf(protocol) {
    const p = {ospf: this.ospf, eigrp: this.eigrp, rip: this.rip}[protocol];
    return p ? Object.values(this.ifaces).filter(i => i.ip && this.linkUp(i) && p.enabled(i.name))
      .flatMap(i => [i, ...(i.secondaries || []).filter(a => p.covers(i.name, a)).map(a => ({...a, name: i.name}))]) : [];
  }
  /** One installed route per prefix. Administrative distance breaks ties between route sources. */
  routingTable(noBgp = false) {
    const routes = new Map();
    const add = r => {
      if (!routes.has(r.cidr) || r.distance < routes.get(r.cidr).distance) routes.set(r.cidr, r);
    };
    for (const i of Object.values(this.ifaces)) if (i.ip && this.linkUp(i)) {
      for (const {net, mask, prefix} of addressList(i)) {
        const cidr = `${intToIp(net)}/${prefix}`;
        add({cidr, net, mask, prefix, iface: i.name, protocol: "connected", distance: 0, why: `connected ${cidr} on ${i.name}`});
      }
      if (i.ppp?.peer) { const c = parseCidr(`${i.ppp.peer}/32`); add({cidr: `${i.ppp.peer}/32`, net: c.net, mask: c.mask, prefix: 32, iface: i.name, protocol: "connected", distance: 0, why: `the other end of ${i.name}`}); }
    }
    for (const {route: r, iface: i, gw} of this.activeStatic()) {
      add({...r, iface: i.name, nextHop: gw ?? r.via, protocol: "static", distance: r.distance ?? 1,
        why: r.exit ? `route ${r.cidr} out ${r.exit}` : r.out ? `route ${r.cidr} via ${r.via} out ${r.out}` : `route ${r.cidr} via ${r.via}`});
    }
    if (!noBgp) for (const r of this.bgp?.fib() || []) {
      add({...r, prefix: r.len, nextHop: r.gw, protocol: "bgp", distance: r.ebgp ? 20 : 200,
        why: r.ebgp ? `BGP route ${r.cidr} via ${r.gw} (AS path ${r.asPath.join(" ") || "-"})` : `iBGP route ${r.cidr} via ${r.gw}`});
    }
    for (const r of this.ospf?.fib() || []) add({...r, prefix: r.len, nextHop: r.gw, protocol: "ospf", distance: 110,
      why: `OSPF route ${r.cidr} via ${r.gw} (cost ${r.metric})`});
    for (const r of this.eigrp?.fib() || []) add({...r, prefix: r.len, nextHop: r.gw, protocol: "eigrp", distance: r.ext ? 170 : 90,
      why: `EIGRP ${r.ext ? "external " : ""}route ${r.cidr} via ${r.gw} (metric ${r.metric})`});
    for (const r of this.rip?.fib() || []) {
      if (!this.linkUp(this.ifaces[r.iface])) continue;
      add({...r, prefix: r.len, nextHop: r.gw, protocol: "rip", distance: 120,
        why: `RIP route ${r.cidr} via ${r.gw} (metric ${r.metric})`});
    }
    return [...routes.values()];
  }
  /** Longest-prefix match over the installed routes. */
  route(dst, noBgp = false, packet = {}) {
    let best = null;
    for (const r of this.routingTable(noBgp)) if (inSubnet(dst, r.net, r.mask) && (!best || r.prefix > best.prefix)) best = r;
    if (this.ospf) for (const r of this.ospf.discardRoutes()) if (inSubnet(dst, r.net, r.mask) && (!best || r.len > best.prefix)) return null;
    if (best?.paths?.length > 1) {
      const eigrp = best.protocol === "eigrp", transport = packet.tcp || packet.udp || {};
      // OSPF keeps a connection (addresses, protocol, ports) together; EIGRP keeps a source and destination pair together (eigrp.js)
      const flow = (eigrp ? [packet.src, dst] : [packet.src, dst, packet.proto, transport.sport, transport.dport]).join("|");
      // FNV-1a with a final mix, seeded with this router's ID: related flows spread over the paths, and the next router does not repeat the choice
      const id = eigrp ? this.eigrp.routerId() : this.ospf?.routerId() ?? this.name;
      let at = flowHash(`${id}|${flow}`) % best.paths.reduce((n, p) => n + (p.share ?? 1), 0);
      const hop = best.paths.find(p => (at -= p.share ?? 1) < 0);   // a path with a larger traffic share takes more of the pairs
      return {prefix:best.prefix, iface:hop.iface, nextHop:hop.gw ?? dst,
        why: eigrp ? `EIGRP ${best.ext ? "external " : ""}route ${best.cidr} via ${hop.gw} (metric ${hop.metric})` : `OSPF route ${best.cidr} via ${hop.gw} (cost ${best.metric})`};
    }
    return best ? {prefix: best.prefix, iface: best.iface, nextHop: best.nextHop ?? dst, why: best.why} : null;
  }

  receive(ifname, f) {
    if (this.net.wireless.wired(this, ifname, f)) return;
    if (f.type === "pppoed" || f.type === "pppoes") { if (this.pppoe && !this.ifaces[ifname].adminDown && f.vlan === undefined) this.pppoe.receive(ifname, f); return; }
    if (f.type === "eapol") return this.supplicant?.receive(ifname, f);
    if (f.type === "hdlc" || f.type === "ppp") {   // a serial frame: no NIC filter (there is no MAC), unwrap and hand the IP packet up
      const i = this.ifaces[ifname];
      if (!i.serial || i.serial.encap !== f.type) { this.log("serial-drop", `${describe(f)}: ${ifname} speaks ${i.serial ? i.serial.encap.toUpperCase() : "Ethernet"}, dropped`); return; }
      if (f.ip6) return this.v6?.receive(ifname, f.ip6, null);
      if (f.ppp) return f.ppp.code === "Echo-Request" ? this.sendLcp(i, {...f.ppp, code: "Echo-Reply"}) : i.keepalive?.reply();
      return this.onIp(ifname, f.ip);
    }
    if (f.type === "lldp") { if (this.lldp && f.vlan === undefined) this.lldp.receive(ifname, f); return; }   // link-local, untagged only
    if (f.type === "cdp") { if (this.cdp && f.vlan === undefined) this.cdp.receive(ifname, f); return; }
    if (f.vlan === undefined && this.nativeSubinterfaces.length) ifname = Object.values(this.ifaces).find(s => s.parent === ifname && s.native)?.name ?? ifname;
    if (f.vlan !== undefined) {                       // 802.1Q tagged: only a subinterface for that VLAN takes it
      const sub = Object.values(this.ifaces).find(s => s.parent === ifname && s.vid === f.vlan);
      if (!sub) { this.log("vlan-drop", `${describe(f)}: tagged VLAN ${f.vlan}, no subinterface ${ifname}.${f.vlan}`); return; }
      f = {...f}; delete f.vlan; ifname = sub.name;
    }
    const i = this.ifaces[ifname];
    if (i.adminDown) return;
    if (f.dst !== i.mac && f.dst !== BROADCAST_MAC && !(this.vrrp && this.vrrp.accepts(ifname, f.dst)) && !(this.hsrp && this.hsrp.accepts(ifname, f.dst)) && !(this.v6 && f.type === "ipv6" && this.v6.joined(ifname, f.dst)) && !(f.dst === RIP_MAC && this.rip && this.rip.joined(ifname)) && !(f.dst === EIGRP_MAC && this.eigrp && this.eigrp.joined(ifname)) && !(this.ospf && ((f.dst === OSPF_ALL_SPF_MAC && this.ospf.joined(ifname, OSPF_ALL_SPF)) || (f.dst === OSPF_ALL_DR_MAC && this.ospf.joined(ifname, OSPF_ALL_DR)))) && !(this.igmpHost && f.type === "ipv4" && this.igmpHost.accepts(ifname, f.dst))) return;   // NIC filter
    if (this.dhcpClients && dhcpClientFrame(this, ifname, f)) return;   // the DHCP client of that interface (dhcp.js)
    if (f.type === "arp") return this.onArp(ifname, f.arp);
    if (f.type === "ipv4") return this.onIp(ifname, f.ip);
    if (f.type === "ipv6" && this.v6) return this.v6.receive(ifname, f.ip6, f.src);
  }

  onArp(ifname, a) {
    const i = this.ifaces[ifname];
    if (a.op === "request") {
      const own = hasAddress(i, a.tpa);
      if (!own && this.nat && this.nat.proxies(ifname, a.tpa)) {   // a static outside address: answer as if it were ours (Linux: a secondary address on the interface)
        this.learn(a.spa, a.sha, ifname);
        this.log("arp-reply", `${a.spa} asked who has ${a.tpa} (NAT static address): answering with ${i.mac}`);
        return this.send(ifname, {src: i.mac, dst: a.sha, type: "arp", arp: {op: "reply", sha: i.mac, spa: a.tpa, tha: a.sha, tpa: a.spa}});
      }
      const hg = this.hsrp && this.hsrp.masterOf(ifname, a.tpa);
      if (hg) {   // we are the active HSRP router for this address (hsrp.js)
        const mac = this.hsrp.macOf(hg);
        this.learn(a.spa, a.sha, ifname);
        this.log("arp-reply", `${a.spa} asked who has ${a.tpa} (HSRP virtual address): answering with ${mac}`);
        return this.send(ifname, {src: mac, dst: a.sha, type: "arp", arp: {op: "reply", sha: mac, spa: a.tpa, tha: a.sha, tpa: a.spa}});
      }
      const vg = this.vrrp && this.vrrp.masterOf(ifname, a.tpa);
      if (vg) {   // we are the VRRP master for this address (vrrp.js)
        const mac = this.vrrp.macOf(vg);
        this.learn(a.spa, a.sha, ifname);
        this.log("arp-reply", `${a.spa} asked who has ${a.tpa} (VRRP virtual address): answering with ${mac}`);
        return this.send(ifname, {src: mac, dst: a.sha, type: "arp", arp: {op: "reply", sha: mac, spa: a.tpa, tha: a.sha, tpa: a.spa}});
      }
      if (!own || a.spa === "0.0.0.0") { if (own) this.send(ifname, {src: i.mac, dst: a.sha, type: "arp", arp: {op: "reply", sha: i.mac, spa: a.tpa, tha: a.sha, tpa: a.spa}}); else if (this.arpGet(a.spa)) this.learn(a.spa, a.sha, ifname); return; }
      this.learn(a.spa, a.sha, ifname);
      this.log("arp-reply", `${a.spa} asked who has ${a.tpa}: answering with ${i.mac}`);
      this.send(ifname, {src: i.mac, dst: a.sha, type: "arp", arp: {op: "reply", sha: i.mac, spa: a.tpa, tha: a.sha, tpa: a.spa}});
    } else if (a.op === "reply" && (hasAddress(i, a.tpa) || this.owns(a.tpa) || (this.nat && this.nat.proxies(ifname, a.tpa)))) {
      this.dhcpProbes?.get(a.spa)?.(a.sha);   // the DHCP server was asking whether this address is in use (dhcp.js)
      this.learn(a.spa, a.sha, ifname, true);   // an answer to our own request
    }
  }
  /** confirmed: the address answered us. Anything else (its own request, an announcement) leaves an unchanged entry in the state it has. */
  learn(ip, mac, ifname, confirmed = false) {
    let e = this.arp.get(ip);
    if (confirmed || !e || e.mac !== mac || e.iface !== ifname) this.arp.set(ip, e = {mac, iface: ifname, ...(confirmed ? {confirmed: this.net.time} : {})});
    e.at = this.net.time;
    const p = this.pending.get(ip);
    if (p) {
      this.pending.delete(ip);
      this.log("arp-resolved", `ARP found ${mac} for ${ip}. Sending the waiting traffic on ${ifname}.`);
      for (const pkt of p.frames) this.frameOut(ifname, mac, pkt);
      this.arpUsed(ip, e, p.spa);
    }
  }
  /** The entry for `ip`, or nothing. A router's entries are dropped when the interface's arp timeout runs out. */
  arpGet(ip) {
    const e = this.arp.get(ip);
    if (e && this.kind === "router") {
      const timeout = this.arpTimeout[e.iface] ?? ARP_TIMEOUT;
      if (timeout && this.net.time - e.at >= timeout) { this.arp.delete(ip); return undefined; }
    }
    return e;
  }
  /** The ARP table as it stands: [[ip, entry]]. */
  arpEntries() { return [...this.arp.keys()].flatMap(ip => { const e = this.arpGet(ip); return e ? [[ip, e]] : []; }); }
  /** Linux's state of a host's or server's entry ("reachable", "stale", "delay", "probe"); a router has none. */
  neighborState(ip) { const e = this.arp.get(ip); return e && this.kind !== "router" ? nudState(this.net, e) : undefined; }
  /** A host or server sent something to this entry: check it if it is old (neigh.js). Routers only age theirs. */
  arpUsed(ip, e, spa) {
    if (this.kind === "router") return;
    nudUsed(this.net, e, () => this.arp.get(ip), () => {
      const i = this.ifaces[e.iface];
      this.log("arp-request", `is ${ip} still at ${e.mac}? asking that address only`);
      this.send(e.iface, {src: i.mac, dst: e.mac, type: "arp", arp: {op: "request", sha: i.mac, spa: spa ?? i.ip, tha: "00:00:00:00:00:00", tpa: ip}});
    }, () => { this.arp.delete(ip); this.log("arp-failed", `no answer from ${ip} at ${e.mac}: forgetting it`); });
  }
  /** Something above ARP showed the way to `ip` still works (TCP acknowledged new data; Linux dst_confirm). */
  confirmNeighbor(ip) {
    if (ip.includes(":")) { this.v6?.confirmNeighbor(ip); return; }
    if (this.kind === "router") return;
    const r = this.route(ip), e = r && this.arp.get(r.nextHop);
    if (e && e.iface === r.iface) e.confirmed = this.net.time;
  }

  onIp(ifname, p, decrypted = false) {
    if (this.net.logbus) this.net.logbus.packet(this, "rcvd", ifname, p);
    if (p.proto === "igmp") { this.igmpHost?.receive(ifname, p); return; }
    if (!decrypted && this.acl && !this.aclAllows("in", ifname, p)) return;
    if (!decrypted && this.qos && !(p = this.qos.ingress(ifname, p))) return;
    if (this.firewall && !this.firewall.ingress(ifname, p)) return;
    if (!decrypted && this.ipsec && !this.ipsec.admit(ifname, p)) return;
    let ct = null;
    if (this.nat) ({p, ct} = this.nat.pre(ifname, p));
    if (this.owns(p.dst) || p.dst === "255.255.255.255" || this.igmpHost?.joined(ifname, p.dst)) return this.deliver(ifname, p, decrypted);
    if (p.dst === OSPF_ALL_SPF || p.dst === OSPF_ALL_DR) { if (this.ospf && this.ospf.joined(ifname, p.dst)) this.ospf.receive(ifname, p); return; }   // link-local multicast: never routed
    if (p.dst === VRRP_GROUP) { if (this.vrrp && this.vrrp.joined(ifname)) this.deliver(ifname, p); return; }   // link-local multicast: never routed
    if (p.dst === EIGRP_GROUP) { if (this.eigrp && this.eigrp.joined(ifname)) this.eigrp.receive(ifname, p); return; }   // link-local multicast: never routed
    if (p.dst === HSRP_GROUP_V1 || p.dst === HSRP_GROUP_V2) { if (this.hsrp && this.hsrp.joined(ifname, p.dst)) this.deliver(ifname, p); return; }   // link-local multicast: never routed
    if (p.dst === RIP_GROUP) { if (this.rip && this.rip.joined(ifname)) this.deliver(ifname, p); return; }   // link-local multicast: never routed
    if (!this.forwarding) { this.log("drop", `${describe({type: "ipv4", ip: p})}: not for me and I don't route`); return; }
    if (p.ttl <= 1) { this.log("ttl-expired", `${describe({type: "ipv4", ip: p})}: TTL ran out here`); return this.icmpError(p, 11, 0); }
    const r = this.route(p.dst,false,p);
    if (!r) { this.log("no-route", `no route to ${p.dst}`); return this.icmpError(p, 3, 0); }
    if (this.acl && !this.aclAllows("out", r.iface, p)) return;
    if (this.firewall && !this.firewall.forward(ifname, r.iface, p)) return;
    this.log("route", `${p.src} → ${p.dst}: ${r.why} (TTL ${p.ttl} → ${p.ttl - 1})`);
    if (this.net.logbus) this.net.logbus.packet(this, "fwd", r.iface, p);
    if (this.management?.flow) flowSee(this, ifname, r.iface, p);
    // Linux refuses a packet too big for the way out before it translates it, so the sender hears about its own address
    const out = this.ifaces[r.iface];
    if (out?.ppp?.up && p.df && ipLength(p) > this.pppoe.mtuOf(out)) {
      this.log("drop", `${p.src} → ${p.dst}: ${ipLength(p)} bytes do not fit the ${this.pppoe.mtuOf(out)}-byte MTU of ${r.iface} and the packet may not be fragmented`);
      return this.icmpError(p, 3, 4, null, {mtu: this.pppoe.mtuOf(out)});
    }
    if (this.nat) { const q = this.nat.post(ct, ifname, r.iface, p, r.nextHop); if (!q) return this.icmpError(p, 3, 1); p = q; }   // null: no pool address left for this host (nat.js)
    this.out(r, {...p, ttl: p.ttl - 1}, true);
  }

  /** Access lists (acl.js): false after dropping the packet and answering the sender with ICMP administratively prohibited. */
  aclAllows(dir, ifname, p) {
    const v = this.acl.check(dir, ifname, p);
    if (v.log) this.logAclMatch(v, p);
    if (v.permit) return true;
    this.log("acl-deny", `${describe({type: "ipv4", ip: p})}: ${v.list} ${dir} on ${ifname} ${v.rule === -1 ? "implicit deny" : `denied by rule ${v.seq}`}`);
    this.icmpError(p, ACL_REJECT.type, ACL_REJECT.code);
    return false;
  }

  /** A rule with `log` matched: one message for each new conversation, and again when it is still going five minutes later. */
  logAclMatch(v, p) {
    const port = p.tcp || p.udp, end = (ip, n) => `${ip}${n === undefined ? "" : "(" + n + ")"}`;
    const what = `list ${v.list} ${v.permit ? "permitted" : "denied"} ${p.proto} ${end(p.src, port?.sport)} -> ${end(p.dst, port?.dport)}${p.proto === "icmp" ? ` (type ${p.icmp.type}, code ${p.icmp.code})` : ""}`;
    const seen = this.aclLogged ||= new Map();
    if (seen.has(what) && this.net.time - seen.get(what) < 300) return;
    seen.set(what, this.net.time);
    this.log("acl-log", what);
  }

  deliver(ifname, p, decrypted = false) {
    if (p.frag && !(p = this.reassemble(p))) return;
    if (!hostFirewallPasses(this, p, "in")) return;
    this.net._local(this, p);
    if (p.proto === "udp" && this.igmpHost?.joined(ifname, p.dst)) { const got = this.groupReceived ||= {}; got[p.dst] = (got[p.dst] || 0) + 1; }
    if (p.proto === "icmp" && p.icmp.type === 0) this.dhcpProbes?.get(p.src)?.();
    if (p.proto === "icmp" && this.net.logbus) this.net.logbus.packet(this, "icmp-rx", ifname, p);
    if (p.proto === "icmp" && p.icmp.type === 8) {
      this.log("echo-reply", `answering ping from ${p.src}`);
      return this.sendIp({src: p.dst, dst: p.src, ttl: 64, proto: "icmp", icmp: {type: 0, code: 0, id: p.icmp.id, seq: p.icmp.seq, ...(p.icmp.size !== undefined ? {size: p.icmp.size} : {})}});   // the answer is as long as the question
    }
    if (p.proto === "icmp" && p.icmp.type === 3) tcpIcmpError(this, p);
    if (p.proto === "vrrp") { if (this.vrrp) this.vrrp.receive(ifname, p); return; }
    if (p.proto === "hsrp") { if (this.hsrp) this.hsrp.receive(ifname, p); return; }
    if (p.proto === "ospf") { if (this.ospf) this.ospf.receive(ifname, p); return; }
    if (p.proto === "eigrp") { if (this.eigrp) this.eigrp.receive(ifname, p); return; }
    if (p.proto === "gre") return this.tunnels ? this.tunnels.receive(p, decrypted) : this.icmpError(p, 3, 2, p.dst);
    if (p.proto === "esp") return this.ipsec ? this.ipsec.receive(ifname, p) : this.icmpError(p, 3, 2, p.dst);
    if (p.proto === "udp" && p.udp.dport === IKE_PORT && this.ipsec?.enabled) return this.ipsec.ikeInput(ifname, p);
    if (p.proto === "tcp") return tcpInput(this, p);
    if (p.proto === "udp") {
      const handler = this.udpHandlers.get(p.udp.dport);
      if (handler) return handler(p.udp.payload, p);
      if (this.sockets.has(p.udp.dport)) return;   // an app is waiting on this port
      if (discarded(p)) return;
      if (p.udp.dport === RIP_PORT && this.rip) return this.rip.receive(ifname, p);
      const svc = this.udpService(p.udp.dport);
      if (!svc && (p.dst === "255.255.255.255" || isMulticastIp(p.dst))) return;   // no ICMP errors for broadcasts or multicast
      if (!svc) { this.log("port-closed", `nothing listens on UDP ${p.udp.dport}`); return this.icmpError(p, 3, 3, p.dst); }
      const reply = svc(p.udp.payload, p, ifname);
      if (reply !== undefined) this.sendIp({src: p.dst, dst: p.src, ttl: 64, proto: "udp", udp: {sport: p.udp.dport, dport: p.udp.sport, payload: reply, ...(reply && reply.wireSize ? {size: reply.wireSize} : {})}});
    }
  }
  /** Collect the fragments of a packet (gre.js cuts them): the whole packet once every byte is here, else null. */
  reassemble(p) {
    const key = `${p.src}|${p.dst}|${p.frag.id}`, all = (this.fragments ||= new Map());
    if (!all.has(key)) this.net._after(30, () => all.delete(key), true);
    const got = all.get(key) || new Map(); all.set(key, got);
    got.set(p.frag.offset, p.frag.bytes);
    if ([...got.values()].reduce((a, b) => a + b, 0) < p.frag.total) return null;
    all.delete(key);
    const {frag, ...whole} = p;
    return whole;
  }
  udpService(port) {
    const managed = netmgmtService(this, port); if (managed) return managed;
    if (port === RADIUS_PORT && this.services.radius) return (payload, ip) => {
      const radius = this.owns(ip.dst) && radiusReply(this.services.radius, ip.src, payload?.radius);
      if (radius) return {radius, wireSize: radius.length};
    };
    if (port === RADIUS_ACCT_PORT && this.services.radius) return (payload, ip) => {
      const got = this.owns(ip.dst) && radiusAccounting(this.services.radius, ip.src, payload?.radius);
      if (!got) return;
      this.recordAccounting({user: got.user, action: got.action, client: ip.src, protocol: "RADIUS"});
      return {radius: got.reply, wireSize: got.reply.length};
    };
    if (port === TFTP_PORT && tftpEnabled(this.services.tftp)) return (_, ip) => { if (this.owns(ip.dst)) tftpServerRequest(this, ip); };
    if (port === 67 && !this.dhcpDisabled && (this.services.dhcp || this.services.dhcpRelay)) return dhcpPort67(this);
    if (port === 53 && this.services.dns) return payload => { const reply = respond(this.services, payload);
      this.log("dns", `query ${payload.q}${reply.type === "A" ? "" : ` type ${reply.type}`} → ${reply.answers.length ? reply.a ?? reply.answers[0] : "not found"}`); return reply; };
    if (port === 514 && this.services.syslog) return payload => { (this.syslogLog ||= []).push(String(payload)); this.log("syslog", `received: ${payload}`); };
    if (port === 123 && this.services.ntp) return this._ntpd ||= ntpServer(this, this.services.ntp);
    return this.services.udp && this.services.udp[port];
  }

  /** What `aaa accounting` sent to this server, newest last. */
  recordAccounting(entry) {
    const log = this.accountingLog ||= [];
    log.push({time: deviceTime(this, this.net.time), ...entry});
    if (log.length > 200) log.shift();
  }

  /** What this node's DNS service answers for a name and a record type (names are case-insensitive, a trailing dot is ignored). */
  dnsAnswer(q, type = "A") { return respond(this.services, {q, type}); }
  /** The DNS servers this node asks, in order: the configured one (nameServer), then the ones its DHCP leases named. */
  nameServers() {
    const out = this.nameServer ? [this.nameServer] : [];
    for (const i of Object.values(this.ifaces)) if (i.ip && i.dhcpLease && i.dhcpLease.dns && !out.includes(i.dhcpLease.dns)) out.push(i.dhcpLease.dns);
    return out;
  }

  icmpError(orig, type, code, src = null, extra = {}) {
    if (orig.proto === "icmp" && ![0, 8].includes(orig.icmp.type)) return;   // never an error about an error
    const back = this.route(orig.src); if (!back) return;
    const from = src || sourceFor(this.ifaces[back.iface], back.nextHop);
    const error = {src: from, dst: orig.src, ttl: 64, proto: "icmp",
      icmp: {type, code, ...extra, orig: {src: orig.src, dst: orig.dst, proto: orig.proto, id: orig.icmp?.id, seq: orig.icmp?.seq, sport: orig.udp?.sport ?? orig.tcp?.sport, dport: orig.udp?.dport ?? orig.tcp?.dport}}};
    if (this.owns(orig.src)) return this.net._after(0, () => this.deliver(back.iface, error));   // this device sent the packet itself
    this.sendIp(error);
  }

  /** Originate a packet from this node. Returns false if there is no route. */
  sendIp(p) {
    // debug output names the packet as it leaves, so it is written once the source address is chosen
    const logged = q => { if (this.net.logbus && !this.net.logbus.silent) { this.net.logbus.packet(this, "sent", null, q); if (q.proto === "icmp") this.net.logbus.packet(this, "icmp-tx", null, q); } };
    if (p.dst === "255.255.255.255") {   // limited broadcast: out the first addressed interface (a Linux socket bound to that device), no route or ARP
      const i = Object.values(this.ifaces).find(x => x.ip && x.link); if (!i) return false;
      if (!hostFirewallPasses(this, {...p, src: p.src || i.ip}, "out")) return true;   // dropped without a word, not "no route"
      logged({...p, src: p.src || i.ip});
      this.send(i.name, {src: i.mac, dst: BROADCAST_MAC, type: "ipv4", ip: {...p, src: p.src || i.ip}}); return true;
    }
    const r = this.route(p.dst,false,p);
    if (!r) { this.log("no-route", `no route to ${p.dst}`); return false; }
    if (!p.src) p = {...p, src: sourceFor(this.ifaces[r.iface], r.nextHop)};
    if (!hostFirewallPasses(this, p, "out")) return true;
    logged(p);
    this.out(r, p, false);
    return true;
  }
  out(r, p, forwarded) {
    if (this.ipsec && this.ipsec.outbound(r, p)) return;   // a crypto map takes it (ipsec.js): after NAT, as on real routers
    if (this.ifaces[r.iface].serial || this.ifaces[r.iface].tunnel || this.ifaces[r.iface].ppp) return this.send(r.iface, {type: "ipv4", ip: p});   // point-to-point: no ARP, the other end is the next hop
    // The ARP request names the packet's own source address when it is one of ours (Linux arp_announce 0), else the
    // address of the outgoing interface: a relay sending from its client-side address asks "who-has X tell <that address>".
    const spa = () => p.src && ((!forwarded && this.owns(p.src)) || (this.nat && this.nat.proxies(r.iface, p.src))) ? p.src : sourceFor(this.ifaces[r.iface], r.nextHop);   // a NAT static outside address counts as ours
    const e = this.arpGet(r.nextHop);
    if (e && e.iface === r.iface) {
      this.frameOut(r.iface, e.mac, p);
      if (this.kind !== "router") this.arpUsed(r.nextHop, e, spa());
      return;
    }
    let q = this.pending.get(r.nextHop);
    if (q) { q.frames.push(p); return; }
    q = {iface: r.iface, frames: [p], tries: 0, forwarded, spa: spa()};
    this.pending.set(r.nextHop, q);
    this.arpRequest(r.nextHop, q);
  }
  /** A PC or server joins or leaves a multicast group, or sends datagrams to one (igmp.js). */
  joinGroup(ifname, group) { return hostIgmp(this).join(ifname, group); }
  leaveGroup(ifname, group) { return !!this.igmpHost?.leave(ifname, group); }
  sendGroup(ifname, group, opts = {}) { return sendMulticast(this, ifname, group, {...opts, allow: p => hostFirewallPasses(this, p, "out")}); }
  arpRequest(ip, q) {
    if (this.pending.get(ip) !== q) return;
    if (q.tries >= 3) {
      this.pending.delete(ip); this.log("arp-failed", `no answer for ${ip} after 3 tries: dropping ${q.frames.length} packet(s)`);
      for (const p of q.frames) if (q.forwarded) this.icmpError(p, 3, 1);
      return;
    }
    q.tries++;
    const i = this.ifaces[q.iface];
    this.log("arp-request", `who has ${ip}? (try ${q.tries})`);
    this.send(q.iface, {src: i.mac, dst: BROADCAST_MAC, type: "arp", arp: {op: "request", sha: i.mac, spa: q.spa ?? i.ip, tha: "00:00:00:00:00:00", tpa: ip}});
    this.net._after(1.0, () => this.arpRequest(ip, q));
  }
  frameOut(ifname, mac, p) { this.send(ifname, {src: this.ifaces[ifname].mac, dst: mac, type: "ipv4", ip: p}); }
}

/** Give a device's interfaces their further addresses (spec key `secondary`: {interface: ["a.b.c.d/len"]}). */
export function setSecondaries(node, secondary = {}) {
  for (const i of Object.values(node.ifaces)) {
    const list = secondary[i.name]?.map(c => (a => ({ip: a.ip, prefix: a.prefix, net: a.net, mask: a.mask}))(parseCidr(c)));
    if (list?.length) i.secondaries = list; else delete i.secondaries;
  }
}

const Phone = phoneClass(IpNode);   // phone.js
const {Modem, Cloud} = makeBoxes(Device);   // wan.js

export class Network {
  streamServices(node, port) {
    if (port === 21 && node.services.ftp) return acceptFtp;
    return (node.services.mail && mailListener(port)) || (port === TACACS_PORT && node.services.tacacs && tacacsListener(node)) || streamServices(node, port);
  }
  constructor() {
    this.nodes = new Map(); this.links = []; this.consoles = []; this.time = 0; this.q = new Heap(); this.seq = 0; this.macN = 0;
    this.wireless = new Wireless(this); this.medium = new Medium(this);
    this.power = new Power(this); this.cut = new Set();
    this.live = 0; this.quiet = 0; this.started = false; this.counters = new Map(); this.trace = []; this.traceLimit = 50000; this.events = 0; this.listeners = new Set(); this.taps = new Set();
  }
  /** this.consoles: [{from, to}], the spec's console cables (they carry no frames) */
  _mac(bssBlock) {
    if (!bssBlock) {
      const mac = macFor(++this.macN);
      return this.reserved?.has(mac) && !this.buildingPhone ? this._mac() : mac;   // a stored address is nobody else's
    }
    let base = this.macN + 1;
    if ((base & 255) > 239) base += 256 - (base & 255);
    while (this.reserved && Array.from({length: 17}, (_, i) => macFor(base + i)).some(mac => this.reserved.has(mac))) base += 32 - (base & 31);
    this.macN = base + 16;
    return macFor(base);
  }
  _add(node) { if (this.nodes.has(node.name)) throw new Error(`duplicate device ${node.name}`); this.nodes.set(node.name, node); return node; }
  addSwitch(name, opts) { return this._add(new Switch(this, name, opts)); }
  addRouter(name, opts) { return this._add(new IpNode(this, name, "router", opts)); }
  addHost(name, opts) { return this._add(new IpNode(this, name, "host", opts)); }
  addHub(name, opts) { return this._add(new Hub(this, name, opts)); }
  addModem(name, opts) { return this._add(new Modem(this, name, opts)); }
  addCloud(name, opts) { return this._add(new Cloud(this, name, opts)); }
  addPhone(name, opts) { return this._add(new Phone(this, name, opts)); }   // an IP phone (phone.js): a host with the model IP-PHONE
  addServer(name, opts) { return this._add(new IpNode(this, name, "server", opts)); }
  node(name) { const n = this.nodes.get(name) || this.aliases?.get(name); if (!n) throw new Error(`no device ${name}`); return n; }

  /** link("R1:eth0", "SW1:p1", {delay}) — switch ports are created on demand. */
  link(aRef, bRef, {delay = 0.001} = {}) {
    const end = ref => { const [n, i] = ref.split(":"); const node = this.node(n);
      const iface = node.ifaces[i] || (node.kind === "switch" ? node.addIface(i) : null);
      if (iface?.media === "wireless") throw new Error("A wireless interface cannot take a cable");
      if (!iface) throw new Error(`${n} has no interface ${i}`); if (iface.link) throw new Error(`${ref} is already cabled`); return iface; };
    const a = end(aRef), b = end(bRef);
    // cable: what the spec says ("auto" by default); media: copper | fiber | serial; reason: why the link is down from the start (wrong cable, serial line protocol), else null; serial/speed: cable.js
    const l = {id: this.links.length, a, b, delay, up: true, name: `${aRef}—${bRef}`, cable: "auto", media: "copper", reason: null, serial: null, speed: null};
    a.link = b.link = l; a.peer = b; b.peer = a; this.links.push(l); return l;
  }
  /** A cable is pulled or plugged back (or a port taken down and brought back); a PoE port follows. Returns false when the port has no
   *  cable, as when a scripted event names a cable deleted since. */
  setLink(aRef, up) {
    const [n, i] = aRef.split(":"), link = this.node(n).ifaces[i]?.link;
    if (!link) return false;
    link.pulled = !up;
    if (!up) link.generation = (link.generation || 0) + 1;   // a frame still on a pulled cable never arrives
    this._setLink(aRef, up);
    this.syncPower();
    return true;
  }
  /** Power over Ethernet (poe.js): decide again who is powered, when this network has any of it. */
  syncPower() { if (this.power.active) this.syncAdmin(this.cut, true); }
  _setLink(aRef, up) {
    const [n, i] = aRef.split(":"); const iface = this.node(n).ifaces[i]; const l = iface.link;
    const next = l.reason || l.a.node.unpowered || l.b.node.unpowered ? false : up, was = l.up;
    l.requestedUp = up; l.up = next;
    linkTraps(this, l, was); if (this.logbus) this.logbus.linkState(l, was);   // logbus.js: link and line-protocol messages   // a link that is down because of its cable or its serial line stays down until the spec changes
    for (const e of [iface, iface.peer]) this._forDevice(e.node, () => e.node.linkChange(e.name, l.up));   // switches running STP react to carrier
  }
  /** Hold cables down for what the administrator did: a cable in `cut` (Studio, unplugged), or an end whose interface is `shutdown` in the spec.
   *  Only cables whose held state changes are touched (a port that port security err-disabled stays down). `notify` tells the devices
   *  (a running network); without it the state is set silently (a network not started yet). */
  syncAdmin(cut = new Set(), notify = false) {
    this.cut = cut;
    if (this.syncing) { this.again = true; return; }
    this.syncing = true;
    do {
      this.again = false;
      this.power.update(cut);
      const booted = this.power.boot();   // before their cables come up, so they hear the carrier
      for (const l of this.links) {
        for (const e of [l.a, l.b]) if (e.adminDown) e.node.adminShutdown?.(e.name);   // shutdown clears an err-disable: no shutdown then starts clean
        const held = cut.has(l.id) || !!l.a.adminDown || !!l.b.adminDown || !!l.a.node.unpowered || !!l.b.node.unpowered;
        if (!!l.held === held) continue;
        l.held = held;
        // Unplugged or without power: what was on the cable is lost. (A `shutdown` lets the device's last words out, as its tests expect.)
        if (held && (cut.has(l.id) || l.a.node.unpowered || l.b.node.unpowered)) l.generation = (l.generation || 0) + 1;
        if (!held) l.pulled = false;
        const down = held || [l.a, l.b].some(e => e.node.errdisabled && [...e.node.errdisabled.keys()].some(p => e.node._cables(p).includes(e.name)));   // an err-disabled port stays down
        if (notify) this._setLink(`${l.a.node.name}:${l.a.name}`, !down);
        else if (down) { l.requestedUp = false; l.up = false; } else { l.requestedUp = true; l.up = !l.reason; }
      }
      if (this.power.kill() || booted) this.wireless.sync(this.spec);
    } while (this.again);
    this.syncing = false;
  }
  /** Every cable's state for a front end: [{index, name, a, b, cable, media, up, reason, speed, serial}]. `up` is false for a cut cable and for a
   *  wrong cable (then `reason` says why); `speed` is bits/s when the cable limits it (fiber, serial), else null. */
  /** Why an end of a cable is down when storm control shut it, for the map; null otherwise. */
  _stormShut(l) {
    for (const end of [l.a, l.b]) {
      const sw = end.node, port = sw.memberOf?.get(end.name)?.name ?? end.name;
      if (sw.errdisabled?.get(port)?.cause === "storm-control") return `storm control shut down ${sw.name} ${port}: too many broadcasts`;
    }
    return null;
  }
  linkStatus() { return this.links.map(l => ({...(isHalf(l) ? {half: true} : {}), index: l.id, name: l.name, a: `${l.a.node.name}:${l.a.name}`, b: `${l.b.node.name}:${l.b.name}`, cable: l.cable, media: l.media, up: l.up !== false && !l.a.serial?.dead && !l.b.serial?.dead, reason: l.reason ?? this._stormShut(l) ?? (l.a.serial?.dead || l.b.serial?.dead ? "line protocol down: no answer to keepalives from the other end" : [l.a.node, l.b.node].filter(n => n.unpowered).map(n => this.spec?.nodes.find(x => x.name === n.name)?.bootMonitor ? `${n.name} is in the boot monitor` : `${n.name} has no power`)[0] || null), speed: l.speed, serial: l.serial, ...(l.facts ? {facts: l.facts} : {})})); }

  _transmit(node, ifname, frame) {
    const i = node.ifaces[ifname]; const l = i.link;
    if (node.retired || !l || !l.up) return;
    const generation = l.generation;
    let cls;
    if (node.qos) {
      const out = node.qos.egress(ifname, frame);
      if (!out) return;
      ({frame, cls} = out);
    }
    if (i.shaper) {
      const cause = this._cause();
      return i.shaper.enqueue(this, frame, f => {   // a queued frame leaves later: it is still the work of what queued it
        if (l.generation !== generation || (cls && !l.up)) return false;
        const before = this.cause; this.cause = {...cause, t: this.time};
        try {
          if (cls) { let now = node; while (now.successor) now = now.successor; this._forDevice(now, () => this._wire(now, ifname, f)); }   // the device may have been reconfigured while the frame waited
          else this._wire(node, ifname, f);
        } finally { this.cause = before; }
      }, node.name, cls);   // link.js
    }
    this._wire(node, ifname, frame);
  }
  /** `tx`: the transmission this frame is part of on a half-duplex cable (duplex.js); hubs repeat within the same one. */
  _wire(node, ifname, frame, tx) {
    const i = node.ifaces[ifname]; const l = i.link;
    if (!l || !l.up) return;
    if (node.kind === "hub") tx = this.repeating;
    else if (!tx && isHalf(l)) return this.medium.send(node, ifname, frame);
    const key = `${node.name}:${ifname}>${i.peer.node.name}:${i.peer.name}`;
    this.counters.set(key, (this.counters.get(key) || 0) + 1);
    const peer = i.peer;
    const octets = countSent(this, node, ifname, frame);   // the far end counts the same frame: measured once
    // Mirror only frames that made it through the egress queue onto a cable.
    if (node.mirrorOut?.size) {
      node._mirror(node.mirrorOut, ifname, frame, "sends");
      const channel = node.memberOf.get(ifname);
      if (channel && frame.type !== "lacpdu" && frame.type !== "pagp") node._mirror(node.mirrorOut, channel.name, frame, "sends");
    }
    if (this.taps) for (const t of this.taps) t(node, ifname, frame, undefined, tx);
    if (this.dropOnce) {   // the `dropOnce` action: the cable carries the frame, the far end loses it (Linux: an nft ingress rule on the peer's device)
      const r = this.dropOnce.find(x => !x.done && x.cable === `${node.name}:${ifname}`);
      const packet = frame.ip6 ?? frame.ip;
      if (r && packet?.proto === "tcp" && packet.tcp.len > 0 && ++r.seen === r.n) { r.done = true; this.log(i.peer.node.name, "drop-once", `TCP segment ${r.n} with payload from ${r.cable} dropped on arrival`); return; }
    }
    if (this.dropSynAck?.has(`${node.name}:${ifname}`) && frame.ip?.proto === "tcp" && frame.ip.tcp.flags === "SA") {   // the `dropSynAck` action: every one is lost the same way
      this.log(i.peer.node.name, "drop-synack", `TCP SYN+ACK from ${node.name}:${ifname} dropped on arrival`); return;
    }
    const generation = l.generation;
    // A damaged frame is not delivered. A frame cannot arrive before its last bit has left, which matters only on a slow half-duplex cable.
    this._after(tx && node.kind !== "hub" ? Math.max(l.delay, tx.time) : l.delay, () => {
      if (tx?.lost || l.generation !== generation || peer.node.retired) return;
      countReceived(this, peer.node, peer.name, octets);
      this._arrival(frame, peer.node.name, peer.name);
      const before = this.repeating; this.repeating = tx;
      try { this._forDevice(peer.node, () => peer.node.receive(peer.name, frame)); } finally { this.repeating = before; }
    });
  }
  /** `touched`, when a front end sets it to a Set, collects the names of the devices whose code has run (undefined: code of no one device).
   *  daemon events (protocol timers) don't keep run() going when nothing else is pending. */
  _forDevice(node, fn) {
    const previous = this.timerOwner; this.timerOwner = node;
    this.touched?.add(node?.name);
    try { return fn(); } finally {   // and again after: a handler may change its own tables after the last frame it sent
      this.timerOwner = previous;
      this.touched?.add(node?.name);
      if (previous) this.touched?.add(previous.name);
    }
  }
  /** quiet: a timer that settle() does not count as something still pending (neigh.js). */
  _after(dt, fn, daemon = false, quiet = false) {
    if (!daemon) this.live++;
    if (quiet) this.quiet++;
    this.q.push({t: this.time + dt, seq: ++this.seq, fn, daemon, quiet, owner: this.timerOwner});
  }
  /** What is being done right now: one record per event, so that a front end can put a decision on the frame it was made for. It holds the frame
   *  that arrived (`frame`, `at`) when the event is a delivery, the decisions logged so far (`notes`) and the frames sent so far (`sent`). Filled in
   *  by the front end; the engine itself never reads it. Work started outside the queue (an action) shares a record until time moves. */
  _cause() { return this.cause?.t === this.time ? this.cause : (this.cause = {t: this.time, notes: [], sent: []}); }
  _arrival(frame, node, ifname) { const c = this._cause(); c.frame = frame; c.at = `${node}:${ifname}`; }
  _start() { if (this.started) return; this.started = true; for (const n of this.nodes.values()) { if (n.unpowered) n.off = true; else this._forDevice(n, () => n.start()); } this.power.flush(); this.wireless.refresh(); }

  _local(node, p) { for (const fn of this.listeners) fn(node, p); }
  log(node, event, detail) { if (this.trace.length < this.traceLimit) this.trace.push({t: this.time, node, event, detail}); if (this.logbus) this.logbus.onTrace(node, event, detail); }

  /** Process events until `until` (seconds), the queue empties, or `stop()` returns true. */
  run(until = Infinity, stop = null, maxEvents = 5e6, pad = true) {
    let n = 0; this._start();
    while (this.q.size && this.q.peek().t <= until && (until !== Infinity || this.live > 0)) {
      const e = this.q.pop(); this.time = e.t; if (!e.daemon) this.live--; if (e.quiet) this.quiet--; this.cause = null; if (!e.owner?.retired) this._forDevice(e.owner, e.fn); this.cause = null; this.events++;
      if (++n >= maxEvents) throw Object.assign(new Error("event limit reached (a loop that never ends?)"), {code: "EVENT_LIMIT"});   // a storm, not a fault in the simulator
      if (stop && stop()) return true;
    }
    if (until !== Infinity && this.time < until && (pad ? (!this.q.size || this.q.peek().t > until) : this.q.size === this.quiet)) this.time = until;   // pad: land on `until` even with timers pending (settle() does not: it only lets traffic finish)
    return stop ? !!stop() : true;
  }
  /** Process exactly one pending event (a frame arriving, a protocol timer): what Simulation mode's forward button does. Returns its time, or null when nothing is pending. */
  stepEvent() {
    this._start();
    if (!this.q.size) return null;
    const e = this.q.pop(); this.time = Math.max(this.time, e.t); if (!e.daemon) this.live--; if (e.quiet) this.quiet--;
    this.cause = null; if (!e.owner?.retired) this._forDevice(e.owner, e.fn); this.cause = null;
    this.events++; return e.t;
  }
  /** Time of the next pending event, or null. */
  nextEventTime() { return this.q.size ? this.q.peek().t : null; }
  /** A broadcast storm never goes quiet, so work that waits on the network gives up after this many events. Only on a network with a loop
   *  (storm.js): without one, traffic is ordinary load however heavy, and nothing is cut short. */
  stormBudget() { return 8000 + 200 * this.links.length; }
  /** A test for `run`'s `stop`: true once the budget is used up and there is a loop. Only where someone is waiting at a screen (`stormBound`:
   *  Studio, a console, Check my work); a scripted run from a file plays the storm out. */
  stormGuard() {
    if (!this.stormBound) return () => false;
    const budget = this.stormBudget(); let next = this.events + budget;
    return () => this.events >= next && (next += budget, hasLoop(this));
  }
  /** Run until `done()` or `until`, for an answer to something that was sent. True when a storm ended the wait first. */
  waitFor(until, done) {
    const busy = this.stormGuard(); let gaveUp = false;
    this.run(until, () => done() || (gaveUp ||= busy()));
    return gaveUp && !done();
  }
  /** Let every frame in flight land (bounded so loops can't hang). */
  settle(maxSeconds = 3) { this.run(this.time + maxSeconds, this.stormGuard(), 5e6, false); }
  flushCaches() { for (const n of this.nodes.values()) n.flush(); }
  snapshot() { return new Map(this.counters); }
  diff(before) { const d = {}; for (const [k, v] of this.counters) { const x = v - (before.get(k) || 0); if (x) d[k] = x; } return d; }

  /** Rebuild only the rebooting device. The rest of the event queue and topology keep running. */
  reload(name, startup, validate) {
    const old = this.node(name);
    name = old.name;
    const index = this.spec.nodes.findIndex(n => n.name === name), running = this.spec.nodes[index];
    const saved = startup !== undefined ? startup : Object.hasOwn(running, "startupConfig") ?
      running.startupConfig : captureStartup(this.spec, name);
    const boot = bootSpec(this.spec, name, saved ?? {node: factoryNode(running, this.spec.links)});
    const problems = validate?.(boot).errors;
    if (problems?.length) throw new Error(`Cannot boot the saved configuration: ${problems[0].message}`);
    const template = Network.fromSpec(boot);
    const config = boot.nodes[index], next = template.node(config.name);
    const links = [...new Map(Object.values(old.ifaces).filter(i => i.link && !i.channel).map(i => [i.link.id, i])).values()];   // (a port-channel is not a cable)
    const up = new Set(links.filter(i => i.link.requestedUp !== false).map(i => i.link.id));

    this._start();
    for (const iface of links) {
      const wasUp = iface.link.up;
      iface.link.generation = (iface.link.generation || 0) + 1;
      this._setLink(`${name}:${iface.name}`, false);
      if (wasUp) this.log(name, "link-down", `${iface.name} lost carrier for reload`);
    }
    this.wireless.suspend(old);
    this.run(this.time + 1);
    forgetCounters(this, name);
    old.retired = true;
    if (old.l3) old.l3.retired = true;

    next.net = this;
    next.bootTime = this.time;
    for (const unit of [next.stp, next.guard, next.dtp, next.cdp, next.vtp, next.ospf, next.bgp, next.eigrp, next.rip, next.ripng, next.ospf6, next.vrrp, next.hsrp, next.lldp, ...(next.channels?.values() || []), ...l3Units(next)])
      if (unit) unit.net = this;
    if (!next.macs && !next.storedMac) for (const iface of Object.values(next.ifaces)) if (iface.mac && !iface.parent)
      iface.mac = (old.ifaces[iface.name]?.bssBlock === iface.bssBlock && (old.ifaces[iface.name]?.ownMac || old.ifaces[iface.name]?.mac)) || this._mac(iface.bssBlock);
    for (const iface of Object.values(next.ifaces)) if (iface.parent) iface.mac = next.ifaces[iface.parent].mac;
    if (!next.macs) for (const ch of next.channels?.values() || []) ch.adoptMac();
    if (!next.macs && next.stp && !config.stp.mac) next.stp.mac = old.stp && !running.stp.mac ? old.stp.mac : this._mac();
    if (next.l3) next.l3.net = this;
    if (next.l3 && !next.macs) {
      next.l3mac = old.l3mac || this._mac();
      for (const iface of Object.values(next.l3.ifaces)) iface.mac = iface.routedOf ? (old.l3?.ifaces[iface.name]?.mac || this._mac()) : next.l3mac;   // a routed port keeps its own MAC
    }
    setDeviceClock(next.l3 || next, config.management?.clock);
    next.unpowered = old.unpowered;
    next.thing?.keep(old.thing, true);   // what a lock or PLC keeps through a restart (things.js)
    this.nodes = new Map([...this.nodes].map(([key, node]) => node === old ? [next.name, next] : [key, node]));
    this.aliases ||= new Map();
    for (const [alias, node] of this.aliases) if (node === old) this.aliases.set(alias, next);
    if (name !== next.name) this.aliases.set(name, next);
    for (const iface of links) {
      const link = iface.link, planned = template.links[link.id], replacement = next.ifaces[iface.name];
      const end = link.a === iface ? "a" : "b", other = end === "a" ? "b" : "a";
      const peer = link[other];
      if (peer.node === old) {
        const localPeer = next.ifaces[peer.name];
        localPeer.link = link; localPeer.peer = replacement; link[other] = localPeer;
        replacement.peer = localPeer;
      } else {
        peer.peer = replacement; peer.shaper = handover(this, peer.shaper, planned[other].shaper);
        replacement.peer = peer;
      }
      link[end] = replacement; replacement.link = link;
      for (const k of ["name", "delay", "cable", "media", "reason", "serial", "speed", "facts", "noPower"]) link[k] = planned[k];
      if (peer.node !== old && peer.serial && planned[other].serial) Object.assign(peer.serial, planned[other].serial);
    }
    this.spec = boot;
    this.wireless.sync(boot);
    this.consoles = template.consoles;
    if (next.unpowered) next.off = true;
    else this._forDevice(next, () => next.start());
    if (this.power.describe(next.name)) { this.power.forget(next.name); this.syncAdmin(this.cut, true); }   // a restarting switch stops supplying power
    for (const iface of links) if (up.delete(iface.link.id)) {
      this._setLink(`${next.name}:${iface.name}`, true);
      if (iface.link.up) this.log(next.name, "link-up", `${iface.name} has carrier after reload`);
    }
    this.log(next.name, "reload", "The device restarted");
    if (this.logbus) this.logbus.restarted(next.name, saved !== null);
    return {ok: true, device: next.name};
  }

  /** Build from a plain spec (see validate/l3/fti-routed.json). */
  static fromSpec(spec, {autoDhcp = true} = {}) {
    spec = withFactoryDefaults(spec);
    const net = new Network();
    net.spec = spec;
    net.autoDhcp = autoDhcp;   // interfaces in DHCP mode start their client by themselves when the network starts and when carrier returns (dhcp.js)
    net.reserved = reservedMacs(spec);
    for (const n of spec.nodes) {
      const opts = {igmp: n.igmp, vlanHints: vlanHintsOf(n), staticMacs: n.staticMacs, pppoeClient: n.pppoeClient, dialers: n.dialers, pppoeServer: n.pppoeServer, hostname: n.hostname, nativeSubinterfaces:n.nativeSubinterfaces, subifVlan: n.subifVlan, bandwidth: n.bandwidth, arpTimeout: n.arpTimeout, ifaces: n.ifaces, ipRouting: isLayer2(n) ? false : n.ipRouting, channels: n.channels, gw: n.gw, routes: ownRoutes(n, n.routes), services: n.services || {}, ospf: n.ospf, rip: n.rip, bgp: n.bgp, eigrp: n.eigrp, ripng: n.ripng, ospf6: n.ospf6, acl: n.acl, acl6: n.acl6, nat: n.nat, firewall: n.firewall ?? (n.model === "FW" ? {} : null), vrrp: n.vrrp, hsrp: n.hsrp, ifaces6: n.ifaces6, linkLocal6: linkLocalsOf(n), routes6: ownRoutes(n, n.routes6), gw6: n.gw6, ipv6UnicastRouting: n.ipv6UnicastRouting, ra: n.ra, slaac: n.slaac, dhcp6: n.dhcp6, dhcp6Pools: n.dhcp6Pools, dad: n.dad, lldp: n.lldp && {...n.lldp, disabled:n.lldpPorts}, forwardLldp: n.forwardLldp, dot1x: n.dot1x && {...n.dot1x, names: {...n.vlanNames, ...Object.fromEntries(Object.entries(n.vlanDb || {}).flatMap(([id, v]) => v.name ? [[id, v.name]] : []))}}, monitor: n.monitor, blocked: n.blocked, stp: n.stp, vlans: n.vlans, vtp: n.vtp, vlanDb: n.vlanDb ?? (n.vtp && [undefined, "server", "client"].includes(n.vtp.mode) ? impliedVlanDb(n) : null), defaultMode: defaultSwitchportMode(n), cdp: cdpOpts(n), agingTime: n.agingTime, portSecurity: n.portSecurity, errdisable: n.errdisable, stormControl: n.stormControl, portOptions: n.portOptions, lacpPriority: n.lacpPriority, dhcpSnooping: n.dhcpSnooping, tunnels: n.tunnels, crypto: n.crypto, qos: n.qos, media: n.media, encapsulation: n.encapsulation, clockRate: n.clockRate, bandwidth: n.bandwidth, nameServer: n.nameServer,
        ports: nodeModelPorts(n).map(x => ({name: x.name, media: mediaOf(n, x.name), bssBlock: n.model === "LAP" && x.media === "wireless"}))};
      // the addresses kept in the project (macs.js); a phone takes its own `mac` below
      net.building = n.macs && n.kind !== "hub" && n.model !== PHONE_MODEL ? Object.fromEntries(expandMacs(n.macs)) : null;
      const device = ({switch: () => net.addSwitch(n.name, opts), router: () => net.addRouter(n.name, opts), hub: () => net.addHub(n.name, opts), modem: () => net.addModem(n.name, {...opts, model: n.model}), cloud: () => net.addCloud(n.name, opts), host: () => n.model === PHONE_MODEL ? net.addPhone(n.name, {...opts, mac: n.mac, hostname: n.hostname ?? n.name, cdp: n.cdp}) : net.addHost(n.name, opts), server: () => net.addServer(n.name, opts)})[n.kind]();
      (device.l3 || device).dhcpDisabled = n.dhcpDisabled;
      if (n.secondary && (n.kind === "router" || n.kind === "switch")) setSecondaries(device.l3 || device, n.secondary);
      attachManagement(device.l3 || device, n.management, n.acl);
      if (n.telephony) device.telephony = new CallManager(device, n.telephony);   // telephony.js
      if (isThing(n)) device.thing = new Thing(device, n.model, n.iot, n.name);   // things.js
      if (n.supplicant) device.supplicant = new Supplicant(device, n.supplicant);
    }
    const specNode = new Map(spec.nodes.map(n => [n.name, n]));
    for (const n of spec.nodes) for (const [port, m] of Object.entries(n.media || {})) { const i = net.node(n.name).ifaces[port]; if (i) i.media = m; }
    for (const [a, b, ms, opts] of spec.links) {
      const l = net.link(a, b, {delay: (ms ?? 1) / 1000});
      // cable type (cable.js, a teaching model): a wrong copper cable or a serial line that cannot come up leaves the link down from the start, with a reason
      const info = analyzeCable({ref: a, node: specNode.get(a.split(":")[0])}, {ref: b, node: specNode.get(b.split(":")[0])}, opts || {});
      if (info.errors.length) throw new Error(`link ${a}—${b}: ${info.errors[0]}`);
      l.cable = info.cable; l.media = info.media; l.reason = info.reason; l.serial = info.serial;
      if (info.noPower) l.noPower = true;
      if (hasDetail(opts || {})) l.facts = info.facts;   // the cable in words, only for a cable that says something about itself
      if (l.reason) l.up = false;
      if (info.media !== "serial") {
        for (const end of [l.a, l.b]) {
          end.ethernet = specNode.get(end.node.name).ethernet?.[end.name];
        }
        const speed = Math.min(l.a.ethernet?.speed ?? Infinity, l.b.ethernet?.speed ?? Infinity, linkSpeed(spec, a, b) ?? Infinity, info.media === "coax" ? info.facts.best / 1e6 || 10 : Infinity);   // the configured speeds and the hardware's rating (models.js)
        l.ethernetSpeed = Number.isFinite(speed) ? speed : 1000;
        l.duplexMismatch = duplexOf(l, l.a) !== duplexOf(l, l.b);
      }
      let dflt = null;   // the speed the cable itself sets (an explicit shape on that end wins; so does a loss model, which takes the one root qdisc)
      if (info.media === "fiber") dflt = {rate: FIBER_SHAPE.rate, make: ref => shape(net, ref, FIBER_SHAPE)};
      else if (info.media === "serial" && info.serial?.clockRate && !l.reason) dflt = {rate: info.serial.clockRate, make: ref => lineRate(net, ref, {rate: info.serial.clockRate, limit: SERIAL_QUEUE})};
      l.speed = opts && opts.shape ? parseRate(opts.shape.rate) : dflt ? dflt.rate : null;
      if (info.serial) for (const [e, ref] of [[l.a, a], [l.b, b]]) if (e.serial) { e.serial.dce = info.serial.dce === ref; e.serial.dte = info.serial.dte === ref; e.serial.line = l.reason ? "down" : "up"; }
      if (opts && opts.shape) shape(net, a, opts.shape);                      // egress of the first end (link.js)
      else if (dflt && !(opts && opts.loss)) dflt.make(a);
      if (opts && opts.shapeBack) shape(net, b, opts.shapeBack);              // egress of the second end
      else if (dflt && !(opts && opts.lossBack)) dflt.make(b);
      if (opts && opts.loss) lossModel(net, a, opts.loss);                     // deterministic loss (link.js LossModel)
      if (opts && opts.lossBack) lossModel(net, b, opts.lossBack);
    }
    for (const n of spec.nodes) for (const [port, settings] of Object.entries(n.ethernet || {})) {
      const iface = net.node(n.name).ifaces[port];
      if (iface && !iface.link) iface.ethernet = settings;
    }
    applyModems(net, spec);
    for (const [from, to] of spec.consoles || []) net.consoles.push({from, to});
    for (const n of spec.nodes) if (n.kind === "switch") for (const [name, c] of Object.entries(n.channels || {})) if (c.ports.length) net.node(n.name).addChannel(name, c.ports, {balance: n.channelBalance ?? modelOf(n)?.loadBalance, rate: c.rate, mode: c.mode, nonSilent: c.nonSilent});   // (an interface port-channel with no members yet has nothing to run)
    // shutdown: an SVI or a router/host/server interface is administratively down; a port-channel drops everything (as a blocked port does)
    for (const n of spec.nodes) for (const name of n.shutdown || []) {
      const d = net.node(n.name);
      if (n.kind === "switch") { if (d.channels.has(name)) d.blocked.add(name); else if (d.l3?.ifaces[name]) d.l3.ifaces[name].adminDown = true; }
      else if (d.ifaces[name]) d.ifaces[name].adminDown = true;
    }
    // a switch port that is shut down (`blocked`) loses its carrier on both ends, as `ip link set down` does: the neighbour sees the cable go down, spanning tree
    // and LACP stop on it, and no BPDU or LACPDU crosses (the port was bridging nothing but still talking before)
    for (const n of spec.nodes) if (n.kind === "switch") for (const port of n.blocked || []) { const i = net.node(n.name).ifaces[port]; if (i) i.adminDown = true; }
    net.syncAdmin();
    net.wireless.sync(spec);
    return net;
  }
}
