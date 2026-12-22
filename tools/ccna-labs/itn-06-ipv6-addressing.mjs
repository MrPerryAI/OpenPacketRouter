import {ping} from "./lib.mjs";

export default {
  id: "itn-06-ipv6-addressing",
  course: "ITN",
  topic: "IPv6 addressing",
  covers: ["address-formats", "routing-tables-paths"],
  title: "Route between two IPv6 subnets",
  about: "Assign IPv6 addresses, inspect link-local addresses, and ping across a router.",
  minutes: 25,
  goal: "Use two IPv6 prefixes and host default routes to carry traffic between the PCs.",
  scenario: "A training room has two PCs for an IPv6 routing exercise. Each PC is cabled directly to a different Ethernet port on R1.",
  roles: {R1: "IPv6 router", PC1: "First subnet PC", PC2: "Second subnet PC"},
  nodes: [
    {name: "R1", kind: "router", model: "R2"},
    {name: "PC1", kind: "host", model: "PC"},
    {name: "PC2", kind: "host", model: "PC"},
  ],
  links: [
    ["PC1:FastEthernet0", "R1:GigabitEthernet0/0"],
    ["PC2:FastEthernet0", "R1:GigabitEthernet0/1"],
  ],
  plan: {
    columns: ["Device", "Interface", "IPv6 address", "Default next hop"],
    rows: [
      ["R1", "GigabitEthernet0/0", "2001:db8:60:1::1/64", ""],
      ["R1", "GigabitEthernet0/1", "2001:db8:60:2::1/64", ""],
      ["PC1", "FastEthernet0", "2001:db8:60:1::10/64", "2001:db8:60:1::1"],
      ["PC2", "FastEthernet0", "2001:db8:60:2::10/64", "2001:db8:60:2::1"],
    ],
  },
  tasks: [
    {title: "Configure the IPv6 addresses", text: "Apply the /64 addresses from the plan with `ipv6 address` and bring up both router interfaces."},
    {title: "Read the link-local addresses", text: "Use `show ipv6 interface brief` on R1 and each PC. Identify each interface's automatically assigned link-local address by its fe80:: prefix and compare it with the configured address."},
    {title: "Set a default route on each PC", text: "Add an IPv6 route for ::/0 on each PC. Use the address of R1 on that PC's link as the next hop, as listed in the plan.", hint: "`ipv6 route` takes a destination prefix and a next-hop address."},
    {title: "Test local and routed traffic", text: "Use `ping` with an IPv6 destination to test the local router from PC1, then test PC2 from PC1."},
  ],
  answer: {
    R1: `
      interface g0/0
       ipv6 address 2001:db8:60:1::1/64
       no shutdown
      interface g0/1
       ipv6 address 2001:db8:60:2::1/64
       no shutdown`,
    PC1: `
      interface fa0
       ipv6 address 2001:db8:60:1::10/64
      exit
      ipv6 route ::/0 2001:db8:60:1::1`,
    PC2: `
      interface fa0
       ipv6 address 2001:db8:60:2::10/64
      exit
      ipv6 route ::/0 2001:db8:60:2::1`,
  },
  practice: [
    {type: "ping", task: 4, text: "PC1 can reach R1", from: "PC1", to: "2001:db8:60:1::1", hint: "Give both ends an IPv6 address in the same /64 and turn the router port on."},
    {type: "route", task: 3, text: "PC1 has an IPv6 default route", device: "PC1", prefix: "::/0", hint: "It is written as ::/0."},
    {type: "route", task: 3, text: "PC2 has an IPv6 default route", device: "PC2", prefix: "::/0", hint: "A reply needs a way back."},
    {type: "ping", task: 4, text: "PC1 can reach PC2", from: "PC1", to: "2001:db8:60:2::10", hint: "Each PC needs a route that leads through R1."},
    {type: "address", task: 1, text: "R1 g0/0 has its address", device: "R1", port: "g0/0", address: "2001:db8:60:1::1/64", hint: "Use the address in the plan."},
    {type: "address", task: 1, text: "R1 g0/1 has its address", device: "R1", port: "g0/1", address: "2001:db8:60:2::1/64", hint: "Use the address in the plan."},
  ],
  checks: [
    {device: "R1", command: "show ipv6 interface brief", expect: [/Gi0\/0 \[up\]\s+link-local fe80::\S+\s+2001:db8:60:1::1\/64/, /Gi0\/1 \[up\]\s+link-local fe80::\S+\s+2001:db8:60:2::1\/64/], says: "Each cabled port is up and lists its link-local and configured IPv6 addresses."},
    {device: "PC1", command: "show ipv6 route", expect: /S\s+::\/0\s+via\s+2001:db8:60:1::1/, says: "PC1 has a static IPv6 default route through R1."},
    ping("PC1", "2001:db8:60:1::1", "R1 replies from the address on PC1's link."),
    ping("PC1", "2001:db8:60:2::10", "PC2 answers from the other IPv6 subnet."),
  ],
  troubleshooting: [
    "If the local ping fails, check that PC1 and its router interface share the first /64 and that R1's port is up.",
    "If the local ping works but the remote ping fails, check the ::/0 route on both PCs.",
  ],
  further: ["After the remote ping, use `show ipv6 neighbors` on PC1 to find the MAC address of its next hop."],
};
