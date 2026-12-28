// OpenWrt backend (renderer stub): interface addresses (IPv4 and IPv6) and static routes (IPv4 and IPv6) as UCI batch commands (`uci batch`).
// Switch VLANs (bridge-vlan sections) DHCP pools (dhcp sections) and NAT (firewall zones and redirects) are rendered; a PPPoE dialer is rendered as a pppoe interface. The rest follows with their working proof (docs/cli-design.md).

import {vlanStatus} from "../vlans.js";
import {isIp} from "../types.js";
import {strayGateway, strayNote} from "./linux.js";
import {exportInterfaces} from "./subinterfaces.js";
import * as M from "../model.js";
import {configLines} from "../render.js";
import {DIALER, PPPOE_CLIENT} from "../wan.js";
import {dhcp, addr6} from "../engine-modules.js";

const mask = p => { const n = p === 0 ? 0 : (0xffffffff << (32 - p)) >>> 0; return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join("."); };
const sec = p => p.replace(/[^A-Za-z0-9_]/g, "_");

const toNum = ip => ip.split(".").reduce((n, o) => n * 256 + +o, 0);

/** The DHCP pools: {pool, host (its interface, if it has one), base (the subnet's address as a number), spare (another pool of its subnet comes first),
 *  free (the ranges to export; none for a pool that is not served here)}.
 *  A pool is bound to the interface whose subnet holds its whole range; the server only ever uses the first pool of a subnet; a pool
 *  for a remote subnet (served through a relay) has no local interface. The router's own addresses are never handed out, and are cut out too: OpenWrt moves a range that starts on one up by one address and keeps its length, past the end. */
function dhcpPools(model, ports) {
  if (model.dhcpDisabled) return [];
  const service = M.services(model), excluded = service.dhcpExcluded || [], out = [];
  const addresses = ports.flatMap(p => M.allAddressesOf(M.iface(model, p, false) || {}).map(a => [a.ip, a.ip]));
  for (const pool of Object.values(service["dhcp-server"]?.pools || {})) {
    if (!pool.range) continue;
    const host = ports.find(p => { const a = M.addressesOf(M.iface(model, p, false) || {})[0]; if (!a) return false;
      const net = ip => Math.floor(toNum(ip) / 2 ** (32 - a.prefixLength)); return pool.range.every(ip => net(ip) === net(a.ip)); });
    if (!host) { out.push({pool, free: []}); continue; }
    const spare = out.some(x => x.host === host);
    const a = M.addressesOf(M.iface(model, host, false))[0], base = Math.floor(toNum(a.ip) / 2 ** (32 - a.prefixLength)) * 2 ** (32 - a.prefixLength);
    out.push({pool, host, base, spare, free: spare ? [] : dhcp.dhcpFreeRanges(pool.range, [...excluded, ...addresses])});
  }
  return out;
}

