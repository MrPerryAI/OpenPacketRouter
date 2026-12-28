// Linux backend (renderer): the shell commands that build a device's configuration on a Linux box with iproute2,
// the kernel bridge, tc and dnsmasq. These are the same commands the validators in validate/ use, so a device
// rendered here behaves like the network those validators check against the engine.
//
//   linuxCommands(model, {kind, ports, labParity}) -> ["ip link add br0 type bridge stp_state 1 ...", ...]
//
// labParity: true adds what the validators set so the kernel sends exactly the frames the engine models: IPv6 off
// (no neighbour discovery or router solicitations), ICMP redirects off, ICMP rate limiting off, reverse-path
// filtering off. Without it the device is configured the same, but its frame counts can differ from the engine's.
//
// Assumes the interfaces already exist (cabled: veth pairs, or real ports) under the names in the model. A switch
// becomes one bridge, br0. Reading a configuration back from Linux is not done yet (see docs/cli-design.md).

import {isIp, intToIp, ipToInt, networkOf} from "../types.js";
import {exportInterfaces} from "./subinterfaces.js";
import * as M from "../model.js";
import {addr6, dnsrecords, models} from "../engine-modules.js";
import {linuxSnoopingWords, linuxVlanSnooping} from "../igmp.js";

const centis = s => String(Math.round(s * 100));

const staticRoute = r => "ip route add " + (r.prefix === "0.0.0.0/0" ? "default" : r.prefix) +
  (isIp(r.nextHop) ? " via " : " dev ") + r.nextHop + (r.interface !== undefined ? " dev " + r.interface : "") + (r.distance !== undefined ? " metric " + r.distance : "");

/** A next hop on none of the device's subnets, and behind no other route: the device keeps it and it does nothing, and Linux refuses such a route. */
export function strayGateway(model, kind, r) {
  if (kind === "router" || !isIp(r.nextHop) || r.interface !== undefined) return false;
  const interfaces = Object.values(M.interfaces(model)), addresses = interfaces.flatMap(i => M.addressesOf(i));
  if (interfaces.some(i => M.dhcpClientOf(i))) return false;   // it may be on the subnet the DHCP server gives
  const covers = (ip, length) => networkOf(ip, length) === networkOf(r.nextHop, length);
  return addresses.length > 0 && !addresses.some(a => covers(a.ip, a.prefixLength)) &&
    !M.staticList(model).some(x => x.prefix !== "0.0.0.0/0" && x.prefix !== r.prefix && covers(x.prefix.split("/")[0], +x.prefix.split("/")[1]));
}
export const strayNote = r => `# the ${r.prefix === "0.0.0.0/0" ? `default gateway ${r.nextHop}` : `next hop ${r.nextHop} of ${r.prefix}`} is not on any subnet of this device: the route is left out.`;

