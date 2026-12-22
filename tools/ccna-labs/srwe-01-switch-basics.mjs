import {ping} from "./lib.mjs";

export default {
  id: "srwe-01-switch-basics",
  course: "SRWE",
  topic: "Switch configuration",
  covers: ["remote-management", "connectivity-devices"],
  title: "Set up a switch for remote management",
  about: "Configure switch ports and verify that the switch answers a PC on another subnet.",
  minutes: 20,
  goal: "Document two switch ports and use a management SVI and a default gateway to reach the switch.",
  scenario: "A library technician is commissioning SW1 in a wiring closet. The closet PC and one router port are cabled to SW1. The technician's desk PC is cabled to a second router port on a separate subnet.",
  roles: {SW1: "Closet switch", R1: "Library router", CLOSET: "Closet PC", DESK: "Technician PC"},
  nodes: [
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "R1", kind: "router", model: "R2"},
    {name: "CLOSET", kind: "host", model: "PC"},
    {name: "DESK", kind: "host", model: "PC"},
  ],
  links: [
    ["CLOSET:FastEthernet0", "SW1:FastEthernet0/1"],
    ["R1:GigabitEthernet0/0", "SW1:GigabitEthernet0/1"],
    ["R1:GigabitEthernet0/1", "DESK:FastEthernet0"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address", "Default gateway"],
    rows: [
      ["SW1", "VLAN 1", "10.21.1.2/24", "10.21.1.1"],
      ["R1", "Gi0/0", "10.21.1.1/24", ""],
      ["R1", "Gi0/1", "10.21.2.1/24", ""],
      ["CLOSET", "Fa0", "10.21.1.10/24", "10.21.1.1"],
      ["DESK", "Fa0", "10.21.2.10/24", "10.21.2.1"],
    ],
  },
  tasks: [
    {title: "Label the switch ports", text: "Set SW1 Fa0/1 and Gi0/1 to access mode in VLAN 1. Use the descriptions Closet PC and Router uplink, respectively."},
    {title: "Set matching link parameters", text: "Set SW1 Fa0/1 and CLOSET Fa0 to 100 Mb/s, full duplex. Confirm the result with `show interfaces status` on SW1."},
    {title: "Address the devices", text: "Use the plan to address both PCs and both router ports. Bring up the router ports. On SW1, address the VLAN 1 interface, bring it up and set the switch's default gateway."},
    {title: "Check management access", text: "Ping the switch from each PC. Then check which ports SW1 learned source MAC addresses on."},
  ],
  answer: {
    SW1: `
      interface fa0/1
       description Closet PC
       switchport mode access
       speed 100
       duplex full
      interface gi0/1
       description Router uplink
       switchport mode access
      interface vlan1
       ip address 10.21.1.2 255.255.255.0
       no shutdown
      ip default-gateway 10.21.1.1`,
    R1: `
      interface gi0/0
       ip address 10.21.1.1 255.255.255.0
       no shutdown
      interface gi0/1
       ip address 10.21.2.1 255.255.255.0
       no shutdown`,
    CLOSET: `
      interface FastEthernet0
       speed 100
       duplex full
       ip address 10.21.1.10 255.255.255.0
      ip default-gateway 10.21.1.1`,
    DESK: `
      interface FastEthernet0
       ip address 10.21.2.10 255.255.255.0
      ip default-gateway 10.21.2.1`,
  },
  practice: [
    {type: "ping", task: 4, text: "CLOSET can reach the switch", from: "CLOSET", to: "10.21.1.2", hint: "The switch's address goes on its VLAN 1 interface."},
    {type: "ping", task: 4, text: "DESK can reach the switch through the router", from: "DESK", to: "10.21.1.2", hint: "The switch needs a default gateway to answer another network."},
    {type: "config", task: 2, text: "Fa0/1 runs at a fixed speed", device: "SW1", under: "interface fa0/1", line: "speed 100", hint: "Set it under the interface, on both ends of the link."},
    {type: "config", task: 2, text: "Fa0/1 runs full duplex", device: "SW1", under: "interface fa0/1", line: "duplex full", hint: "Set it under the interface."},
    {type: "config", task: 1, text: "Fa0/1 is described", device: "SW1", under: "interface fa0/1", line: "description Closet PC", hint: "Add the description."},
    {type: "config", task: 1, text: "Gi0/1 is described", device: "SW1", under: "interface g0/1", line: "description Router uplink", hint: "Add the description."},
    {type: "config", task: 1, text: "Fa0/1 and Gi0/1 are access ports", device: "SW1", under: "interface fa0/1, g0/1", line: "switchport mode access", hint: "Use `switchport mode access` on each of those ports."},
    {type: "config", task: 2, text: "CLOSET runs at 100 Mb/s", device: "CLOSET", under: "interface fa0", line: "speed 100", hint: "Set the speed on the PC port."},
    {type: "config", task: 2, text: "CLOSET uses full duplex", device: "CLOSET", under: "interface fa0", line: "duplex full", hint: "Set the duplex on the PC port."},
    {type: "config", task: 3, text: "CLOSET has its default gateway", device: "CLOSET", line: "ip default-gateway 10.21.1.1", hint: "Use the router address."},
    {type: "config", task: 3, text: "SW1 has its default gateway", device: "SW1", line: "ip default-gateway 10.21.1.1", hint: "Set it on the switch."},
  ],
  checks: [
    {device: "SW1", command: "show interfaces status", expect: [/Fa0\/1\s+Closet PC.*connected\s+1\s+100/, /Gi0\/1\s+Router uplink.*connected/], says: "Both labelled ports are connected, and Fa0/1 runs at 100 Mb/s."},
    {device: "SW1", command: "show running-config", expect: [/speed 100/, /duplex full/, /ip route 0\.0\.0\.0 0\.0\.0\.0 10\.21\.1\.1/], says: "The configuration has fixed speed and duplex settings and the management default gateway."},
    ping("CLOSET", "10.21.1.2", "The closet PC reaches the switch on its local subnet."),
    ping("DESK", "10.21.1.2", "The desk PC reaches the switch through the router."),
    {device: "SW1", command: "show mac address-table", expect: [/^1\s+[\da-f:]+\s+FastEthernet0\/1\s/m, /^1\s+[\da-f:]+\s+GigabitEthernet0\/1\s/m], says: "VLAN 1 has dynamic MAC entries on the closet PC port and the router uplink."},
  ],
  troubleshooting: ["If only the desk PC fails to reach SW1, check the switch's default gateway and the desk PC's gateway."],
  further: ["Return the speed and duplex to auto at both ends of the closet PC link and compare the port status."],
};