export function uciCommands(model, {kind, ports = Object.keys(M.interfaces(model))} = {}) {
  const loopback = Object.keys(M.interfaces(model)).find(p => /^Loopback\d+$/.test(p));
  if (loopback) throw new Error(`The OpenWrt export cannot carry loopback interfaces (${loopback}). Remove them to export this device, or use the Linux or FRRouting export.`);
  const out = [];
  ({model, ports} = exportInterfaces(model, ports, out));
  // No channel is exported (UCI's bonding protocol is an add-on package that wants an IP address, and a switch's channel has none; PAgP it
  // does not know). Bridging its cables one by one would loop, so the member ports go too.
  const lag = M.lagPorts(model);
  ports = ports.filter(p => !lag.has(p));
  for (const p of ports) {
    const ifc = M.iface(model, p, false); if (!ifc) continue;
    // A dialer is OpenWrt's PPPoE interface, on the port that dials through its pool.
    const dial = ifc[DIALER];
    if (dial && ifc["openpacketrouter:negotiated"]) {
      const port = ports.find(x => dial.pool !== undefined && M.iface(model, x, false)?.[PPPOE_CLIENT] === dial.pool);
      const user = dial.chap ? dial.chap.hostname ?? model.system?.config?.hostname : dial.pap?.username, password = dial.chap?.password ?? dial.pap?.password;
      out.push(`set network.${sec(p)}=interface`, ...(port ? [`set network.${sec(p)}.device='${port}'`] : []), `set network.${sec(p)}.proto='pppoe'`,
        ...(user ? [`set network.${sec(p)}.username='${user}'`] : []), ...(password ? [`set network.${sec(p)}.password='${password}'`] : []), `set network.${sec(p)}.mtu='${dial.mtu ?? 1492}'`);
      if (ifc.config.enabled === false) out.push(`set network.${sec(p)}.disabled='1'`);
      continue;
    }
    const a = M.addressesOf(ifc)[0], dhcp = M.dhcpClientOf(ifc), a6 = M.addressesOf6(ifc);
    const auto6 = M.autoconfig6(ifc);
    if (!a && !dhcp && !a6.length && !auto6 && !M.ipv6Enabled(ifc) && !M.advertisement(model, p)) continue;
    const vlan = ifc["openpacketrouter:vlan"];
    const device = ifc.native ? p.replace(/\.\d+$/, "") : vlan ? p.replace(/\.\d+$/, "." + vlan) : p;   // the native VLAN is untagged: the port itself
    out.push(`set network.${sec(p)}=interface`, `set network.${sec(p)}.device='${device}'`);
    // An interface that builds its IPv6 address and gateway from router advertisements: odhcp6c in its advertisement-only form (no DHCPv6 address, no prefix request).
    if (auto6 && !a && !dhcp && !a6.length) {
      out.push(`set network.${sec(p)}.proto='dhcpv6'`, `set network.${sec(p)}.reqaddress='none'`, `set network.${sec(p)}.reqprefix='no'`);
      if (ifc.config.enabled === false && /^vlan\d+$/.test(p)) out.push(`set network.${sec(p)}.disabled='1'`);
      continue;
    }
    if (dhcp) out.push(`set network.${sec(p)}.proto='dhcp'`);
    else out.push(`set network.${sec(p)}.proto='static'`);
    if (a && !dhcp && M.secondariesOf(ifc).length) out.push(...M.allAddressesOf(ifc).map(x => `add_list network.${sec(p)}.ipaddr='${x.ip}/${x.prefixLength}'`));   // several: UCI takes a list
    else if (a && !dhcp) out.push(`set network.${sec(p)}.ipaddr='${a.ip}'`, `set network.${sec(p)}.netmask='${mask(a.prefixLength)}'`);
    for (const x of a6) out.push(`add_list network.${sec(p)}.ip6addr='${x.ip}/${x.prefixLength}'`);   // UCI keeps the IPv6 addresses as a list
    if (auto6 && /^vlan\d+$/.test(p)) out.push(`# ${p} has an address of its own, so building one from router advertisements (ipv6 address autoconfig) is left out.`);
    if (ifc.config.enabled === false) out.push(`set network.${sec(p)}.disabled='1'`);
  }
  M.staticList(model).forEach((r, i) => {
    if (strayGateway(model, kind, r)) return out.push(strayNote(r));
    const [net, len] = r.prefix.split("/");
    out.push(`set network.route${i}=route`, `set network.route${i}.target='${net}'`, `set network.route${i}.netmask='${mask(+len)}'`, isIp(r.nextHop) ? `set network.route${i}.gateway='${r.nextHop}'` : `set network.route${i}.interface='${sec(r.nextHop)}'`);
    if (r.distance !== undefined) out.push(`set network.route${i}.metric='${r.distance}'`);
  });
  M.staticList6(model).forEach((r, i) => {
    out.push(`set network.route6_${i}=route6`, `set network.route6_${i}.target='${r.prefix}'`, r.nextHop ? `set network.route6_${i}.gateway='${r.nextHop}'` : `set network.route6_${i}.interface='${sec(r.interface)}'`);
    if (r.distance) out.push(`set network.route6_${i}.metric='${r.distance}'`);
  });
  // Switch VLANs: one bridge device, one bridge-vlan section per VLAN; a port is "name:u*" (untagged, the port VLAN) or "name:t" (tagged).
  const sw = ports.filter(p => { const i = M.iface(model, p, false); return i && M.switchedVlan(i, false)?.["interface-mode"]; });
  if (sw.length) {
    const byVlan = {};
    for (const p of sw) {
      const c = M.switchedVlan(M.iface(model, p, false), false) ?? {};
      if (!c["interface-mode"] || c["interface-mode"] === "ACCESS" || c["interface-mode"].startsWith("DYNAMIC")) {   // (no DTP in OpenWrt: a dynamic port is the access port it is when nothing negotiates)
        const access = c["access-vlan"] ?? 1, voice = c["openpacketrouter:voice-vlan"];
        (byVlan[access] ||= []).push(`${p}:u*`);
        if (voice !== undefined && voice !== access) (byVlan[voice] ||= []).push(`${p}:t`);   // a voice VLAN rides the access port tagged
      }
      else {
        const allowed = c["trunk-vlans"] ?? Array.from({length: 4094}, (_, i) => i + 1);   // OpenWrt has no VLAN ranges: one section each
        const native = c["native-vlan"] ?? 1;
        for (const v of allowed) if (v !== native) (byVlan[v] ||= []).push(`${p}:t`);
        if (allowed.includes(native)) (byVlan[native] ||= []).push(`${p}:u*`);   // the native VLAN is untagged, and only if it is allowed
      }
    }
    // Only VLANs in the switch's own database forward. A port left with none stays out of the bridge: a bridge with no VLAN sections filters nothing.
    const carried = Object.entries(byVlan).filter(([v]) => !M.vlanDbExplicit(model) || vlanStatus(model, +v) === "active");
    const bridged = sw.filter(p => carried.some(([, members]) => members.some(m => m.split(":")[0] === p)));
    if (bridged.length) out.push("set network.br0=device", "set network.br0.name='br0'", "set network.br0.type='bridge'", ...bridged.map(p => `add_list network.br0.ports='${p}'`));
    for (const [v, members] of carried) out.push(`set network.bvlan${v}=bridge-vlan`, `set network.bvlan${v}.device='br0'`, `set network.bvlan${v}.vlan='${v}'`, ...members.map(m => `add_list network.bvlan${v}.ports='${m}'`));
  }
  // IGMP snooping and the querier are options of the bridge device (a switch with no VLAN settings needs the device made for them)
  const snoop = M.services(model).igmp;
  if (snoop && !snoop.off) {
    if (!out.includes("set network.br0=device")) out.push("set network.br0=device", "set network.br0.name='br0'", "set network.br0.type='bridge'",
      ...ports.filter(p => !/^(vlan|Loopback)\d+$/.test(p)).map(p => `add_list network.br0.ports='${p}'`));
    out.push("set network.br0.igmp_snooping='1'", `set network.br0.multicast_querier='${snoop.querier ? 1 : 0}'`);
  }
  // DHCP server pools (dnsmasq's UCI `dhcp` sections). `start` is the offset of the first address from the subnet's network address, `limit` how
  // many addresses. A section holds one unbroken range, so a pool with excluded addresses is one section per range left. dnsmasq's init script
  // makes a dhcp-range of each and tags it with the interface name; the options go by that tag, and each section repeats them.
  let np = 0;
  for (const {pool: pl, host, base, free} of dhcpPools(model, ports)) {
    for (const [first, last] of free) {
      const n = `pool${np++}`;
      out.push(`set dhcp.${n}=dhcp`, `set dhcp.${n}.interface='${sec(host)}'`, `set dhcp.${n}.start='${toNum(first) - base}'`,
        `set dhcp.${n}.limit='${toNum(last) - toNum(first) + 1}'`, `set dhcp.${n}.leasetime='${pl.lease ?? 3600}s'`);
      for (const [code, key] of [[3, "default-router"], [6, "dns-server"], [15, "domain"], [150, "option150"]])
        if (pl[key]) out.push(`add_list dhcp.${n}.dhcp_option='${code},${pl[key]}'`);
    }
  }
  // A router that sends advertisements: odhcpd's per-interface section in /etc/config/dhcp (ra server). Without
  // `dhcpv4` disabled, OpenWrt would add its default DHCPv4 range for this section; with `ignore` it would drop the port's own pools as well.
  // The advertised prefix is the interface's own IPv6 prefix; the spec's interval is the maximum, the minimum a third of it (at least 3 s).
  let nra = 0;
  for (const p of ports) {
    const r = M.advertisement(model, p); if (!r) continue;
    const mx = r.interval ?? 600, n = `ra_${sec(p)}`;
    out.push(`set dhcp.${n}=dhcp`, `set dhcp.${n}.interface='${sec(p)}'`, `set dhcp.${n}.ra='server'`, `set dhcp.${n}.ra_default='${r.prefix ? 1 : 2}'`, `set dhcp.${n}.ra_lifetime='${r.routerLifetime ?? 1800}'`,
      `set dhcp.${n}.ra_maxinterval='${mx}'`, `set dhcp.${n}.ra_mininterval='${Math.max(3, Math.floor(mx / 3))}'`, `set dhcp.${n}.dhcpv4='disabled'`);
    if (!addr6.autonomousPrefix(r, r.prefix)) out.push(`set dhcp.${n}.ra_slaac='0'`);
    if (!r.managed && !r.other) out.push(`add_list dhcp.${n}.ra_flags='none'`);   // left out, odhcpd sets other-config
    if (r.managed) out.push(`add_list dhcp.${n}.ra_flags='managed-config'`);
    if (r.other) out.push(`add_list dhcp.${n}.ra_flags='other-config'`);
    nra++;
  }
  // NAT as UCI firewall: one zone for the inside interfaces, one for the outside (masq when the spec has overload), and a
  // `redirect` per static entry (DNAT of the outside address, with src_dip so the rule matches only that address)
  // and a `nat` rule for the other direction of a one-to-one entry.
  const nat = M.services(model).nat;
  const side = w => ports.filter(p => M.iface(model, p, false)?.["openpacketrouter:nat"] === w);
  const ins = side("inside"), outs = side("outside");
  let fw = false;
  if (nat && ins.length && outs.length) {
    fw = true;
    out.push("set firewall.lan=zone", "set firewall.lan.name='lan'", ...ins.map(p => `add_list firewall.lan.network='${sec(p)}'`),
      "set firewall.wan=zone", "set firewall.wan.name='wan'", ...outs.map(p => `add_list firewall.wan.network='${sec(p)}'`));
    const from = natNetworks(model);
    if (from) out.push("set firewall.wan.masq='1'", ...from.src.map(n => `add_list firewall.wan.masq_src='${n}'`), ...from.notTo.map(n => `add_list firewall.wan.masq_dest='!${n}'`));
    (nat.static || []).forEach((r, i) => {
      out.push(`set firewall.static${i}=redirect`, `set firewall.static${i}.target='DNAT'`, `set firewall.static${i}.src='wan'`, `set firewall.static${i}.dest='lan'`,
        `set firewall.static${i}.src_dip='${r.outside}'`, `set firewall.static${i}.dest_ip='${r.inside}'`);
      if (r.proto) out.push(`set firewall.static${i}.proto='${r.proto}'`, `set firewall.static${i}.src_dport='${r.outsidePort}'`, `set firewall.static${i}.dest_port='${r.insidePort}'`);
      else out.push(`set firewall.static${i}.proto='all'`);
    });
    // The other direction of a one-to-one entry: that host's own connections leave with its outside address, not the router's. fw4 runs
    // these `nat` rules before masquerading. A port forward has no such rule (the simulator translates its host like any other).
    (nat.static || []).filter(r => !r.proto).forEach((r, i) => {
      out.push(`set firewall.source${i}=nat`, `set firewall.source${i}.target='SNAT'`, `set firewall.source${i}.src='wan'`, `set firewall.source${i}.proto='all'`,
        `set firewall.source${i}.src_ip='${r.inside}'`, `set firewall.source${i}.snat_ip='${r.outside}'`);
    });
  }
  out.push("commit network");
  if (np || nra) out.push("commit dhcp");
  if (fw) out.push("commit firewall");
  return out;
}

