// "Behaviour checked against real Linux": which features were compared and what they were compared with
// (see validate/ and docs/STATUS.md). Pure function of the spec, so it also follows a lab you edit.
const has = (n, k) => n[k] !== undefined && n[k] !== null;
const RULES = [
  ["Spanning tree", n => has(n, "stp") && !["pvst", "rapid-pvst"].includes(n.stp.mode), "Spanning tree (Linux bridge)"],   // (per-VLAN PVST+ is a teaching model: no Linux comparison)
  ["VLANs", n => has(n, "vlans"), "VLAN filtering (Linux bridge)"],
  ["Link aggregation (LACP)", n => has(n, "channels") && Object.values(n.channels).some(c => !["desirable", "auto"].includes(c.mode)), "Link aggregation (Linux combines several links into one)"],   // (PAgP is a teaching model: no Linux comparison)
  ["MAC aging", n => has(n, "agingTime"), "MAC address aging (Linux bridge forwarding table)"],
  ["RIP", n => has(n, "rip") && n.rip.triggered !== false, "RIP routes and updates (routing software on Linux)"],
  ["RIPng", n => has(n, "ripng"), "RIPng routes and updates (routing software on Linux)"],
  ["OSPF", n => has(n, "ospf"), "OSPF routes and neighbour exchanges (routing software on Linux)"],
  ["VRRP", n => has(n, "vrrp"), "VRRP router failover (VRRP software on Linux)"],
  ["LLDP", n => has(n, "lldp"), "LLDP neighbour discovery (LLDP software on Linux)"],
  ["NAT", n => has(n, "nat"), "Address translation (Linux firewall and connection tracking)"],
  ["Access lists", n => has(n, "acl"), "Access lists (Linux firewall rules)"],
  ["Firewall zones", n => has(n, "firewall") && n.firewall.policy?.length > 0, "Zone policy and connection tracking (Linux firewall, nft and conntrack); the intrusion detector is a teaching model with no Linux comparison"],
  ["Port security", n => has(n, "portSecurity"), "Port security (Linux bridge filtering)"],
  ["DHCP snooping", n => has(n, "dhcpSnooping"), "DHCP snooping (Linux bridge filtering)"],
  ["DHCP", n => n.services && has(n.services, "dhcp"), "DHCP address assignment (DHCP server on Linux)"],
  ["NTP", n => n.services && has(n.services, "ntp"), "NTP requests and replies (NTP client on Linux)"],
  ["Storm control", n => has(n, "stormControl"), "Storm control (Linux traffic rate limiting)"],
  ["IGMP snooping", n => has(n, "igmp"), "IGMP snooping and querier (Linux bridge)"],
  ["Quality of service", n => has(n, "qos"), "Priority and shared queues, and policing (Linux traffic control)"],
  ["Port mirroring (SPAN)", n => has(n, "monitor"), "Port mirroring (Linux copies frames to a monitor port)"],
  ["DHCP relay", n => n.services && has(n.services, "dhcpRelay"), "DHCP relay (Linux forwards requests and replies)"],
  ["TCP and HTTP", n => n.services && (has(n.services, "tcp") || has(n.services, "http")), "TCP and HTTP exchanges (client and server on Linux)"],
  ["Syslog", n => n.services && has(n.services, "syslog"), "Syslog messages (sent from Linux)"],
  ["IPv6", n => has(n, "ifaces6"), "IPv6 addresses, routing and neighbour discovery (Linux IPv6 networking)"],
  ["ARP, ICMP, IPv4 routing", n => has(n, "ifaces") || has(n, "routes") || has(n, "gw"), "IPv4 addresses, static routes, ARP and ICMP (Linux IPv4 networking)"],
];
const LINK_RULES = [
  ["link rate and queues", l => l[3] && (l[3].shape || l[3].shapeBack), "Link capacity and queues (Linux traffic shaping)"],
  ["link delay and loss", l => (typeof l[2] === "number" && l[2] > 0) || (l[3] && (l[3].loss || l[3].lossBack)), "Link delay and loss (Linux network emulation)"],
];

/** The feature names and comparison descriptions for the given spec. */
export function validatedAgainst(spec) {
  const nodes = (spec && spec.nodes) || [], links = (spec && spec.links) || [];
  return RULES.filter(([, test]) => nodes.some(n => test(n))).concat(LINK_RULES.filter(([, test]) => links.some(l => Array.isArray(l) && test(l))))
    .map(([feature, , description]) => ({feature, description}));
}
