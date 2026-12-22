import {ping} from "./lib.mjs";

export default {
  id: "srwe-04-router-on-a-stick",
  course: "SRWE",
  topic: "Inter-VLAN routing",
  covers: ["switch-features", "connectivity-devices"],
  title: "Route between VLANs over one trunk",
  about: "Use two router subinterfaces as default gateways on a shared 802.1Q link.",
  minutes: 25,
  goal: "Route between VLANs 10 and 20 using one Ethernet cable between the switch and router.",
  scenario: "A library connects its circulation desk and its office to the same switch. The PCs are in separate VLANs and need to reach each other through the branch router.",
  roles: {SW1: "Access switch", R1: "Branch router", DESK: "Circulation PC", OFFICE: "Office PC"},
  nodes: [
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "R1", kind: "router", model: "R2"},
    {name: "DESK", kind: "host", model: "PC"},
    {name: "OFFICE", kind: "host", model: "PC"},
  ],
  links: [
    ["SW1:GigabitEthernet0/1", "R1:GigabitEthernet0/0"],
    ["DESK:FastEthernet0", "SW1:FastEthernet0/1"],
    ["OFFICE:FastEthernet0", "SW1:FastEthernet0/2"],
  ],
  plan: {
    columns: ["Device", "Interface", "VLAN", "Address", "Default gateway"],
    rows: [
      ["R1", "Gi0/0.10", "10", "10.24.10.1/24", ""],
      ["R1", "Gi0/0.20", "20", "10.24.20.1/24", ""],
      ["DESK", "Fa0", "10", "10.24.10.10/24", "10.24.10.1"],
      ["OFFICE", "Fa0", "20", "10.24.20.10/24", "10.24.20.1"],
    ],
  },
  tasks: [
    {title: "Set up the access ports", text: "On SW1, create VLANs 10 and 20. Set Fa0/1 to access VLAN 10 and Fa0/2 to access VLAN 20."},
    {title: "Set up the trunk", text: "Set SW1 Gi0/1 to trunk mode and allow VLANs 10 and 20."},
    {title: "Configure the VLAN gateways", text: "Bring up R1 Gi0/0 with `no shutdown` and leave it without an IP address. Configure Gi0/0.10 and Gi0/0.20 with the addresses in the plan. On each subinterface use `encapsulation dot1q` with its VLAN number."},
    {title: "Address the PCs and test", text: "Set each PC's address and default gateway from the plan. Check the trunk and the router's connected routes. From each PC, ping its own gateway and the PC in the other VLAN."},
  ],
  answer: {
    SW1: `
      vlan 10
      exit
      vlan 20
      exit
      interface fa0/1
       switchport mode access
       switchport access vlan 10
      interface fa0/2
       switchport mode access
       switchport access vlan 20
      interface gi0/1
       switchport mode trunk
       switchport trunk allowed vlan 10,20`,
    R1: `
      interface gigabitethernet0/0
       no shutdown
      interface gi0/0.10
       encapsulation dot1q 10
       ip address 10.24.10.1 255.255.255.0
      interface gi0/0.20
       encapsulation dot1q 20
       ip address 10.24.20.1 255.255.255.0`,
    DESK: `
      interface FastEthernet0
       ip address 10.24.10.10 255.255.255.0
      ip default-gateway 10.24.10.1`,
    OFFICE: `
      interface FastEthernet0
       ip address 10.24.20.10 255.255.255.0
      ip default-gateway 10.24.20.1`,
  },
  practice: [
    {type: "trunk", task: 2, text: "The link to the router is a trunk for VLANs 10 and 20", device: "SW1", port: "g0/1", vlans: "10,20", hint: "The switch port facing the router carries both VLANs."},
    {type: "ping", task: 4, text: "DESK can reach its gateway", from: "DESK", to: "10.24.10.1", hint: "Check the subinterface for VLAN 10."},
    {type: "ping", task: 4, text: "OFFICE can reach its gateway", from: "OFFICE", to: "10.24.20.1", hint: "Check the subinterface for VLAN 20."},
    {type: "ping", task: 4, text: "DESK can reach OFFICE", from: "DESK", to: "10.24.20.10", hint: "Both PCs need a default gateway, and the router's port must be on."},
    {type: "access", task: 1, text: "SW1 fa0/1 is an access port in VLAN 10", device: "SW1", port: "fa0/1", vlan: 10, set: true, hint: "Set the port to access mode and give it its VLAN."},
    {type: "access", task: 1, text: "SW1 fa0/2 is an access port in VLAN 20", device: "SW1", port: "fa0/2", vlan: 20, set: true, hint: "Set the port to access mode and give it its VLAN."},
    {type: "config", task: 2, text: "SW1 Gi0/1 is set as a trunk", device: "SW1", under: "interface g0/1", line: "switchport mode trunk", hint: "Use `switchport mode trunk` on each of those ports."},
    {type: "config", task: 2, text: "SW1 g0/1 allows only the listed VLANs on the trunk", device: "SW1", under: "interface g0/1", line: "switchport trunk allowed vlan 10,20", hint: "Replace the allowed list with the VLANs in the task."},
    {type: "config", task: 3, text: "Gi0/0.10 carries VLAN 10", device: "R1", under: "interface GigabitEthernet0/0.10", line: "encapsulation dot1q 10", hint: "Set the encapsulation."},
    {type: "config", task: 3, text: "Gi0/0.20 carries VLAN 20", device: "R1", under: "interface GigabitEthernet0/0.20", line: "encapsulation dot1q 20", hint: "Set the encapsulation."},
  ],
  checks: [
    {device: "SW1", command: "show interfaces trunk", expect: [/Gi0\/1.*trunking/, /10,20/], says: "Gi0/1 is trunking and carries VLANs 10 and 20."},
    {device: "R1", command: "show ip interface brief", expect: [/^Gi0\/0\.10\s+10\.24\.10\.1\/24\s+manual\s+up\s+up/m, /^Gi0\/0\.20\s+10\.24\.20\.1\/24\s+manual\s+up\s+up/m], says: "Both subinterfaces are up with their gateway addresses."},
    {device: "R1", command: "show ip route", expect: [/^C\s+10\.24\.10\.0\/24 on GigabitEthernet0\/0\.10 /m, /^C\s+10\.24\.20\.0\/24 on GigabitEthernet0\/0\.20 /m], says: "R1 has one connected route through each subinterface."},
    ping("DESK", "10.24.10.1", "The desk PC reaches its gateway."),
    ping("OFFICE", "10.24.20.1", "The office PC reaches its gateway."),
    ping("DESK", "10.24.20.10", "The desk PC reaches the office PC through R1."),
    ping("OFFICE", "10.24.10.10", "The office PC reaches the desk PC through R1."),
  ],
  troubleshooting: [
    "If both subinterfaces show a down link, check that R1 Gi0/0 is up and that SW1 Gi0/1 is trunking.",
    "If one gateway fails to answer, check that its VLAN is allowed on the trunk, that the PC's access port is in that VLAN, and that the router subinterface uses the same tag.",
  ],
  further: ["Shut down Gi0/0.20 on R1 and try both gateway pings again. Bring it back up with `no shutdown`."],
};