export function linuxCommands(model, {kind, ports = Object.keys(M.interfaces(model)), labParity = false} = {}) {
  ports = [...ports];
  const out = [];
  const management = model["openpacketrouter:management"] || {};
  const interfaces = Object.values(M.interfaces(model));
  if (management.execBanner) out.push("# Left out: banner exec");
  if (management.loginDelay || management.loginSuccess || management.loginFailure) out.push("# Left out: login delay and remote sign-in logging");
  if (model.lacpPriority || interfaces.some(i => i.portOptions?.portPriority)) out.push("# Left out: LACP priorities");
  if (interfaces.some(i => i.portOptions?.linkType)) out.push("# Left out: spanning-tree link-type");
  if (M.services(model).qos) out.push("# Left out: quality of service (class-map, policy-map, service-policy)");
  if (M.services(model).errdisable?.recovery?.includes("storm-control") || interfaces.some(i => i.portOptions?.action || i["openpacketrouter:storm-control"] && !i["openpacketrouter:storm-control"].broadcast.rate)) out.push("# Left out: storm-control");
  ({model, ports} = exportInterfaces(model, ports, out));
  // Linux has no PAgP: such a channel and its member ports are left out (bridged one by one, parallel cables would loop), as is an
  // empty port-channel. No line below may name one of them.
  const unmade = M.unmadePorts(model);
  const ifs = Object.fromEntries(Object.entries(M.interfaces(model)).filter(([p]) => !unmade.has(p)));
  ports = ports.filter(p => !unmade.has(p));
  const loops = ports.filter(p => /^Loopback\d+$/.test(p));
  for (const p of loops) out.push(`ip link add ${p} type dummy`);
  // VLAN subinterfaces (eth0.10) and SVIs (vlan10) are created by the commands below; their sysctls follow the creation.
  const logical = p => /^(.+)\.(\d+)$/.test(p) || (kind === "switch" && /^vlan\d+$/.test(p));
  // A device with IPv6 configured keeps IPv6 on under labParity (and gets the IPv6 pins below); every other device has it off.
  const v6 = (Object.values(ifs).some(i => M.addressesOf6(i).length) || M.staticList6(model).length > 0 || Object.keys(ifs).some(p => M.hasLinkLocal6(ifs[p]) || M.advertisement(model, p)));
  // A Layer 3 switch with `no ip routing` still routes IPv6 when `ipv6 unicast-routing` is set.
  const forwarding6 = M.services(model).ipRouting === false && model.ipv6UnicastRouting !== true ? 0 : 1;
  const parity = p => { const d = p.replace(/\./g, "/"); return [...(v6 ? [] : [`sysctl -w net.ipv6.conf.${d}.disable_ipv6=1`]), `sysctl -w net.ipv4.conf.${d}.send_redirects=0`, `sysctl -w net.ipv4.conf.${d}.rp_filter=0`]; };
  if (labParity) {
    if (!v6) out.push("sysctl -w net.ipv6.conf.all.disable_ipv6=1", "sysctl -w net.ipv6.conf.default.disable_ipv6=1");
    else out.push(...v6Pins(ifs, kind, !!M.services(model).dad));
    out.push(
      "sysctl -w net.ipv4.conf.all.send_redirects=0", "sysctl -w net.ipv4.conf.default.send_redirects=0", "sysctl -w net.ipv4.icmp_ratelimit=0",
      "sysctl -w net.ipv4.conf.all.rp_filter=0", "sysctl -w net.ipv4.conf.default.rp_filter=0");
    for (const p of ports) if (!logical(p)) out.push(...parity(p));
  }
  const isSvi = p => /^vlan\d+$/.test(p);
  if (kind === "switch") {
    for (const p of loops) {
      for (const a of M.allAddressesOf(ifs[p])) out.push(`ip addr add ${a.ip}/${a.prefixLength} dev ${p}`);
      for (const a of M.addressesOf6(ifs[p])) out.push(`ip -6 addr add ${a.ip}/${a.prefixLength} dev ${p}`);
      out.push(`ip link set ${p} ${ifs[p].config.enabled === false ? "down" : "up"}`);
    }
    ports = ports.filter(p => !loops.includes(p));
    const svis = ports.filter(isSvi); ports = ports.filter(p => !isSvi(p));
    const g = M.stpGlobal(model), perVlan = M.stpEnabled(model) && ["PVST", "RAPID_PVST"].includes(g["enabled-protocol"][0]), stp = M.stpEnabled(model) && !perVlan;   // (PVST+ has no Linux bridge equivalent: the bridge runs without spanning tree and says so)
    const vlanAware = ports.some(p => ifs[p] && M.switchedVlan(ifs[p], false)?.["interface-mode"]);
    const rstp = stp && g["enabled-protocol"][0] === "RSTP";   // Linux hands RSTP to the userspace daemon mstpd (stp_state 2, in the initial network namespace)
    if (perVlan) out.push("# per-VLAN spanning tree (PVST+, Rapid PVST+) is a teaching model with no Linux bridge equivalent: this bridge runs with spanning tree off");
    const br = ["ip link add br0 type bridge", `stp_state ${rstp ? 2 : stp ? 1 : 0}`];
    if (stp && !rstp) br.push(`priority ${g["bridge-priority"] ?? 32768}`, `hello_time ${centis(g["hello-time"] ?? 2)}`,
      `max_age ${centis(g["max-age"] ?? 20)}`, `forward_delay ${centis(g["forwarding-delay"] ?? 15)}`);
    if (M.fdb(model)["mac-aging-time"] !== undefined) br.push(`ageing_time ${centis(M.fdb(model)["mac-aging-time"])}`);
    if (M.services(model).forwardLldp) br.push("group_fwd_mask 0x4000");   // let 01:80:c2:00:00:0e through the bridge
    if (vlanAware) br.push("vlan_filtering 1");
    // IGMP snooping: the bridge's multicast settings, per VLAN when it filters VLANs. A switch without it keeps the export it had.
    const snoop = M.services(model).igmp?.off ? null : M.services(model).igmp, vids = new Set();
    if (snoop) br.push(...(vlanAware ? ["mcast_snooping 1", "mcast_vlan_snooping 1"] : (snoop.vlansOff || []).includes(1) ? ["mcast_snooping 0"] : linuxSnoopingWords(snoop)));
    // a querier asks as soon as the bridge is up, so the bridge comes up once its ports are in
    const lateUp = !!(snoop?.querier && !stp);
    out.push(br.join(" "));
    if (stp && g["openpacketrouter:bridge-address"]) out.push(`ip link set br0 address ${g["openpacketrouter:bridge-address"]}`);
    if (!lateUp) out.push("ip link set br0 up");
    if (rstp) out.push("mstpctl setforcevers br0 rstp", `mstpctl settreeprio br0 0 ${(g["bridge-priority"] ?? 32768) >> 12}`, `mstpctl sethello br0 ${g["hello-time"] ?? 2}`,
      `mstpctl setmaxage br0 ${g["max-age"] ?? 20}`, `mstpctl setfdelay br0 ${g["forwarding-delay"] ?? 15}`);
    // port-channels: a bond in 802.3ad mode is the bridge port; its member cables are enslaved to it (their MAC becomes the bond's)
    const bonds = [...new Set(ports.map(p => ifs[p] && M.lagOf(ifs[p])).filter(Boolean))];
    const balance = model.channelBalance ?? models.modelOf({model: M.services(model).hardware?.model})?.loadBalance;
    if (bonds.length && balance) out.push(`# port-channel load-balance ${balance} is left out: the bonds below pick a port by both MAC addresses.`);
    for (const b of bonds) {
      const fixed = Object.values(ifs).some(i => M.lagOf(i) === b && i["openpacketrouter:channel-mode"] === "on");
      const mode = fixed ? "balance-xor" : `802.3ad lacp_rate ${M.lacpInterval(model, b, false)?.interval === "FAST" ? "fast" : "slow"}`;
      out.push(`ip link add ${b} type bond mode ${mode} xmit_hash_policy layer2 miimon 100`, `ip link set ${b} master br0`, `ip link set ${b} up`);
      if (labParity) out.push(...parity(b));
    }
    const monDest = new Set(Object.values(M.monitor(model, false)).map(x => x.destination).filter(Boolean));
    const hooks = new Set();
    for (const p of new Set([...ports.filter(p => !(ifs[p] && M.lagOf(ifs[p]))), ...bonds])) {   // bridge ports: plain ports and channels
      const ifc = ifs[p];
      if (ifc?.["openpacketrouter:routed"] && M.addressesOf6(ifc).length) {
        for (const a of M.addressesOf6(ifc)) out.push(`ip -6 addr add ${a.ip}/${a.prefixLength} dev ${p}`);
        for (const a of M.allAddressesOf(ifc)) out.push(`ip addr add ${a.ip}/${a.prefixLength} dev ${p}`);
        pushShaper(out, p, ifc);
        out.push(`ip link set ${p} ${ifc.config.enabled === false ? "down" : "up"}`);
        continue;
      }
      if (!bonds.includes(p) && !monDest.has(p)) out.push(`ip link set ${p} master br0`);   // a monitor destination leaves the bridge
      if (!monDest.has(p) && ifs[p]?.portOptions?.protected) out.push(`bridge link set dev ${p} isolated on`);
      const sp = M.stpPort(model, p, false);
      // Always set the cost: the engine's default is 19 (802.1D, 100 Mbit/s), the kernel's depends on the link speed.
      // The kernel's port priority is 6 bits shifted by 10 in the port ID, the model's 8 bits shifted by 8: 128 -> 32.
      if (rstp) out.push(`mstpctl setportpathcost br0 ${p} ${sp?.cost ?? 20000}`, ...(sp?.["port-priority"] !== undefined ? [`mstpctl settreeportprio br0 ${p} 0 ${sp["port-priority"] >> 4}`] : []),
        ...(sp?.["edge-port"] === "EDGE_ENABLE" ? [`mstpctl setportadminedge br0 ${p} yes`] : []));
      else if (stp) out.push(`ip link set ${p} type bridge_slave cost ${sp?.cost ?? 19}${sp?.["port-priority"] !== undefined ? ` priority ${sp["port-priority"] >> 2}` : ""}${sp?.["openpacketrouter:bpdu-guard"] ? " guard on" : ""}${sp?.["openpacketrouter:root-guard"] ? " root_block on" : ""}`);
      const sv = ifc && M.switchedVlan(ifc, false);
      if (vlanAware) {
        const mode = sv?.["interface-mode"] || "ACCESS";
        out.push(`bridge vlan del dev ${p} vid 1`);
        if (mode === "ACCESS" || mode.startsWith("DYNAMIC")) out.push(`bridge vlan add dev ${p} vid ${sv?.["access-vlan"] ?? 1} pvid untagged`);   // Linux has no DTP: a dynamic port is rendered as the access port it is when nothing negotiates
        else {
          const allowed = sv["trunk-vlans"] ?? Array.from({length: 4094}, (_, i) => i + 1), native = sv["native-vlan"] ?? 1;
          for (const v of allowed) if (v !== native) out.push(`bridge vlan add dev ${p} vid ${v}`);
          if (allowed.includes(native)) out.push(`bridge vlan add dev ${p} vid ${native} pvid untagged`);   // the native VLAN crosses untagged, and only if it is allowed
        }
      }
      pushShaper(out, p, ifc);
      if (!bonds.includes(p)) out.push(`ip link set ${p} ${ifc && ifc.config.enabled === false ? "down" : "up"}`);
      if (snoop && vlanAware && !monDest.has(p)) {
        const trunk = sv?.["interface-mode"] === "TRUNK";
        for (const v of trunk ? sv["trunk-vlans"] ?? Array.from({length: 4094}, (_, i) => i + 1) : [sv?.["access-vlan"] ?? 1]) vids.add(v);
      }
    }
    if (snoop && vlanAware) out.push(...linuxVlanSnooping(snoop, vids));
    if (lateUp) out.push("ip link set br0 up");
    // port mirroring: a clsact qdisc on each source port, a matchall filter per direction with `mirred egress mirror` to the destination
    for (const s of Object.values(M.monitor(model, false))) if (s.destination && !unmade.has(s.destination)) for (const [p, d] of Object.entries(s.sources)) {
      if (unmade.has(p)) continue;
      if (!hooks.has(p)) { out.push(`tc qdisc add dev ${p} clsact`); hooks.add(p); }
      for (const h of {rx: ["ingress"], tx: ["egress"], both: ["ingress", "egress"]}[d])
        out.push(`tc filter add dev ${p} ${h} matchall action mirred egress mirror dev ${s.destination}`);
    }
    for (const p of ports) if (ifs[p] && bonds.includes(M.lagOf(ifs[p]))) out.push(`ip link set ${p} master ${M.lagOf(ifs[p])}`, `ip link set ${p} up`);
    // Layer 3 switch: each SVI is a VLAN device on the bridge itself (the bridge must carry that VLAN "self").
    if (svis.length) out.push("sysctl -w net.ipv4.ip_forward=" + (M.services(model).ipRouting === false ? 0 : 1));
    for (const p of svis) {
      const v = p.slice(4), ifc = ifs[p];
      out.push(`bridge vlan add dev br0 vid ${v} self`, `ip link add link br0 name ${p} type vlan id ${v}`);
      if (M.autoconfig6(ifc || {})) out.push(`# ${p} builds an IPv6 address from router advertisements (ipv6 address autoconfig). That is left out.`);
      for (const a of M.addressesOf6(ifc || {})) out.push(`ip -6 addr add ${a.ip}/${a.prefixLength} dev ${p}`);
      for (const a of M.allAddressesOf(ifc || {})) out.push(`ip addr add ${a.ip}/${a.prefixLength} dev ${p}`);
      out.push(`ip link set ${p} ${ifc && ifc.config.enabled === false ? "down" : "up"}`);
      if (labParity) out.push(...parity(p));
      if (labParity && (M.addressesOf6(ifc || {}).length || M.hasLinkLocal6(ifc || {}))) out.push(`sysctl -w net.ipv6.neigh.${p}.delay_first_probe_time=3600`);
    }
    out.push(...M.staticList(model).map(r => strayGateway(model, kind, r) ? strayNote(r) : staticRoute(r)));
    renderLldp(out,M.services(model),ifs);
    const routes6 = svis.length || ports.some(p => ifs[p]?.["openpacketrouter:routed"]);
    if (v6 && routes6) out.push("sysctl -w net.ipv6.conf.all.forwarding=" + forwarding6);
    renderLinkLocals(out, model, labParity);
    renderAdvertisements(out, model);
    // fixed MAC table entries: `sticky` keeps a frame on another port from moving one, as on the device
    for (const e of M.fdb(model)["openpacketrouter:static"] || []) if (!unmade.has(e.port)) out.push(`bridge fdb replace ${e.mac} dev ${e.port} master static sticky${vlanAware ? ` vlan ${e.vlan}` : ""}`);
    return out;
  }

  out.push(`sysctl -w net.ipv4.ip_forward=${kind === "router" ? 1 : 0}`);
  if (v6) out.push(`sysctl -w net.ipv6.conf.all.forwarding=${kind === "router" ? 1 : 0}`);
  // eth0.10 is an 802.1Q subinterface of eth0 (VLAN 10): create it on its parent, parents first.
  const sub = p => /^(.+)\.(\d+)$/.exec(p);
  const upParents = new Set();
  for (const p of [...ports].sort((a, b) => (sub(a) ? 1 : 0) - (sub(b) ? 1 : 0))) {
    const m = sub(p);
    if (m && !ports.includes(m[1]) && !upParents.has(m[1])) { upParents.add(m[1]); out.push(`ip link set ${m[1]} up`); }
    if (m && ifs[p]?.native) {
      for (const a of M.allAddressesOf(ifs[p])) out.push(`ip addr add ${a.ip}/${a.prefixLength} dev ${m[1]}`);
      continue;
    }
    if (m) { out.push(`ip link add link ${m[1]} name ${p} type vlan id ${ifs[p]?.["openpacketrouter:vlan"] ?? m[2]}`); if (labParity) out.push(...parity(p)); }
    const ifc = ifs[p]; if (!ifc) continue;
    for (const a of M.allAddressesOf(ifc)) out.push(`ip addr add ${a.ip}/${a.prefixLength} dev ${p}`);
    for (const a of M.addressesOf6(ifc)) out.push(`ip -6 addr add ${a.ip}/${a.prefixLength} dev ${p}${labParity && !M.services(model).dad ? " nodad" : ""}`);
    pushShaper(out, p, ifc);
    out.push(`ip link set ${p} ${ifc.config.enabled === false ? "down" : "up"}`);
    if (M.dhcpClientOf(ifc)) out.push(`busybox udhcpc -i ${p} -n -q`);
  }
  out.push(...M.staticList(model).map(r => strayGateway(model, kind, r) ? strayNote(r) : staticRoute(r)));
  // Linux assigns an omitted IPv6 metric 1024. Keep the primary ahead of a floating route.
  const routes6 = M.staticList6(model);
  const ranked = new Set(routes6.filter(r => r.distance).map(r => r.prefix));
  for (const r of routes6) {
    const dev = r.interface ? " dev " + r.interface : "";
    const metric = ranked.has(r.prefix) ? " metric " + (r.distance ?? 1) : "";
    out.push(`ip -6 route add ${r.prefix === "::/0" ? "default" : r.prefix}${r.nextHop ? " via " + r.nextHop : ""}${dev}${metric}`);
  }

  pushAcl(out, model);
  pushNat(out, model);
  const s = M.services(model);
  // a PC's or server's multicast groups: an address added with `autojoin` makes the kernel a member
  const member = ports.find(p => ifs[p] && M.addressesOf(ifs[p]).length) ?? ports[0];
  for (const group of s.multicast || []) out.push(`ip addr add ${group}/32 dev ${member} autojoin`);
  if (s.dns?.enabled) {
    const quote = text => `'${text.replaceAll("'", "'\\''")}'`;
    const option = r => ({AAAA: `--host-record=${r.name},${r.value}`, CNAME: `--cname=${r.name},${r.value}`, MX: `--mx-host=${r.name},${r.value},${r.priority}`,
      PTR: `--ptr-record=${dnsrecords.reverseName(r.name)},${r.value}`, TXT: `--txt-record=${r.name},${quote(r.value)}`})[r.type];
    out.push(["dnsmasq --no-resolv --no-hosts", ...Object.entries(s.dns.hosts).map(([n, ip]) => `--host-record=${n},${ip}`), ...(s.dns.records ?? []).map(option).filter(Boolean)].join(" "));
    for (const r of s.dns.records ?? []) if (r.type === "NS") out.push(`# dnsmasq has no NS records: ${r.name} ns ${r.value} is left out`);
  }
  const pools = model.dhcpDisabled ? [] : Object.values(s["dhcp-server"]?.pools || {}).filter(p => p.range);
  if (pools.length) {
    const first = pools[0], addresses = Object.entries(ifs).flatMap(([name, i]) => M.allAddressesOf(i).map(a => [name, a]));
    const local = p => addresses.find(([, a]) => networkOf(a.ip, a.prefixLength) === networkOf(p.range[0], a.prefixLength));
    // A relay can reach us through a different interface. Only restrict listening for local pools.
    const ports = pools.map(p => local(p)?.[0]);
    const bindings = ports.every(Boolean) ? [...new Set(ports)].map(name => `--interface=${name}`) : [];
    const mask = p => p.netmask || prefixMask(local(p)?.[1].prefixLength ?? 24);
    const args = [];
    pools.forEach((p, i) => {
      const tag = `pool${i + 1}`, ranges = dhcpRanges(p.range, s.dhcpExcluded);
      if (!ranges.length) return;
      for (const [lo, hi] of ranges)
        args.push(`--dhcp-range=set:${tag},${lo},${hi},${mask(p)},${p.lease ?? first.lease ?? 3600}`);
      // An empty router option stops dnsmasq offering itself as the gateway. With --port=0 it offers no DNS server or domain of its own.
      args.push(`--dhcp-option=tag:${tag},3${p["default-router"] ? "," + p["default-router"] : ""}`);
      if (p["dns-server"]) args.push(`--dhcp-option=tag:${tag},6,${p["dns-server"]}`);
      if (p.domain) args.push(`--dhcp-option=tag:${tag},15,${p.domain}`);
    });
    if (args.length) out.push(["dnsmasq --port=0 --no-resolv --no-hosts", ...bindings, ...args].join(" "));
  }
  const relay = model.dhcpDisabled ? [] : Object.entries(M.relayInterfaces(model)).filter(([, e]) => e.config["helper-address"].length);
  if (relay.length) {
    const args = ["dnsmasq --port=0 --no-resolv --no-hosts"];
    for (const [p, e] of relay) {
      const a = ifs[p] && M.addressesOf(ifs[p])[0];
      if (!a) { out.push(`# DHCP relay on ${p} left out because it has no IPv4 address`); continue; }
      args.push(`--interface=${p}`);
      for (const h of e.config["helper-address"]) args.push(`--dhcp-relay=${a.ip},${h}`);
    }
    if (args.length > 1) out.push(args.join(" "));
  }
  renderLldp(out,s,ifs);
  const vg = (s.vrrp || []).filter(x => x.ip);
  if (vg.length) {   // keepalived (vrrp only), one instance per group, written the way validate/vrrp does
    const conf = [];
    for (const g of vg) {
      const a = ifs[g.iface] && M.addressesOf(ifs[g.iface])[0];
      conf.push(`vrrp_instance VI_${g.iface}_${g.vrid} {`, "  state BACKUP", `  interface ${g.iface}`, `  virtual_router_id ${g.vrid}`, `  priority ${g.priority ?? 100}`,
        `  advert_int ${g.interval ?? 1}`, ...(g.preempt === false ? ["  nopreempt"] : []), ...(g.virtualMac ? ["  use_vmac"] : []),
        "  virtual_ipaddress {", `    ${g.ip}/${a ? a.prefixLength : 24} dev ${g.iface}`, "  }", "}");
    }
    out.push(`printf '%s\\n' ${conf.map(l => `'${l}'`).join(" ")} > /etc/keepalived/keepalived.conf`, "keepalived -P -f /etc/keepalived/keepalived.conf");
  }
  renderLinkLocals(out, model, labParity);
  renderAdvertisements(out, model);
  for (const [port, app] of Object.entries(s.tcp || {})) if (app === "echo") out.push(`socat TCP-LISTEN:${port},fork,reuseaddr EXEC:cat`);
  return out;
}

