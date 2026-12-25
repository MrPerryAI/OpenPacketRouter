import {ping} from "./lib.mjs";

export default {
  id: "itn-08-ping-and-traceroute",
  course: "ITN",
  topic: "Network troubleshooting",
  covers: ["cli-tools", "troubleshooting-methodology", "routing-tables-paths"],
  title: "Trace an IPv4 path through three routers",
  about: "Use ping to verify two-way connectivity and traceroute to identify each hop.",
  minutes: 30,
  goal: "Match traceroute replies to router interfaces and use the routing table to explain where traffic goes next.",
  scenario: "A field office technician needs to reach a records PC at the main office. Each PC is cabled directly to its local router, and the office routers are joined through a transit router.",
  roles: {R1: "Field router", R2: "Transit router", R3: "Main office router", FIELD: "Field PC", RECORDS: "Records PC"},
  nodes: [
    {name: "R1", kind: "router", model: "R2"},
    {name: "R2", kind: "router", model: "R2"},
    {name: "R3", kind: "router", model: "R2"},
    {name: "FIELD", kind: "host", model: "PC"},
    {name: "RECORDS", kind: "host", model: "PC"},
  ],
  links: [
    ["FIELD:FastEthernet0", "R1:GigabitEthernet0/0"],
    ["R1:GigabitEthernet0/1", "R2:GigabitEthernet0/0"],
    ["R2:GigabitEthernet0/1", "R3:GigabitEthernet0/0"],
    ["R3:GigabitEthernet0/1", "RECORDS:FastEthernet0"],
  ],
  plan: {
    columns: ["Device", "Interface", "IPv4 address", "Default gateway"],
    rows: [
      ["FIELD", "FastEthernet0", "192.168.81.10/24", "192.168.81.1"],
      ["R1", "GigabitEthernet0/0", "192.168.81.1/24", ""],
      ["R1", "GigabitEthernet0/1", "10.8.12.1/30", ""],
      ["R2", "GigabitEthernet0/0", "10.8.12.2/30", ""],
      ["R2", "GigabitEthernet0/1", "10.8.23.1/30", ""],
      ["R3", "GigabitEthernet0/0", "10.8.23.2/30", ""],
      ["R3", "GigabitEthernet0/1", "192.168.83.1/24", ""],
      ["RECORDS", "FastEthernet0", "192.168.83.10/24", "192.168.83.1"],
    ],
  },
  tasks: [
    {title: "Bring up the links", text: "Configure the addresses and PC gateways from the plan and enable every cabled router interface. Ping the local gateway from FIELD and RECORDS."},
    {title: "Install routes to the office LANs", text: "On R1, route 192.168.83.0/24 via 10.8.12.2. On R3, route 192.168.81.0/24 via 10.8.23.1. On R2, route 192.168.81.0/24 via 10.8.12.1 and 192.168.83.0/24 via 10.8.23.2.", hint: "Use `ip route` with a destination prefix and the IPv4 address of the next hop."},
    {title: "Test end-to-end reachability", text: "Ping RECORDS from FIELD. The ICMP echo request must reach RECORDS, and its echo reply must have a route back."},
    {title: "Read the path", text: "Run `traceroute` from FIELD to RECORDS. Match each hop address to the plan. Traceroute starts with a TTL of 1 and increases it on each probe. A router replies with ICMP Time Exceeded when it decrements the TTL to zero."},
  ],
  answer: {
    R1: `
      interface g0/0
       ip address 192.168.81.1 255.255.255.0
       no shutdown
      interface g0/1
       ip address 10.8.12.1 255.255.255.252
       no shutdown
      exit
      ip route 192.168.83.0/24 10.8.12.2`,
    R2: `
      interface g0/0
       ip address 10.8.12.2 255.255.255.252
       no shutdown
      interface g0/1
       ip address 10.8.23.1 255.255.255.252
       no shutdown
      exit
      ip route 192.168.81.0/24 10.8.12.1
      ip route 192.168.83.0/24 10.8.23.2`,
    R3: `
      interface g0/0
       ip address 10.8.23.2 255.255.255.252
       no shutdown
      interface g0/1
       ip address 192.168.83.1 255.255.255.0
       no shutdown
      exit
      ip route 192.168.81.0/24 10.8.23.1`,
    FIELD: `
      interface fa0
       ip address 192.168.81.10 255.255.255.0
      exit
      ip default-gateway 192.168.81.1`,
    RECORDS: `
      interface fa0
       ip address 192.168.83.10 255.255.255.0
      exit
      ip default-gateway 192.168.83.1`,
  },
  practice: [
    {type: "ping", task: 1, text: "FIELD can reach its gateway", from: "FIELD", to: "192.168.81.1", hint: "Start at the first hop."},
    {type: "route", task: 2, text: "R1 knows the way to the records office", device: "R1", prefix: "192.168.83.0/24", hint: "Add a route for 192.168.83.0/24. A default route is not enough for this task."},
    {type: "route", task: 2, text: "R3 knows the way back to the field office", device: "R3", prefix: "192.168.81.0/24", hint: "Give replies their own route to 192.168.81.0/24."},
    {type: "ping", task: 3, text: "FIELD can reach RECORDS", from: "FIELD", to: "192.168.83.10", hint: "Follow the path one router at a time, in both directions."},
    {type: "route", task: 2, text: "R2 has a route to the FIELD LAN", device: "R2", prefix: "192.168.81.0/24", via: "10.8.12.1", hint: "Add the static route on R2."},
    {type: "route", task: 2, text: "R2 has a route to the RECORDS LAN", device: "R2", prefix: "192.168.83.0/24", via: "10.8.23.2", hint: "Add the static route on R2."},
  ],
  checks: [
    ping("FIELD", "192.168.81.1", "FIELD reaches its first hop."),
    ping("FIELD", "192.168.83.10", "RECORDS replies to FIELD across the routed path."),
    {device: "FIELD", command: "traceroute 192.168.83.10", expect: [/^\s*1\s+192\.168\.81\.1\b/m, /^\s*2\s+10\.8\.12\.2\b/m, /^\s*3\s+10\.8\.23\.2\b/m, /^\s*4\s+192\.168\.83\.10\b/m, "Destination 192.168.83.10 reached."], says: "The trace lists R1, R2, and R3 in order, followed by RECORDS."},
    {device: "R2", command: "show ip route", expect: [/S\s+192\.168\.81\.0\/24\s+via\s+10\.8\.12\.1/, /S\s+192\.168\.83\.0\/24\s+via\s+10\.8\.23\.2/], says: "The transit router sends traffic for the field office to R1 and traffic for the main office to R3."},
  ],
  troubleshooting: [
    "If the first hop fails to answer, check FIELD's gateway and R1's LAN interface.",
    "If a later hop is silent, check routes both toward the destination and back toward FIELD. ICMP error replies also need a return path.",
  ],
  further: ["Trace from RECORDS back to FIELD. Compare the order of the routers and match the reverse hop addresses to the plan."],
};