/** The networks NAT overload translates, as fw4 can say them ({src, notTo}: from these networks, but not to those), or null when there is no
 *  overload or its access list says more than that. The list may permit whole networks, or first except where one network sends to (the VPN
 *  exemption) and then permit it. */
function natNetworks(model) {
  const o = M.services(model).nat?.overload;
  if (!o) return null;
  if (!o.acl) return {src: o.src ? [o.src] : [], notTo: []};
  // fw4 translates on every outside interface: a list limited to one address, or tied to another interface, says something else
  const outside = Object.entries(model.interfaces?.interface ?? {}).filter(([, i]) => i["openpacketrouter:nat"] === "outside").map(([name]) => name);
  if (o.src || (o.interface && (outside.length !== 1 || outside[0] !== o.interface))) return null;
  const rules = M.services(model).acl?.lists?.[o.acl] ?? [], plain = r => Object.keys(r).every(k => ["action", "src", "dst"].includes(k));
  const cut = rules.findIndex(r => r.action === "permit"), except = rules.slice(0, Math.max(cut, 0)), permits = rules.slice(Math.max(cut, 0));
  if (cut < 0 || !rules.every(plain) || !permits.every(r => r.action === "permit" && r.src && r.src !== "any" && !r.dst)) return null;
  if (except.length && (permits.length > 1 || !except.every(r => r.src === permits[0].src && r.dst && r.dst !== "any"))) return null;
  return {src: permits.map(r => r.src), notTo: except.map(r => r.dst)};
}

