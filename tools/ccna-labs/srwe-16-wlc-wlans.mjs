import {ping} from "./lib.mjs";

export default {
  named: ["R1", "SW1"],
  id: "srwe-16-wlc-wlans",
  course: "SRWE",
  topic: "Wireless LANs",
  covers: ["basic-wireless", "wireless-security-setup"],
  title: "Serve two WLANs from a controller",
  about: "Join a lightweight access point to a controller and connect one laptop to each WLAN.",
  minutes: 30,
  goal: "Configure a wireless LAN controller, join a lightweight access point, and verify that each WLAN puts its clients in the assigned VLAN.",
  scenario: "An office needs a staff WLAN with a shared passphrase and an open guest WLAN. Staff uses VLAN 20 and Guest uses VLAN 30. The AP uplink carries both WLAN VLANs and uses the native VLAN for management. R1 routes the three networks and provides DHCP.",
  roles: {R1: "Gateway and DHCP server", SW1: "Office switch", WLC1: "Wireless LAN controller", LAP1: "Lightweight access point", LT1: "Staff laptop", LT2: "Guest laptop"},
  nodes: [
    {name: "R1", kind: "router", model: "R2"},
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "WLC1", kind: "server", model: "WLC"},
    {name: "LAP1", kind: "host", model: "LAP"},
    {name: "LT1", kind: "host", model: "WLAPTOP"},
    {name: "LT2", kind: "host", model: "WLAPTOP"},
  ],
  links: [
    ["R1:GigabitEthernet0/0", "SW1:GigabitEthernet0/1"],
    ["WLC1:GigabitEthernet0", "SW1:FastEthernet0/1"],
    ["LAP1:Ethernet0", "SW1:FastEthernet0/2"],
  ],
  layout: {R1: {x: 120, y: 180}, SW1: {x: 320, y: 180}, WLC1: {x: 320, y: 75},
    LAP1: {x: 520, y: 180}, LT1: {x: 595, y: 275}, LT2: {x: 445, y: 275}},
  plan: {
    columns: ["Device", "Interface", "Address", "Wireless"],
    rows: [
      ["R1", "Gi0/0", "10.41.0.1/24", "Management, untagged"],
      ["R1", "Gi0/0.20", "10.41.20.1/24", "Staff gateway, VLAN 20"],
      ["R1", "Gi0/0.30", "10.41.30.1/24", "Guest gateway, VLAN 30"],
      ["WLC1", "Gi0", "10.41.0.2/24", "WLAN 1 Staff, WLAN 2 Guest"],
      ["LAP1", "Ethernet0", "DHCP", "Controller 10.41.0.2"],
      ["LT1", "Wlan0", "DHCP", "Staff, WPA2 personal, passphrase office-staff-26"],
      ["LT2", "Wlan0", "DHCP", "Guest, open"],
    ],
  },
  tasks: [
    {title: "Address the gateway and controller", text: "Set the management addresses in the plan. Bring up R1 Gi0/0. Add two tagged subinterfaces for VLANs 20 and 30. Create DHCP pools for all three /24 networks, named OFFICE for management, STAFF for VLAN 20 and GUEST for VLAN 30, and exclude the first nine usable addresses of each subnet."},
    {title: "Configure the switch", text: "Create VLANs 20 and 30. Set SW1 Gi0/1 and Fa0/2 to trunk mode. Allow VLANs 1, 20 and 30 and leave VLAN 1 native. Make SW1 Fa0/1, the port to the WLC, an access port with `switchport mode access` and leave it in VLAN 1."},
    {title: "Define both WLANs", text: "Open the Wireless tab on WLC1. Add WLAN 1 named Staff on VLAN 20 and require the WPA2 passphrase office-staff-26. Add WLAN 2 named Guest on VLAN 30 with open security. Leave both WLANs enabled.", hint: "Use `wlan ID ssid NAME` and `wlan ID security ?`."},
    {title: "Join the access point", text: "Set LAP1 Ethernet0 to get an address by DHCP. Set the controller address to 10.41.0.2.", hint: "On LAP1 use `controller 10.41.0.2`."},
    {title: "Connect the laptops", text: "Select Staff on LT1 with the staff passphrase and Guest on LT2. Set both Wlan0 interfaces to use DHCP."},
    {title: "Verify", text: "On WLC1 use `show wlc aps` and `show wlc wlans` to check the join state and client counts. Ping 10.41.20.1 from Staff and 10.41.30.1 from Guest."},
  ],
  answer: {
    R1: `
      interface gi0/0
       ip address 10.41.0.1 255.255.255.0
       no shutdown
      exit
      interface gi0/0.20
       encapsulation dot1q 20
       ip address 10.41.20.1 255.255.255.0
      exit
      interface gi0/0.30
       encapsulation dot1q 30
       ip address 10.41.30.1 255.255.255.0
      exit
      ip dhcp excluded-address 10.41.0.1 10.41.0.9
      ip dhcp excluded-address 10.41.20.1 10.41.20.9
      ip dhcp excluded-address 10.41.30.1 10.41.30.9
      ip dhcp pool OFFICE
       network 10.41.0.0 255.255.255.0
       default-router 10.41.0.1
      exit
      ip dhcp pool STAFF
       network 10.41.20.0 255.255.255.0
       default-router 10.41.20.1
      exit
      ip dhcp pool GUEST
       network 10.41.30.0 255.255.255.0
       default-router 10.41.30.1`,
    SW1: `
      vlan 20
      exit
      vlan 30
      exit
      interface gi0/1
       switchport mode trunk
       switchport trunk allowed vlan 1,20,30
      exit
      interface fa0/2
       switchport mode trunk
       switchport trunk allowed vlan 1,20,30
      exit
      interface fa0/1
       switchport mode access`,
    WLC1: `
      interface gi0
       ip address 10.41.0.2 255.255.255.0
      exit
      wlan 1 ssid Staff
      wlan 1 security wpa2-psk office-staff-26
      wlan 1 vlan 20
      wlan 2 ssid Guest
      wlan 2 security open
      wlan 2 vlan 30`,
    LAP1: `
      interface Ethernet0
       ip address dhcp
      exit
      controller 10.41.0.2`,
    LT1: `
      wifi ssid Staff psk office-staff-26
      interface Wlan0
       ip address dhcp`,
    LT2: `
      wifi ssid Guest
      interface Wlan0
       ip address dhcp`,
  },
  practice: [
    {type: "address", task: 5, text: "The staff laptop got an address", device: "LT1", port: "wlan0", dhcp: true, hint: "The controller, the trunks and the VLAN 20 pool all have to be in place."},
    {type: "address", task: 5, text: "The guest laptop got an address", device: "LT2", port: "wlan0", dhcp: true, hint: "Follow VLAN 30 from the controller to the router."},
    {type: "ping", task: 6, text: "The staff laptop reaches the staff gateway", from: "LT1", to: "10.41.20.1", hint: "The Staff network must be on VLAN 20."},
    {type: "ping", task: 6, text: "The guest laptop reaches the guest gateway", from: "LT2", to: "10.41.30.1", hint: "The Guest network must be on VLAN 30."},
    {type: "config", task: 1, text: "Gi0/0.20 carries VLAN 20", device: "R1", under: "interface GigabitEthernet0/0.20", line: "encapsulation dot1q 20", hint: "Set the encapsulation."},
    {type: "config", task: 1, text: "Gi0/0.30 carries VLAN 30", device: "R1", under: "interface GigabitEthernet0/0.30", line: "encapsulation dot1q 30", hint: "Set the encapsulation."},
    {type: "config", task: 1, text: "The first nine addresses of 10.41.0.0 are excluded", device: "R1", line: "ip dhcp excluded-address 10.41.0.1 10.41.0.9", hint: "Exclude them."},
    {type: "config", task: 1, text: "The first nine addresses of 10.41.20.0 are excluded", device: "R1", line: "ip dhcp excluded-address 10.41.20.1 10.41.20.9", hint: "Exclude them."},
    {type: "config", task: 1, text: "The first nine addresses of 10.41.30.0 are excluded", device: "R1", line: "ip dhcp excluded-address 10.41.30.1 10.41.30.9", hint: "Exclude them."},
    {type: "config", task: 1, text: "The OFFICE pool gives out its gateway", device: "R1", under: "ip dhcp pool OFFICE", line: "default-router 10.41.0.1", hint: "Set the default router."},
    {type: "config", task: 1, text: "The STAFF pool gives out its gateway", device: "R1", under: "ip dhcp pool STAFF", line: "default-router 10.41.20.1", hint: "Set the default router."},
    {type: "config", task: 1, text: "The GUEST pool gives out its gateway", device: "R1", under: "ip dhcp pool GUEST", line: "default-router 10.41.30.1", hint: "Set the default router."},
    {type: "vlan", task: 2, text: "SW1 has VLAN 20", device: "SW1", vlan: 20, hint: "Create the VLAN on the switch."},
    {type: "vlan", task: 2, text: "SW1 has VLAN 30", device: "SW1", vlan: 30, hint: "Create the VLAN on the switch."},
    {type: "config", task: 2, text: "Gi0/1 and Fa0/2 are trunks", device: "SW1", under: "interface g0/1, fa0/2", line: "switchport mode trunk", hint: "Use `switchport mode trunk` on each of those ports."},
    {type: "config", task: 2, text: "Both trunks allow VLANs 1, 20 and 30", device: "SW1", under: "interface g0/1, fa0/2", line: "switchport trunk allowed vlan 1,20,30", hint: "Set the allowed list."},
    {type: "access", task: 2, text: "SW1 fa0/1 is an access port in VLAN 1", device: "SW1", port: "fa0/1", vlan: 1, set: true, hint: "Set the port to access mode and give it its VLAN."},
    {type: "config", task: 3, text: "Staff needs a passphrase", device: "WLC1", line: "wlan 1 security wpa2-psk", hint: "Set WPA2 on WLAN 1."},
    {type: "config", task: 3, text: "Guest is open", device: "WLC1", line: "wlan 2 security open", hint: "Set the security of WLAN 2."},
    {type: "config", task: 4, text: "LAP1 has the controller address", device: "LAP1", line: "controller 10.41.0.2", hint: "Set the controller."},
    {type: "config", task: 3, text: "Staff is on VLAN 20", device: "WLC1", line: "wlan 1 vlan 20", hint: "Set the VLAN of WLAN 1."},
    {type: "config", task: 3, text: "Guest is on VLAN 30", device: "WLC1", line: "wlan 2 vlan 30", hint: "Set the VLAN of WLAN 2."},
  ],
  checks: [
    {device: "WLC1", command: "show wlc aps", wait: 8, expect: /LAP1\s+10\.41\.0\.\d+\s+joined\s+2/, says: "LAP1 has joined with a DHCP address and two clients."},
    {device: "WLC1", command: "show wlc wlans", expect: [/1\s+Staff\s+WPA2-PSK\s+20\s+enabled\s+1/, /2\s+Guest\s+open\s+30\s+enabled\s+1/], says: "Staff is on VLAN 20 and Guest is on VLAN 30. Each has one client."},
    {device: "LT1", command: "show wifi", expect: [/Staff/, /associated/], says: "LT1 is associated with Staff."},
    {device: "LT2", command: "show wifi", expect: [/Guest/, /associated/], says: "LT2 is associated with Guest."},
    {device: "LT1", command: "show ip interface brief", expect: /10\.41\.20\.\d+/, says: "LT1 has a VLAN 20 address."},
    {device: "LT2", command: "show ip interface brief", expect: /10\.41\.30\.\d+/, says: "LT2 has a VLAN 30 address."},
    ping("LT1", "10.41.20.1", "The staff laptop reaches R1."),
    ping("LT2", "10.41.30.1", "The guest laptop reaches R1."),
  ],
  troubleshooting: [
    "If LAP1 still shows discovering, check its Ethernet0 address and compare its configured controller address with WLC1 Gi0.",
    "If LT1 cannot associate, compare its passphrase with the staff WLAN settings on WLC1.",
    "If a laptop is associated but has no address, check the WLAN VLAN, both trunks and the DHCP pool for that VLAN.",
  ],
  further: ["Disable the Guest WLAN on WLC1 and check which laptop loses its association. Enable it again and check that the laptop reconnects."],
};
