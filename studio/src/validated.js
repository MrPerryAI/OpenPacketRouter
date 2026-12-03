// "Checked against real Linux": which real software each feature in a lab was compared with, frame for frame
// (see validate/ and docs/STATUS.md). Pure function of the spec, so it also follows a lab you edit.
const has = (n, k) => n[k] !== undefined && n[k] !== null;
const RULES = [
  ["Spanning tree", n => has(n, "stp") && !["pvst", "rapid-pvst"].includes(n.stp.mode), "the Linux kernel bridge (STP) in network namespaces"],   // (per-VLAN PVST+ is a teaching model: no Linux comparison)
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
  ["NTP", n => n.services && has(n.services, "ntp"), "ntpdate (a real NTP client)"],
  ["Storm control", n => has(n, "stormControl"), "tc police"],
  ["Port mirroring (SPAN)", n => has(n, "monitor"), "tc mirred"],
  ["DHCP relay", n => n.services && has(n.services, "dhcpRelay"), "the Linux DHCP relay path (dnsmasq as the server)"],
  ["TCP and HTTP", n => n.services && (has(n.services, "tcp") || has(n.services, "http")), "Linux sockets (real TCP client and server)"],
  ["Syslog", n => n.services && has(n.services, "syslog"), "util-linux logger"],
  ["IPv6", n => has(n, "ifaces6"), "the Linux IPv6 stack"],
  ["Addresses, static routes, ARP, ICMP", n => has(n, "ifaces") || has(n, "routes") || has(n, "gw"), "the Linux kernel's IPv4 stack"],
];
// Link options: a shaped link (shape / shapeBack) is the tbf qdisc; delay and deterministic loss are tc netem.
const LINK_RULES = [
  ["Link capacity and queues", l => l[3] && (l[3].shape || l[3].shapeBack), "tc tbf"],
  ["Link delay and loss", l => (typeof l[2] === "number" && l[2] > 0) || (l[3] && (l[3].loss || l[3].lossBack)), "tc netem"],
];

/** [{feature, against}] for the features the spec uses; features with no Linux comparison are left out. */
export function validatedAgainst(spec) {
  const nodes = (spec && spec.nodes) || [], links = (spec && spec.links) || [];
  return RULES.filter(([, test]) => nodes.some(n => test(n))).concat(LINK_RULES.filter(([, test]) => links.some(l => Array.isArray(l) && test(l))))
    .map(([feature, , against]) => ({feature, against}));
}
