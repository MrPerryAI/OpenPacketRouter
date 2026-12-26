import {ping} from "./lib.mjs";

const ap = name => ({name, kind: "host", model: "AP", powerAdapter: false});
const phone = name => ({name, kind: "host", model: "IP-PHONE", powerAdapter: false});

export default {
  id: "srwe-19-poe-and-vlans",
  course: "SRWE",
  topic: "Power over Ethernet",
  covers: ["poe-and-vlans", "switch-features"],
  title: "Power phones and access points from a switch",
  about: "Put IP phones and access points in their VLANs, then share out a PoE budget that is too small to power all of them.",
  minutes: 35,
  goal: "Configure voice and wireless VLANs on a PoE switch, read its power table, and decide which ports get power when the budget runs short.",
  scenario: "A small office powers two IP phones and four access points from one switch, SW1. None of them has its own power supply. SW1 can supply 67 W in all, which is less than all six ask for. The front desk phone on Fa0/6 must always work, and the storeroom access point AP3 is the one the office can do without.",
  roles: {R1: "Router and DHCP server", SW1: "PoE switch", PH1: "Office phone", AP1: "Classroom access point", AP2: "Library access point", AP3: "Storeroom access point", AP4: "Meeting room access point", PH2: "Front desk phone", LT1: "Meeting room laptop"},
  nodes: [
    {name: "R1", kind: "router", model: "R2"},
    {name: "SW1", kind: "switch", model: "S8-PoE"},
    phone("PH1"), ap("AP1"), ap("AP2"), ap("AP3"), ap("AP4"), phone("PH2"),
    {name: "LT1", kind: "host", model: "WLAPTOP"},
  ],
  links: [
    ["R1:GigabitEthernet0/0", "SW1:GigabitEthernet0/1"],
    ["PH1:FastEthernet0", "SW1:FastEthernet0/1"],
    ["AP1:Ethernet0", "SW1:FastEthernet0/2"],
    ["AP2:Ethernet0", "SW1:FastEthernet0/3"],
    ["AP3:Ethernet0", "SW1:FastEthernet0/4"],
    ["AP4:Ethernet0", "SW1:FastEthernet0/5"],
    ["PH2:FastEthernet0", "SW1:FastEthernet0/6"],
  ],
  layout: {R1: {x: 90, y: 200}, SW1: {x: 300, y: 200}, PH1: {x: 180, y: 70}, AP1: {x: 320, y: 70}, AP2: {x: 460, y: 80}, AP3: {x: 520, y: 200}, AP4: {x: 500, y: 320}, PH2: {x: 240, y: 340}, LT1: {x: 640, y: 340}},
  plan: {
    columns: ["VLAN", "Use", "SW1 ports", "Gateway on R1"],
    rows: [
      ["20", "Voice", "Fa0/1, Fa0/6", "Gi0/0.20, 10.6.20.1/24"],
      ["30", "Wireless", "Fa0/2 to Fa0/5", "Gi0/0.30, 10.6.30.1/24"],
    ],
  },
  tasks: [
    {title: "Read the power table", text: "Before changing anything, run `show power inline` on SW1. Note how many watts the switch has, how many are in use, what each phone and access point draws, and which port was refused. `show logging` records the refusal."},
    {title: "Make the VLANs", text: "On SW1 create VLAN 20 (VOICE) and VLAN 30 (WIRELESS). Make Fa0/1 and Fa0/6 access ports with voice VLAN 20, make Fa0/2 to Fa0/5 access ports in VLAN 30, and make Gi0/1 a trunk."},
    {title: "Route and hand out addresses", text: "On R1 bring up Gi0/0, create subinterfaces Gi0/0.20 and Gi0/0.30 with the gateway addresses in the plan, exclude .1 through .9 from DHCP in both subnets, and create DHCP pools VOICE and WIRELESS for the two subnets."},
    {title: "Free power for the meeting room", text: "Stop SW1 supplying power on the storeroom port, Fa0/4. Wait a few seconds for the switch to detect AP4, then run `show power inline` on SW1 again. The refused access point should now be powered, and AP3 should be off.", hint: "Type `power inline ?` in interface configuration mode."},
    {title: "Protect the front desk phone", text: "Set aside 7 W for Fa0/6 so that the front desk phone is powered ahead of ports left on automatic. Then check `show power inline` on SW1 for that port alone.", hint: "A static port takes a maximum in milliwatts."},
    {title: "Use the meeting room network", text: "On AP4 set the SSID Meeting on channel 11 with WPA2 and the passphrase meeting-room-26. On LT1 join it and ask for an address on Wlan0 by DHCP. Ping the wireless gateway from LT1, and run `show phone` on each phone."},
  ],
  answer: {
    R1: `
      interface gi0/0
       no shutdown
      interface gi0/0.20
       encapsulation dot1q 20
       ip address 10.6.20.1 255.255.255.0
      interface gi0/0.30
       encapsulation dot1q 30
       ip address 10.6.30.1 255.255.255.0
      exit
      ip dhcp excluded-address 10.6.20.1 10.6.20.9
      ip dhcp excluded-address 10.6.30.1 10.6.30.9
      ip dhcp pool VOICE
       network 10.6.20.0 255.255.255.0
       default-router 10.6.20.1
      ip dhcp pool WIRELESS
       network 10.6.30.0 255.255.255.0
       default-router 10.6.30.1`,
    SW1: `
      vlan 20
       name VOICE
      vlan 30
       name WIRELESS
      interface gi0/1
       switchport mode trunk
      interface fa0/1
       switchport mode access
       switchport voice vlan 20
      interface fa0/2
       switchport mode access
       switchport access vlan 30
      interface fa0/3
       switchport mode access
       switchport access vlan 30
      interface fa0/4
       switchport mode access
       switchport access vlan 30
       power inline never
      interface fa0/5
       switchport mode access
       switchport access vlan 30
      interface fa0/6
       switchport mode access
       switchport voice vlan 20
       power inline static max 7000`,
    AP4: `
      wlan ssid Meeting
      wlan channel 11
      wlan security wpa2-psk meeting-room-26`,
    LT1: `
      wifi ssid Meeting psk meeting-room-26
      interface Wlan0
       ip address dhcp`,
  },
  practice: [
    {type: "address", task: 6, text: "The office phone has an address on the voice VLAN", device: "PH1", dhcp: true, hint: "The port needs a voice VLAN and the router a pool for it."},
    {type: "address", task: 6, text: "The front desk phone has an address", device: "PH2", dhcp: true, hint: "It needs both power and a voice VLAN."},
    {type: "config", task: 4, text: "Fa0/4 never supplies power", device: "SW1", under: "interface fa0/4", line: "power inline never", hint: "There is a power setting for that."},
    {type: "access", task: 2, text: "The access point on Fa0/5 is in VLAN 30", device: "SW1", port: "fa0/5", vlan: 30, hint: "Set the access VLAN on the port."},
    {type: "ping", task: 6, text: "The meeting room laptop reaches its gateway", from: "LT1", to: "10.6.30.1", hint: "AP4 needs power, a network name and its VLAN."},
    {type: "vlan", task: 2, text: "SW1 has VLAN 20 named VOICE", device: "SW1", vlan: 20, name: "VOICE", hint: "Create the VLAN and give it its name."},
    {type: "vlan", task: 2, text: "SW1 has VLAN 30 named WIRELESS", device: "SW1", vlan: 30, name: "WIRELESS", hint: "Create the VLAN and give it its name."},
    {type: "config", task: 2, text: "Fa0/1 and Fa0/6 carry voice VLAN 20", device: "SW1", under: "interface fa0/1, fa0/6", line: "switchport voice vlan 20", hint: "Set the voice VLAN."},
    {type: "config", task: 2, text: "The phone and access point ports are access ports", device: "SW1", under: "interface fa0/1, fa0/2, fa0/3, fa0/4, fa0/5, fa0/6", line: "switchport mode access", hint: "Use `switchport mode access` on each of those ports."},
    {type: "config", task: 2, text: "Fa0/2 to Fa0/5 are in VLAN 30", device: "SW1", under: "interface fa0/2, fa0/3, fa0/4, fa0/5", line: "switchport access vlan 30", hint: "Set the access VLAN."},
    {type: "config", task: 2, text: "SW1 Gi0/1 is set as a trunk", device: "SW1", under: "interface g0/1", line: "switchport mode trunk", hint: "Use `switchport mode trunk` on each of those ports."},
    {type: "config", task: 3, text: "Gi0/0.20 carries VLAN 20", device: "R1", under: "interface GigabitEthernet0/0.20", line: "encapsulation dot1q 20", hint: "Set the encapsulation."},
    {type: "config", task: 3, text: "Gi0/0.30 carries VLAN 30", device: "R1", under: "interface GigabitEthernet0/0.30", line: "encapsulation dot1q 30", hint: "Set the encapsulation."},
    {type: "config", task: 3, text: "The first nine addresses of 10.6.20.0 are excluded", device: "R1", line: "ip dhcp excluded-address 10.6.20.1 10.6.20.9", hint: "Exclude them."},
    {type: "config", task: 3, text: "The first nine addresses of 10.6.30.0 are excluded", device: "R1", line: "ip dhcp excluded-address 10.6.30.1 10.6.30.9", hint: "Exclude them."},
    {type: "config", task: 3, text: "The VOICE pool gives out its gateway", device: "R1", under: "ip dhcp pool VOICE", line: "default-router 10.6.20.1", hint: "Set the default router."},
    {type: "config", task: 3, text: "The WIRELESS pool gives out its gateway", device: "R1", under: "ip dhcp pool WIRELESS", line: "default-router 10.6.30.1", hint: "Set the default router."},
    {type: "config", task: 5, text: "Fa0/6 has 7 W set aside", device: "SW1", under: "interface fa0/6", line: "power inline static max 7000", hint: "Give the port a static allocation."},
    {type: "config", task: 6, text: "AP4 has the Meeting network", device: "AP4", line: "wlan ssid Meeting", hint: "Set the SSID."},
    {type: "config", task: 6, text: "AP4 uses channel 11", device: "AP4", line: "wlan channel 11", hint: "Set the channel."},
    {type: "config", task: 6, text: "AP4 asks for a passphrase", device: "AP4", line: "wlan security wpa2-psk", hint: "Set WPA2."},
  ],
  checks: [
    {device: "SW1", command: "show power inline", wait: 45, expect: [/Fa0\/4\s+never\s+off/, /Fa0\/5\s+auto\s+on/, /Fa0\/6\s+static\s+on/], says: "Fa0/4 is set to never and is off. The meeting room access point on Fa0/5 is powered, and Fa0/6 is static."},
    {device: "SW1", command: "show power inline fa0/6", expect: [/Fa0\/6\s+static\s+on\s+7\.0\s+IP phone\s+2\s+7\.0/], says: "The front desk phone has its 7 W set aside."},
    {device: "SW1", command: "show vlan brief", expect: [/20\s+VOICE\s+active/, /30\s+WIRELESS\s+active\s+Fa0\/2, Fa0\/3, Fa0\/4, Fa0\/5/], says: "Both VLANs exist, and the four access point ports are in VLAN 30. The phones show their voice VLAN in the next checks."},
    {device: "PH1", command: "show phone", expect: [/10\.6\.20\.\d+/, /20/], says: "The office phone learned voice VLAN 20 and has an address in it."},
    {device: "PH2", command: "show phone", expect: [/10\.6\.20\.\d+/], says: "The front desk phone is working too."},
    ping("LT1", "10.6.30.1", "The meeting room laptop reaches its gateway through AP4, which SW1 powers."),
  ],
  troubleshooting: [
    "On SW1, `show power inline` says why a port was refused. A refused port is tried again as soon as enough watts are free. While the switch checks the device again, the port can show off with watts already set aside.",
    "A phone with no address usually means the voice VLAN is missing on its port, Gi0/1 is not a trunk, or the DHCP pool does not match the subinterface.",
    "If LT1 does not see the network Meeting, check that AP4 has power.",
  ],
  further: [
    "Set Fa0/4 back with `power inline auto`. Which device is refused now, and why that one?",
    "Try `power inline auto max 7000` on an access point port and read the reason in `show power inline` on SW1.",
  ],
};