function dhcpRanges(range, exclusions = []) {
  let ranges = [range.map(ipToInt)];
  for (const [first, last] of exclusions.map(r => r.map(ipToInt))) {
    ranges = ranges.flatMap(([lo, hi]) => {
      if (hi < first || lo > last) return [[lo, hi]];
      return [...(lo < first ? [[lo, first - 1]] : []), ...(hi > last ? [[last + 1, hi]] : [])];
    });
  }
  return ranges.map(r => r.map(intToIp));
}

function aclMatch(r) {
  const w = [], proto = r.proto || "ip";
  if (r.src && r.src !== "any") w.push(`ip saddr ${r.src}`); if (r.dst && r.dst !== "any") w.push(`ip daddr ${r.dst}`);
  if (proto === "tcp" || proto === "udp") {
    if (r.sport !== undefined) w.push(`${proto} sport ${r.sport}`); if (r.dport !== undefined) w.push(`${proto} dport ${r.dport}`);
    if (!w.some(x => x.startsWith(proto))) w.unshift(`meta l4proto ${proto}`);
    if (r.established) w.push("tcp flags & (ack | rst) != 0");
  } else if (proto === "icmp") w.unshift(r.icmpType !== undefined ? `icmp type ${r.icmpType}${r.icmpCode !== undefined ? ` icmp code ${r.icmpCode}` : ""}` : "meta l4proto icmp");
  return w.join(" ");
}
/** nftables commands for the access lists (same translation validate/acl/run_kernel_acl.py checks against the engine):
 *  in lists -> prerouting (iifname), out lists -> forward (oifname); permit = accept, deny and the implicit deny = reject admin-prohibited. */
