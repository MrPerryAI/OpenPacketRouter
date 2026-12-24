import {ping} from "./lib.mjs";

export default {
  id: "srwe-07-rapid-pvst",
  course: "SRWE",
  topic: "Spanning tree and EtherChannel",
  covers: ["switch-features", "device-security"],
  title: "Set per-VLAN roots and protect switch ports",
  about: "Choose separate Rapid PVST+ roots and configure BPDU guard and root guard.",
  minutes: 30,
  goal: "Keep each VLAN's root on its assigned switch and verify how root guard handles a superior BPDU.",
  scenario: "A campus has an EAST and a WEST distribution switch joined by a trunk, with a lab PC cabled to each. A tenant switch is cabled to EAST. The campus must retain control of the spanning-tree root even if the tenant advertises a lower priority.",
  roles: {EAST: "East distribution", WEST: "West distribution", TENANT: "Tenant switch", LAB1: "East lab PC", LAB2: "West lab PC"},
  nodes: [
    {name: "EAST", kind: "switch", model: "S8"},
    {name: "WEST", kind: "switch", model: "S8"},
    {name: "TENANT", kind: "switch", model: "S8"},
    {name: "LAB1", kind: "host", model: "PC"},
    {name: "LAB2", kind: "host", model: "PC"},
  ],
  links: [
    ["EAST:GigabitEthernet0/1", "WEST:GigabitEthernet0/1"],
    ["EAST:FastEthernet0/8", "TENANT:FastEthernet0/8"],
    ["LAB1:FastEthernet0", "EAST:FastEthernet0/1"],
    ["LAB2:FastEthernet0", "WEST:FastEthernet0/1"],
  ],
  plan: {
    columns: ["PC", "Address", "VLAN"],
    rows: [["LAB1", "10.27.70.11/24", "70"], ["LAB2", "10.27.70.12/24", "70"]],
  },
  tasks: [
    {title: "Carry both VLANs across campus", text: "Create VLANs 70 and 80 on EAST and WEST. Set Gi0/1 on both switches to trunk and allow VLANs 70 and 80. Enable rapid-pvst on all three switches."},
    {title: "Choose the campus roots", text: "Set priority 4096 for VLAN 70 on EAST and VLAN 80 on WEST. Leave the other VLAN's priority at its default on each switch."},
    {title: "Protect the PC ports", text: "Set Fa0/1 on EAST and WEST to access VLAN 70. Enable PortFast and BPDU guard on both PC ports. Address the PCs from the plan with no default gateway."},
    {title: "Test root guard", text: "Set Fa0/8 on EAST and TENANT to access VLAN 70. Enable root guard on EAST Fa0/8, then give TENANT VLAN 70 priority 0. Check that EAST blocks its tenant-facing port for VLAN 70 and that the PCs can still communicate."},
  ],
  answer: {
    EAST: `
      vlan 70
      exit
      vlan 80
      exit
      spanning-tree mode rapid-pvst
      spanning-tree vlan 70 priority 4096
      interface gi0/1
       switchport mode trunk
       switchport trunk allowed vlan 70,80
      interface fa0/1
       switchport mode access
       switchport access vlan 70
       spanning-tree portfast
       spanning-tree bpduguard enable
      interface fa0/8
       switchport mode access
       switchport access vlan 70
       spanning-tree guard root`,
    WEST: `
      vlan 70
      exit
      vlan 80
      exit
      spanning-tree mode rapid-pvst
      spanning-tree vlan 80 priority 4096
      interface gi0/1
       switchport mode trunk
       switchport trunk allowed vlan 70,80
      interface fa0/1
       switchport mode access
       switchport access vlan 70
       spanning-tree portfast
       spanning-tree bpduguard enable`,
    TENANT: `
      spanning-tree mode rapid-pvst
      interface fa0/8
       switchport mode access
       switchport access vlan 70
      exit
      spanning-tree vlan 70 priority 0`,
    LAB1: `
      interface FastEthernet0
       ip address 10.27.70.11 255.255.255.0`,
    LAB2: `
      interface FastEthernet0
       ip address 10.27.70.12 255.255.255.0`,
  },
  practice: [
    {type: "root", task: 2, text: "EAST is the root for VLAN 70", device: "EAST", vlan: 70, hint: "Set a priority for that VLAN."},
    {type: "root", task: 2, text: "WEST is the root for VLAN 80", device: "WEST", vlan: 80, hint: "Set a priority for that VLAN."},
    {type: "config", task: 3, text: "EAST's PC port starts forwarding at once", device: "EAST", under: "interface fa0/1", line: "spanning-tree portfast", hint: "This setting is for ports with a single end device."},
    {type: "config", task: 3, text: "EAST's PC port shuts down if a switch is plugged in", device: "EAST", under: "interface fa0/1", line: "spanning-tree bpduguard enable", hint: "It guards against spanning tree messages on that port."},
    {type: "config", task: 4, text: "The tenant switch cannot take over as root", device: "EAST", under: "interface fa0/8", line: "spanning-tree guard root", hint: "Protect the port that faces the tenant."},
    {type: "ping", task: 4, text: "LAB1 can reach LAB2", from: "LAB1", to: "10.27.70.12", hint: "Check the trunk between the two switches."},
    {type: "vlan", task: 1, text: "EAST has VLAN 70", device: "EAST", vlan: 70, hint: "Create the VLAN on the switch."},
    {type: "vlan", task: 1, text: "EAST has VLAN 80", device: "EAST", vlan: 80, hint: "Create the VLAN on the switch."},
    {type: "vlan", task: 1, text: "WEST has VLAN 70", device: "WEST", vlan: 70, hint: "Create the VLAN on the switch."},
    {type: "vlan", task: 1, text: "WEST has VLAN 80", device: "WEST", vlan: 80, hint: "Create the VLAN on the switch."},
    {type: "config", task: 1, text: "EAST Gi0/1 is set as a trunk", device: "EAST", under: "interface g0/1", line: "switchport mode trunk", hint: "Use `switchport mode trunk` on each of those ports."},
    {type: "config", task: 1, text: "WEST Gi0/1 is set as a trunk", device: "WEST", under: "interface g0/1", line: "switchport mode trunk", hint: "Use `switchport mode trunk` on each of those ports."},
    {type: "config", task: 1, text: "EAST g0/1 allows only the listed VLANs on the trunk", device: "EAST", under: "interface g0/1", line: "switchport trunk allowed vlan 70,80", hint: "Replace the allowed list with the VLANs in the task."},
    {type: "config", task: 1, text: "WEST g0/1 allows only the listed VLANs on the trunk", device: "WEST", under: "interface g0/1", line: "switchport trunk allowed vlan 70,80", hint: "Replace the allowed list with the VLANs in the task."},
    {type: "config", task: 1, text: "EAST runs rapid PVST+", device: "EAST", line: "spanning-tree mode rapid-pvst", hint: "Change the mode."},
    {type: "config", task: 1, text: "WEST runs rapid PVST+", device: "WEST", line: "spanning-tree mode rapid-pvst", hint: "Change the mode."},
    {type: "config", task: 1, text: "TENANT runs rapid PVST+", device: "TENANT", line: "spanning-tree mode rapid-pvst", hint: "Change the mode."},
    {type: "config", task: 2, text: "EAST has priority 4096 for VLAN 70", device: "EAST", line: "spanning-tree vlan 70 priority 4096", hint: "Set the priority for that VLAN."},
    {type: "access", task: 3, text: "EAST fa0/1 is an access port in VLAN 70", device: "EAST", port: "fa0/1", vlan: 70, set: true, hint: "Set the port to access mode and give it its VLAN."},
    {type: "access", task: 3, text: "WEST fa0/1 is an access port in VLAN 70", device: "WEST", port: "fa0/1", vlan: 70, set: true, hint: "Set the port to access mode and give it its VLAN."},
    {type: "config", task: 3, text: "WEST Fa0/1 uses PortFast", device: "WEST", under: "interface fa0/1", line: "spanning-tree portfast", hint: "Enable it on the PC port."},
    {type: "config", task: 3, text: "WEST Fa0/1 has BPDU guard", device: "WEST", under: "interface fa0/1", line: "spanning-tree bpduguard enable", hint: "Enable it on the PC port."},
    {type: "access", task: 4, text: "EAST fa0/8 is an access port in VLAN 70", device: "EAST", port: "fa0/8", vlan: 70, set: true, hint: "Set the port to access mode and give it its VLAN."},
    {type: "access", task: 4, text: "TENANT fa0/8 is an access port in VLAN 70", device: "TENANT", port: "fa0/8", vlan: 70, set: true, hint: "Set the port to access mode and give it its VLAN."},
    {type: "config", task: 4, text: "TENANT asks to be the VLAN 70 root", device: "TENANT", line: "spanning-tree vlan 70 priority 0", hint: "Set the priority on TENANT."},
  ],
  checks: [
    {device: "EAST", command: "show spanning-tree vlan 70 detail", expect: [/this switch is the root/i, /Fa0\/8\s+Altn\s+BKN\*.*\*ROOT_Inc/, /Designated root has priority 70,/], says: "EAST is the VLAN 70 root and its tenant port is held by root guard."},
    {device: "WEST", command: "show spanning-tree vlan 80", expect: /this switch is the root/i, says: "WEST is the VLAN 80 root."},
    {device: "EAST", command: "show running-config", expect: [/spanning-tree portfast\n\s+spanning-tree bpduguard enable/, /spanning-tree guard root/], says: "The PC port has PortFast and BPDU guard, and the tenant port has root guard."},
    ping("LAB1", "10.27.70.12", "VLAN 70 still connects the two lab PCs."),
  ],
  troubleshooting: ["If the wrong switch becomes root for VLAN 70, check the priority and root guard on EAST and the access VLAN at each end of the tenant link."],
  further: ["Raise TENANT's VLAN 70 priority to 32768 and check that EAST's tenant-facing port returns to forwarding."],
};
