// Shared names and small helpers for the Studio front end.
export const KINDS = ["arp", "icmp", "tcp", "udp", "dhcp", "dhcp6", "dns", "ntp", "syslog", "snmp", "netflow", "traffic", "ap-join", "radius", "tacacs", "tftp", "http", "tls", "bpdu", "lacp", "pagp", "rip", "ripng", "ospf", "ospf6", "bgp", "eigrp", "lldp", "cdp", "dtp", "vtp", "icmp6", "ndp", "ra", "vrrp", "hsrp", "eapol", "gre", "ike", "esp", "802.11", "call-control", "rtp",
  "pppoe",
  "ppp", "igmp"];
const KIND_LABEL = {pagp: "PAgP", eapol: "802.1X", ike: "IKE", esp: "ESP", ospf6: "OSPFv3", dhcp6: "DHCPv6", "ap-join": "AP join", radius: "RADIUS", tacacs: "TACACS+", bpdu: "STP", icmp6: "ICMPv6", ndp: "IPv6 ND", ra: "IPv6 RA/RS", "call-control": "Call control", rtp: "Voice", tls: "HTTPS (TLS)", netflow: "NetFlow", traffic: "Traffic",
  pppoe: "PPPoE",
  ppp: "PPP"};   // the filter and the list say STP for spanning-tree BPDUs
export const kindName = k => KIND_LABEL[k] || k.toUpperCase();
export const pktVar = k => `var(--pkt-${k.replace(".", "-")})`;   // the CSS color of a protocol (see style.css)

const VLAN_COLORS = ["#2563eb", "#dc2626", "#16a34a", "#9333ea", "#ea580c", "#0891b2", "#ca8a04", "#db2777"];
export const vlanColor = v => v === 1 ? "#98a2b3" : VLAN_COLORS[(v * 7) % VLAN_COLORS.length];

export const ms = t => `${(t * 1000).toFixed(t < 0.01 ? 3 : 1)} ms`;

// The generic switch (a switch node with no hardware `model`) is the Linux kernel bridge, not a Cisco-style switch. Studio says so wherever
// it names one: the long label in the device window and docs, the short label where space is tight.
export const LINUX_BRIDGE = {label: "Linux virtual switch", short: "Linux virtual switch",
  about: "A generic switch that behaves like a Linux bridge."};