function pushAcl(out, model) {
  const acl = M.services(model).acl; if (!acl) return;
  const bound = Object.entries(M.interfaces(model)).filter(([, i]) => i["openpacketrouter:acl"]);
  if (!bound.length) return;
  const REJECT = "reject with icmp type admin-prohibited";
  const chains = {acl_in: [], acl_out: []};
  for (const [ifn, ifc] of bound) for (const [d, chain, sel] of [["in", "acl_in", "iifname"], ["out", "acl_out", "oifname"]]) {
    const name = ifc["openpacketrouter:acl"][d]; if (!name) continue;
    for (const r of acl.lists[name] || []) if (r.remark === undefined) chains[chain].push(`${sel} "${ifn}" ${aclMatch(r)} ${r.action === "permit" ? "accept" : REJECT}`.replace(/  +/g, " "));
    chains[chain].push(`${sel} "${ifn}" ${REJECT}`);
  }
  out.push("nft add table ip opr_acl",
    "nft 'add chain ip opr_acl acl_in { type filter hook prerouting priority -150; policy accept; }'",
    "nft 'add chain ip opr_acl acl_out { type filter hook forward priority 0; policy accept; }'",
    "nft add rule ip opr_acl acl_in ip daddr 224.0.0.0/4 accept", "nft add rule ip opr_acl acl_in ip daddr 255.255.255.255 accept");
  for (const [c, rules] of Object.entries(chains)) for (const r of rules) out.push(`nft add rule ip opr_acl ${c} ${r}`);
}

