import {ping} from "./lib.mjs";

export default {
  id: "ensa-13-ebgp-basics",
  course: "ENSA",
  topic: "WAN routing",
  covers: ["routing-protocols", "routing-tables-paths", "wan-technologies"],
  title: "Exchange routes between two networks with eBGP",
  about: "Configure an eBGP session and advertise a LAN from each side.",
  minutes: 20,
  goal: "Use eBGP to exchange IPv4 routes between two autonomous systems.",
  scenario: "A campus and its service provider share an Ethernet link. Each router has a local LAN. Configure the routers so a campus PC can reach the provider’s test PC.",
  roles: {CAMPUS: "Campus router, AS 64512", ISP: "Provider router, AS 64513", CPC: "Campus PC", IPC: "Provider test PC"},
  nodes: [
    {name: "CAMPUS", kind: "router", model: "R2"},
    {name: "ISP", kind: "router", model: "R2"},
    {name: "CPC", kind: "host", model: "PC"},
    {name: "IPC", kind: "host", model: "PC"},
  ],
  links: [
    ["CPC:FastEthernet0", "CAMPUS:GigabitEthernet0/0"],
    ["CAMPUS:GigabitEthernet0/1", "ISP:GigabitEthernet0/1"],
    ["ISP:GigabitEthernet0/0", "IPC:FastEthernet0"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address", "Default gateway"],
    rows: [
      ["CAMPUS", "Gi0/0", "10.12.0.1/24", ""],
      ["CAMPUS", "Gi0/1", "192.0.2.1/30", ""],
      ["ISP", "Gi0/1", "192.0.2.2/30", ""],
      ["ISP", "Gi0/0", "10.13.0.1/24", ""],
      ["CPC", "Fa0", "10.12.0.10/24", "10.12.0.1"],
      ["IPC", "Fa0", "10.13.0.10/24", "10.13.0.1"],
    ],
  },
  tasks: [
    {title: "Address the links", text: "Assign the addresses and gateways in the plan. Bring up the router interfaces."},
    {title: "Configure the BGP neighbors", text: "Start BGP in AS 64512 on CAMPUS and AS 64513 on ISP. On each router, configure the other router’s transit address and AS number. Wait for the session to reach Established.", hint: "On CAMPUS, use `neighbor 192.0.2.2 remote-as 64513` under `router bgp 64512`."},
    {title: "Advertise the LANs", text: "On each router, add a BGP network statement for its local LAN. Use `network ADDRESS mask MASK` with the exact prefix and length from the routing table."},
    {title: "Follow the learned routes", text: "On CAMPUS, identify the provider’s AS in the path to its LAN. Check the routing table on ISP for the return route, then ping between the PCs in both directions."},
  ],
  answer: {
    CAMPUS: `
      interface g0/0
       ip address 10.12.0.1 255.255.255.0
       no shutdown
      interface g0/1
       ip address 192.0.2.1 255.255.255.252
       no shutdown
      router bgp 64512
       neighbor 192.0.2.2 remote-as 64513
       network 10.12.0.0 mask 255.255.255.0`,
    ISP: `
      interface g0/0
       ip address 10.13.0.1 255.255.255.0
       no shutdown
      interface g0/1
       ip address 192.0.2.2 255.255.255.252
       no shutdown
      router bgp 64513
       neighbor 192.0.2.1 remote-as 64512
       network 10.13.0.0 mask 255.255.255.0`,
    CPC: `
      interface fa0
       ip address 10.12.0.10 255.255.255.0
      ip default-gateway 10.12.0.1`,
    IPC: `
      interface fa0
       ip address 10.13.0.10 255.255.255.0
      ip default-gateway 10.13.0.1`,
  },
  practice: [
    {type: "neighbor", task: 2, text: "CAMPUS has a BGP session with ISP", device: "CAMPUS", protocol: "bgp", neighbor: "ISP", hint: "Each side names the other's address and AS number."},
    {type: "route", task: 3, text: "CAMPUS learned the provider LAN from BGP", device: "CAMPUS", prefix: "10.13.0.0/24", protocol: "bgp", hint: "ISP has to announce its network."},
    {type: "route", task: 3, text: "ISP learned the campus LAN from BGP", device: "ISP", prefix: "10.12.0.0/24", protocol: "bgp", hint: "CAMPUS has to announce its network."},
    {type: "ping", task: 4, text: "The campus PC can reach the provider test PC", from: "CPC", to: "10.13.0.10", hint: "Check the PC gateways."},
    {type: "ping", task: 4, text: "The provider test PC can reach the campus PC", from: "IPC", to: "10.12.0.10", hint: "Check the PC gateways."},
    {type: "address", task: 1, text: "CAMPUS g0/0 has its address", device: "CAMPUS", port: "g0/0", address: "10.12.0.1/24", hint: "Use the address in the plan."},
  ],
  checks: [
    {device: "CAMPUS", command: "show ip bgp summary", expect: /192\.0\.2\.2\s+64513\s+Established/, says: "The session with ISP is Established."},
    {device: "CAMPUS", command: "show ip bgp", expect: /10\.13\.0\.0\/24\s+192\.0\.2\.2[^\n]*64513/, says: "The provider LAN has next hop 192.0.2.2 and AS path 64513."},
    {device: "ISP", command: "show ip route", expect: /B\s+10\.12\.0\.0\/24.*via 192\.0\.2\.1/, says: "The campus LAN is a BGP route via 192.0.2.1."},
    ping("CPC", "10.13.0.10", "The campus PC reaches the provider test PC."),
    ping("IPC", "10.12.0.10", "The provider test PC reaches the campus PC."),
  ],
  troubleshooting: [
    "If the session stays down, check that each router can ping the other router’s transit address. Compare each remote AS with the AS on the other router.",
    "If the session comes up but a LAN prefix is missing, check that the advertising router has that exact prefix in its routing table.",
  ],
};