export function openwrtBackend(source) {
  return {name: "openwrt", render: device => uciCommands(source.getConfig(device), {ports: source.ports(device)})};
}

// What the device has configured that the OpenWrt rendering does not carry, so the CLI can say so instead of dropping it silently.
// Each rule matches a line of the device's running-config. The labels are for students; "via" names where it goes instead, if anywhere.
// Cable settings (engine/src/cable.js, a teaching model): Linux, FRRouting and OpenWrt have no port media, no HDLC serial line and no MDIX, so every renderer leaves them out.
export const CABLE_SKIPPED = [
  [/^media\b/, "port media (copper, fiber, serial)", "a veth pair or a real port has no such setting; teaching model"],
  [/^(clock rate|encapsulation)\b/, "serial line settings (clock rate, HDLC/PPP encapsulation)", "Linux has no HDLC serial line here; teaching model"],
  [/^mdix\b/, "auto-MDIX", "teaching model: a Linux link is always plugged in the right way"],
];
/** The configuration without a dialer's `encapsulation ppp`: that is part of its PPPoE settings, not a serial line. */
function portLines(model, opts) {
  let dialer = false;
  return configLines(model, opts).join("\n").split("\n").filter(line => {
    if (/^\S/.test(line)) dialer = /^interface Dialer/i.test(line);
    return !(dialer && line.trim() === "encapsulation ppp");
  });
}
const SKIPPED = [
  [/^pppoe-server\b/, "the PPPoE server"],
  [/^ppp authentication (?:chap|pap)$/, "authentication on serial PPP lines"],
  [/^ip nat inside source list \S+ pool\b/, "NAT to a pool of addresses", "render it with --render linux"],
  [/^ip nat inside source list \S+ interface\b/, "ACL-selected NAT overload", "render it with --render linux"],
  [/^no ip routing$/, "disabled IPv4 forwarding between SVIs"],
  [/^(?:access-list|ip (?:access-list|access-group))\b/, "ACLs (access lists)", "OpenWrt's fw4 has no faithful equivalent of the engine's rules; see docs/cli-design.md"],
  [/^ipv6 nd (valid-lifetime|preferred-lifetime)\b/, "the advertised prefix's valid and preferred lifetimes", "UCI has the router lifetime and the advertisement interval; the advertised prefix is the interface's own IPv6 prefix"],
  [/^crypto\b/, "IPsec VPNs"],
  [/^interface Tunnel/i, "GRE tunnels"],
  [/^router ospf\b|^ospf /, "OSPF", "render it with --render frr"],
  [/^router ripng\b/, "RIPng", "render it with --render frr"],
  [/^router rip\b/, "RIP", "render it with --render frr"],
  [/^router bgp\b/, "BGP", "render it with --render frr"],
  [/^spanning-tree\b/, "spanning tree"],
  [/^channel-group \d+ mode (desirable|auto)\b/, "PAgP port-channels", "the port-channel and its member ports are left out, so those cables carry nothing"],
  [/^(?!channel-group \d+ mode (desirable|auto))(channel-group|lacp)\b/, "link aggregation (LACP)", "the port-channel and its member ports are left out, so those cables carry nothing"],
  [/^vrrp\b/, "VRRP"],
  [/^lldp\b/, "LLDP"],
  [/^switchport port-security\b/, "port security"],
  [/^switchport protected/, "protected ports"],
  [/^spanning-tree link-type\b/, "spanning-tree link-type"],
  [/^lacp (port|system)-priority\b/, "LACP priorities"],
  [/^banner exec/, "banner exec"],
  [/^login (delay|on-)/, "login delay and sign-in logging"],
  [/^errdisable recovery cause storm-control/, "storm recovery"],
  [/^storm-control\b/, "storm control"],
  [/^monitor session\b/, "port mirroring (SPAN)"],
  [/^mac address-table\b/, "MAC address table settings"],
  [/^ip dhcp snooping\b/, "DHCP snooping"],
  [/^no ip igmp snooping vlan\b/, "IGMP snooping turned off for single VLANs", "OpenWrt sets it for the whole bridge: render it with --render linux"],
  [/^ip igmp snooping (?:querier .|last-member|membership)/, "IGMP querier and membership timers", "render them with --render linux"],
  [/^multicast join\b/, "multicast group membership"],
  [/^ip helper-address\b/, "DHCP relay"],
  [/^ip (dns|host)\b/, "DNS names and servers"],
  [/^service (?!tcp-echo)(ntp|syslog)\b/, "NTP and syslog services"],
  [/^service tcp-echo\b/, "TCP echo service"],
  [/^(shape rate|delay|loss pattern)\b/, "link shaping (rate, delay, loss)"],
  [/^(class-map|policy-map|service-policy)\b/, "quality of service"],
  ...CABLE_SKIPPED,
];

