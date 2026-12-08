import {ping} from "./lib.mjs";

export default {
  id: "srwe-16-wlc-wlans",
  course: "SRWE",
  topic: "Wireless LANs",
  title: "Serve two WLANs from a controller",
  about: "Join a lightweight access point to a controller and connect one laptop to each WLAN.",
  minutes: 30,
  goal: "Configure a wireless LAN controller, join a lightweight access point, and verify that two clients on different WLANs reach their gateway.",
  scenario: "An office needs a staff WLAN with a shared passphrase and an open guest WLAN. Both use the same wired LAN for this lab. R1 supplies DHCP to the access point and the laptops. WLC1 uses a fixed address so LAP1 can find it.",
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
      ["R1", "Gi0/0", "10.41.0.1/24", ""],
      ["WLC1", "Gi0", "10.41.0.2/24", "WLAN 1 Staff, WLAN 2 Guest"],
      ["LAP1", "Ethernet0", "DHCP", "Controller 10.41.0.2"],
      ["LT1", "Wlan0", "DHCP", "Staff, WPA2 personal, passphrase office-staff-26"],
      ["LT2", "Wlan0", "DHCP", "Guest, open"],
    ],
  },
  tasks: [
    {title: "Address the gateway and controller", text: "Set R1 Gi0/0 and WLC1 Gi0 to the addresses in the plan. Bring up R1 Gi0/0. Create a DHCP pool named OFFICE for 10.41.0.0/24 with gateway 10.41.0.1. Exclude 10.41.0.1 through 10.41.0.9."},
    {title: "Define both WLANs", text: "On WLC1 create WLAN 1 named Staff and require the WPA2 passphrase office-staff-26. Create WLAN 2 named Guest with open security. Leave both WLANs enabled and untagged.", hint: "Use `wlan ID ssid NAME` and `wlan ID security ?`."},
    {title: "Join the access point", text: "Set LAP1 Ethernet0 to get an address by DHCP. Set the controller address to 10.41.0.2.", hint: "On LAP1 use `controller 10.41.0.2`."},
    {title: "Connect the laptops", text: "Select Staff on LT1 with the staff passphrase and Guest on LT2. Set both Wlan0 interfaces to use DHCP."},
    {title: "Verify", text: "On WLC1 use `show wlc aps` and `show wlc wlans` to check the join state and client counts. Ping 10.41.0.1 from both laptops."},
  ],
  answer: {
    R1: `
      interface gi0/0
       ip address 10.41.0.1 255.255.255.0
       no shutdown
      exit
      ip dhcp excluded-address 10.41.0.1 10.41.0.9
      ip dhcp pool OFFICE
       network 10.41.0.0 255.255.255.0
       default-router 10.41.0.1`,
    WLC1: `
      interface gi0
       ip address 10.41.0.2 255.255.255.0
      exit
      wlan 1 ssid Staff
      wlan 1 security wpa2-psk office-staff-26
      wlan 2 ssid Guest
      wlan 2 security open`,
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
  checks: [
    {device: "WLC1", command: "show wlc aps", wait: 8, expect: /LAP1\s+10\.41\.0\.\d+\s+joined\s+2/, says: "LAP1 has joined with a DHCP address and two clients."},
    {device: "WLC1", command: "show wlc wlans", expect: [/1\s+Staff\s+WPA2-PSK\s+-\s+enabled\s+1/, /2\s+Guest\s+open\s+-\s+enabled\s+1/], says: "Both WLANs are enabled, untagged and have one client each."},
    {device: "LT1", command: "show wifi", expect: [/Staff/, /associated/], says: "LT1 is associated with Staff."},
    {device: "LT2", command: "show wifi", expect: [/Guest/, /associated/], says: "LT2 is associated with Guest."},
    ping("LT1", "10.41.0.1", "The staff laptop reaches R1."),
    ping("LT2", "10.41.0.1", "The guest laptop reaches R1."),
  ],
  troubleshooting: [
    "If LAP1 still shows discovering, check its Ethernet0 address and compare its configured controller address with WLC1 Gi0.",
    "If LT1 cannot associate, compare its passphrase with the staff WLAN settings on WLC1.",
    "If a laptop is associated but has no address, check the DHCP pool on R1 and leave the WLAN VLAN setting blank.",
  ],
  further: ["Disable the Guest WLAN on WLC1 and check which laptop loses its association. Enable it again and check that the laptop reconnects."],
};
