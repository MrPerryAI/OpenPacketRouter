import {ping} from "./lib.mjs";

export default {
  id: "ensa-02-ospf-tuning",
  course: "ENSA",
  topic: "OSPF",
  covers: ["routing-protocols", "routing-tables-paths"],
  title: "Tune OSPF and advertise a default route",
  about: "Set OSPF costs, choose a designated router and advertise a default route.",
  minutes: 35,
  goal: "Keep OSPF hellos off the branch LAN and give its clients a route to an upstream test address.",
  scenario: "A clinic connects its branch router and its edge router through a shared Ethernet switch. A PC plugs into the branch router, and an upstream provider router plugs into the edge router on a separate link. A test PC plugs into another port on the provider router.",
  roles: {BR: "Branch router", EDGE: "Edge router", ISP: "Provider router", TRANSIT: "Transit switch", PC: "Branch PC", REMOTE: "Provider test PC"},
  nodes: [
    {name: "BR", kind: "router", model: "R2"},
    {name: "EDGE", kind: "router", model: "R2"},
    {name: "ISP", kind: "router", model: "R2"},
    {name: "TRANSIT", kind: "switch", model: "S8"},
    {name: "PC", kind: "host", model: "PC"},
    {name: "REMOTE", kind: "host", model: "PC"},
  ],
  links: [
    ["PC:FastEthernet0", "BR:GigabitEthernet0/0"],
    ["BR:GigabitEthernet0/1", "TRANSIT:FastEthernet0/1"],
    ["EDGE:GigabitEthernet0/0", "TRANSIT:FastEthernet0/2"],
    ["EDGE:GigabitEthernet0/1", "ISP:GigabitEthernet0/0"],
    ["ISP:GigabitEthernet0/1", "REMOTE:FastEthernet0"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address", "Default gateway"],
    rows: [
      ["BR", "Gi0/0", "10.12.1.1/24", ""],
      ["BR", "Gi0/1", "10.12.12.1/24", ""],
      ["EDGE", "Gi0/0", "10.12.12.2/24", ""],
      ["EDGE", "Gi0/1", "192.0.2.1/30", ""],
      ["ISP", "Gi0/0", "192.0.2.2/30", ""],
      ["ISP", "Gi0/1", "203.0.113.1/24", ""],
      ["REMOTE", "Fa0", "203.0.113.9/24", "203.0.113.1"],
      ["PC", "Fa0", "10.12.1.10/24", "10.12.1.1"],
    ],
  },
  tasks: [
    {title: "Address the devices", text: "Use the plan and bring up the addressed interfaces. On ISP, add a return route for 10.12.1.0/24 through 192.0.2.1."},
    {title: "Set the transit priority", text: "Start the OSPF process on BR and EDGE, then set the priority on EDGE Gi0/0 to 100. Set BR Gi0/1 to priority 0 so it cannot become the designated router."},
    {title: "Advertise the internal networks", text: "Add network statements for area 0 on the transit subnet and branch LAN. Use router IDs 2.2.2.2 on BR and 1.1.1.1 on EDGE. Make BR Gi0/0 passive."},
    {title: "Set the costs", text: "Use an OSPF reference bandwidth of 10000 Mbps on both routers. Override the cost on BR Gi0/1 with 25.", hint: "Use `auto-cost reference-bandwidth` in OSPF mode and `ip ospf cost` in interface mode."},
    {title: "Advertise the default route", text: "On EDGE, add a static default route via 192.0.2.2 and advertise it with `default-information originate`. Verify that BR learns the default and ping the provider test PC from PC."},
  ],
  answer: {
    BR: `
      router ospf
       exit
      interface g0/0
       ip address 10.12.1.1 255.255.255.0
       no shutdown
      interface g0/1
       ip address 10.12.12.1 255.255.255.0
       no shutdown
       ip ospf priority 0
       ip ospf cost 25
      router ospf
       router-id 2.2.2.2
       auto-cost reference-bandwidth 10000
       network 10.12.12.0/24 area 0
       passive-interface g0/0
       network 10.12.1.0/24 area 0`,
    EDGE: `
      router ospf
       exit
      interface g0/0
       ip address 10.12.12.2 255.255.255.0
       no shutdown
       ip ospf priority 100
      interface g0/1
       ip address 192.0.2.1 255.255.255.252
       no shutdown
      ip route 0.0.0.0/0 192.0.2.2
      router ospf
       router-id 1.1.1.1
       auto-cost reference-bandwidth 10000
       network 10.12.12.0/24 area 0
       default-information originate`,
    ISP: `
      interface g0/0
       ip address 192.0.2.2 255.255.255.252
       no shutdown
      interface g0/1
       ip address 203.0.113.1 255.255.255.0
       no shutdown
      ip route 10.12.1.0/24 192.0.2.1`,
    PC: `
      interface fa0
       ip address 10.12.1.10 255.255.255.0
      ip default-gateway 10.12.1.1`,
    REMOTE: `
      interface fa0
       ip address 203.0.113.9 255.255.255.0
      ip default-gateway 203.0.113.1`,
  },
  practice: [
    {type: "neighbor", task: 3, text: "BR and EDGE are OSPF neighbors", device: "BR", protocol: "ospf", neighbor: "EDGE", hint: "Check the network statements on both routers."},
    {type: "config", task: 3, text: "BR sends no OSPF hellos to the PC LAN", device: "BR", under: "router ospf", line: "passive-interface GigabitEthernet0/0", hint: "A passive interface is still advertised."},
    {type: "config", task: 4, text: "BR's transit interface has the planned cost", device: "BR", under: "interface g0/1", line: "ip ospf cost 25", hint: "Set it on the interface."},
    {type: "route", task: 5, text: "BR learned a default route from EDGE", device: "BR", prefix: "0.0.0.0/0", protocol: "ospf", hint: "EDGE has to have a default route and share it."},
    {type: "ping", task: 5, text: "PC can reach the provider test PC", from: "PC", to: "203.0.113.9", hint: "The provider also needs a route back."},
    {type: "route", task: 1, text: "ISP has a return route to the branch LAN", device: "ISP", prefix: "10.12.1.0/24", via: "192.0.2.1", hint: "Add a static route on ISP."},
    {type: "config", task: 2, text: "EDGE Gi0/0 has OSPF priority 100", device: "EDGE", under: "interface g0/0", line: "ip ospf priority 100", hint: "Set the priority on the interface."},
    {type: "config", task: 2, text: "BR Gi0/1 cannot become the designated router", device: "BR", under: "interface g0/1", line: "ip ospf priority 0", hint: "Set the priority on the interface."},
    {type: "config", task: 3, text: "BR uses router ID 2.2.2.2", device: "BR", under: "router ospf", line: "router-id 2.2.2.2", hint: "Set the router ID inside the routing process."},
    {type: "config", task: 3, text: "EDGE uses router ID 1.1.1.1", device: "EDGE", under: "router ospf", line: "router-id 1.1.1.1", hint: "Set the router ID inside the routing process."},
    {type: "config", task: 4, text: "BR uses a reference bandwidth of 10000", device: "BR", under: "router ospf", line: "auto-cost reference-bandwidth 10000", hint: "Change it inside the OSPF process."},
    {type: "config", task: 4, text: "EDGE uses a reference bandwidth of 10000", device: "EDGE", under: "router ospf", line: "auto-cost reference-bandwidth 10000", hint: "Change it inside the OSPF process."},
    {type: "config", task: 5, text: "EDGE advertises its default route", device: "EDGE", under: "router ospf", line: "default-information originate", hint: "Tell OSPF to share the default route."},
  ],
  checks: [
    {device: "BR", command: "show ip ospf neighbor", expect: /1\.1\.1\.1\s+Full\s+DR/, says: "EDGE is fully adjacent and is the designated router."},
    {device: "BR", command: "show ip protocols", expect: /Passive interfaces: GigabitEthernet0\/0/, says: "Gi0/0 is listed as passive."},
    {device: "BR", command: "show ip ospf interface", expect: /GigabitEthernet0\/1\s+\S+\s+broadcast\s+25\s+0/, says: "The transit interface has cost 25."},
    {device: "EDGE", command: "show ip ospf interface", expect: /GigabitEthernet0\/0\s+DR\s+broadcast\s+10\s+100/, says: "The transit interface has cost 10, derived from the reference bandwidth."},
    {device: "BR", command: "show ip route", expect: /O\s+0\.0\.0\.0\/0 via 10\.12\.12\.2/, says: "BR learns the default route through EDGE."},
    ping("PC", "203.0.113.9", "PC reaches the provider test PC through the default route."),
  ],
  troubleshooting: [
    "If EDGE is missing as DR, check the area and both interface priorities.",
    "If the default is missing on BR, check the static default and the OSPF advertisement on EDGE.",
  ],
  further: ["Remove the static default on EDGE and check what happens to the default route on BR."],
};
