import {ping} from "./lib.mjs";

const PATH_HINT = "Follow the path from one device to the other, port by port, and compare each with the plan.";

export default {
  id: "net-03-fix-vlan-and-dns-faults",
  course: "NET",
  topic: "Troubleshooting",
  covers: ["troubleshooting-methodology", "connectivity-faults", "switch-features", "cli-tools"],
  faultFinding: true,
  title: "Find a VLAN mismatch, a trunk fault and a wrong DNS server",
  about: "Two switches carry one VLAN. Three faults keep a PC from reaching a neighbour, the server and a name.",
  minutes: 40,
  goal: "Trace a connectivity fault through access ports, a trunk and the name server, and fix each fault with evidence from show commands.",
  scenario: "A print shop has a front-counter PC on SW1, and a design PC and a server on SW2. The two switches are joined by a trunk. All three devices belong to VLAN 10. After a switch replacement, the counter PC can reach nothing, and the design PC cannot reach the server either.",
  roles: {SW1: "Counter switch", SW2: "Design switch", COUNTER: "Front-counter PC", DESIGN: "Design PC", SRV: "Print server and DNS"},
  nodes: [
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "SW2", kind: "switch", model: "S8"},
    {name: "COUNTER", kind: "host", model: "PC"},
    {name: "DESIGN", kind: "host", model: "PC"},
    {name: "SRV", kind: "server", model: "SERVER"},
  ],
  links: [
    ["SW1:GigabitEthernet0/1", "SW2:GigabitEthernet0/1"],
    ["COUNTER:FastEthernet0", "SW1:FastEthernet0/1"],
    ["DESIGN:FastEthernet0", "SW2:FastEthernet0/1"],
    ["SRV:GigabitEthernet0", "SW2:FastEthernet0/2"],
  ],
  plan: {
    columns: ["Device", "Port", "VLAN", "IPv4 address", "DNS server"],
    rows: [
      ["COUNTER", "Fa0", "10", "10.61.10.11/24", "10.61.10.53"],
      ["DESIGN", "Fa0", "10", "10.61.10.12/24", "10.61.10.53"],
      ["SRV", "Gi0", "10", "10.61.10.53/24", ""],
      ["SW1 to SW2", "Gi0/1 on both", "trunk carrying VLAN 10", "", ""],
    ],
  },
  start: {
    SW1: `
      hostname SW1
      vlan 10
      exit
      interface fa0/1
       switchport mode access
       switchport access vlan 10
      interface gi0/1
       switchport mode trunk
       switchport trunk allowed vlan 20`,
    SW2: `
      hostname SW2
      vlan 10
      exit
      vlan 20
      exit
      interface fa0/1
       switchport mode access
       switchport access vlan 20
      interface fa0/2
       switchport mode access
       switchport access vlan 10
      interface gi0/1
       switchport mode trunk
       switchport trunk allowed vlan 10`,
    COUNTER: `
      interface fa0
       ip address 10.61.10.11 255.255.255.0
      ip name-server 10.61.10.55`,
    DESIGN: `
      interface fa0
       ip address 10.61.10.12 255.255.255.0
      ip name-server 10.61.10.53`,
    SRV: `
      interface gi0
       ip address 10.61.10.53 255.255.255.0
      ip dns server
      ip host printer.shop.test 10.61.10.53`,
  },
  faults: [
    "SW2 Fa0/1 (DESIGN) is in VLAN 20 instead of VLAN 10.",
    "SW1 Gi0/1 allows only VLAN 20 on the trunk, so VLAN 10 does not cross it.",
    "COUNTER asks a DNS server at 10.61.10.55 instead of 10.61.10.53.",
  ],
  tasks: [
    {title: "Test from the counter PC", text: "From COUNTER ping DESIGN (10.61.10.12) and SRV (10.61.10.53). Both fail. A VLAN is a separate broadcast domain, so the fault is in the switches, not in the addresses. The two PCs and the server share one subnet, so there is no router or gateway to check."},
    {title: "Check where each device sits", text: "On SW2 run `show vlan brief`. Find the VLAN of each port that has a device. Compare each with the plan."},
    {title: "Check the trunk", text: "On both switches run `show interfaces trunk`. A trunk carries only the VLANs on its allowed list. Compare the allowed list at each end with the VLAN the devices use."},
    {title: "Fix the switches", text: "Put the access port in the right VLAN and let the trunk carry VLAN 10 on SW1. Ping DESIGN and SRV from COUNTER."},
    {title: "Check names", text: "From COUNTER run `nslookup printer.shop.test`. If it fails while ping to SRV works, the problem is the name server address, not the network. Compare `ipconfig /all` on COUNTER with the plan and correct the setting."},
  ],
  answer: {
    SW2: `
      interface fa0/1
       switchport access vlan 10`,
    SW1: `
      interface gi0/1
       switchport trunk allowed vlan 10`,
    COUNTER: `
      ip name-server 10.61.10.53`,
  },
  practice: [
    {type: "ping", task: 4, text: "COUNTER can reach DESIGN", from: "COUNTER", to: "10.61.10.12", hint: PATH_HINT},
    {type: "access", task: 4, text: "COUNTER can reach DESIGN", device: "SW1", port: "fa0/1", vlan: 10, set: true, hint: PATH_HINT},
    {type: "access", task: 4, text: "COUNTER can reach DESIGN", device: "SW2", port: "fa0/1", vlan: 10, set: true, hint: PATH_HINT},
    {type: "ping", task: 4, text: "COUNTER can reach the server", from: "COUNTER", to: "10.61.10.53", hint: PATH_HINT},
    {type: "access", task: 4, text: "COUNTER can reach the server", device: "SW2", port: "fa0/2", vlan: 10, set: true, hint: PATH_HINT},
    {type: "ping", task: 4, text: "DESIGN can reach the server", from: "DESIGN", to: "10.61.10.53", hint: PATH_HINT},
    {type: "lookup", task: 5, text: "COUNTER can look up printer.shop.test", from: "COUNTER", name: "printer.shop.test", hint: "Test by address first, then by name, and compare the settings with the plan."},
  ],
  checks: [
    {device: "SW2", command: "show vlan brief", expect: /^10\s+\S+\s+active\s+.*Fa0\/1/m, says: "VLAN 10 includes Fa0/1, the port of DESIGN."},
    {device: "SW1", command: "show interfaces trunk", expect: /Gi0\/1\s+.*\b10\b/, says: "The trunk on SW1 allows VLAN 10."},
    ping("COUNTER", "10.61.10.12", "COUNTER reaches DESIGN across the trunk."),
    ping("COUNTER", "10.61.10.53", "COUNTER reaches the server."),
    ping("DESIGN", "10.61.10.53", "DESIGN reaches the server."),
    {device: "COUNTER", command: "nslookup printer.shop.test", expect: "Address: 10.61.10.53", says: "The name resolves through the correct DNS server."},
  ],
  troubleshooting: [
    "If DESIGN still cannot reach the server, check the SW2 port of the server (Fa0/2) with show vlan brief.",
    "If the ping works but the name does not resolve, run `ipconfig /all` and read the DNS server line.",
  ],
  further: ["Move the server's port to VLAN 20 and predict which pings fail before you run them."],
};
