// OpenWrt backend (renderer stub): interface addresses (IPv4 and IPv6) and static routes (IPv4 and IPv6) as UCI batch commands (`uci batch`).
// Switch VLANs (bridge-vlan sections) DHCP pools (dhcp sections) and NAT (firewall zones and redirects) are rendered; the rest follows with their working proof (docs/cli-design.md).

import * as M from "../model.js";

const mask = p => { const n = p === 0 ? 0 : (0xffffffff << (32 - p)) >>> 0; return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join("."); };
const sec = p => p.replace(/[^A-Za-z0-9_]/g, "_");

export function uciCommands(model, {ports = Object.keys(M.interfaces(model))} = {}) {
  const out = [];
  for (const p of ports) {
    const ifc = M.iface(model, p, false); if (!ifc) continue;
    const a = M.addressesOf(ifc)[0], dhcp = M.dhcpClientOf(ifc), a6 = M.addressesOf6(ifc);
    if (!a && !dhcp && !a6.length) continue;
    out.push(`set network.${sec(p)}=interface`, `set network.${sec(p)}.device='${p}'`);
    if (dhcp) out.push(`set network.${sec(p)}.proto='dhcp'`);
    else out.push(`set network.${sec(p)}.proto='static'`);
    if (a && !dhcp) out.push(`set network.${sec(p)}.ipaddr='${a.ip}'`, `set network.${sec(p)}.netmask='${mask(a.prefixLength)}'`);
    for (const x of a6) out.push(`add_list network.${sec(p)}.ip6addr='${x.ip}/${x.prefixLength}'`);   // UCI keeps the IPv6 addresses as a list
    if (ifc.config.enabled === false) out.push(`set network.${sec(p)}.disabled='1'`);
  }
  M.staticList(model).forEach((r, i) => {
    const [net, len] = r.prefix.split("/");
    out.push(`set network.route${i}=route`, `set network.route${i}.target='${net}'`, `set network.route${i}.netmask='${mask(+len)}'`, `set network.route${i}.gateway='${r.nextHop}'`);
  });
  M.staticList6(model).forEach((r, i) => {
    out.push(`set network.route6_${i}=route6`, `set network.route6_${i}.target='${r.prefix}'`, `set network.route6_${i}.gateway='${r.nextHop}'`);
  });
  // Switch VLANs: one bridge device, one bridge-vlan section per VLAN; a port is "name:u*" (untagged, the port VLAN) or "name:t" (tagged).
  const sw = ports.filter(p => { const i = M.iface(model, p, false); return i && M.switchedVlan(i, false)?.["interface-mode"]; });
  if (sw.length) {
    out.push("set network.br0=device", "set network.br0.name='br0'", "set network.br0.type='bridge'", ...sw.map(p => `add_list network.br0.ports='${p}'`));
    const byVlan = {};
    for (const p of sw) {
      const c = M.switchedVlan(M.iface(model, p, false), false);
      if (c["interface-mode"] === "ACCESS") (byVlan[c["access-vlan"] ?? 1] ||= []).push(`${p}:u*`);
      else {
        for (const v of c["trunk-vlans"]) if (v !== c["native-vlan"]) (byVlan[v] ||= []).push(`${p}:t`);
        if (c["native-vlan"] !== undefined) (byVlan[c["native-vlan"]] ||= []).push(`${p}:u*`);
      }
    }
    for (const [v, members] of Object.entries(byVlan)) out.push(`set network.bvlan${v}=bridge-vlan`, `set network.bvlan${v}.device='br0'`, `set network.bvlan${v}.vlan='${v}'`, ...members.map(m => `add_list network.bvlan${v}.ports='${m}'`));
  }
  // DHCP server pools (dnsmasq's UCI `dhcp` sections): a pool is bound to the interface whose subnet holds its range.
  // `start` is the offset of the first address from the subnet's network address, `limit` how many addresses.
  const toNum = ip => ip.split(".").reduce((n, o) => n * 256 + +o, 0);
  const pools = Object.values(M.services(model)["dhcp-server"]?.pools || {}).filter(p => p.range);
  let np = 0;
  for (const pl of pools) {
    const host = ports.find(p => { const a = M.addressesOf(M.iface(model, p, false) || {})[0]; if (!a) return false;
      const sh = 32 - a.prefixLength; return Math.floor(toNum(a.ip) / 2 ** sh) === Math.floor(toNum(pl.range[0]) / 2 ** sh); });
    if (!host) continue;                                   // a pool for a remote subnet (served through a relay) has no local interface
    const a = M.addressesOf(M.iface(model, host, false))[0], base = Math.floor(toNum(a.ip) / 2 ** (32 - a.prefixLength)) * 2 ** (32 - a.prefixLength);
    const n = `pool${np++}`;
    out.push(`set dhcp.${n}=dhcp`, `set dhcp.${n}.interface='${sec(host)}'`, `set dhcp.${n}.start='${toNum(pl.range[0]) - base}'`,
      `set dhcp.${n}.limit='${toNum(pl.range[1]) - toNum(pl.range[0]) + 1}'`, `set dhcp.${n}.leasetime='${pl.lease ?? 3600}s'`);
    if (pl["default-router"]) out.push(`add_list dhcp.${n}.dhcp_option='3,${pl["default-router"]}'`);
    if (pl["dns-server"]) out.push(`add_list dhcp.${n}.dhcp_option='6,${pl["dns-server"]}'`);
  }
  // NAT as UCI firewall: one zone for the inside interfaces, one for the outside (masq when the spec has overload), and a
  // `redirect` per static entry (DNAT of the outside address, with src_dip so the rule matches only that address).
  const nat = M.services(model).nat;
  const side = w => ports.filter(p => M.iface(model, p, false)?.["openpacketrouter:nat"] === w);
  const ins = side("inside"), outs = side("outside");
  let fw = false;
  if (nat && ins.length && outs.length) {
    fw = true;
    out.push("set firewall.lan=zone", "set firewall.lan.name='lan'", ...ins.map(p => `add_list firewall.lan.network='${sec(p)}'`),
      "set firewall.wan=zone", "set firewall.wan.name='wan'", ...outs.map(p => `add_list firewall.wan.network='${sec(p)}'`));
    if (nat.overload) out.push("set firewall.wan.masq='1'", ...(nat.overload.src ? [`add_list firewall.wan.masq_src='${nat.overload.src}'`] : []));
    (nat.static || []).forEach((r, i) => {
      out.push(`set firewall.static${i}=redirect`, `set firewall.static${i}.target='DNAT'`, `set firewall.static${i}.src='wan'`, `set firewall.static${i}.dest='lan'`,
        `set firewall.static${i}.src_dip='${r.outside}'`, `set firewall.static${i}.dest_ip='${r.inside}'`);
      if (r.proto) out.push(`set firewall.static${i}.proto='${r.proto}'`, `set firewall.static${i}.src_dport='${r.outsidePort}'`, `set firewall.static${i}.dest_port='${r.insidePort}'`);
      else out.push(`set firewall.static${i}.proto='all'`);
    });
  }
  // ACLs as fw4 rules: one `rule` per entry with `device` + `direction` (no zone), then a closing REJECT per bound list (the implicit deny).
  const acl = M.services(model).acl; let nrule = 0;
  for (const p of ports) {
    const b = M.iface(model, p, false)?.["openpacketrouter:acl"]; if (!b || !acl) continue;
    for (const d of ["in", "out"]) {
      if (!b[d]) continue;
      // fw4 puts a rule with src and dest in its forward chain, with only src in its input chain (and with neither in output, which no ACL means).
      // An `in` list also applies to traffic for the router itself (the engine checks it before routing), so it gets the same rules a second time with only src.
      const rule = (r, to) => {
        const n = `acl${nrule++}`, v = k => `set firewall.${n}.${k}`;
        out.push(`set firewall.${n}=rule`, v(`name`) + `='${b[d]}-${sec(p)}-${d}${to ? "" : "-local"}'`, v("device") + `='${p}'`, v("direction") + `='${d}'`, v("family") + "='ipv4'", v("src") + "='*'");
        if (to) out.push(v("dest") + "='*'");
        if (r?.proto && r.proto !== "ip") out.push(v("proto") + `='${r.proto}'`);
        if (r?.src) out.push(v("src_ip") + `='${r.src}'`);
        if (r?.dst) out.push(v("dest_ip") + `='${r.dst}'`);
        if (r?.sport !== undefined) out.push(v("src_port") + `='${r.sport}'`);
        if (r?.dport !== undefined) out.push(v("dest_port") + `='${r.dport}'`);
        if (r?.icmpType !== undefined) out.push(v("icmp_type") + `='${r.icmpType}'`);
        if (r?.established) out.push(v("extra") + "='tcp flags & (ack | rst) != 0'");
        out.push(v("target") + `='${r && r.action === "permit" ? "ACCEPT" : "REJECT"}'`);
      };
      for (const to of d === "in" ? [true, false] : [true]) { for (const r of acl.lists[b[d]] || []) rule(r, to); rule(null, to); }
      fw = true;
    }
  }
  out.push("commit network");
  if (np) out.push("commit dhcp");
  if (fw) out.push("commit firewall");
  return out;
}

export function openwrtBackend(source) {
  return {name: "openwrt", render: device => uciCommands(source.getConfig(device), {ports: source.ports(device)})};
}
