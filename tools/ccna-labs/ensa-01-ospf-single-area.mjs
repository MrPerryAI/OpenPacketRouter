import {ping} from "./lib.mjs";

export default {
  id: "ensa-01-ospf-single-area",
  course: "ENSA",
  topic: "OSPF",
  covers: ["routing-protocols", "routing-tables-paths"],
  title: "Route between sites with single-area OSPF",
  about: "Use OSPFv2 to exchange IPv4 routes across three routers in area 0.",
  minutes: 30,
  goal: "Build two OSPF adjacencies so hosts at opposite ends can reach each other.",
  scenario: "A district library links its East and West branches through a router at the district office. Each branch has one PC cabled to its local router, and each branch router has a separate Ethernet link to the district router.",
  roles: {EAST: "East branch router", CORE: "District router", WEST: "West branch router", EPC: "East branch PC", WPC: "West branch PC"},
  nodes: [
    {name: "EAST", kind: "router", model: "R2"},
    {name: "CORE", kind: "router", model: "R2"},
    {name: "WEST", kind: "router", model: "R2"},
    {name: "EPC", kind: "host", model: "PC"},
    {name: "WPC", kind: "host", model: "PC"},
  ],
  links: [
    ["EPC:FastEthernet0", "EAST:GigabitEthernet0/0"],
    ["EAST:GigabitEthernet0/1", "CORE:GigabitEthernet0/0"],
    ["CORE:GigabitEthernet0/1", "WEST:GigabitEthernet0/1"],
    ["WEST:GigabitEthernet0/0", "WPC:FastEthernet0"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address", "Default gateway"],
    rows: [
      ["EAST", "Gi0/0", "10.11.1.1/24", ""],
      ["EAST", "Gi0/1", "10.11.12.1/30", ""],
      ["CORE", "Gi0/0", "10.11.12.2/30", ""],
      ["CORE", "Gi0/1", "10.11.23.1/30", ""],
      ["WEST", "Gi0/1", "10.11.23.2/30", ""],
      ["WEST", "Gi0/0", "10.11.3.1/24", ""],
      ["EPC", "Fa0", "10.11.1.10/24", "10.11.1.1"],
      ["WPC", "Fa0", "10.11.3.10/24", "10.11.3.1"],
    ],
  },
  tasks: [
    {title: "Address the links", text: "Assign the IPv4 addresses and PC gateways in the plan. Bring up the router interfaces."},
    {title: "Set the router IDs", text: "Start OSPFv2 with `router ospf` on EAST, CORE and WEST. Set their router IDs to 1.1.1.1, 2.2.2.2 and 3.3.3.3 respectively."},
    {title: "Add the connected networks to area 0", text: "Use a network statement for each connected subnet on each router, including the PC LANs.", hint: "`network 10.11.12.0/30 area 0` selects both ends of the East transit link when entered on EAST and CORE."},
    {title: "Trace the learned routes", text: "Find both OSPF neighbors on CORE and identify the next hop for the West LAN on EAST. Ping between the PCs in both directions."},
  ],
  answer: {
    EAST: `
      interface g0/0
       ip address 10.11.1.1 255.255.255.0
       no shutdown
      interface g0/1
       ip address 10.11.12.1 255.255.255.252
       no shutdown
      router ospf
       router-id 1.1.1.1
       network 10.11.1.0/24 area 0
       network 10.11.12.0/30 area 0`,
    CORE: `
      interface g0/0
       ip address 10.11.12.2 255.255.255.252
       no shutdown
      interface g0/1
       ip address 10.11.23.1 255.255.255.252
       no shutdown
      router ospf
       router-id 2.2.2.2
       network 10.11.12.0/30 area 0
       network 10.11.23.0/30 area 0`,
    WEST: `
      interface g0/0
       ip address 10.11.3.1 255.255.255.0
       no shutdown
      interface g0/1
       ip address 10.11.23.2 255.255.255.252
       no shutdown
      router ospf
       router-id 3.3.3.3
       network 10.11.3.0/24 area 0
       network 10.11.23.0/30 area 0`,
    EPC: `
      interface fa0
       ip address 10.11.1.10 255.255.255.0
      ip default-gateway 10.11.1.1`,
    WPC: `
      interface fa0
       ip address 10.11.3.10 255.255.255.0
      ip default-gateway 10.11.3.1`,
  },
  practice: [
    {type: "neighbor", task: 4, text: "CORE and EAST are OSPF neighbors", device: "CORE", protocol: "ospf", neighbor: "EAST", hint: "Both ends need OSPF on their shared link, in the same area."},
    {type: "neighbor", task: 4, text: "CORE and WEST are OSPF neighbors", device: "CORE", protocol: "ospf", neighbor: "WEST", hint: "Both ends need OSPF on their shared link, in the same area."},
    {type: "route", task: 3, text: "EAST learned the West LAN from OSPF", device: "EAST", prefix: "10.11.3.0/24", protocol: "ospf", hint: "WEST has to include its LAN in OSPF."},
    {type: "route", task: 3, text: "WEST learned the East LAN from OSPF", device: "WEST", prefix: "10.11.1.0/24", protocol: "ospf", hint: "EAST has to include its LAN in OSPF."},
    {type: "ping", task: 4, text: "The East PC can reach the West PC", from: "EPC", to: "10.11.3.10", hint: "Check the PC gateways, then the routes on each router."},
    {type: "ping", task: 4, text: "The West PC can reach the East PC", from: "WPC", to: "10.11.1.10", hint: "Check the PC gateways, then the routes on each router."},
    {type: "config", task: 2, text: "EAST uses router ID 1.1.1.1", device: "EAST", under: "router ospf", line: "router-id 1.1.1.1", hint: "Set the router ID inside the routing process."},
    {type: "config", task: 2, text: "CORE uses router ID 2.2.2.2", device: "CORE", under: "router ospf", line: "router-id 2.2.2.2", hint: "Set the router ID inside the routing process."},
    {type: "config", task: 2, text: "WEST uses router ID 3.3.3.3", device: "WEST", under: "router ospf", line: "router-id 3.3.3.3", hint: "Set the router ID inside the routing process."},
    {type: "ping", task: 1, text: "EPC can reach its gateway", from: "EPC", to: "10.11.1.1", hint: "Check the address, mask and that the port is up."},
  ],
  checks: [
    {device: "CORE", command: "show ip ospf neighbor", expect: [/1\.1\.1\.1.*Full/, /3\.3\.3\.3.*Full/], says: "Both branch routers are in the FULL state."},
    {device: "EAST", command: "show ip route", expect: /O\s+10\.11\.3\.0\/24.*via 10\.11\.12\.2/, says: "The West LAN appears as an OSPF route through CORE."},
    {device: "WEST", command: "show ip route", expect: /O\s+10\.11\.1\.0\/24.*via 10\.11\.23\.1/, says: "The East LAN appears as an OSPF route through CORE."},
    ping("EPC", "10.11.3.10", "The East PC reaches the West PC."),
    ping("WPC", "10.11.1.10", "The West PC reaches the East PC."),
  ],
  troubleshooting: [
    "If a neighbor is missing, check that the transit interfaces are up and their subnets are in area 0 on both ends.",
    "If the routes are present but pings fail, check the default gateway on each PC.",
  ],
  further: ["Use `show ip ospf database` on CORE to find the advertisements from both branch routers."],
};
