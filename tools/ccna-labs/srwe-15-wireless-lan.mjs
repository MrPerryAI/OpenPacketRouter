import {ping} from "./lib.mjs";

export default {
  named: ["R1", "SW1"],
  id: "srwe-15-wireless-lan",
  course: "SRWE",
  topic: "Wireless LANs",
  covers: ["basic-wireless", "wireless-security-setup", "wireless-characteristics"],
  title: "Join a laptop to a WPA2 wireless network",
  about: "Set up an access point with an SSID and a WPA2 passphrase, then connect a laptop and check that it receives an address.",
  minutes: 25,
  goal: "Configure an access point, connect a wireless client with the passphrase, and verify the association and the client's DHCP lease.",
  scenario: "A meeting room needs a wireless network named Meeting. The access point is cabled to the room switch, and the branch router already hands out addresses once its pool exists. The laptop is within range of the access point. Use channel 6 and the passphrase meeting-room-26.",
  roles: {R1: "Branch router and DHCP server", SW1: "Meeting room switch", AP1: "Access point", LT1: "Wireless laptop"},
  nodes: [
    {name: "R1", kind: "router", model: "R2"},
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "AP1", kind: "host", model: "AP"},
    {name: "LT1", kind: "host", model: "WLAPTOP"},
  ],
  links: [
    ["R1:GigabitEthernet0/0", "SW1:GigabitEthernet0/1"],
    ["AP1:Ethernet0", "SW1:FastEthernet0/1"],
  ],
  layout: {R1: {x: 120, y: 200}, SW1: {x: 330, y: 200}, AP1: {x: 540, y: 200}, LT1: {x: 600, y: 300}},   // map units: AP1 and LT1 are 29 m apart, inside the 40 m range
  plan: {
    columns: ["Device", "Interface", "Address", "Wireless"],
    rows: [
      ["R1", "Gi0/0", "10.40.0.1/24", ""],
      ["AP1", "Ethernet0", "none (bridges to the LAN)", "SSID Meeting, channel 6, WPA2"],
      ["LT1", "Wlan0", "DHCP in 10.40.0.0/24", "SSID Meeting, passphrase meeting-room-26"],
    ],
  },
  tasks: [
    {title: "Bring up the gateway and its pool", text: "Configure R1 Gi0/0 with the address in the plan and bring up the port. Create a DHCP pool named MEETING for 10.40.0.0/24 with 10.40.0.1 as the default router, and exclude 10.40.0.1 through 10.40.0.9."},
    {title: "Configure the access point", text: "On AP1 set the SSID to Meeting, the channel to 6 and WPA2 security with the passphrase meeting-room-26.", hint: "The commands start with `wlan`. Type `wlan ?` to list them."},
    {title: "Connect the laptop", text: "On LT1 select the network Meeting with the same passphrase, and set Wlan0 to get its address by DHCP.", hint: "The wireless client commands start with `wifi`."},
    {title: "Verify", text: "On AP1 check that LT1 is associated, then ping the gateway from LT1."},
  ],
  answer: {
    R1: `
      interface gi0/0
       ip address 10.40.0.1 255.255.255.0
       no shutdown
      exit
      ip dhcp excluded-address 10.40.0.1 10.40.0.9
      ip dhcp pool MEETING
       network 10.40.0.0 255.255.255.0
       default-router 10.40.0.1`,
    AP1: `
      wlan ssid Meeting
      wlan channel 6
      wlan security wpa2-psk meeting-room-26`,
    LT1: `
      wifi ssid Meeting psk meeting-room-26
      interface Wlan0
       ip address dhcp`,
  },
  practice: [
    {type: "config", task: 2, text: "The access point advertises the network Meeting", device: "AP1", line: "wlan ssid Meeting", hint: "Set the network name on AP1."},
    {type: "config", task: 2, text: "The access point requires a passphrase", device: "AP1", line: "wlan security wpa2-psk", hint: "Choose the WPA2 security setting."},
    {type: "address", task: 3, text: "LT1 got an address over wireless", device: "LT1", port: "wlan0", dhcp: true, hint: "The name and passphrase on the laptop must match the access point."},
    {type: "ping", task: 4, text: "LT1 can reach its gateway", from: "LT1", to: "10.40.0.1", hint: "Check the router, its pool, and the laptop's connection."},
    {type: "config", task: 1, text: "The pool gives out the gateway", device: "R1", under: "ip dhcp pool MEETING", line: "default-router 10.40.0.1", hint: "Set the default router."},
    {type: "config", task: 1, text: "The first nine addresses are excluded", device: "R1", line: "ip dhcp excluded-address 10.40.0.1 10.40.0.9", hint: "Exclude them."},
    {type: "config", task: 2, text: "AP1 uses channel 6", device: "AP1", line: "wlan channel 6", hint: "Set the channel."},
  ],
  checks: [
    {device: "AP1", command: "show wlan", wait: 5, expect: [/Meeting/, /WPA2/], says: "The access point advertises Meeting on channel 6 with WPA2 security."},
    {device: "AP1", command: "show wlan clients", expect: /LT1\s.*associated/, says: "LT1 is associated with AP1."},
    {device: "LT1", command: "show wifi", expect: [/Meeting/, /associated/], says: "LT1 is associated with the network Meeting."},
    ping("LT1", "10.40.0.1", "The laptop reaches its gateway across the access point and the switch."),
  ],
  troubleshooting: [
    "If `show wifi` on LT1 says the passphrase is wrong, the passphrase on LT1 differs from the one on AP1. Both are case sensitive.",
    "If LT1 is associated but has no address, check the DHCP pool network and mask against R1 Gi0/0, and that the port to SW1 is up.",
    "If LT1 does not see the network, check that the SSID is spelled the same on both devices.",
  ],
  further: ["Change the passphrase on AP1 and watch what LT1 reports. Then type the new passphrase on LT1.", "Move LT1 out of range on the Studio map and run `show wifi` on LT1 to check whether it can still reach AP1."],
};
