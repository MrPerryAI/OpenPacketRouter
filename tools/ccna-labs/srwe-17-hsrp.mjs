import {ping} from "./lib.mjs";

export default {
  id: "srwe-17-hsrp",
  course: "SRWE",
  topic: "First-hop redundancy",
  covers: ["routing-tables-paths"],
  title: "Share a default gateway with HSRP",
  about: "Give two routers one virtual gateway address, choose the active router with a priority and read the state.",
  minutes: 30,
  goal: "Let a PC and a server keep one gateway address, whichever of two routers is forwarding.",
  scenario: "A dental clinic has two routers, R1 and R2, between its front-desk network and its records network. Both routers connect to a switch on each side. The PC and the server should use one gateway address on each side, so that either router can take over.",
  roles: {R1: "Preferred router", R2: "Backup router", SWA: "Front-desk switch", SWB: "Records switch", DESK: "Front-desk PC", RECORDS: "Records server"},
  nodes: [
    {name: "R1", kind: "router", model: "R4"},
    {name: "R2", kind: "router", model: "R4"},
    {name: "SWA", kind: "switch", model: "S8"},
    {name: "SWB", kind: "switch", model: "S8"},
    {name: "DESK", kind: "host", model: "PC"},
    {name: "RECORDS", kind: "server", model: "SERVER"},
  ],
  links: [
    ["DESK:FastEthernet0", "SWA:FastEthernet0/1"],
    ["R1:GigabitEthernet0/0", "SWA:FastEthernet0/2"],
    ["R2:GigabitEthernet0/0", "SWA:FastEthernet0/3"],
    ["R1:GigabitEthernet0/1", "SWB:FastEthernet0/1"],
    ["R2:GigabitEthernet0/1", "SWB:FastEthernet0/2"],
    ["RECORDS:GigabitEthernet0", "SWB:FastEthernet0/3"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address", "Default gateway"],
    rows: [
      ["R1", "Gi0/0", "10.40.1.2/24", ""], ["R2", "Gi0/0", "10.40.1.3/24", ""],
      ["R1", "Gi0/1", "10.40.2.2/24", ""], ["R2", "Gi0/1", "10.40.2.3/24", ""],
      ["Virtual gateway", "Group 1 (front desk)", "10.40.1.1", ""], ["Virtual gateway", "Group 2 (records)", "10.40.2.1", ""],
      ["DESK", "Fa0", "10.40.1.10/24", "10.40.1.1"], ["RECORDS", "Gi0", "10.40.2.10/24", "10.40.2.1"],
    ],
  },
  tasks: [
    {title: "Address the devices", text: "Use the addresses in the plan on both routers, the PC and the server. Bring the router interfaces up."},
    {title: "Create the groups", text: "On both routers, create HSRP group 1 on Gi0/0 with virtual address 10.40.1.1 and group 2 on Gi0/1 with 10.40.2.1.", hint: "Use `standby 1 ip 10.40.1.1` on the interface."},
    {title: "Choose the active router", text: "Give R1 priority 110 in both groups and turn on preempt in both groups on both routers, so that R1 is active whenever it is up. Leave R2 at the default priority of 100.", hint: "`standby 1 priority 110` and `standby 1 preempt`."},
    {title: "Read the state", text: "Wait about half a minute for the election. On R1, show the groups and confirm which router is active. Then ping the server from the PC."},
  ],
  answer: {
    R1: `
      interface g0/0
       ip address 10.40.1.2 255.255.255.0
       standby 1 ip 10.40.1.1
       standby 1 priority 110
       standby 1 preempt
       no shutdown
      interface g0/1
       ip address 10.40.2.2 255.255.255.0
       standby 2 ip 10.40.2.1
       standby 2 priority 110
       standby 2 preempt
       no shutdown`,
    R2: `
      interface g0/0
       ip address 10.40.1.3 255.255.255.0
       standby 1 ip 10.40.1.1
       standby 1 preempt
       no shutdown
      interface g0/1
       ip address 10.40.2.3 255.255.255.0
       standby 2 ip 10.40.2.1
       standby 2 preempt
       no shutdown`,
    DESK: `
      interface fa0
       ip address 10.40.1.10 255.255.255.0
      ip default-gateway 10.40.1.1`,
    RECORDS: `
      interface GigabitEthernet0
       ip address 10.40.2.10 255.255.255.0
      ip default-gateway 10.40.2.1`,
  },
  practice: [
    {type: "hsrp", task: 4, text: "R1 is the active router for the desk LAN", device: "R1", state: "active", group: 1, hint: "The higher priority wins, and preempt lets it take the role back."},
    {type: "hsrp", task: 4, text: "R2 is waiting as standby for the desk LAN", device: "R2", state: "standby", group: 1, hint: "R2 needs the same group and virtual address."},
    {type: "hsrp", task: 4, text: "R1 is the active router for the server LAN", device: "R1", state: "active", group: 2, hint: "Each LAN has its own group."},
    {type: "ping", task: 4, text: "DESK can reach the virtual gateway", from: "DESK", to: "10.40.1.1", hint: "Check the group's virtual address."},
    {type: "ping", task: 4, text: "DESK can reach the records server", from: "DESK", to: "10.40.2.10", hint: "The server also uses a virtual address as its gateway."},
    {type: "config", task: 3, text: "R1 takes back the active role in group 1", device: "R1", under: "interface g0/0", line: "standby 1 preempt", hint: "Turn on preempt."},
    {type: "config", task: 3, text: "R1 takes back the active role in group 2", device: "R1", under: "interface g0/1", line: "standby 2 preempt", hint: "Turn on preempt."},
    {type: "config", task: 3, text: "R1 has priority 110 in group 1", device: "R1", under: "interface g0/0", line: "standby 1 priority 110", hint: "Set the priority."},
    {type: "config", task: 3, text: "R1 has priority 110 in group 2", device: "R1", under: "interface g0/1", line: "standby 2 priority 110", hint: "Set the priority."},
    {type: "hsrp", task: 2, text: "R2 is standby in group 2", device: "R2", state: "standby", group: 2, hint: "Create group 2 on R2."},
    {type: "address", task: 1, text: "DESK fa0 has its address", device: "DESK", port: "fa0", address: "10.40.1.10/24", hint: "Use the address in the plan."},
    {type: "config", task: 3, text: "R2 has preempt in group 1", device: "R2", under: "interface g0/0", line: "standby 1 preempt", hint: "Turn on preempt."},
    {type: "config", task: 3, text: "R2 has preempt in group 2", device: "R2", under: "interface g0/1", line: "standby 2 preempt", hint: "Turn on preempt."},
  ],
  checks: [
    {device: "R1", command: "show standby brief", wait: 60, expect: [/GigabitEthernet0\/0\s+1\s+110\s+P\s+Active\s+local/, /GigabitEthernet0\/1\s+2\s+110\s+P\s+Active\s+local/], says: "R1 is active in both groups."},
    {device: "R2", command: "show standby brief", expect: [/GigabitEthernet0\/0\s+1\s+100\s+P\s+Standby\s+10\.40\.1\.2\s+local/], says: "R2 is the standby router and R1 is active."},
    ping("DESK", "10.40.1.1", "The PC reaches the virtual gateway address."),
    ping("DESK", "10.40.2.10", "The PC reaches the server through the virtual gateway."),
  ],
  troubleshooting: [
    "If both routers say Active, check that the group number and the virtual address are the same on both.",
    "If a router stays in Speak or Listen, wait longer: the election takes about half a minute.",
    "If the PC cannot reach the server, check the default gateway on both end devices.",
  ],
  further: ["Shut down Gi0/0 on R1 and wait for the hold time. Find out which router is active and whether the ping still works. Check whether the router handling replies still has a path back. Restore Gi0/0 before continuing.", "Add `standby 1 track g0/1 20` on R1, shut down R1 Gi0/1, and watch the priority drop."],
};
