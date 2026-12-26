import {ping} from "./lib.mjs";

export default {
  id: "srwe-21-dhcpv6",
  course: "SRWE",
  topic: "DHCPv6",
  covers: ["addressing-schemes", "tcpip-suite"],
  title: "Hand out IPv6 settings with DHCPv6",
  about: "Run a stateless and a stateful DHCPv6 pool on one router and relay requests from a second router.",
  minutes: 30,
  goal: "Give one LAN only a DNS server and domain name, and give the LAN behind another router addresses from a central pool.",
  scenario: "A print shop has an office LAN on R1 and a press-room LAN on R2. R1 keeps both DHCPv6 pools. R2 passes the press room's requests on to R1.",
  roles: {R1: "DHCPv6 server", R2: "Relay router", OFFICE: "Office PC", PRESS: "Press-room PC"},
  nodes: [
    {name: "R1", kind: "router", model: "R2"},
    {name: "R2", kind: "router", model: "R2"},
    {name: "OFFICE", kind: "host", model: "PC"},
    {name: "PRESS", kind: "host", model: "PC"},
  ],
  links: [
    ["R1:GigabitEthernet0/0", "OFFICE:FastEthernet0"],
    ["R1:GigabitEthernet0/1", "R2:GigabitEthernet0/1"],
    ["R2:GigabitEthernet0/0", "PRESS:FastEthernet0"],
  ],
  plan: {
    columns: ["Device", "Interface", "IPv6 address"],
    rows: [
      ["R1", "GigabitEthernet0/0", "2001:db8:21:1::1/64"],
      ["R1", "GigabitEthernet0/1", "2001:db8:21:12::1/64"],
      ["R2", "GigabitEthernet0/1", "2001:db8:21:12::2/64"],
      ["R2", "GigabitEthernet0/0", "2001:db8:21:2::1/64"],
    ],
  },
  tasks: [
    {title: "Address and route", text: "Set the router names with `hostname R1` and `hostname R2`. Bring up all four router ports with `no shutdown`. Give both routers the addresses in the plan, type `ipv6 unicast-routing` on both (this turns on router advertisements; a Cisco router has it off until you type it), and add the two static routes: R1 needs the press-room prefix, R2 needs the office prefix."},
    {title: "Stateless pool for the office", text: "On R1, create the pool OFFICE with a DNS server of 2001:db8:21::53 and the domain name shop.example. Serve it on GigabitEthernet0/0 and set the flag that tells hosts to ask for other settings.", hint: "`ipv6 dhcp pool OFFICE`, then `ipv6 dhcp server OFFICE` and `ipv6 nd other-config-flag` on the interface."},
    {title: "Stateful pool for the press room", text: "On R1, create the pool PRESS with the prefix 2001:db8:21:2::/64 and the same DNS server. Serve it on the link to R2."},
    {title: "Relay", text: "On R2's press-room interface, set the managed address flag and send DHCPv6 requests to R1's address on the link between the routers.", hint: "`ipv6 dhcp relay destination 2001:db8:21:12::1`"},
    {title: "Set up the PCs", text: "On each PC's FastEthernet0, enable `ipv6 address autoconfig` and `ipv6 dhcp client`. On each PC, use `show ipv6 dhcp` to see what it received."},
  ],
  answer: {
    R1: `
      hostname R1
      ipv6 unicast-routing
      ipv6 dhcp pool OFFICE
       dns-server 2001:db8:21::53
       domain-name shop.example
       exit
      ipv6 dhcp pool PRESS
       address prefix 2001:db8:21:2::/64
       dns-server 2001:db8:21::53
       exit
      interface g0/0
       ipv6 address 2001:db8:21:1::1/64
       ipv6 nd other-config-flag
       ipv6 dhcp server OFFICE
       no shutdown
      interface g0/1
       ipv6 address 2001:db8:21:12::1/64
       ipv6 dhcp server PRESS
       no shutdown
      exit
      ipv6 route 2001:db8:21:2::/64 2001:db8:21:12::2`,
    R2: `
      hostname R2
      ipv6 unicast-routing
      interface g0/1
       ipv6 address 2001:db8:21:12::2/64
       no shutdown
      interface g0/0
       ipv6 address 2001:db8:21:2::1/64
       ipv6 nd managed-config-flag
       ipv6 dhcp relay destination 2001:db8:21:12::1
       no shutdown
      exit
      ipv6 route 2001:db8:21:1::/64 2001:db8:21:12::1`,
    OFFICE: `
      interface fa0
       ipv6 address autoconfig
       ipv6 dhcp client`,
    PRESS: `
      interface fa0
       ipv6 address autoconfig
       ipv6 dhcp client`,
  },
  practice: [
    {type: "config", task: 1, text: "The office link is enabled", device: "R1", under: "interface g0/0", line: "no shutdown", hint: "Enable the office port with no shutdown."},
    {type: "address", task: 1, text: "R1 g0/0 has its address", device: "R1", port: "g0/0", address: "2001:db8:21:1::1/64", hint: "Use the address in the plan."},
    {type: "address", task: 1, text: "R1 g0/1 has its address", device: "R1", port: "g0/1", address: "2001:db8:21:12::1/64", hint: "Use the address in the plan."},
    {type: "address", task: 1, text: "R2 g0/1 has its address", device: "R2", port: "g0/1", address: "2001:db8:21:12::2/64", hint: "Use the address in the plan."},
    {type: "address", task: 1, text: "R2 g0/0 has its address", device: "R2", port: "g0/0", address: "2001:db8:21:2::1/64", hint: "Use the address in the plan."},
    {type: "config", task: 1, text: "R1 has its name", device: "R1", line: "hostname R1", hint: "See the addressing plan and the task."},
    {type: "config", task: 1, text: "R1 routes IPv6", device: "R1", line: "ipv6 unicast-routing", hint: "See the addressing plan and the task."},
    {type: "config", task: 1, text: "R2 has its name", device: "R2", line: "hostname R2", hint: "See the addressing plan and the task."},
    {type: "config", task: 1, text: "R2 routes IPv6", device: "R2", line: "ipv6 unicast-routing", hint: "See the addressing plan and the task."},
    {type: "config", task: 1, text: "R1 has a route to the press room", device: "R1", line: "ipv6 route 2001:db8:21:2::/64 2001:db8:21:12::2", hint: "See the addressing plan and the task."},
    {type: "config", task: 1, text: "R2 has a route to the office", device: "R2", line: "ipv6 route 2001:db8:21:1::/64 2001:db8:21:12::1", hint: "See the addressing plan and the task."},
    {type: "config", task: 2, text: "OFFICE provides settings only", device: "R1", under: "ipv6 dhcp pool OFFICE", line: "address prefix", absent: true, hint: "Office PCs form their own addresses."},
    {type: "config", task: 2, text: "Office PCs choose their own addresses", device: "R1", under: "interface g0/0", line: "ipv6 nd managed-config-flag", absent: true, hint: "Review which information the router asks office PCs to request."},
    {type: "config", task: 2, text: "The OFFICE pool names the DNS server", device: "R1", under: "ipv6 dhcp pool OFFICE", line: "dns-server 2001:db8:21::53", hint: "See the addressing plan and the task."},
    {type: "config", task: 2, text: "The OFFICE pool names the domain", device: "R1", under: "ipv6 dhcp pool OFFICE", line: "domain-name shop.example", hint: "See the addressing plan and the task."},
    {type: "config", task: 2, text: "Office hosts are told to ask for settings", device: "R1", under: "interface g0/0", line: "ipv6 nd other-config-flag", hint: "See the addressing plan and the task."},
    {type: "config", task: 2, text: "R1 serves the OFFICE pool", device: "R1", under: "interface g0/0", line: "ipv6 dhcp server OFFICE", hint: "See the addressing plan and the task."},
    {type: "config", task: 3, text: "The PRESS pool has its prefix", device: "R1", under: "ipv6 dhcp pool PRESS", line: "address prefix 2001:db8:21:2::/64", hint: "See the addressing plan and the task."},
    {type: "config", task: 3, text: "The PRESS pool names the DNS server", device: "R1", under: "ipv6 dhcp pool PRESS", line: "dns-server 2001:db8:21::53", hint: "See the addressing plan and the task."},
    {type: "config", task: 3, text: "R1 serves PRESS toward R2", device: "R1", under: "interface g0/1", line: "ipv6 dhcp server PRESS", hint: "See the addressing plan and the task."},
    {type: "config", task: 4, text: "Press-room hosts are told to ask for an address", device: "R2", under: "interface g0/0", line: "ipv6 nd managed-config-flag", hint: "See the addressing plan and the task."},
    {type: "config", task: 4, text: "R2 relays to R1", device: "R2", under: "interface g0/0", line: "ipv6 dhcp relay destination 2001:db8:21:12::1", hint: "See the addressing plan and the task."},
    {type: "config", task: 5, text: "OFFICE takes its prefix from the router", device: "OFFICE", under: "interface fa0", line: "ipv6 address autoconfig", hint: "See the addressing plan and the task."},
    {type: "config", task: 5, text: "OFFICE asks DHCPv6", device: "OFFICE", under: "interface fa0", line: "ipv6 dhcp client", hint: "See the addressing plan and the task."},
    {type: "config", task: 5, text: "PRESS takes its prefix from the router", device: "PRESS", under: "interface fa0", line: "ipv6 address autoconfig", hint: "See the addressing plan and the task."},
    {type: "config", task: 5, text: "PRESS asks DHCPv6", device: "PRESS", under: "interface fa0", line: "ipv6 dhcp client", hint: "See the addressing plan and the task."},
    {type: "ping", task: 5, text: "PRESS can reach the office router port", from: "PRESS", to: "2001:db8:21:1::1", hint: "PRESS needs its address and default route."},
  ],
  checks: [
    {device: "OFFICE", command: "show ipv6 dhcp", wait: 30, expect: [/DNS settings received/, /2001:db8:21::53/], says: "OFFICE received its DNS server without taking an address from the server."},
    {device: "PRESS", command: "show ipv6 dhcp", expect: [/Address leased/, /2001:db8:21:2::/], says: "PRESS leased an address from the PRESS pool through the relay."},
    {device: "R2", command: "show ipv6 dhcp", expect: /Relay to 2001:db8:21:12::1/, says: "R2 is relaying to R1."},
    ping("PRESS", "2001:db8:21:1::1", "PRESS reaches the office side of R1."),
  ],
  troubleshooting: [
    "If PRESS has no address, check the managed flag and the relay line on R2's GigabitEthernet0/0, then R1's route back to 2001:db8:21:2::/64.",
    "If OFFICE has no DNS server, check the other-config flag and the pool name on R1's GigabitEthernet0/0.",
  ],
  further: ["Capture the exchange in Simulation mode and compare the messages on the press-room cable with those between the routers."],
};
