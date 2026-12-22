import {ping} from "./lib.mjs";

export default {
  id: "net-06-routing-table-and-path",
  course: "NET",
  topic: "Routing tables",
  covers: ["routing-tables-paths", "cli-tools", "address-formats"],
  title: "Predict the path from the routing table",
  about: "Give one router a default route, a broad route and a narrow route to the same address block, then predict and trace which next hop each destination uses.",
  minutes: 40,
  goal: "Read a routing table the way a router does: the longest matching prefix wins, and the default route catches the rest.",
  scenario: "The head office router R1 reaches two sites. The regional router R2 serves 10.90.7.0/24. The depot router R3 serves 10.90.4.0/24 and the link to the internet. Both 10.90.7.0/24 and 10.90.4.0/24 sit inside 10.90.0.0/16, so more than one route on R1 matches a depot address.",
  roles: {OFFICE: "Head office PC", R1: "Head office router", R2: "Regional router", R3: "Depot and internet router", REGION: "Regional PC", DEPOT: "Depot PC", WEB: "Internet web server"},
  nodes: [
    {name: "R1", kind: "router", model: "R4"},
    {name: "R2", kind: "router", model: "R2"},
    {name: "R3", kind: "router", model: "R4"},
    {name: "OFFICE", kind: "host", model: "PC"},
    {name: "REGION", kind: "host", model: "PC"},
    {name: "DEPOT", kind: "host", model: "PC"},
    {name: "WEB", kind: "server", model: "SERVER"},
  ],
  links: [
    ["OFFICE:FastEthernet0", "R1:GigabitEthernet0/0"],
    ["R1:GigabitEthernet0/1", "R2:GigabitEthernet0/0"],
    ["R1:GigabitEthernet0/2", "R3:GigabitEthernet0/0"],
    ["R2:GigabitEthernet0/1", "REGION:FastEthernet0"],
    ["R3:GigabitEthernet0/1", "DEPOT:FastEthernet0"],
    ["R3:GigabitEthernet0/2", "WEB:GigabitEthernet0"],
  ],
  plan: {
    columns: ["Device", "Interface", "IPv4 address", "Gateway"],
    rows: [
      ["OFFICE", "Fa0", "10.90.1.10/24", "10.90.1.1"],
      ["R1", "Gi0/0", "10.90.1.1/24", ""],
      ["R1", "Gi0/1", "10.90.12.1/30", ""],
      ["R1", "Gi0/2", "10.90.13.1/30", ""],
      ["R2", "Gi0/0", "10.90.12.2/30", ""],
      ["R2", "Gi0/1", "10.90.7.1/24", ""],
      ["REGION", "Fa0", "10.90.7.10/24", "10.90.7.1"],
      ["R3", "Gi0/0", "10.90.13.2/30", ""],
      ["R3", "Gi0/1", "10.90.4.1/24", ""],
      ["R3", "Gi0/2", "203.0.113.1/24", ""],
      ["DEPOT", "Fa0", "10.90.4.10/24", "10.90.4.1"],
      ["WEB", "Gi0", "203.0.113.10/24", "203.0.113.1"],
    ],
  },
  tasks: [
    {title: "Bring up the interfaces", text: "Address every device from the plan, give the hosts their gateways and bring up the router ports. R2 and R3 each need a default route back to R1 so replies can return."},
    {title: "Write three routes on R1", text: "Send 10.90.0.0/16 to R2 at 10.90.12.2. Send 10.90.4.0/24 to R3 at 10.90.13.2. Send the default route 0.0.0.0/0 to R3 as well.", hint: "A route is `ip route PREFIX NEXTHOP`."},
    {title: "Predict before you test", text: "For each destination, write down which routes on R1 match and which next hop wins: DEPOT at 10.90.4.10, REGION at 10.90.7.10 and WEB at 203.0.113.10. A router picks the matching route with the longest prefix, and the default route only when nothing else matches."},
    {title: "Trace each path", text: "On OFFICE run `traceroute` to each of the three destinations. The second hop is R2 or R3. Compare it with your prediction. Then read `show ip route` on R1."},
  ],
  answer: {
    R1: `
      interface g0/0
       ip address 10.90.1.1 255.255.255.0
       no shutdown
      interface g0/1
       ip address 10.90.12.1 255.255.255.252
       no shutdown
      interface g0/2
       ip address 10.90.13.1 255.255.255.252
       no shutdown
      exit
      ip route 10.90.0.0/16 10.90.12.2
      ip route 10.90.4.0/24 10.90.13.2
      ip route 0.0.0.0/0 10.90.13.2`,
    R2: `
      interface g0/0
       ip address 10.90.12.2 255.255.255.252
       no shutdown
      interface g0/1
       ip address 10.90.7.1 255.255.255.0
       no shutdown
      exit
      ip route 0.0.0.0/0 10.90.12.1`,
    R3: `
      interface g0/0
       ip address 10.90.13.2 255.255.255.252
       no shutdown
      interface g0/1
       ip address 10.90.4.1 255.255.255.0
       no shutdown
      interface g0/2
       ip address 203.0.113.1 255.255.255.0
       no shutdown
      exit
      ip route 0.0.0.0/0 10.90.13.1`,
    OFFICE: `
      interface fa0
       ip address 10.90.1.10 255.255.255.0
      ip default-gateway 10.90.1.1`,
    REGION: `
      interface fa0
       ip address 10.90.7.10 255.255.255.0
      ip default-gateway 10.90.7.1`,
    DEPOT: `
      interface fa0
       ip address 10.90.4.10 255.255.255.0
      ip default-gateway 10.90.4.1`,
    WEB: `
      interface gi0
       ip address 203.0.113.10 255.255.255.0
      ip default-gateway 203.0.113.1`,
  },
  practice: [
    {type: "route", task: 2, text: "R1 has the broad route through R2", device: "R1", prefix: "10.90.0.0/16", via: "10.90.12.2", hint: "It covers every office network."},
    {type: "route", task: 2, text: "R1 has the narrower route through R3", device: "R1", prefix: "10.90.4.0/24", via: "10.90.13.2", hint: "The longer prefix wins."},
    {type: "route", task: 2, text: "R1 has a default route through R3", device: "R1", prefix: "0.0.0.0/0", via: "10.90.13.2", hint: "It matches anything else."},
    {type: "ping", task: 4, text: "OFFICE can reach REGION", from: "OFFICE", to: "10.90.7.10", hint: "Check the route on R1 and the way back on R2."},
    {type: "ping", task: 4, text: "OFFICE can reach DEPOT", from: "OFFICE", to: "10.90.4.10", hint: "Check the route on R1 and the way back on R3."},
    {type: "ping", task: 4, text: "OFFICE can reach the web server", from: "OFFICE", to: "203.0.113.10", hint: "Check the default route."},
    {type: "ping", task: 1, text: "REGION can reach OFFICE", from: "REGION", to: "10.90.1.10", hint: "R2 needs a default route back."},
    {type: "ping", task: 1, text: "DEPOT can reach OFFICE", from: "DEPOT", to: "10.90.1.10", hint: "R3 needs a default route back."},
  ],
  checks: [
    {device: "R1", command: "show ip route", expect: [/S\s+10\.90\.0\.0\/16 via 10\.90\.12\.2/, /S\s+10\.90\.4\.0\/24 via 10\.90\.13\.2/, /S\s+0\.0\.0\.0\/0 via 10\.90\.13\.2/], says: "R1 holds the broad route, the narrow route and the default route."},
    {device: "OFFICE", command: "traceroute 10.90.7.10", expect: [/^\s*2\s+10\.90\.12\.2\b/m, "Destination 10.90.7.10 reached."], says: "REGION is reached through R2: only the /16 route matches."},
    {device: "OFFICE", command: "traceroute 10.90.4.10", expect: [/^\s*2\s+10\.90\.13\.2\b/m, "Destination 10.90.4.10 reached."], says: "DEPOT is reached through R3: the /24 route is longer than the /16 route that also matches."},
    {device: "OFFICE", command: "traceroute 203.0.113.10", expect: [/^\s*2\s+10\.90\.13\.2\b/m, "Destination 203.0.113.10 reached."], says: "WEB is reached through R3: only the default route matches."},
    ping("WEB", "10.90.1.10", "Replies and new requests return to the office."),
  ],
  troubleshooting: [
    "If a trace stops at hop 2, that router has no route back to 10.90.1.0/24. Give it a default route to R1.",
    "If DEPOT goes through R2, check the prefix length of the route you gave R3's network.",
  ],
  further: ["Remove the /24 route and trace DEPOT again. The trace bounces between R1 and R2 and never reaches DEPOT. Explain which route sends it to R2 and which route on R2 sends it back."],
};