/** nftables for NAT (same translation validate/nat/run_kernel_nat.py checks against the engine): static entries -> dnat in prerouting
 *  and snat in postrouting, overload -> masquerade; the static outside addresses become secondary addresses on the outside interface (the engine answers ARP for them). */
function pushNat(out, model) {
  const nat = M.services(model).nat, ifs = M.interfaces(model); if (!nat) return;
  const side = s => Object.keys(ifs).filter(n => ifs[n]["openpacketrouter:nat"] === s);
  const ins = side("inside"), outs = side("outside"); if (!ins.length || !outs.length) return;
  const set = xs => `{ ${xs.map(x => `"${x}"`).join(", ")} }`;
  const pre = [], post = [];
  for (const s of nat.static || []) {
    if (s.proto) pre.push(`iifname ${set(outs)} ip daddr ${s.outside} ${s.proto} dport ${s.outsidePort} dnat to ${s.inside}:${s.insidePort}`);
    else { pre.push(`iifname ${set(outs)} ip daddr ${s.outside} dnat to ${s.inside}`); post.push(`iifname ${set(ins)} oifname ${set(outs)} ip saddr ${s.inside} snat to ${s.outside}`); }
  }
  for (const d of nat.dynamic || []) {   // a pool rule: `snat to FIRST-LAST` (Linux spreads the hosts over the range and has no per-host allocation or exhaustion, so a pool without overload is only approximated)
    const pl = nat.pools?.[d.pool], list = M.services(model).acl?.lists[d.acl]; if (!pl || !list) continue;
    for (const r of list) if (r.remark === undefined) post.push([`iifname ${set(ins)} oifname ${set(outs)}`, aclMatch(r), r.action === "permit" ? `snat to ${pl.start}-${pl.end}` : "return"].filter(Boolean).join(" "));
  }
  if (nat.overload?.acl) {
    if (outs.includes(nat.overload.interface)) {
      const match = `iifname ${set(ins)} oifname "${nat.overload.interface}"`;
      for (const r of M.services(model).acl.lists[nat.overload.acl]) {
        if (r.remark === undefined) post.push([match, aclMatch(r), r.action === "permit" ? "masquerade" : "return"].filter(Boolean).join(" "));
      }
    }
  } else if (nat.overload) post.push(`iifname ${set(ins)} oifname ${set(outs)} ${nat.overload.src ? `ip saddr ${nat.overload.src} ` : ""}masquerade`);
  out.push("nft add table ip opr_nat",
    "nft 'add chain ip opr_nat pre { type nat hook prerouting priority -100; policy accept; }'",
    "nft 'add chain ip opr_nat post { type nat hook postrouting priority 100; policy accept; }'");
  for (const r of pre) out.push(`nft add rule ip opr_nat pre ${r}`);
  for (const r of post) out.push(`nft add rule ip opr_nat post ${r}`);
  const own = new Set(Object.values(ifs).flatMap(i => M.allAddressesOf(i).map(a => a.ip)));
  const plen = M.addressesOf(ifs[outs[0]])[0]?.prefixLength ?? 24;
  const poolIps = (nat.dynamic || []).flatMap(d => { const pl = nat.pools?.[d.pool]; if (!pl) return []; const n = ip => ip.split(".").reduce((a, o) => a * 256 + +o, 0); return Array.from({length: n(pl.end) - n(pl.start) + 1}, (_, i) => { const v = n(pl.start) + i; return [v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255].join("."); }); });
  for (const ip of new Set([...(nat.static || []).map(s => s.outside), ...poolIps])) if (!own.has(ip)) out.push(`ip addr add ${ip}/${plen} dev ${outs[0]}`);
}

