import {ping} from "./lib.mjs";

export default {
  id: "srwe-03-trunks",
  course: "SRWE",
  topic: "VLANs and trunks",
  covers: ["switch-features"],
  title: "Carry two VLANs over one trunk",
  about: "Compare negotiated and static trunks and restrict which VLANs can cross the link.",
  minutes: 25,
  goal: "Carry two departments across one 802.1Q trunk with an explicit allowed list and native VLAN.",
  scenario: "A clinic has a switch on each floor with one cable between them. Each switch has a reception PC and a records PC attached. The same department needs connectivity between floors.",
  roles: {LOWER: "Lower-floor switch", UPPER: "Upper-floor switch", REC1: "Reception PC", REC2: "Reception PC", FILE1: "Records PC", FILE2: "Records PC"},
  nodes: [
    {name: "LOWER", kind: "switch", model: "S8"},
    {name: "UPPER", kind: "switch", model: "S8"},
    {name: "REC1", kind: "host", model: "PC"},
    {name: "REC2", kind: "host", model: "PC"},
    {name: "FILE1", kind: "host", model: "PC"},
    {name: "FILE2", kind: "host", model: "PC"},
  ],
  links: [
    ["LOWER:GigabitEthernet0/1", "UPPER:GigabitEthernet0/1"],
    ["REC1:FastEthernet0", "LOWER:FastEthernet0/1"],
    ["REC2:FastEthernet0", "UPPER:FastEthernet0/1"],
    ["FILE1:FastEthernet0", "LOWER:FastEthernet0/2"],
    ["FILE2:FastEthernet0", "UPPER:FastEthernet0/2"],
  ],
  plan: {
    columns: ["PC", "Address", "VLAN"],
    rows: [
      ["REC1", "10.23.20.11/24", "20"], ["REC2", "10.23.20.12/24", "20"],
      ["FILE1", "10.23.30.11/24", "30"], ["FILE2", "10.23.30.12/24", "30"],
    ],
  },
  tasks: [
    {title: "Set up the access ports", text: "On both switches, use access VLAN 20 on Fa0/1 and access VLAN 30 on Fa0/2. Create VLAN 99 on both switches. Address the PCs from the plan, with no default gateway."},
    {title: "Compare DTP modes", text: "Set Gi0/1 at both ends to dynamic auto and look for the link in `show interfaces trunk` on LOWER. Then set LOWER Gi0/1 to dynamic desirable, leave UPPER in auto and check both switches again."},
    {title: "Set a static trunk", text: "Put Gi0/1 at both ends in trunk mode. Set native VLAN 99 and replace the allowed list with VLANs 20, 30 and 99."},
    {title: "Test both VLANs", text: "Verify the trunk settings at each end and ping the other floor from each department."},
  ],
  answer: {
    LOWER: `
      interface fa0/1
       switchport mode access
       switchport access vlan 20
      interface fa0/2
       switchport mode access
       switchport access vlan 30
      exit
      vlan 99
      exit
      interface gi0/1
       switchport mode trunk
       switchport trunk native vlan 99
       switchport trunk allowed vlan 20,30,99`,
    UPPER: `
      interface fa0/1
       switchport mode access
       switchport access vlan 20
      interface fa0/2
       switchport mode access
       switchport access vlan 30
      exit
      vlan 99
      exit
      interface gi0/1
       switchport mode trunk
       switchport trunk native vlan 99
       switchport trunk allowed vlan 20,30,99`,
    REC1: `
      interface FastEthernet0
       ip address 10.23.20.11 255.255.255.0`,
    REC2: `
      interface FastEthernet0
       ip address 10.23.20.12 255.255.255.0`,
    FILE1: `
      interface FastEthernet0
       ip address 10.23.30.11 255.255.255.0`,
    FILE2: `
      interface FastEthernet0
       ip address 10.23.30.12 255.255.255.0`,
  },
  practice: [
    {type: "trunk", task: 3, text: "LOWER's uplink is a trunk for the three VLANs", device: "LOWER", port: "g0/1", vlans: "20,30,99", hint: "Check the port mode and the allowed list."},
    {type: "trunk", task: 3, text: "UPPER's uplink is a trunk for the three VLANs", device: "UPPER", port: "g0/1", vlans: "20,30,99", hint: "Both ends of a trunk are configured separately."},
    {type: "config", task: 3, text: "LOWER sends VLAN 99 untagged on the trunk", device: "LOWER", under: "interface g0/1", line: "switchport trunk native vlan 99", hint: "This is the native VLAN."},
    {type: "ping", task: 4, text: "Reception can reach the other floor", from: "REC1", to: "10.23.20.12", hint: "Check the access VLAN on both PC ports, then the trunk."},
    {type: "ping", task: 4, text: "Records can reach the other floor", from: "FILE1", to: "10.23.30.12", hint: "Check the access VLAN on both PC ports, then the trunk."},
    {type: "access", task: 1, text: "LOWER fa0/1 is an access port in VLAN 20", device: "LOWER", port: "fa0/1", vlan: 20, set: true, hint: "Set the port to access mode and give it its VLAN."},
    {type: "access", task: 1, text: "LOWER fa0/2 is an access port in VLAN 30", device: "LOWER", port: "fa0/2", vlan: 30, set: true, hint: "Set the port to access mode and give it its VLAN."},
    {type: "config", task: 3, text: "LOWER Gi0/1 is set as a trunk", device: "LOWER", under: "interface g0/1", line: "switchport mode trunk", hint: "Use `switchport mode trunk` on each of those ports."},
    {type: "config", task: 3, text: "LOWER g0/1 allows only the listed VLANs on the trunk", device: "LOWER", under: "interface g0/1", line: "switchport trunk allowed vlan 20,30,99", hint: "Replace the allowed list with the VLANs in the task."},
    {type: "access", task: 1, text: "UPPER fa0/1 is an access port in VLAN 20", device: "UPPER", port: "fa0/1", vlan: 20, set: true, hint: "Set the port to access mode and give it its VLAN."},
    {type: "access", task: 1, text: "UPPER fa0/2 is an access port in VLAN 30", device: "UPPER", port: "fa0/2", vlan: 30, set: true, hint: "Set the port to access mode and give it its VLAN."},
    {type: "config", task: 3, text: "UPPER Gi0/1 is set as a trunk", device: "UPPER", under: "interface g0/1", line: "switchport mode trunk", hint: "Use `switchport mode trunk` on each of those ports."},
    {type: "config", task: 3, text: "UPPER g0/1 allows only the listed VLANs on the trunk", device: "UPPER", under: "interface g0/1", line: "switchport trunk allowed vlan 20,30,99", hint: "Replace the allowed list with the VLANs in the task."},
    {type: "config", task: 3, text: "UPPER sends VLAN 99 untagged on the trunk", device: "UPPER", under: "interface g0/1", line: "switchport trunk native vlan 99", hint: "Set the native VLAN."},
  ],
  checks: [
    {device: "LOWER", command: "show interfaces trunk", expect: [/Gi0\/1.*trunking.*99/, /20,30,99/], says: "Gi0/1 trunks with native VLAN 99 and allows VLANs 20, 30 and 99."},
    {device: "UPPER", command: "show interfaces trunk", expect: [/Gi0\/1.*trunking.*99/, /20,30,99/], says: "The other end lists the same native and allowed VLANs."},
    ping("REC1", "10.23.20.12", "Reception can reach the other floor."),
    ping("FILE1", "10.23.30.12", "Records can reach the other floor."),
  ],
  troubleshooting: ["If only one department loses connectivity, check its access VLAN and the trunk allowed list at both ends."],
  further: ["Remove VLAN 30 from the allowed list at both ends, repeat both pings and then restore VLAN 30."],
};