export function uciNotRendered(model, opts) {
  const found = new Map();
  // every DHCP pool that is not exported, and why
  const excluded = M.services(model).dhcpExcluded || [];
  for (const {pool, spare, free} of dhcpPools(model, opts?.ports ?? Object.keys(M.interfaces(model)))) {
    if (free.length) continue;
    if (spare) found.set("more than one DHCP pool on a subnet", "only the first pool of a subnet hands out addresses");
    else if (excluded.some(([lo, hi]) => toNum(lo) <= toNum(pool.range[1]) && toNum(hi) >= toNum(pool.range[0]))) found.set("DHCP pools with address exclusions", "render them with --render linux");
    else found.set("DHCP pools with no interface on their subnet", "render them with --render linux");
  }
  if (M.fdb(model)["openpacketrouter:static"]?.length) found.set("fixed MAC address table entries", "render it with --render linux");
  // odhcpd advertises the prefixes of the interface's own addresses; one named by `ipv6 nd prefix` is not among them.
  for (const p of opts?.ports ?? Object.keys(M.interfaces(model))) {
    const ifc = M.iface(model, p, false);
    if (ifc && M.linkLocal6(ifc)) found.set("a link-local address you typed", "render it with --render linux");
    const named = ifc && M.raOf(ifc)?.prefix;
    if (!named || !M.advertisement(model, p)) continue;
    const a = M.addressesOf6(ifc)[0];
    if (!a || addr6.parseCidr6(`${a.ip}/${a.prefixLength}`).cidr !== addr6.parseCidr6(named).cidr) found.set("an advertised prefix other than the interface's own IPv6 prefix", "render it with --render linux");
  }
  for (const raw of portLines(model, opts)) {
    const line = raw.trim();
    for (const [re, what, via] of SKIPPED) if (re.test(line) && !(what === "ACL-selected NAT overload" && natNetworks(model)) && !found.has(what)) found.set(what, via);
  }
  return [...found].map(([what, via]) => ({what, via}));
}

