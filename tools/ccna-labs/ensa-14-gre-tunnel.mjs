import {ping} from "./lib.mjs";

export default {
  id: "ensa-14-gre-tunnel",
  course: "ENSA",
  topic: "Site-to-site VPN",
  covers: ["wan-technologies", "access-security", "routing-protocols"],
  title: "Join two offices with a GRE tunnel",
  about: "Build a tunnel across a provider network and run OSPF through it.",
  minutes: 35,
  goal: "Carry private traffic and routing updates between two sites across a network that knows nothing about them.",
  scenario: "The head office and a branch each have a router connected to the same internet provider. The provider routes its own addresses only, so it cannot carry packets for your private LANs. A GRE tunnel wraps each private packet inside a packet the provider can route. GRE does not encrypt anything.",
  roles: {HQ: "Head office router", ISP: "Provider router", BRANCH: "Branch router", HPC: "Head office PC", BPC: "Branch PC"},
  nodes: [
    {name: "HQ", kind: "router", model: "R2"},
    {name: "ISP", kind: "router", model: "R2"},
    {name: "BRANCH", kind: "router", model: "R2"},
    {name: "HPC", kind: "host", model: "PC"},
    {name: "BPC", kind: "host", model: "PC"},
  ],
  links: [
    ["HPC:FastEthernet0", "HQ:GigabitEthernet0/0"],
    ["HQ:GigabitEthernet0/1", "ISP:GigabitEthernet0/0"],
    ["ISP:GigabitEthernet0/1", "BRANCH:GigabitEthernet0/1"],
    ["BRANCH:GigabitEthernet0/0", "BPC:FastEthernet0"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address", "Default gateway"],
    rows: [
      ["HQ", "Gi0/0", "10.14.1.1/24", ""],
      ["HQ", "Gi0/1", "203.0.113.1/30", "203.0.113.2"],
      ["HQ", "Tunnel0", "172.16.14.1/30", ""],
      ["ISP", "Gi0/0", "203.0.113.2/30", ""],
      ["ISP", "Gi0/1", "198.51.100.2/30", ""],
      ["BRANCH", "Gi0/1", "198.51.100.1/30", "198.51.100.2"],
      ["BRANCH", "Gi0/0", "10.14.2.1/24", ""],
      ["BRANCH", "Tunnel0", "172.16.14.2/30", ""],
      ["HPC", "Fa0", "10.14.1.10/24", "10.14.1.1"],
      ["BPC", "Fa0", "10.14.2.10/24", "10.14.2.1"],
    ],
  },
  tasks: [
    {title: "Address the network", text: "Give every cabled interface and both PCs their addresses from the plan, and bring up the router interfaces. Do not add the tunnels yet."},
    {title: "Reach the other side of the provider", text: "On HQ and on BRANCH, add a default route to the provider. Check that HQ can ping 198.51.100.1. The provider needs no routes to your LANs.", hint: "`ip route 0.0.0.0 0.0.0.0` followed by the address of the provider's end of the link."},
    {title: "Build the tunnel", text: "On each office router, create Tunnel0 with its address. The tunnel source is the interface that faces the provider. The tunnel destination is the address of the other office's provider-facing interface. Check `show interfaces tunnel 0`, then ping the other end of the tunnel.", hint: "`interface tunnel 0`, then `ip address`, `tunnel source g0/1` and `tunnel destination`."},
    {title: "Route through the tunnel", text: "Run OSPF on both office routers. Include the office LAN and the tunnel network. Leave the networks that face the provider out of OSPF. Find the other office's LAN in the routing table and ping from PC to PC."},
    {title: "Look inside a packet", text: "Ping from HPC to BPC again and open one of the packets on a cable next to the provider. Find the outer addresses, the GRE header and the original addresses. Run `traceroute 10.14.2.10` on HPC and explain why the provider router is not in the list."},
    {title: "Test the tunnel's size limit", text: "The new headers take room, so the tunnel carries smaller packets than an Ethernet link. On HQ, run `ping 10.14.2.1 size 1400 df-bit`, then try size 1472 with df-bit, and then size 1472 without it."},
  ],
  answer: {
    ISP: `
      interface g0/0
       ip address 203.0.113.2 255.255.255.252
       no shutdown
      interface g0/1
       ip address 198.51.100.2 255.255.255.252
       no shutdown`,
    HQ: `
      interface g0/0
       ip address 10.14.1.1 255.255.255.0
       no shutdown
      interface g0/1
       ip address 203.0.113.1 255.255.255.252
       no shutdown
      ip route 0.0.0.0 0.0.0.0 203.0.113.2
      interface tunnel 0
       ip address 172.16.14.1 255.255.255.252
       tunnel source g0/1
       tunnel destination 198.51.100.1
      router ospf 1
       network 10.14.1.0 0.0.0.255 area 0
       network 172.16.14.0 0.0.0.3 area 0`,
    BRANCH: `
      interface g0/0
       ip address 10.14.2.1 255.255.255.0
       no shutdown
      interface g0/1
       ip address 198.51.100.1 255.255.255.252
       no shutdown
      ip route 0.0.0.0 0.0.0.0 198.51.100.2
      interface tunnel 0
       ip address 172.16.14.2 255.255.255.252
       tunnel source g0/1
       tunnel destination 203.0.113.1
      router ospf 1
       network 10.14.2.0 0.0.0.255 area 0
       network 172.16.14.0 0.0.0.3 area 0`,
    HPC: `
      interface fa0
       ip address 10.14.1.10 255.255.255.0
      ip default-gateway 10.14.1.1`,
    BPC: `
      interface fa0
       ip address 10.14.2.10 255.255.255.0
      ip default-gateway 10.14.2.1`,
  },
  practice: [
    {type: "address", task: 1, text: "HQ Gi0/0 has its address", device: "HQ", port: "g0/0", address: "10.14.1.1/24", hint: "Compare it with the plan, and bring the interface up."},
    {type: "address", task: 1, text: "HQ Gi0/1 has its address", device: "HQ", port: "g0/1", address: "203.0.113.1/30", hint: "Compare it with the plan, and bring the interface up."},
    {type: "address", task: 1, text: "ISP Gi0/0 has its address", device: "ISP", port: "g0/0", address: "203.0.113.2/30", hint: "Compare it with the plan, and bring the interface up."},
    {type: "address", task: 1, text: "ISP Gi0/1 has its address", device: "ISP", port: "g0/1", address: "198.51.100.2/30", hint: "Compare it with the plan, and bring the interface up."},
    {type: "address", task: 1, text: "BRANCH Gi0/0 has its address", device: "BRANCH", port: "g0/0", address: "10.14.2.1/24", hint: "Compare it with the plan, and bring the interface up."},
    {type: "address", task: 1, text: "BRANCH Gi0/1 has its address", device: "BRANCH", port: "g0/1", address: "198.51.100.1/30", hint: "Compare it with the plan, and bring the interface up."},
    {type: "address", task: 1, text: "HPC Fa0 has its address", device: "HPC", port: "fa0", address: "10.14.1.10/24", hint: "Compare it with the plan, and bring the interface up."},
    {type: "address", task: 1, text: "BPC Fa0 has its address", device: "BPC", port: "fa0", address: "10.14.2.10/24", hint: "Compare it with the plan, and bring the interface up."},
    {type: "ping", task: 1, text: "HPC can reach its own router", from: "HPC", to: "10.14.1.1", hint: "Check the PC's address and that the router's port is up."},
    {type: "config", task: 1, text: "HPC has its default gateway", device: "HPC", line: "ip default-gateway 10.14.1.1", exact: true, hint: "It is the router's address on the same LAN."},
    {type: "ping", task: 1, text: "BPC can reach its own router", from: "BPC", to: "10.14.2.1", hint: "Check the PC's address and that the router's port is up."},
    {type: "config", task: 1, text: "BPC has its default gateway", device: "BPC", line: "ip default-gateway 10.14.2.1", exact: true, hint: "It is the router's address on the same LAN."},
    {type: "route", task: 2, text: "HQ has a default route to the provider", device: "HQ", prefix: "0.0.0.0/0", protocol: "static", via: "203.0.113.2", hint: "The next hop is the provider's end of the link."},
    {type: "route", task: 2, text: "BRANCH has a default route to the provider", device: "BRANCH", prefix: "0.0.0.0/0", protocol: "static", via: "198.51.100.2", hint: "The next hop is the provider's end of the link."},
    {type: "ping", task: 2, text: "HQ can reach BRANCH across the provider", from: "HQ", to: "198.51.100.1", hint: "Both office routers need a default route."},
    {type: "address", task: 3, text: "HQ Tunnel0 has its address", device: "HQ", port: "Tunnel0", address: "172.16.14.1/30", hint: "Set it on the tunnel interface."},
    {type: "config", task: 3, text: "HQ's tunnel starts at the port that faces the provider", device: "HQ", under: "interface Tunnel0", line: "tunnel source GigabitEthernet0/1", hint: "Use the interface that faces the provider."},
    {type: "config", task: 3, text: "HQ's tunnel ends at the other office", device: "HQ", under: "interface Tunnel0", line: "tunnel destination 198.51.100.1", hint: "It is the other router's address that faces the provider."},
    {type: "address", task: 3, text: "BRANCH Tunnel0 has its address", device: "BRANCH", port: "Tunnel0", address: "172.16.14.2/30", hint: "Set it on the tunnel interface."},
    {type: "config", task: 3, text: "BRANCH's tunnel starts at the port that faces the provider", device: "BRANCH", under: "interface Tunnel0", line: "tunnel source GigabitEthernet0/1", hint: "Use the interface that faces the provider."},
    {type: "config", task: 3, text: "BRANCH's tunnel ends at the other office", device: "BRANCH", under: "interface Tunnel0", line: "tunnel destination 203.0.113.1", hint: "It is the other router's address that faces the provider."},
    {type: "ping", task: 3, text: "HQ can reach the other end of the tunnel", from: "HQ", to: "172.16.14.2", hint: "Each router's destination must be the other router's source."},
    {type: "route", task: 4, text: "HQ learned the other office's LAN from OSPF", device: "HQ", prefix: "10.14.2.0/24", protocol: "ospf", hint: "Both routers need their LAN and the tunnel network in OSPF."},
    {type: "route", task: 4, text: "BRANCH learned the other office's LAN from OSPF", device: "BRANCH", prefix: "10.14.1.0/24", protocol: "ospf", hint: "Both routers need their LAN and the tunnel network in OSPF."},
    {type: "config", task: 4, text: "HQ keeps the provider's network out of OSPF", device: "HQ", under: "router ospf", line: "network 203.0.113.1 0.0.0.0", absent: true, hint: "Otherwise the router tries to reach the tunnel's destination through the tunnel."},
    {type: "config", task: 4, text: "HQ does not run OSPF on the port that faces the provider", device: "HQ", under: "router ospf", line: "network interface GigabitEthernet0/1", absent: true, hint: "Leave OSPF off that port."},
    {type: "config", task: 4, text: "BRANCH keeps the provider's network out of OSPF", device: "BRANCH", under: "router ospf", line: "network 198.51.100.1 0.0.0.0", absent: true, hint: "Otherwise the router tries to reach the tunnel's destination through the tunnel."},
    {type: "config", task: 4, text: "BRANCH does not run OSPF on the port that faces the provider", device: "BRANCH", under: "router ospf", line: "network interface GigabitEthernet0/1", absent: true, hint: "Leave OSPF off that port."},
    {type: "ping", task: 4, text: "HPC can reach BPC", from: "HPC", to: "10.14.2.10", hint: "Look for the other LAN in both routing tables."},
    {type: "ping", task: 4, text: "BPC can reach HPC", from: "BPC", to: "10.14.1.10", hint: "Look for the other LAN in both routing tables."},
  ],
  checks: [
    {device: "HQ", command: "show interfaces tunnel 0", expect: /Tunnel0 is up, line protocol is up[\s\S]*destination 198\.51\.100\.1/, says: "Tunnel0 is up and points at the branch."},
    {device: "HQ", command: "show ip ospf neighbor", expect: /FULL[^\n]*Tunnel0/i, says: "HQ and BRANCH are OSPF neighbors through the tunnel."},
    {device: "HQ", command: "show ip route", expect: /O\s+10\.14\.2\.0\/24[^\n]*Tunnel0/, says: "The branch LAN is an OSPF route out Tunnel0."},
    ping("HPC", "10.14.2.10", "The head office PC reaches the branch PC."),
    ping("BPC", "10.14.1.10", "The branch PC reaches the head office PC."),
    {device: "HQ", command: "ping 10.14.2.1 size 1472 df-bit", expect: /fragmentation needed/, says: "A packet too large for the tunnel, with df-bit set, is refused."},
  ],
  troubleshooting: [
    "If Tunnel0 says line protocol is down, read the line under it in `show interfaces tunnel 0`: it gives the reason. A missing default route is the usual one.",
    "If the tunnel is up but nothing crosses it, compare the two routers: each tunnel destination must be the other router's tunnel source address.",
    "If the tunnel goes up and down and a message mentions recursive routing, a network facing the provider is in OSPF. The router then tries to reach the tunnel's destination through the tunnel. Remove that network statement.",
  ],
  further: [
    "Add `keepalive 5 3` to HQ's tunnel, shut down BRANCH's tunnel, and watch how long HQ takes to notice. Try it again without the keepalive.",
    "Add `tunnel key 100` on one router only and find out what happens to the ping.",
  ],
};