function pushShaper(out, p, ifc) {
  const sh = ifc && ifc["openpacketrouter:shaper"];
  if (sh) out.push(`tc qdisc add dev ${p} root tbf rate ${sh.rate} burst ${sh.burst} limit ${sh.limit}`);
}
/** What the validators pin so the kernel sends only the IPv6 frames the engine models: no duplicate address detection, no solicitations or
 *  advertisements of its own, no redirects, no ICMPv6 rate limit, no re-probing of used neighbors, and an nftables output rule that drops
 *  the interface's own chatter (router solicitations, MLD) so only neighbor discovery and echo are counted. */
function v6Pins(ifs, kind, dad = false) {
  const svi = p => kind === "switch" && /^vlan\d+$/.test(p);
  const val = k => k === "accept_dad" && dad ? 1 : 0;   // a `dad` device keeps duplicate address detection on (one probe, Linux's default)
  const out = ["accept_dad", "router_solicitations", "accept_ra", "accept_redirects"].flatMap(k => [`sysctl -w net.ipv6.conf.all.${k}=${val(k)}`, `sysctl -w net.ipv6.conf.default.${k}=${val(k)}`]);
  out.push("sysctl -w net.ipv6.icmp.ratelimit=0");
  // Writing `all` does not reach interfaces that already exist (only `default` applies, to new ones): pin each port itself.
  for (const p of Object.keys(ifs)) if (!/\./.test(p) && !svi(p)) for (const k of ["accept_dad", "router_solicitations", "accept_ra", "accept_redirects"]) out.push(`sysctl -w net.ipv6.conf.${p}.${k}=${val(k)}`);
  for (const [p, i] of Object.entries(ifs)) if ((M.addressesOf6(i).length || M.hasLinkLocal6(i)) && !/\./.test(p) && !svi(p)) out.push(`sysctl -w net.ipv6.neigh.${p}.delay_first_probe_time=3600`);
  out.push("nft add table ip6 opr_quiet", "nft add chain ip6 opr_quiet out '{ type filter hook output priority 0; policy accept; }'",
    "nft add rule ip6 opr_quiet out icmpv6 type '{ nd-router-solicit, mld-listener-report, mld2-listener-report, mld-listener-done }' drop");
  return out;
}
const prefixMask = p => { const n = p === 0 ? 0 : (0xffffffff << (32 - p)) >>> 0; return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join("."); };