/** FRRouting takes a loopback for an ordinary interface (it is a Linux dummy), so ospfd advertises its whole subnet, not the host route. */
function loopbackSubnets(model) {
  const ospf = M.ospf(model);
  if (!ospf) return [];
  return Object.entries(M.interfaces(model)).filter(([name, ifc]) => /^Loopback\d+$/.test(name) && M.addressesOf(ifc).some(a => a.prefixLength < 32))
    .filter(([name]) => M.ospfIf(model, name, false)?.config["network-type"] !== "POINT_TO_POINT_NETWORK")
    .map(([name]) => ({what: `the single-address route OSPF announces for ${name} (FRRouting announces the whole subnet: give it a /32 address to match)`, via: null}));
}

/** Parts the Linux renderer leaves out, named as the OpenWrt one names them. */
export function linuxNotRendered(model, opts) {
  const vpn = uciNotRendered(model, opts).filter(x => x.what === "IPsec VPNs" || x.what === "GRE tunnels" || x.what === "PAgP port-channels");
  return [...vpn, ...cableNotRendered(model, opts)];
}

/** Only the cable settings, for the Linux and FRR renderers (which have no other list of skipped parts yet). */
export function cableNotRendered(model, opts) {
  const found = new Map();
  for (const raw of portLines(model, opts)) { const line = raw.trim(); for (const [re, what, via] of CABLE_SKIPPED) if (re.test(line) && !found.has(what)) found.set(what, via); }
  return [...[...found].map(([what, via]) => ({what, via})), ...loopbackSubnets(model)];
}
