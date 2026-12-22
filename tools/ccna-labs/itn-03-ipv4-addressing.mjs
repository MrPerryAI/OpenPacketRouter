import {ping} from "./lib.mjs";

export default {
  id: "itn-03-ipv4-addressing",
  course: "ITN",
  topic: "IPv4 addressing",
  covers: ["addressing-schemes", "address-formats"],
  title: "Connect two IPv4 LANs",
  about: "Configure IPv4 addresses and default gateways on two LANs connected by a router.",
  minutes: 20,
  goal: "Use connected routes and host default gateways to carry IPv4 traffic between two LANs.",
  scenario: "A workshop has a PC at the reception desk and another on the shop floor. Each PC is cabled to its own access switch, and each switch is cabled to a different interface on R1.",
  roles: {R1: "Workshop router", SW1: "Reception switch", SW2: "Shop floor switch", DESK: "Reception PC", SHOP: "Shop floor PC"},
  nodes: [
    {name: "R1", kind: "router", model: "R2"},
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "SW2", kind: "switch", model: "S8"},
    {name: "DESK", kind: "host", model: "PC"},
    {name: "SHOP", kind: "host", model: "PC"},
  ],
  links: [
    ["R1:GigabitEthernet0/0", "SW1:GigabitEthernet0/1"],
    ["R1:GigabitEthernet0/1", "SW2:GigabitEthernet0/1"],
    ["DESK:FastEthernet0", "SW1:FastEthernet0/1"],
    ["SHOP:FastEthernet0", "SW2:FastEthernet0/1"],
  ],
  plan: {
    columns: ["Device", "Interface", "IPv4 address", "Default gateway"],
    rows: [
      ["R1", "GigabitEthernet0/0", "192.168.21.1/24", ""],
      ["R1", "GigabitEthernet0/1", "192.168.22.1/24", ""],
      ["DESK", "FastEthernet0", "192.168.21.10/24", "192.168.21.1"],
      ["SHOP", "FastEthernet0", "192.168.22.10/24", "192.168.22.1"],
    ],
  },
  tasks: [
    {title: "Address the router", text: "Set the IPv4 address and mask on each of R1's cabled interfaces using the plan. Enable both interfaces and verify their statuses with `show ip interface brief`."},
    {title: "Address the PCs", text: "Set the IPv4 address, subnet mask, and default gateway on DESK and SHOP. The gateway on each PC is the address of the router interface on that PC's LAN."},
    {title: "Test both LANs", text: "Ping the local gateway from each PC. Then ping SHOP from DESK and find both LAN prefixes in R1's routing table."},
  ],
  answer: {
    R1: `
      interface g0/0
       ip address 192.168.21.1 255.255.255.0
       no shutdown
      interface g0/1
       ip address 192.168.22.1 255.255.255.0
       no shutdown`,
    DESK: `
      interface fa0
       ip address 192.168.21.10 255.255.255.0
      exit
      ip default-gateway 192.168.21.1`,
    SHOP: `
      interface fa0
       ip address 192.168.22.10 255.255.255.0
      exit
      ip default-gateway 192.168.22.1`,
  },
  practice: [
    {type: "address", task: 1, text: "R1 has the planned address on the reception LAN", device: "R1", port: "g0/0", address: "192.168.21.1/24", hint: "Compare with the addressing plan."},
    {type: "address", task: 1, text: "R1 has the planned address on the shop floor LAN", device: "R1", port: "g0/1", address: "192.168.22.1/24", hint: "Compare with the addressing plan."},
    {type: "ping", task: 3, text: "DESK can reach its gateway", from: "DESK", to: "192.168.21.1", hint: "Check DESK's address and mask, and whether the router port is on."},
    {type: "ping", task: 3, text: "SHOP can reach its gateway", from: "SHOP", to: "192.168.22.1", hint: "Check SHOP's address and mask, and whether the router port is on."},
    {type: "ping", task: 3, text: "DESK can reach SHOP", from: "DESK", to: "192.168.22.10", hint: "A PC needs a default gateway to reach another network."},
    {type: "address", task: 2, text: "DESK fa0 has its address", device: "DESK", port: "fa0", address: "192.168.21.10/24", hint: "Use the address in the plan."},
    {type: "address", task: 2, text: "SHOP fa0 has its address", device: "SHOP", port: "fa0", address: "192.168.22.10/24", hint: "Use the address in the plan."},
  ],
  checks: [
    {device: "R1", command: "show ip interface brief", expect: [/Gi0\/0\s+192\.168\.21\.1\/24\s+manual\s+up\s+up/, /Gi0\/1\s+192\.168\.22\.1\/24\s+manual\s+up\s+up/], says: "Both router interfaces have the planned addresses and are up and up."},
    {device: "R1", command: "show ip route", expect: [/C\s+192\.168\.21\.0\/24/, /C\s+192\.168\.22\.0\/24/], says: "R1 has one connected route for each LAN."},
    ping("DESK", "192.168.21.1", "DESK reaches the reception gateway."),
    ping("SHOP", "192.168.22.1", "SHOP reaches the shop floor gateway."),
    ping("DESK", "192.168.22.10", "SHOP replies to DESK across R1."),
  ],
  troubleshooting: [
    "If a local gateway fails to answer, compare the address and mask on both ends and check that the router port is up.",
    "If both gateways answer locally but the remote PC fails to reply, check the default gateway on each PC.",
  ],
  further: ["Shut down R1's GigabitEthernet0/1, check which connected route disappears, then bring the interface back up."],
};