/** A render-only backend over another backend's models (the device list and ports come from `source`). */
export function linuxBackend(source) {
  return {
    name: "linux",
    render: device => linuxCommands(source.getConfig(device), {kind: source.kind(device), ports: source.ports(device)}),
  };
}

function renderLldp(out,s,ifs) {
  if (s.lldp) {   // lldpd, configured the way validate/lldp does
    out.push("lldpd");
    if (s.lldp.txInterval !== undefined) out.push(`lldpcli configure lldp tx-interval ${s.lldp.txInterval}`);
    if (s.lldp.holdMultiplier !== undefined) out.push(`lldpcli configure lldp tx-hold ${s.lldp.holdMultiplier}`);
    if (typeof s.lldp.description === "string") out.push(`lldpcli configure system description '${s.lldp.description.replace(/'/g, "")}'`);
    for (const [port,i] of Object.entries(ifs)) {
      const tx = i["lldp-transmit"], rx = i["lldp-receive"];
      if (tx || rx) out.push(`lldpcli configure ports ${port} lldp status ${tx && rx ? "disabled" : tx ? "rx-only" : "tx-only"}`);
    }
  }
}

/** A typed link-local address takes the place of the one Linux makes from the MAC address, as on the device. */
function renderLinkLocals(out, model, labParity) {
  for (const [p, i] of Object.entries(M.interfaces(model))) {
    const address = M.linkLocal6(i); if (!address) continue;
    out.push(`sysctl -w net.ipv6.conf.${p.replace(/\./g, "/")}.addr_gen_mode=1`, `ip -6 addr flush dev ${p} scope link`,
      `ip -6 addr add ${address}/64 dev ${p}${labParity && !M.services(model).dad ? " nodad" : ""}`);
  }
}

