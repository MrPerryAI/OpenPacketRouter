import {ping} from "./lib.mjs";

const distribution = (me, active) => `
      ip routing
      vlan 10
      vlan 20
      interface g1/0/1
       switchport mode trunk
      interface g1/0/24
       no switchport
       ip address 10.50.0.${me === 1 ? 2 : 6} 255.255.255.252
      interface vlan10
       ip address 10.50.10.${me + 1} 255.255.255.0
       standby 10 ip 10.50.10.1
       standby 10 priority ${active === 10 ? 110 : 100}
       standby 10 preempt
       standby 10 track g1/0/24 decrement 20
      interface vlan20
       ip address 10.50.20.${me + 1} 255.255.255.0
       standby 20 ip 10.50.20.1
       standby 20 priority ${active === 20 ? 110 : 100}
       standby 20 preempt
       standby 20 track g1/0/24 decrement 20
      router ospf 1
       router-id ${me}.${me}.${me}.${me}
       network 10.50.0.0 0.0.255.255 area 0`;

export default {
  id: "srwe-20-layer3-switch-gateways",
  course: "SRWE",
  topic: "First-hop redundancy",
  covers: ["routing-tables-paths"],
  title: "Two layer 3 switches that back each other up",
  about: "Route between VLANs on two layer 3 switches, share the gateways with HSRP, run OSPF to a router, then fail one switch.",
  minutes: 45,
  goal: "Keep two VLANs connected to a server when one of the two routing switches fails.",
  scenario: "A school library has a staff network (VLAN 10) and a public network (VLAN 20) on one access switch. Two layer 3 switches, D1 and D2, route for them and connect to the router in front of the catalog server. D1 should be the gateway for VLAN 10 and D2 for VLAN 20, and each should take over the other VLAN when needed.",
  roles: {D1: "Gateway for VLAN 10", D2: "Gateway for VLAN 20", ACCESS: "Access switch", R1: "Router", STAFF: "Staff PC", PUBLIC: "Public PC", CATALOG: "Catalog server"},
  nodes: [
    {name: "D1", kind: "switch", model: "L3-24"},
    {name: "D2", kind: "switch", model: "L3-24"},
    {name: "ACCESS", kind: "switch", model: "S24"},
    {name: "R1", kind: "router", model: "R4"},
    {name: "STAFF", kind: "host", model: "PC"},
    {name: "PUBLIC", kind: "host", model: "PC"},
    {name: "CATALOG", kind: "server", model: "SERVER"},
  ],
  links: [
    ["STAFF:FastEthernet0", "ACCESS:FastEthernet0/1"],
    ["PUBLIC:FastEthernet0", "ACCESS:FastEthernet0/2"],
    ["ACCESS:FastEthernet0/23", "D1:GigabitEthernet1/0/1"],
    ["ACCESS:FastEthernet0/24", "D2:GigabitEthernet1/0/1"],
    ["D1:GigabitEthernet1/0/24", "R1:GigabitEthernet0/0"],
    ["D2:GigabitEthernet1/0/24", "R1:GigabitEthernet0/1"],
    ["CATALOG:GigabitEthernet0", "R1:GigabitEthernet0/2"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address", "Default gateway"],
    rows: [
      ["D1", "Gi1/0/24 (routed)", "10.50.0.2/30", ""], ["D2", "Gi1/0/24 (routed)", "10.50.0.6/30", ""],
      ["D1", "VLAN 10", "10.50.10.2/24", ""], ["D2", "VLAN 10", "10.50.10.3/24", ""],
      ["D1", "VLAN 20", "10.50.20.2/24", ""], ["D2", "VLAN 20", "10.50.20.3/24", ""],
      ["Virtual gateway", "Group 10", "10.50.10.1", ""], ["Virtual gateway", "Group 20", "10.50.20.1", ""],
      ["R1", "Gi0/0", "10.50.0.1/30", ""], ["R1", "Gi0/1", "10.50.0.5/30", ""], ["R1", "Gi0/2", "10.50.99.1/24", ""],
      ["STAFF", "Fa0", "10.50.10.10/24", "10.50.10.1"], ["PUBLIC", "Fa0", "10.50.20.10/24", "10.50.20.1"], ["CATALOG", "Gi0", "10.50.99.10/24", "10.50.99.1"],
    ],
  },
  tasks: [
    {title: "Build the VLANs", text: "Create VLAN 10 and VLAN 20 on all three switches. Put the staff PC in VLAN 10 and the public PC in VLAN 20, and make the links between the switches trunks. The access switch is the only link between D1 and D2 at layer 2."},
    {title: "Route on the switches", text: "On D1 and D2, turn on routing, make Gi1/0/24 a routed port and give the VLAN interfaces their addresses. Address R1, the PCs and the server.", hint: "`no switchport` comes before the address on a routed port."},
    {title: "Share the gateways", text: "Create HSRP groups 10 and 20 on both switches. Give D1 priority 110 in group 10 and D2 priority 110 in group 20. Turn on preempt, and track Gi1/0/24 with a decrement of 20."},
    {title: "Run OSPF", text: "Run OSPF in area 0 on D1, D2 and R1 for every 10.50 network."},
    {title: "Fail a switch", text: "When both PCs reach the server, unplug both cables of D1 (to ACCESS and to R1). Watch D2 become active for both VLANs and ping the server again. Then plug the cables back in and watch D1 take VLAN 10 back."},
  ],
  answer: {
    ACCESS: `
      vlan 10
      vlan 20
      interface fa0/1
       switchport mode access
       switchport access vlan 10
      interface fa0/2
       switchport mode access
       switchport access vlan 20
      interface fa0/23
       switchport mode trunk
      interface fa0/24
       switchport mode trunk`,
    D1: distribution(1, 10),
    D2: distribution(2, 20),
    R1: `
      interface g0/0
       ip address 10.50.0.1 255.255.255.252
       no shutdown
      interface g0/1
       ip address 10.50.0.5 255.255.255.252
       no shutdown
      interface g0/2
       ip address 10.50.99.1 255.255.255.0
       no shutdown
      router ospf 1
       router-id 3.3.3.3
       network 10.50.0.0 0.0.255.255 area 0`,
    STAFF: `
      interface fa0
       ip address 10.50.10.10 255.255.255.0
      ip default-gateway 10.50.10.1`,
    PUBLIC: `
      interface fa0
       ip address 10.50.20.10 255.255.255.0
      ip default-gateway 10.50.20.1`,
    CATALOG: `
      interface GigabitEthernet0
       ip address 10.50.99.10 255.255.255.0
      ip default-gateway 10.50.99.1`,
  },
  checks: [
    {device: "D1", command: "show standby brief", wait: 90, expect: [/vlan10\s+10\s+110\s+P\s+Active/i, /vlan20\s+20\s+100\s+P\s+Standby/i], says: "D1 is active for VLAN 10 and standby for VLAN 20."},
    {device: "D2", command: "show standby brief", expect: [/vlan10\s+10\s+100\s+P\s+Standby/i, /vlan20\s+20\s+110\s+P\s+Active/i], says: "D2 is active for VLAN 20 and standby for VLAN 10."},
    {device: "D1", command: "show ip ospf neighbor", expect: [/3\.3\.3\.3\s.*FULL/i], says: "D1 has a full adjacency with R1."},
    {device: "D1", command: "show ip route", expect: [/10\.50\.99\.0\/24/], says: "D1 learned the server network from OSPF."},
    ping("STAFF", "10.50.99.10", "The staff PC reaches the catalog server."),
    ping("PUBLIC", "10.50.99.10", "The public PC reaches the catalog server."),
    {device: "D2", command: "show standby brief", unplug: "ACCESS:FastEthernet0/23", expect: /vlan20/i, says: "D2 still answers for VLAN 20.", sample: false},
    {device: "D2", command: "show standby brief", unplug: "D1:GigabitEthernet1/0/24", wait: 60, expect: [/vlan10\s+10\s+100\s+P\s+Active/i, /vlan20\s+20\s+110\s+P\s+Active/i], says: "D2 is now active for both VLANs."},
    ping("STAFF", "10.50.99.10", "The staff PC still reaches the server, now through D2."),
    ping("PUBLIC", "10.50.99.10", "The public PC still reaches the server."),
  ],
  troubleshooting: [
    "If both switches say Active for a group, check that both cables to the access switch are trunks carrying both VLANs.",
    "If OSPF shows no neighbor, check that Gi1/0/24 is a routed port with an address in the right /30.",
    "If a PC cannot reach the server, check its default gateway: it is the virtual address, not a switch's own.",
  ],
  further: ["Plug the cables back in and time how long D1 takes to become active for VLAN 10 again.", "Unplug only D1 Gi1/0/24 and see how tracking moves the VLAN 10 gateway while D1 stays powered and cabled."],
};
