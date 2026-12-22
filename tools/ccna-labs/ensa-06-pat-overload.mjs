import {ping} from "./lib.mjs";

// The statistics check counts one translation per PC.
const probe = (device, address, says) => ({...ping(device, address, says), command: `ping ${address} repeat 1`});

export default {
  id: "ensa-06-pat-overload",
  course: "ENSA",
  topic: "IPv4 address translation",
  covers: ["addressing-schemes"],
  title: "Share an outside address with PAT",
  about: "Use interface overload to let two inside hosts share the router's outside address.",
  minutes: 25,
  goal: "Generate traffic from both inside PCs and identify their separate translations under one outside address.",
  scenario: "A small parts distributor has two warehouse PCs on a switch connected to its edge router. An order test server plugs into the router's outside port and has an address only on the outside subnet.",
  roles: {EDGE: "NAT router", SW: "Warehouse switch", PICK: "Picking station", PACK: "Packing station", ORDERS: "Outside server"},
  nodes: [
    {name: "EDGE", kind: "router", model: "R2"},
    {name: "SW", kind: "switch", model: "S8"},
    {name: "PICK", kind: "host", model: "PC"},
    {name: "PACK", kind: "host", model: "PC"},
    {name: "ORDERS", kind: "server", model: "SERVER"},
  ],
  links: [
    ["PICK:FastEthernet0", "SW:FastEthernet0/1"],
    ["PACK:FastEthernet0", "SW:FastEthernet0/2"],
    ["SW:GigabitEthernet0/1", "EDGE:GigabitEthernet0/0"],
    ["EDGE:GigabitEthernet0/1", "ORDERS:GigabitEthernet0"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address", "Default gateway"],
    rows: [
      ["EDGE", "Gi0/0", "10.16.1.1/24", ""],
      ["EDGE", "Gi0/1", "198.51.100.1/24", ""],
      ["PICK", "Fa0", "10.16.1.10/24", "10.16.1.1"],
      ["PACK", "Fa0", "10.16.1.11/24", "10.16.1.1"],
      ["ORDERS", "Gi0", "198.51.100.50/24", ""],
    ],
  },
  tasks: [
    {title: "Address both sides", text: "Use the plan and bring up both router ports. Leave ORDERS without a default gateway."},
    {title: "Select inside sources", text: "On EDGE, create standard ACL 16 and permit sources from 10.16.1.0/24. Mark Gi0/0 as NAT inside and Gi0/1 as NAT outside."},
    {title: "Enable interface overload", text: "Use ACL 16 to select traffic for overload and use the address of Gi0/1 for translation.", hint: "Use the `list` and `interface` options of `ip nat inside source`."},
    {title: "Read the translations", text: "Ping ORDERS once from each PC, then read the NAT table on EDGE. For ICMP, compare identifiers in the two rows. PAT uses port numbers for TCP and UDP instead."},
  ],
  answer: {
    EDGE: `
      access-list 16 permit 10.16.1.0 0.0.0.255
      interface g0/0
       ip address 10.16.1.1 255.255.255.0
       ip nat inside
       no shutdown
      interface g0/1
       ip address 198.51.100.1 255.255.255.0
       ip nat outside
       no shutdown
      ip nat inside source list 16 interface g0/1 overload`,
    PICK: `
      interface fa0
       ip address 10.16.1.10 255.255.255.0
      ip default-gateway 10.16.1.1`,
    PACK: `
      interface fa0
       ip address 10.16.1.11 255.255.255.0
      ip default-gateway 10.16.1.1`,
    ORDERS: `
      interface GigabitEthernet0
       ip address 198.51.100.50 255.255.255.0`,
  },
  practice: [
    {type: "ping", task: 4, text: "PICK can reach the outside server", from: "PICK", to: "198.51.100.50", hint: "The outside server has no route to the private addresses, so they must be translated."},
    {type: "ping", task: 4, text: "PACK can reach the outside server", from: "PACK", to: "198.51.100.50", hint: "Both PCs must match the list used for translation."},
    {type: "config", task: 3, text: "Both PCs share the outside interface's address", device: "EDGE", line: "ip nat inside source list 16 interface GigabitEthernet0/1 overload", hint: "Overload lets many inside addresses use one."},
    {type: "config", task: 2, text: "ACL 16 permits the inside subnet", device: "EDGE", line: "access-list 16 permit 10.16.1.0 0.0.0.255", hint: "Create the standard list."},
    {type: "config", task: 2, text: "Gi0/0 is the NAT inside port", device: "EDGE", under: "interface g0/0", line: "ip nat inside", hint: "Mark the inside port."},
    {type: "config", task: 2, text: "Gi0/1 is the NAT outside port", device: "EDGE", under: "interface g0/1", line: "ip nat outside", hint: "Mark the outside port."},
    {type: "address", task: 1, text: "EDGE g0/1 has its address", device: "EDGE", port: "g0/1", address: "198.51.100.1/24", hint: "Use the address in the plan."},
  ],
  checks: [
    probe("PICK", "198.51.100.50", "PICK reaches the outside server."),
    probe("PACK", "198.51.100.50", "PACK also reaches the outside server."),
    {device: "EDGE", command: "show ip nat translations", expect: [/icmp\s+198\.51\.100\.1:\d+\s+10\.16\.1\.10:\d+/, /icmp\s+198\.51\.100\.1:\d+\s+10\.16\.1\.11:\d+/], says: "Both inside local addresses have separate ICMP entries under the same inside global address."},
    {device: "EDGE", command: "show ip nat statistics", expect: [/Inside interfaces:\s+GigabitEthernet0\/0/, /Outside interfaces:\s+GigabitEthernet0\/1/, /Overload: list 16 via GigabitEthernet0\/1/, /Flows being translated: 2\b/], says: "The NAT statistics show the inside and outside ports and ACL 16 as the overload selector."},
  ],
  troubleshooting: [
    "If both pings fail, check the NAT interface markings and the overload rule's outside interface.",
    "If one PC is absent from the table, check its address, default gateway and the wildcard in ACL 16.",
  ],
  further: ["Clear the active translations with `clear ip nat translation *`, then ping from only one PC and compare the table."],
};
