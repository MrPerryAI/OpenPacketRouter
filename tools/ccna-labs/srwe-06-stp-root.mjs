import {ping} from "./lib.mjs";

export default {
  id: "srwe-06-stp-root",
  course: "SRWE",
  topic: "Spanning tree and EtherChannel",
  covers: ["switch-features", "lan-technologies"],
  title: "Choose the spanning-tree root",
  about: "Elect a root bridge and find the port that blocks a loop.",
  minutes: 25,
  goal: "Use classic spanning tree to keep one of three inter-switch links in reserve.",
  scenario: "A bus depot has three switches cabled in a triangle so a single inter-switch cable can fail without isolating a switch. A PC is cabled to each of BAY and YARD. The depot wants the wiring-room switch to be the root.",
  roles: {ROOM: "Wiring-room switch", BAY: "Service bay switch", YARD: "Yard switch", TECH: "Service bay PC", DISPATCH: "Yard PC"},
  nodes: [
    {name: "ROOM", kind: "switch", model: "S8"},
    {name: "BAY", kind: "switch", model: "S8"},
    {name: "YARD", kind: "switch", model: "S8"},
    {name: "TECH", kind: "host", model: "PC"},
    {name: "DISPATCH", kind: "host", model: "PC"},
  ],
  links: [
    ["ROOM:FastEthernet0/7", "BAY:FastEthernet0/7"],
    ["ROOM:FastEthernet0/8", "YARD:FastEthernet0/7"],
    ["BAY:FastEthernet0/8", "YARD:FastEthernet0/8"],
    ["TECH:FastEthernet0", "BAY:FastEthernet0/1"],
    ["DISPATCH:FastEthernet0", "YARD:FastEthernet0/1"],
  ],
  plan: {
    columns: ["PC", "Interface", "Address"],
    rows: [["TECH", "Fa0", "10.26.1.11/24"], ["DISPATCH", "Fa0", "10.26.1.12/24"]],
  },
  tasks: [
    {title: "Enable classic spanning tree", text: "Use `spanning-tree mode pvst` on all three switches before sending any test traffic."},
    {title: "Choose the root and break the tie", text: "Use `spanning-tree vlan 1 priority N`. Set bridge priorities to 4096 on ROOM and 8192 on BAY. Leave YARD at its default priority. All three inter-switch links have the same speed, so BAY's lower bridge priority breaks the tie on the BAY–YARD link."},
    {title: "Find the blocked port", text: "Address the PCs with no default gateway. Use `wait 35` on a console before checking spanning tree. Identify the root ports and the port that blocks, then ping from TECH to DISPATCH."},
  ],
  answer: {
    ROOM: `
      spanning-tree mode pvst
      spanning-tree vlan 1 priority 4096`,
    BAY: `
      spanning-tree mode pvst
      spanning-tree vlan 1 priority 8192`,
    YARD: `
      spanning-tree mode pvst`,
    TECH: `
      interface FastEthernet0
       ip address 10.26.1.11 255.255.255.0`,
    DISPATCH: `
      interface FastEthernet0
       ip address 10.26.1.12 255.255.255.0`,
  },
  practice: [
    {type: "config", task: 2, text: "ROOM is first choice for root", device: "ROOM", line: "spanning-tree vlan 1 priority 4096", hint: "The lowest priority wins, so do not leave it to chance."},
    {type: "config", task: 2, text: "BAY is second choice for root", device: "BAY", line: "spanning-tree vlan 1 priority 8192", hint: "Give it a priority between ROOM and the default."},
    {type: "ping", task: 3, text: "TECH can reach DISPATCH", from: "TECH", to: "10.26.1.12", hint: "Check the PC addresses."},
    {type: "config", task: 1, text: "ROOM runs classic spanning tree", device: "ROOM", line: "spanning-tree mode pvst", hint: "Set the mode."},
    {type: "config", task: 1, text: "BAY runs classic spanning tree", device: "BAY", line: "spanning-tree mode pvst", hint: "Set the mode."},
    {type: "config", task: 1, text: "YARD runs classic spanning tree", device: "YARD", line: "spanning-tree mode pvst", hint: "Set the mode."},
    {type: "address", task: 3, text: "TECH fa0 has its address", device: "TECH", port: "fa0", address: "10.26.1.11/24", hint: "Use the address in the plan."},
    {type: "address", task: 3, text: "DISPATCH fa0 has its address", device: "DISPATCH", port: "fa0", address: "10.26.1.12/24", hint: "Use the address in the plan."},
  ],
  checks: [
    {device: "ROOM", command: "show spanning-tree vlan 1 detail", wait: 35, expect: /this switch is the root/i, says: "ROOM is the root bridge."},
    {device: "BAY", command: "show spanning-tree vlan 1 detail", expect: [/Fa0\/7\s+Root\s+FWD/i, /Fa0\/8\s+Desg\s+FWD/i], says: "BAY forwards on its root port Fa0/7 and its designated port Fa0/8."},
    {device: "YARD", command: "show spanning-tree vlan 1 detail", expect: [/Fa0\/7\s+Root\s+FWD/i, /Fa0\/8\s+Altn\s+BLK/i], says: "YARD uses Fa0/7 to reach ROOM and blocks Fa0/8 toward BAY."},
    ping("TECH", "10.26.1.12", "The PCs can communicate over the forwarding path through ROOM."),
  ],
  troubleshooting: ["If ports are listening or learning, wait for convergence. If the wrong switch wins, compare all three priorities."],
  further: ["Lower YARD’s priority to 0, wait 55 seconds and find the new root and blocked port. Return YARD to priority 32768 afterward."],
};
