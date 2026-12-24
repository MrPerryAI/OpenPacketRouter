import {ping} from "./lib.mjs";

export default {
  id: "ensa-12-ospfv3",
  course: "ENSA",
  topic: "OSPFv3",
  covers: ["routing-protocols", "address-formats"],
  title: "Route IPv6 with single-area OSPFv3",
  about: "Run OSPFv3 in area 0 on three routers and check neighbors and learned IPv6 routes.",
  minutes: 30,
  goal: "Let an IPv6 host on one LAN reach an IPv6 host on another through OSPFv3 routes.",
  scenario: "A school has three routers in a row: WEST, MID and EAST. A host is cabled to WEST and another to EAST. All addresses are IPv6.",
  roles: {WEST: "West router", MID: "Middle router", EAST: "East router", H1: "West host", H2: "East host"},
  nodes: [
    {name: "WEST", kind: "router", model: "R4"},
    {name: "MID", kind: "router", model: "R4"},
    {name: "EAST", kind: "router", model: "R4"},
    {name: "H1", kind: "host", model: "PC"},
    {name: "H2", kind: "host", model: "PC"},
  ],
  links: [
    ["H1:FastEthernet0", "WEST:GigabitEthernet0/0"],
    ["WEST:GigabitEthernet0/1", "MID:GigabitEthernet0/0"],
    ["MID:GigabitEthernet0/1", "EAST:GigabitEthernet0/0"],
    ["EAST:GigabitEthernet0/1", "H2:FastEthernet0"],
  ],
  plan: {
    columns: ["Device", "Interface", "IPv6 address", "Router ID"],
    rows: [
      ["WEST", "Gi0/0", "2001:db8:42:1::1/64", "1.1.1.1"], ["WEST", "Gi0/1", "2001:db8:42:12::1/64", ""],
      ["MID", "Gi0/0", "2001:db8:42:12::2/64", "2.2.2.2"], ["MID", "Gi0/1", "2001:db8:42:23::2/64", ""],
      ["EAST", "Gi0/0", "2001:db8:42:23::3/64", "3.3.3.3"], ["EAST", "Gi0/1", "2001:db8:42:3::3/64", ""],
      ["H1", "Fa0", "2001:db8:42:1::10/64", "gateway 2001:db8:42:1::1"], ["H2", "Fa0", "2001:db8:42:3::10/64", "gateway 2001:db8:42:3::3"],
    ],
  },
  tasks: [
    {title: "Address the devices", text: "Enable `ipv6 unicast-routing` on each router (already on in this simulator). Give each router interface its IPv6 address and bring it up. Give each host its address and an IPv6 default route to its router."},
    {title: "Start OSPFv3", text: "On each router create OSPFv3 process 1 with the router ID from the plan."},
    {title: "Enable it on the interfaces", text: "Put every router interface in area 0. Keep the host-facing interfaces passive.", hint: "`ipv6 ospf 1 area 0` on the interface, `passive-interface` under the process."},
    {title: "Verify", text: "Wait for the neighbors, then show the IPv6 routes on WEST and ping H2 from H1."},
  ],
  answer: {
    WEST: `
      interface g0/0
       ipv6 address 2001:db8:42:1::1/64
       ipv6 ospf 1 area 0
       no shutdown
      interface g0/1
       ipv6 address 2001:db8:42:12::1/64
       ipv6 ospf 1 area 0
       no shutdown
      ipv6 router ospf 1
       router-id 1.1.1.1
       passive-interface g0/0`,
    MID: `
      interface g0/0
       ipv6 address 2001:db8:42:12::2/64
       ipv6 ospf 1 area 0
       no shutdown
      interface g0/1
       ipv6 address 2001:db8:42:23::2/64
       ipv6 ospf 1 area 0
       no shutdown
      ipv6 router ospf 1
       router-id 2.2.2.2`,
    EAST: `
      interface g0/0
       ipv6 address 2001:db8:42:23::3/64
       ipv6 ospf 1 area 0
       no shutdown
      interface g0/1
       ipv6 address 2001:db8:42:3::3/64
       ipv6 ospf 1 area 0
       no shutdown
      ipv6 router ospf 1
       router-id 3.3.3.3
       passive-interface g0/1`,
    H1: `
      interface fa0
       ipv6 address 2001:db8:42:1::10/64
      ipv6 route ::/0 2001:db8:42:1::1`,
    H2: `
      interface fa0
       ipv6 address 2001:db8:42:3::10/64
      ipv6 route ::/0 2001:db8:42:3::3`,
  },
  practice: [
    {type: "route", task: 4, text: "WEST learned the far LAN from OSPFv3", device: "WEST", prefix: "2001:db8:42:3::/64", protocol: "ospf", hint: "Turn OSPFv3 on for each interface."},
    {type: "route", task: 4, text: "EAST learned the first LAN from OSPFv3", device: "EAST", prefix: "2001:db8:42:1::/64", protocol: "ospf", hint: "Turn OSPFv3 on for each interface."},
    {type: "ping", task: 4, text: "H1 can reach H2", from: "H1", to: "2001:db8:42:3::10", hint: "Each router needs a router ID, and each PC a default route."},
    {type: "config", task: 2, text: "WEST uses router ID 1.1.1.1", device: "WEST", under: "ipv6 router ospf 1", line: "router-id 1.1.1.1", hint: "Set the router ID inside process 1."},
    {type: "config", task: 2, text: "MID uses router ID 2.2.2.2", device: "MID", under: "ipv6 router ospf 1", line: "router-id 2.2.2.2", hint: "Set the router ID inside process 1."},
    {type: "config", task: 2, text: "EAST uses router ID 3.3.3.3", device: "EAST", under: "ipv6 router ospf 1", line: "router-id 3.3.3.3", hint: "Set the router ID inside process 1."},
    {type: "address", task: 1, text: "H1 fa0 has its address", device: "H1", port: "fa0", address: "2001:db8:42:1::10/64", hint: "Use the address in the plan."},
    {type: "config", task: 3, text: "WEST sends no hellos toward its host", device: "WEST", under: "ipv6 router ospf 1", line: "passive-interface GigabitEthernet0/0", hint: "Make the LAN port passive."},
    {type: "config", task: 3, text: "EAST sends no hellos toward its host", device: "EAST", under: "ipv6 router ospf 1", line: "passive-interface GigabitEthernet0/1", hint: "Make the LAN port passive."},
    {type: "config", task: 3, text: "WEST's ports are in area 0", device: "WEST", under: "interface g0/0, g0/1", line: "ipv6 ospf 1 area 0", hint: "Add each port to the area."},
    {type: "config", task: 3, text: "MID's ports are in area 0", device: "MID", under: "interface g0/0, g0/1", line: "ipv6 ospf 1 area 0", hint: "Add each port to the area."},
    {type: "config", task: 3, text: "EAST's ports are in area 0", device: "EAST", under: "interface g0/0, g0/1", line: "ipv6 ospf 1 area 0", hint: "Add each port to the area."},
  ],
  checks: [
    {device: "WEST", command: "show ipv6 ospf neighbor", wait: 60, expect: /2\.2\.2\.2/, says: "WEST has MID as a neighbor."},
    {device: "WEST", command: "show ipv6 route", expect: [/O\s+2001:db8:42:3::\/64/, /O\s+2001:db8:42:23::\/64/], says: "WEST learned the far networks."},
    ping("H1", "2001:db8:42:3::10", "H1 reaches H2 across the three routers."),
  ],
  troubleshooting: [
    "If no neighbor appears, check that both ends of the link are in area 0 and have IPv6 addresses.",
    "If routes are missing, check the router ID: each router needs a different one, written like an IPv4 address.",
  ],
  further: ["Shut down the MID Gi0/1 interface and watch the neighbor and the routes disappear on EAST's side."],
};
