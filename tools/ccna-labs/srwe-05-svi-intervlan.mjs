import {ping} from "./lib.mjs";

export default {
  id: "srwe-05-svi-intervlan",
  course: "SRWE",
  topic: "Inter-VLAN routing",
  covers: ["specialized-devices", "switch-features"],
  title: "Route between VLANs on a Layer 3 switch",
  about: "Use VLAN interfaces as default gateways for two subnets.",
  minutes: 20,
  goal: "Configure an SVI for each VLAN and enable IPv4 routing on the switch.",
  scenario: "A fabrication shop has a design PC and a floor PC on separate subnets. Both PCs are cabled to CORE. CORE will be the gateway for both subnets.",
  roles: {CORE: "Layer 3 switch", DESIGN: "Design PC", FLOOR: "Shop floor PC"},
  nodes: [
    {name: "CORE", kind: "switch", model: "L3-24"},
    {name: "DESIGN", kind: "host", model: "PC"},
    {name: "FLOOR", kind: "host", model: "PC"},
  ],
  links: [
    ["DESIGN:FastEthernet0", "CORE:GigabitEthernet1/0/1"],
    ["FLOOR:FastEthernet0", "CORE:GigabitEthernet1/0/2"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address", "Default gateway"],
    rows: [
      ["CORE", "VLAN 60", "10.25.60.1/24", ""],
      ["CORE", "VLAN 70", "10.25.70.1/24", ""],
      ["DESIGN", "Fa0", "10.25.60.10/24", "10.25.60.1"],
      ["FLOOR", "Fa0", "10.25.70.10/24", "10.25.70.1"],
    ],
  },
  tasks: [
    {title: "Set access port membership", text: "Set CORE Gi1/0/1 to access VLAN 60 and Gi1/0/2 to access VLAN 70."},
    {title: "Set up both gateways", text: "On CORE, configure `vlan60` and `vlan70` with the addresses in the plan and bring them up. Enable IPv4 routing with `ip routing`."},
    {title: "Address the PCs and test", text: "Give the PCs the addresses and gateways in the plan. Test the local gateway, then ping the PC in the other VLAN."},
  ],
  answer: {
    CORE: `
      interface gi1/0/1
       switchport mode access
       switchport access vlan 60
      interface gi1/0/2
       switchport mode access
       switchport access vlan 70
      interface vlan60
       ip address 10.25.60.1 255.255.255.0
       no shutdown
      interface vlan70
       ip address 10.25.70.1 255.255.255.0
       no shutdown
      ip routing`,
    DESIGN: `
      interface FastEthernet0
       ip address 10.25.60.10 255.255.255.0
      ip default-gateway 10.25.60.1`,
    FLOOR: `
      interface FastEthernet0
       ip address 10.25.70.10 255.255.255.0
      ip default-gateway 10.25.70.1`,
  },
  practice: [
    {type: "access", task: 1, text: "DESIGN's port is in VLAN 60", device: "CORE", port: "g1/0/1", vlan: 60, set: true, hint: "Set the access VLAN on the port."},
    {type: "access", task: 1, text: "FLOOR's port is in VLAN 70", device: "CORE", port: "g1/0/2", vlan: 70, set: true, hint: "Set the access VLAN on the port."},
    {type: "ping", task: 3, text: "DESIGN can reach its gateway", from: "DESIGN", to: "10.25.60.1", hint: "The switch needs an address on the VLAN interface."},
    {type: "ping", task: 3, text: "DESIGN can reach FLOOR", from: "DESIGN", to: "10.25.70.10", hint: "A switch routes between VLANs only when routing is turned on."},
    {type: "config", task: 2, text: "CORE has its VLAN 60 address", device: "CORE", under: "interface vlan60", line: "ip address 10.25.60.1 255.255.255.0", hint: "Use the address in the plan."},
  ],
  checks: [
    {device: "CORE", command: "show ip route", expect: [/^C\s+10\.25\.60\.0\/24.*vlan60/im, /^C\s+10\.25\.70\.0\/24.*vlan70/im], says: "The switch has connected routes through VLAN 60 and VLAN 70."},
    ping("DESIGN", "10.25.60.1", "The design PC reaches its local SVI."),
    ping("DESIGN", "10.25.70.10", "CORE routes the ping to the floor PC."),
    ping("FLOOR", "10.25.60.10", "The floor PC can initiate a ping to the design PC."),
  ],
  troubleshooting: ["If the local SVI answers but the remote PC cannot be reached, check IPv4 routing and the remote PC's gateway."],
  further: ["Disable IPv4 routing with `no ip routing`, compare the local and remote pings, and re-enable routing."],
};
