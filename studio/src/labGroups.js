// The lab picker groups labs by topic. A lab that is not listed here falls under "Other", so a new example folder still shows up.
export const LAB_GROUPS = [
  ["First steps", ["routed-lan-dns", "dhcp-router", "dhcp-dns-web", "dhcp-two-lans", "dhcp-relay", "cables-lab", "switch-hardware"]],
  ["Switching and VLANs", ["vlans", "intervlan-roas", "l3-switch", "voice-vlan", "mac-aging", "lacp-channel", "span-mirror"]],
  ["Spanning tree", ["loop-no-stp", "loop-with-stp", "stp-topology-change", "rstp-fast-failover", "pvst-load-sharing", "stp-guards", "storm-control"]],
  ["Routing", ["rip-chain", "ripng-chain", "ospf-areas", "ospf-external", "eigrp-failover", "bgp-paths", "eigrp-ospf-border", "count-to-infinity", "serial-wan", "vrrp-gateway"]],
  ["IPv6", ["ipv6-basics", "ipv6-autoconfig"]],
  ["Security and services", ["acl-lab", "nat-lab", "port-security", "dhcp-snooping", "device-security", "services-lab", "lldp-neighbors"]],
  ["Traffic and TCP", ["tcp", "tcp-recovery", "bottleneck", "link-loss"]],
];

/** [[group title, [{e, i}]]] for the examples list, i being the index the picker's value uses; empty groups are left out. */
export function groupLabs(examples) {
  const home = new Map(LAB_GROUPS.flatMap(([g, ids]) => ids.map(id => [id, g])));
  const groups = new Map([...LAB_GROUPS.map(([g]) => [g, []]), ["Other", []]]);
  examples.forEach((e, i) => groups.get(home.get(e.id) || "Other").push({e, i}));
  return [...groups].filter(([, l]) => l.length);
}
