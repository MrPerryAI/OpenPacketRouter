import {ping} from "./lib.mjs";

export default {
  id: "itn-07-ipv6-slaac",
  course: "ITN",
  topic: "IPv6 addressing",
  covers: ["address-formats", "addressing-schemes"],
  title: "Learn an IPv6 address with SLAAC",
  about: "Use router advertisements to give a PC an IPv6 prefix and a default router.",
  minutes: 25,
  goal: "Verify that a PC builds its own IPv6 address, learns a default router, and reaches another subnet.",
  scenario: "A media lab wants its editing PC to configure IPv6 automatically. EDIT is cabled to GigabitEthernet0/0 on R1, and the archive server is cabled directly to a second router port on a separate subnet.",
  roles: {R1: "Advertising router", EDIT: "Editing PC", ARCHIVE: "Archive server"},
  nodes: [
    {name: "R1", kind: "router", model: "R2"},
    {name: "EDIT", kind: "host", model: "PC"},
    {name: "ARCHIVE", kind: "server", model: "SERVER"},
  ],
  links: [
    ["EDIT:FastEthernet0", "R1:GigabitEthernet0/0"],
    ["R1:GigabitEthernet0/1", "ARCHIVE:GigabitEthernet0"],
  ],
  plan: {
    columns: ["Device", "Interface", "IPv6 address", "Default next hop"],
    rows: [
      ["R1", "GigabitEthernet0/0", "2001:db8:70:1::1/64", ""],
      ["R1", "GigabitEthernet0/1", "2001:db8:70:2::1/64", ""],
      ["EDIT", "FastEthernet0", "Learned from 2001:db8:70:1::/64", "Learned through SLAAC"],
      ["ARCHIVE", "GigabitEthernet0", "2001:db8:70:2::20/64", "2001:db8:70:2::1"],
    ],
  },
  tasks: [
    {title: "Set up both router links", text: "Enable `ipv6 unicast-routing` on R1. In this simulator, routing is on by default and you must also set the advertised prefix. Assign R1 its two IPv6 addresses and bring up both ports. Advertise 2001:db8:70:1::/64 on GigabitEthernet0/0.", hint: "Use `ipv6 nd prefix` under GigabitEthernet0/0."},
    {title: "Set up the archive server", text: "Give ARCHIVE its static /64 address and add the ::/0 route through the server-side router address in the plan."},
    {title: "Enable autoconfiguration", text: "Enable `ipv6 address autoconfig` on EDIT's FastEthernet0. Use `show ipv6 autoconfig` to find the address EDIT built and the gateway it learned. Compare the gateway with R1's link-local address on GigabitEthernet0/0."},
    {title: "Test the learned route", text: "Ping the router and then the archive server from EDIT. The second ping uses the default route learned from the advertisement."},
  ],
  answer: {
    R1: `
      interface g0/0
       ipv6 address 2001:db8:70:1::1/64
       no shutdown
       ipv6 nd prefix 2001:db8:70:1::/64
      interface g0/1
       ipv6 address 2001:db8:70:2::1/64
       no shutdown`,
    ARCHIVE: `
      interface g0
       ipv6 address 2001:db8:70:2::20/64
      exit
      ipv6 route ::/0 2001:db8:70:2::1`,
    EDIT: `
      interface fa0
       ipv6 address autoconfig`,
  },
  practice: [
    {type: "address", task: 3, text: "EDIT built an address from the router's advertisement", device: "EDIT", port: "fa0", hint: "EDIT asks for one with autoconfiguration, and R1 has to advertise the prefix."},
    {type: "route", task: 3, text: "EDIT learned a default route", device: "EDIT", prefix: "::/0", hint: "It arrives in the router advertisement."},
    {type: "ping", task: 4, text: "EDIT can reach R1", from: "EDIT", to: "2001:db8:70:1::1", hint: "Check R1's address on the editing LAN."},
    {type: "ping", task: 4, text: "EDIT can reach ARCHIVE", from: "EDIT", to: "2001:db8:70:2::20", hint: "ARCHIVE needs an address and a way back."},
    {type: "address", task: 1, text: "R1 g0/0 has its address", device: "R1", port: "g0/0", address: "2001:db8:70:1::1/64", hint: "Use the address in the plan."},
    {type: "address", task: 2, text: "ARCHIVE g0 has its address", device: "ARCHIVE", port: "g0", address: "2001:db8:70:2::20/64", hint: "Use the address in the plan."},
  ],
  checks: [
    {device: "R1", command: "show ipv6 nd", expect: [/GigabitEthernet0\/0/, /2001:db8:70:1::\/64/], says: "R1 advertises the editing prefix on GigabitEthernet0/0."},
    {device: "EDIT", command: "show ipv6 autoconfig", expect: [/2001:db8:70:1:(?:0)?:[a-f0-9:]+\/64/i, /fe80::[a-f0-9:]+/i], says: "EDIT has built an address in the advertised prefix and learned a link-local gateway."},
    {device: "EDIT", command: "show ipv6 route", expect: /A\s+::\/0\s+via\s+fe80::/, says: "EDIT uses the learned link-local gateway for its IPv6 default route."},
    ping("EDIT", "2001:db8:70:1::1", "EDIT reaches R1 on its local subnet."),
    ping("EDIT", "2001:db8:70:2::20", "EDIT reaches ARCHIVE on the other subnet."),
  ],
  troubleshooting: [
    "If EDIT has no learned address, verify that the advertised /64 matches R1's address on the port facing EDIT.",
    "If EDIT can ping R1 but not ARCHIVE, check the archive server's default route and the status of R1's GigabitEthernet0/1.",
  ],
  further: ["Compare the host portion of EDIT's link-local address with the host portion of its SLAAC address. Both come from the same interface identifier."],
};
