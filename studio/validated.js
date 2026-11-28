// "Checked against real Linux": which real software each feature in a lab was compared with, frame for frame
// (see validate/ and docs/STATUS.md). Pure function of the spec, so it also follows a lab you edit.
const has = (n, k) => n[k] !== undefined && n[k] !== null;
const RULES = [
  ["Spanning tree", n => has(n, "stp"), "the Linux kernel bridge (STP) in network namespaces"],
  ["VLANs", n => has(n, "vlans"), "Linux bridge VLAN filtering"],
  ["Link aggregation (LACP)", n => has(n, "channels"), "the Linux bonding driver (802.3ad)"],
  ["MAC aging", n => has(n, "agingTime"), "the Linux bridge forwarding table"],
  ["RIP", n => has(n, "rip"), "FRRouting ripd"],
  ["RIPng", n => has(n, "ripng"), "FRRouting ripngd"],
  ["OSPF", n => has(n, "ospf"), "FRRouting ospfd"],
  ["VRRP", n => has(n, "vrrp"), "keepalived"],
  ["LLDP", n => has(n, "lldp"), "lldpd"],
  ["NAT", n => has(n, "nat"), "nftables with conntrack"],
  ["Access lists", n => has(n, "acl"), "nftables"],
  ["Port security", n => has(n, "portSecurity"), "nftables bridge rules"],
  ["DHCP snooping", n => has(n, "dhcpSnooping"), "nftables bridge rules"],
  ["DHCP", n => n.services && has(n.services, "dhcp"), "dnsmasq"],
  ["NTP", n => n.services && has(n.services, "ntp"), "a real NTP client and server"],
  ["IPv6", n => has(n, "ifaces6"), "the Linux IPv6 stack"],
];

/** [{feature, against}] for the features the spec uses; features with no Linux comparison are left out. */
export function validatedAgainst(spec) {
  const nodes = (spec && spec.nodes) || [];
  return RULES.filter(([, test]) => nodes.some(n => test(n))).map(([feature, , against]) => ({feature, against}));
}
