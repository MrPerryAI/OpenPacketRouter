import {ping} from "./lib.mjs";

export default {
  id: "ensa-11-dynamic-nat-pool",
  course: "ENSA",
  topic: "IPv4 address translation",
  covers: ["addressing-schemes"],
  title: "Translate inside hosts with a NAT pool",
  about: "Give inside hosts addresses from a pool of public addresses, then share one pool address by port.",
  minutes: 25,
  goal: "Let two inside PCs reach an outside server using addresses taken from a pool.",
  scenario: "A print shop has one router, EDGE. Two PCs sit on the inside network and a web server sits on the outside network. The provider gave the shop the public addresses 203.0.113.20 to 203.0.113.21.",
  roles: {EDGE: "NAT router", SW: "Inside switch", PC1: "Inside PC", PC2: "Inside PC", WEB: "Outside server"},
  nodes: [
    {name: "EDGE", kind: "router", model: "R2"},
    {name: "SW", kind: "switch", model: "S8"},
    {name: "PC1", kind: "host", model: "PC"},
    {name: "PC2", kind: "host", model: "PC"},
    {name: "WEB", kind: "server", model: "SERVER"},
  ],
  links: [
    ["PC1:FastEthernet0", "SW:FastEthernet0/1"],
    ["PC2:FastEthernet0", "SW:FastEthernet0/2"],
    ["EDGE:GigabitEthernet0/0", "SW:GigabitEthernet0/1"],
    ["EDGE:GigabitEthernet0/1", "WEB:GigabitEthernet0"],
  ],
  plan: {
    columns: ["Device", "Interface or pool", "Address", "Default gateway"],
    rows: [
      ["EDGE", "Gi0/0", "10.41.1.1/24", ""],
      ["EDGE", "Gi0/1", "203.0.113.1/24", ""],
      ["EDGE", "Pool PUBLIC", "203.0.113.20 to 203.0.113.21, /24", ""],
      ["PC1", "Fa0", "10.41.1.10/24", "10.41.1.1"],
      ["PC2", "Fa0", "10.41.1.11/24", "10.41.1.1"],
      ["WEB", "Gi0", "203.0.113.50/24", ""],
    ],
  },
  tasks: [
    {title: "Address the devices", text: "Use the plan. WEB needs no gateway: the pool addresses are on its own network."},
    {title: "Mark the inside and the outside", text: "On EDGE, mark Gi0/0 as inside and Gi0/1 as outside."},
    {title: "Choose who is translated", text: "Create standard access list 1 that permits 10.41.1.0 with wildcard 0.0.0.255."},
    {title: "Create the pool and the rule", text: "Define the pool PUBLIC with 203.0.113.20 to 203.0.113.21 and a /24 mask. Translate the hosts in list 1 with that pool.", hint: "`ip nat pool PUBLIC 203.0.113.20 203.0.113.21 netmask 255.255.255.0`, then `ip nat inside source list 1 pool PUBLIC`."},
    {title: "Test", text: "Ping WEB from both PCs, then look at the translation table and the statistics on EDGE."},
  ],
  answer: {
    EDGE: `
      interface g0/0
       ip address 10.41.1.1 255.255.255.0
       ip nat inside
       no shutdown
      interface g0/1
       ip address 203.0.113.1 255.255.255.0
       ip nat outside
       no shutdown
      access-list 1 permit 10.41.1.0 0.0.0.255
      ip nat pool PUBLIC 203.0.113.20 203.0.113.21 netmask 255.255.255.0
      ip nat inside source list 1 pool PUBLIC`,
    PC1: `
      interface fa0
       ip address 10.41.1.10 255.255.255.0
      ip default-gateway 10.41.1.1`,
    PC2: `
      interface fa0
       ip address 10.41.1.11 255.255.255.0
      ip default-gateway 10.41.1.1`,
    WEB: `
      interface GigabitEthernet0
       ip address 203.0.113.50 255.255.255.0`,
  },
  practice: [
    {type: "ping", task: 5, text: "PC1 can reach the web server", from: "PC1", to: "203.0.113.50", hint: "Mark the inside and outside ports and give the pool."},
    {type: "ping", task: 5, text: "PC2 can reach the web server", from: "PC2", to: "203.0.113.50", hint: "The pool needs an address for each PC."},
    {type: "config", task: 4, text: "EDGE translates from a pool of addresses", device: "EDGE", line: "ip nat inside source list 1 pool PUBLIC", hint: "Tie the list to the pool."},
    {type: "address", task: 1, text: "WEB g0 has its address", device: "WEB", port: "g0", address: "203.0.113.50/24", hint: "Use the address in the plan."},
    {type: "config", task: 2, text: "Gi0/0 is the NAT inside port", device: "EDGE", under: "interface g0/0", line: "ip nat inside", hint: "Mark the inside port."},
    {type: "config", task: 2, text: "Gi0/1 is the NAT outside port", device: "EDGE", under: "interface g0/1", line: "ip nat outside", hint: "Mark the outside port."},
    {type: "config", task: 3, text: "List 1 permits the inside subnet", device: "EDGE", line: "access-list 1 permit 10.41.1.0 0.0.0.255", hint: "Create the standard list."},
  ],
  checks: [
    ping("PC1", "203.0.113.50", "PC1 reaches WEB."),
    ping("PC2", "203.0.113.50", "PC2 reaches WEB."),
    {device: "EDGE", command: "show ip nat translations", expect: [/203\.0\.113\.20\s+10\.41\.1\.10/, /203\.0\.113\.21\s+10\.41\.1\.11/], says: "Each PC took its own address from the pool."},
    {device: "EDGE", command: "show ip nat statistics", expect: /PUBLIC/, says: "The statistics list the pool."},
  ],
  troubleshooting: [
    "If no ping works, check the inside and outside markings and the access list.",
    "If a PC gets no translation, check that the access list permits its address and that the rule names the pool.",
  ],
  further: ["Add a third inside PC. With only two pool addresses, find out what happens to its ping, and what `overload` on the rule changes."],
};
