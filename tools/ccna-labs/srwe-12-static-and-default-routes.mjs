import {ping} from "./lib.mjs";

export default {
  id: "srwe-12-static-and-default-routes",
  course: "SRWE",
  topic: "Static routing",
  covers: ["routing-tables-paths"],
  title: "Set primary, backup and default routes",
  about: "Connect three routers with static routes and prefer a direct path over a backup.",
  minutes: 30,
  goal: "Route a branch PC to a remote LAN over a preferred static route and use a default route for other traffic.",
  scenario: "A ferry operator has three routers named TICKET, HUB and OPS cabled in a triangle. A ticket-office PC is cabled to TICKET, and a support PC is cabled to OPS. The direct TICKET–OPS link is the preferred path between the PCs, with HUB available as a backup.",
  roles: {TICKET: "Ticket office router", HUB: "Transit router", OPS: "Operations router", DESK: "Ticket office PC", HELP: "Support PC"},
  nodes: [
    {name: "TICKET", kind: "router", model: "R4"},
    {name: "HUB", kind: "router", model: "R2"},
    {name: "OPS", kind: "router", model: "R4"},
    {name: "DESK", kind: "host", model: "PC"},
    {name: "HELP", kind: "host", model: "PC"},
  ],
  links: [
    ["TICKET:GigabitEthernet0/0", "OPS:GigabitEthernet0/0"],
    ["TICKET:GigabitEthernet0/1", "HUB:GigabitEthernet0/0"],
    ["HUB:GigabitEthernet0/1", "OPS:GigabitEthernet0/1"],
    ["DESK:FastEthernet0", "TICKET:GigabitEthernet0/2"],
    ["HELP:FastEthernet0", "OPS:GigabitEthernet0/2"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address", "Default gateway"],
    rows: [
      ["TICKET", "Gi0/0", "10.32.0.1/30", ""], ["OPS", "Gi0/0", "10.32.0.2/30", ""],
      ["TICKET", "Gi0/1", "10.32.0.5/30", ""], ["HUB", "Gi0/0", "10.32.0.6/30", ""],
      ["HUB", "Gi0/1", "10.32.0.9/30", ""], ["OPS", "Gi0/1", "10.32.0.10/30", ""],
      ["TICKET", "Gi0/2", "10.32.10.1/24", ""], ["DESK", "Fa0", "10.32.10.10/24", "10.32.10.1"],
      ["OPS", "Gi0/2", "10.32.20.1/24", ""], ["HELP", "Fa0", "10.32.20.10/24", "10.32.20.1"],
    ],
  },
  tasks: [
    {title: "Address the links and PCs", text: "Use the plan to address the router interfaces and bring them up. Address each PC and set its default gateway."},
    {title: "Route each remote LAN", text: "On TICKET, route 10.32.20.0/24 via 10.32.0.2. On OPS, route 10.32.10.0/24 via 10.32.0.1. On HUB, route the ticket-office LAN via 10.32.0.5 and the operations LAN via 10.32.0.10."},
    {title: "Add floating and default routes", text: "On TICKET and OPS, add a second route to the same remote LAN with administrative distance 20, via HUB. Use next hops 10.32.0.6 on TICKET and 10.32.0.9 on OPS. On TICKET, also add a default route via 10.32.0.6."},
    {title: "Check destination selection", text: "Check TICKET's routes to the HELP subnet and the default destination. From DESK, ping HELP and the HUB interface at 10.32.0.9."},
  ],
  answer: {
    TICKET: `
      interface gi0/0
       ip address 10.32.0.1 255.255.255.252
       no shutdown
      interface gi0/1
       ip address 10.32.0.5 255.255.255.252
       no shutdown
      interface gi0/2
       ip address 10.32.10.1 255.255.255.0
       no shutdown
      ip route 10.32.20.0/24 10.32.0.2
      ip route 10.32.20.0/24 10.32.0.6 20
      ip route 0.0.0.0/0 10.32.0.6`,
    HUB: `
      interface gi0/0
       ip address 10.32.0.6 255.255.255.252
       no shutdown
      interface gi0/1
       ip address 10.32.0.9 255.255.255.252
       no shutdown
      ip route 10.32.10.0/24 10.32.0.5
      ip route 10.32.20.0/24 10.32.0.10`,
    OPS: `
      interface gi0/0
       ip address 10.32.0.2 255.255.255.252
       no shutdown
      interface gi0/1
       ip address 10.32.0.10 255.255.255.252
       no shutdown
      interface gi0/2
       ip address 10.32.20.1 255.255.255.0
       no shutdown
      ip route 10.32.10.0/24 10.32.0.1
      ip route 10.32.10.0/24 10.32.0.9 20`,
    DESK: `
      interface FastEthernet0
       ip address 10.32.10.10 255.255.255.0
      ip default-gateway 10.32.10.1`,
    HELP: `
      interface FastEthernet0
       ip address 10.32.20.10 255.255.255.0
      ip default-gateway 10.32.20.1`,
  },
  practice: [
    {type: "route", task: 3, text: "TICKET has a static route to the operations LAN", device: "TICKET", prefix: "10.32.20.0/24", protocol: "static", via: "10.32.0.2", hint: "Point it at the direct link."},
    {type: "route", task: 3, text: "TICKET has a default route through HUB", device: "TICKET", prefix: "0.0.0.0/0", via: "10.32.0.6", hint: "It matches anything with no better route."},
    {type: "address", task: 1, text: "OPS has its address on the link to HUB", device: "OPS", port: "g0/1", address: "10.32.0.10/30", hint: "Use the address in the plan."},
    {type: "config", task: 3, text: "OPS keeps a backup route through HUB", device: "OPS", line: "ip route 10.32.10.0 255.255.255.0 10.32.0.9 20", hint: "A larger distance makes it wait until the first route is gone."},
    {type: "ping", task: 4, text: "DESK can reach HELP", from: "DESK", to: "10.32.20.10", hint: "Check the routes in both directions."},
    {type: "ping", task: 4, text: "DESK can reach the far side of HUB", from: "DESK", to: "10.32.0.9", hint: "HUB needs a route back to DESK's network."},
    {type: "route", task: 2, text: "OPS has a route to the ticket-office LAN", device: "OPS", prefix: "10.32.10.0/24", via: "10.32.0.1", hint: "Add the static route on OPS."},
    {type: "route", task: 2, text: "HUB has a route to the ticket-office LAN", device: "HUB", prefix: "10.32.10.0/24", via: "10.32.0.5", hint: "Add the static route on HUB."},
    {type: "route", task: 2, text: "HUB has a route to the operations LAN", device: "HUB", prefix: "10.32.20.0/24", via: "10.32.0.10", hint: "Add the static route on HUB."},
    {type: "config", task: 3, text: "TICKET has a backup route with distance 20", device: "TICKET", line: "ip route 10.32.20.0 255.255.255.0 10.32.0.6 20", hint: "Add the second route with its distance."},
    {type: "address", task: 1, text: "DESK fa0 has its address", device: "DESK", port: "fa0", address: "10.32.10.10/24", hint: "Use the address in the plan."},
  ],
  checks: [
    {device: "TICKET", command: "show ip route", expect: [/^S\s+10\.32\.20\.0\/24.*10\.32\.0\.2/m, /^S\s+0\.0\.0\.0\/0.*10\.32\.0\.6/m], says: "The direct route to the operations LAN and the default route through HUB are present."},
    {device: "OPS", command: "show running-config", expect: /^ip route 10\.32\.10\.0 255\.255\.255\.0 10\.32\.0\.9 20$/m, says: "The backup route from OPS through HUB is configured with distance 20."},
    ping("DESK", "10.32.20.10", "DESK reaches HELP through the specific LAN route."),
    ping("DESK", "10.32.0.9", "DESK reaches the far HUB interface through TICKET's default route."),
  ],
  troubleshooting: ["If a PC ping fails, check the route to its destination and the reverse route back to its source subnet."],
  further: ["Shut down Gi0/0 on TICKET and OPS. Check both routing tables for the LAN routes via HUB and repeat the ping between the PCs. Bring both ports back up."],
};
