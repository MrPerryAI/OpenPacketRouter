import {ping, noPing} from "./lib.mjs";

export default {
  id: "srwe-02-vlans",
  course: "SRWE",
  topic: "VLANs and trunks",
  covers: ["switch-features", "poe-and-vlans"],
  title: "Separate access ports into VLANs",
  about: "Assign access ports to named VLANs and test where Ethernet traffic can go.",
  minutes: 20,
  goal: "Extend one VLAN across two switches with an access link and keep a second VLAN separate.",
  scenario: "A print shop has two production PCs and one office PC. A switch at each end of the shop connects to the other over one cable. CUT and OFFICE connect to WEST, and PRESS connects to EAST.",
  roles: {WEST: "West switch", EAST: "East switch", CUT: "Production PC", PRESS: "Production PC", OFFICE: "Office PC"},
  nodes: [
    {name: "WEST", kind: "switch", model: "S8"},
    {name: "EAST", kind: "switch", model: "S8"},
    {name: "CUT", kind: "host", model: "PC"},
    {name: "PRESS", kind: "host", model: "PC"},
    {name: "OFFICE", kind: "host", model: "PC"},
  ],
  links: [
    ["WEST:FastEthernet0/8", "EAST:FastEthernet0/8"],
    ["CUT:FastEthernet0", "WEST:FastEthernet0/1"],
    ["PRESS:FastEthernet0", "EAST:FastEthernet0/1"],
    ["OFFICE:FastEthernet0", "WEST:FastEthernet0/2"],
  ],
  plan: {
    columns: ["PC", "Address", "VLAN"],
    rows: [["CUT", "10.22.0.11/24", "20"], ["PRESS", "10.22.0.12/24", "20"], ["OFFICE", "10.22.0.21/24", "30"]],
  },
  tasks: [
    {title: "Create the VLANs", text: "On both switches, create VLAN 20 named Production and VLAN 30 named Office."},
    {title: "Set access port membership", text: "On both switches, put Fa0/1 and Fa0/8 in access VLAN 20. Put WEST Fa0/2 in access VLAN 30."},
    {title: "Test the two groups", text: "Address each PC's Fa0 from the plan and leave gateways unset. For this test all PCs use the same IP prefix, so each attempts local delivery. Ping PRESS and OFFICE from CUT. To connect the two VLANs later, give them separate subnets and route between them."},
  ],
  answer: {
    WEST: `
      vlan 20
       name Production
      exit
      vlan 30
       name Office
      exit
      interface fa0/1
       switchport mode access
       switchport access vlan 20
      interface fa0/2
       switchport mode access
       switchport access vlan 30
      interface fa0/8
       switchport mode access
       switchport access vlan 20`,
    EAST: `
      vlan 20
       name Production
      exit
      vlan 30
       name Office
      exit
      interface fa0/1
       switchport mode access
       switchport access vlan 20
      interface fa0/8
       switchport mode access
       switchport access vlan 20`,
    CUT: `
      interface FastEthernet0
       ip address 10.22.0.11 255.255.255.0`,
    PRESS: `
      interface FastEthernet0
       ip address 10.22.0.12 255.255.255.0`,
    OFFICE: `
      interface FastEthernet0
       ip address 10.22.0.21 255.255.255.0`,
  },
  practice: [
    {type: "vlan", task: 1, text: "WEST has a VLAN 20 named Production", device: "WEST", vlan: 20, name: "Production", hint: "Create the VLAN, then name it."},
    {type: "vlan", task: 1, text: "EAST has a VLAN 20 named Production", device: "EAST", vlan: 20, name: "Production", hint: "Each switch keeps its own list of VLANs."},
    {type: "access", task: 2, text: "The link between the switches carries VLAN 20", device: "EAST", port: "fa0/8", vlan: 20, set: true, hint: "Look at Fa0/8 on both switches."},
    {type: "ping", task: 3, text: "CUT can reach PRESS", from: "CUT", to: "10.22.0.12", hint: "Every port on the path has to be in the same VLAN."},
    {type: "ping", task: 3, text: "CUT cannot reach the office PC", from: "CUT", to: "10.22.0.21", reach: false, hint: "The office PC belongs to a different VLAN."},
    {type: "vlan", task: 1, text: "WEST has VLAN 30 named Office", device: "WEST", vlan: 30, name: "Office", hint: "Create the VLAN and give it its name."},
    {type: "vlan", task: 1, text: "EAST has VLAN 30 named Office", device: "EAST", vlan: 30, name: "Office", hint: "Create the VLAN and give it its name."},
    {type: "access", task: 2, text: "WEST fa0/1 is an access port in VLAN 20", device: "WEST", port: "fa0/1", vlan: 20, set: true, hint: "Set the port to access mode and give it its VLAN."},
    {type: "access", task: 2, text: "WEST fa0/8 is an access port in VLAN 20", device: "WEST", port: "fa0/8", vlan: 20, set: true, hint: "Set the port to access mode and give it its VLAN."},
    {type: "access", task: 2, text: "WEST fa0/2 is an access port in VLAN 30", device: "WEST", port: "fa0/2", vlan: 30, set: true, hint: "Set the port to access mode and give it its VLAN."},
    {type: "access", task: 2, text: "EAST fa0/1 is an access port in VLAN 20", device: "EAST", port: "fa0/1", vlan: 20, set: true, hint: "Set the port to access mode and give it its VLAN."},
  ],
  checks: [
    {device: "WEST", command: "show vlan brief", expect: [/^20\s+Production.*Fa0\/1.*Fa0\/8/m, /^30\s+Office.*Fa0\/2/m], says: "Production has Fa0/1 and Fa0/8, and Office has Fa0/2."},
    {device: "EAST", command: "show vlan brief", expect: [/^20\s+Production.*Fa0\/1.*Fa0\/8/m, /^30\s+Office/m], says: "Production has Fa0/1 and Fa0/8, and Office is present."},
    ping("CUT", "10.22.0.12", "The two production PCs can reach each other."),
    noPing("CUT", "10.22.0.21", "The office PC is isolated in VLAN 30."),
  ],
  troubleshooting: ["If the production ping fails, check Fa0/8 at both ends and both production PC ports for VLAN 20."],
  further: ["Temporarily move OFFICE to VLAN 20, repeat the ping, then return the port to VLAN 30."],
};