function renderAdvertisements(out, model) {
  const conf = [];
  for (const port of Object.keys(M.interfaces(model))) {
    const r = M.advertisement(model, port);
    if (!r) continue;
    // radvd refuses a maximum interval under 4 s, a minimum (a third of it when left out) under 3 s, a router lifetime that is shorter
    // than the interval but not 0, and a preferred lifetime longer than the valid one
    const interval = Math.max(4, r.interval), lifetime = r.routerLifetime && Math.max(interval, r.routerLifetime);
    const flag = value => value ? "on" : "off";
    conf.push(`interface ${port} { AdvSendAdvert on; MaxRtrAdvInterval ${interval};${interval < 10 ? " MinRtrAdvInterval 3;" : ""} AdvDefaultLifetime ${lifetime};`,
      `AdvManagedFlag ${flag(r.managed)}; AdvOtherConfigFlag ${flag(r.other)};`);
    for (const prefix of [r.prefix, r.extraPrefix].filter(Boolean)) conf.push(`prefix ${prefix} { AdvOnLink on; AdvAutonomous ${flag(addr6.autonomousPrefix(r, prefix))};`,
      `AdvValidLifetime ${r.validLifetime}; AdvPreferredLifetime ${Math.min(r.validLifetime, r.preferredLifetime)}; };`);
    conf[conf.length - 1] += " };";
  }
  if (conf.length) out.push(`printf '%s\\n' ${conf.map(l => "'" + l.replaceAll("'", "'\\''") + "'").join(" ")} > /etc/radvd.conf`, "radvd -C /etc/radvd.conf");
}
