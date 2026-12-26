// The lab picker groups labs by topic. A lab that is not listed here falls under "Other", so a new example folder still shows up.
export const LAB_GROUPS = [
  ["First steps", ["routed-lan-dns", "dhcp-router", "dhcp-dns-web", "dhcp-two-lans", "dhcp-relay", "cables-lab", "switch-hardware"]],
  ["Switching and VLANs", ["vlans", "intervlan-roas", "l3-switch", "voice-vlan", "mac-aging", "lacp-channel", "span-mirror", "igmp-snooping"]],
  ["Spanning tree", ["loop-no-stp", "loop-with-stp", "stp-topology-change", "rstp-fast-failover", "pvst-load-sharing", "stp-guards", "storm-control"]],
  ["Routing", ["rip-chain", "ripng-chain", "ospf-areas", "ospf-external", "eigrp-failover", "bgp-paths", "eigrp-ospf-border", "count-to-infinity", "serial-wan", "vrrp-gateway", "hsrp-gateway"]],
  ["Wireless", ["wifi-wpa2", "ap-on-vlan", "home-wireless-router", "wlc-join", "wlc-enterprise"]],
  ["IPv6", ["ipv6-basics", "ipv6-autoconfig"]],
  ["Security and services", ["acl-lab", "nat-lab", "port-security", "dhcp-snooping", "device-security", "services-lab", "tftp-backup", "lldp-neighbors"]],
  ["Traffic and TCP", ["tcp", "tcp-recovery", "bottleneck", "link-loss"]],
];

/**
 * [[group title, [{e, i}]]] for the examples list, i being the index the picker's value uses; empty groups are left out.
 * With by === "tasks", a lab that names tasks (`tasks`: slugs) sits under the task-list section of its first task, and `sections`
 * ([{name, tasks: [slug]}], from examples/index.json) gives the section order; other labs keep the groups they have by course.
 */
export function groupLabs(examples, by = "course", sections = []) {
  if (by === "tasks" && sections.length) {
    const sectionOf = new Map(sections.flatMap(s => s.tasks.map(t => [t, s.name])));
    const named = e => sectionOf.get(e.tasks?.[0]);
    const groups = new Map(sections.map(s => [s.name, []]));
    examples.forEach((e, i) => { if (named(e)) groups.get(named(e)).push({e, i}); });
    const rest = examples.filter(e => !named(e));
    return [...[...groups].filter(([, l]) => l.length), ...groupLabs(rest).map(([g, list]) => [g, list.map(({e}) => ({e, i: examples.indexOf(e)}))])];
  }
  const home = new Map(LAB_GROUPS.flatMap(([g, ids]) => ids.map(id => [id, g])));
  // A lab that names its own group (the CCNA set: "ITN: Basic device configuration") gets it, in the order the index lists them, ahead of the topic groups.
  const own = [...new Set(examples.filter(e => e.group).map(e => e.group))];
  const groups = new Map([...own.map(g => [g, []]), ...LAB_GROUPS.map(([g]) => [g, []]), ["Other", []]]);
  examples.forEach((e, i) => groups.get(e.group || home.get(e.id) || "Other").push({e, i}));
  return [...groups].filter(([, l]) => l.length);
}
