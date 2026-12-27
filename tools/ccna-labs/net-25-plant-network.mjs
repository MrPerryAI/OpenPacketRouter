import {noPing} from "./lib.mjs";

export default {
  id: "net-25-plant-network",
  course: "NET",
  topic: "IoT and industrial devices",
  covers: ["connectivity-devices", "access-security"],
  title: "Protect a PLC from the office network",
  about: "A plant's controller can be reached from any office PC. Close that path and get the operator panel working again.",
  minutes: 30,
  goal: "Let the operator panel run the PLC while the office network cannot reach it.",
  scenario: "The PLC PLC1 runs a small conveyor and is operated from the panel HMI1. The plant and the office have their own VLANs, joined by the router R1. An inspection found two problems: the panel shows no values, and office computers can reach the PLC. Modbus, the protocol the PLC speaks, has no sign-in, so whoever can reach it can change its outputs. Office PCs must still reach the file server FILES.",
  roles: {R1: "Router between office and plant", SW1: "Switch for both VLANs", PLC1: "Conveyor controller", HMI1: "Operator panel", OFFICE: "Office PC", FILES: "Office file server"},
  nodes: [
    {name: "R1", kind: "router", model: "R2"},
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "PLC1", kind: "host", model: "IOT-PLC"},
    {name: "HMI1", kind: "host", model: "IOT-HMI"},
    {name: "OFFICE", kind: "host", model: "PC"},
    {name: "FILES", kind: "server", model: "SERVER"},
  ],
  links: [
    ["R1:GigabitEthernet0/0", "SW1:GigabitEthernet0/1"],
    ["PLC1:FastEthernet0", "SW1:FastEthernet0/1"],
    ["HMI1:FastEthernet0", "SW1:FastEthernet0/2"],
    ["OFFICE:FastEthernet0", "SW1:FastEthernet0/3"],
    ["FILES:GigabitEthernet0", "SW1:FastEthernet0/4"],
  ],
  layout: {R1: {x: 100, y: 200}, SW1: {x: 330, y: 200}, PLC1: {x: 560, y: 90}, HMI1: {x: 560, y: 310}, OFFICE: {x: 230, y: 340}, FILES: {x: 230, y: 60}},
  plan: {
    columns: ["VLAN", "Use", "SW1 ports", "Gateway on R1", "Addresses"],
    rows: [
      ["10", "OFFICE", "Fa0/3, Fa0/4", "Gi0/0.10, 10.25.10.1/24", "OFFICE 10.25.10.21, FILES 10.25.10.10"],
      ["20", "PLANT", "Fa0/1, Fa0/2", "Gi0/0.20, 10.25.20.1/24", "PLC1 10.25.20.10, HMI1 10.25.20.11"],
    ],
  },
  start: {
    SW1: `
      hostname SW1
      vlan 10
       name OFFICE
      vlan 20
       name PLANT
      interface gi0/1
       switchport mode trunk
       switchport trunk allowed vlan 10,20
      interface fa0/1
       switchport mode access
       switchport access vlan 20
      interface fa0/2
       switchport mode access
       switchport access vlan 20
      interface fa0/3
       switchport mode access
       switchport access vlan 10
      interface fa0/4
       switchport mode access
       switchport access vlan 10`,
    R1: `
      hostname R1
      interface gi0/0
       no shutdown
      interface gi0/0.10
       encapsulation dot1q 10
       ip address 10.25.10.1 255.255.255.0
      interface gi0/0.20
       encapsulation dot1q 20
       ip address 10.25.20.1 255.255.255.0`,
    PLC1: `
      interface fa0
       ip address 10.25.20.10 255.255.255.0
      exit
      ip default-gateway 10.25.20.1`,
    HMI1: `
      interface fa0
       ip address 10.25.20.11 255.255.255.0
      exit
      ip default-gateway 10.25.20.1
      iot plc 10.25.20.100`,
    OFFICE: `
      interface fa0
       ip address 10.25.10.21 255.255.255.0
      exit
      ip default-gateway 10.25.10.1`,
    FILES: `
      interface gi0
       ip address 10.25.10.10 255.255.255.0
      exit
      ip default-gateway 10.25.10.1`,
  },
  faults: [
    "HMI1 is set to a PLC address that nothing uses, 10.25.20.100.",
    "R1 forwards office traffic into the plant VLAN, so office computers can reach the PLC.",
  ],
  tasks: [
    {title: "See the problem", text: "Press +60 s below the map because the switch ports take about 30 seconds to start. From OFFICE, read the PLC's outputs with `modbus read 10.25.20.10 coils 0 4`. No password is asked for. Then look at HMI1's values."},
    {title: "Repair the operator panel", text: "Find why HMI1 cannot read the PLC and correct it.", hint: "`show device` on HMI1 says which address it asks."},
    {title: "Close the path from the office", text: "On R1 use an access list so that the office VLAN cannot reach the plant VLAN, while other office traffic is still forwarded."},
    {title: "Verify", text: "Check that the panel reads the PLC, that OFFICE can no longer reach it, and that OFFICE still reaches FILES."},
  ],
  answer: {
    HMI1: `
      iot plc 10.25.20.10`,
    R1: `
      ip access-list TO-PLANT
       deny ip 10.25.10.0/24 10.25.20.0/24
       permit ip any any
      interface gi0/0.10
       ip access-group TO-PLANT in`,
  },
  practice: [
    {type: "connect", task: 2, text: "HMI1 can reach the PLC", from: "HMI1", to: "10.25.20.10", port: 502, hint: "Check the panel's address and its switch port."},
    {type: "config", task: 2, text: "HMI1 operates the PLC at 10.25.20.10", device: "HMI1", line: "iot plc 10.25.20.10", hint: "Set the PLC address on the panel."},
    {type: "connect", task: 3, text: "OFFICE cannot reach the PLC", from: "OFFICE", to: "10.25.20.10", port: 502, reach: false, hint: "Apply the access list where office traffic enters R1."},
    {type: "connect", task: 3, text: "FILES, also in the office, cannot reach the PLC", from: "FILES", to: "10.25.20.10", port: 502, reach: false, hint: "Deny the whole office subnet, not one computer."},
    {type: "ping", task: 3, text: "OFFICE cannot reach the panel either", from: "OFFICE", to: "10.25.20.11", reach: false, hint: "The office is to be kept out of the whole plant VLAN, not only one port."},
    {type: "ping", task: 3, text: "OFFICE still reaches FILES", from: "OFFICE", to: "10.25.10.10", hint: "The file server is in the office VLAN."},
    {type: "ping", task: 3, text: "OFFICE still reaches its gateway", from: "OFFICE", to: "10.25.10.1", hint: "The access list must still permit other traffic."},
  ],
  checks: [
    {device: "HMI1", command: "show device", wait: 15, expect: [/PLC: 10\.25\.20\.10/, /Outputs: 0=/], says: "The panel reads the PLC's values."},
    {device: "OFFICE", command: "modbus read 10.25.20.10 coils 0 4", expect: /cannot be reached|no answer/i, says: "The office PC gets no values from the PLC."},
    noPing("OFFICE", "10.25.20.10", "The office cannot reach the PLC."),
    {device: "R1", command: "show access-lists", expect: [/deny ip 10\.25\.10\.0 0\.0\.0\.255 10\.25\.20\.0 0\.0\.0\.255/, /permit ip any any/], says: "The list stops office traffic to the plant and lets the rest through."},
  ],
  troubleshooting: [
    "If the panel still shows nothing after the address is right, check that the access list does not stop traffic inside the plant VLAN.",
    "If OFFICE still reads the PLC, check which interface and direction the access list is applied to.",
    "If OFFICE cannot reach anything, the list is missing its permit line.",
  ],
  further: [
    "An engineer's PC in the office needs to reach the PLC, and no other office PC may. What line would you add, and where in the list?",
    "Why is a separate VLAN alone not enough when a router joins the two?",
  ],
};
