import {ping} from "./lib.mjs";

const PASS = "paws-and-claws-26";
const ap = name => ({name, kind: "host", model: "AP", powerAdapter: false});
const laptop = name => ({name, kind: "host", model: "WLAPTOP"});
const layout = {R1: {x: 60, y: 310}, SW1: {x: 330, y: 310}, RECORDS: {x: 330, y: 50}, AP1: {x: 620, y: 120}, LT1: {x: 670, y: 170}, LT2: {x: 740, y: 70}, AP2: {x: 620, y: 370}, LT3: {x: 730, y: 370}};
// Signal range is measured in metres: four map units to the metre.
const placed = node => ({...node, pos: [layout[node.name].x / 4, layout[node.name].y / 4]});
const onAir = `
  wifi ssid Clinic psk ${PASS}
  interface Wlan0
   ip address dhcp`;
const access = port => `
  interface fa0/${port}
   switchport mode access
   switchport access vlan 10`;
const apSettings = channel => `
  wlan ssid Clinic
  wlan channel ${channel}
  wlan security wpa2-psk ${PASS}`;

const PLAN = "The wireless network and the switch still follow the plan";
const PLAN_HINT = "Change only what a ticket needs, and keep the plan's name, passphrase, channels and VLAN.";

export default {
  id: "net-28-clinic-wifi-faults",
  course: "NET",
  topic: "Wireless faults",
  covers: ["connectivity-faults", "basic-wireless", "wireless-security-setup", "wireless-characteristics"],
  faultFinding: true,
  title: "Fix the Wi-Fi in a vet clinic",
  about: "Three laptops have stopped reaching the patient records. Find the wireless and wired causes and fix them.",
  minutes: 35,
  goal: "Get all three laptops to the records server again, with the wireless network still protected by the current passphrase.",
  scenario: `A vet clinic has one wireless network, Clinic, sent out by two access points. The switch SW1 powers both of them; neither has its own power supply. Last Friday the passphrase was changed to \`${PASS}\` and someone tidied up the switch and the access points. This morning three tickets are open: the reception laptop (LT1), the laptop on the exam room trolley (LT2) and the treatment room laptop (LT3) cannot open patient records. All of them, and the server RECORDS, belong in VLAN 10. The trolley stays in the exam room.`,
  roles: {R1: "Router and DHCP server", SW1: "PoE switch", RECORDS: "Patient records server", AP1: "Front access point", AP2: "Treatment room access point", LT1: "Reception laptop", LT2: "Exam room laptop", LT3: "Treatment room laptop"},
  nodes: [
    {name: "R1", kind: "router", model: "R2"},
    {name: "SW1", kind: "switch", model: "S8-PoE"},
    {name: "RECORDS", kind: "server", model: "SERVER"},
    placed(ap("AP1")), placed(ap("AP2")),
    placed(laptop("LT1")), placed(laptop("LT2")), placed(laptop("LT3")),
  ],
  links: [
    ["R1:GigabitEthernet0/0", "SW1:GigabitEthernet0/1"],
    ["AP1:Ethernet0", "SW1:FastEthernet0/1"],
    ["AP2:Ethernet0", "SW1:FastEthernet0/2"],
    ["RECORDS:GigabitEthernet0", "SW1:FastEthernet0/3"],
  ],
  layout,
  plan: {
    columns: ["Device", "Where it plugs in", "Address", "Wireless settings"],
    rows: [
      ["R1", "SW1 Gi0/1", "10.28.10.1/24, DHCP for VLAN 10", ""],
      ["RECORDS", "SW1 Fa0/3", "10.28.10.10/24", ""],
      ["AP1", "SW1 Fa0/1", "none", "Clinic, channel 1, WPA2"],
      ["AP2", "SW1 Fa0/2", "none", "Clinic, channel 11, WPA2"],
      ["LT1, LT2, LT3", "wireless", "from DHCP", `Clinic, passphrase ${PASS}`],
    ],
  },
  start: {
    R1: `
      hostname R1
      interface gi0/0
       ip address 10.28.10.1 255.255.255.0
       no shutdown
      exit
      ip dhcp pool CLINIC
       network 10.28.10.0 255.255.255.0
       default-router 10.28.10.1`,
    SW1: `
      hostname SW1
      vlan 10
       name CLINIC
      ${access(1)}
      interface fa0/2
       switchport mode access
       power inline never
      ${access(3)}
      interface gi0/1
       switchport mode access
       switchport access vlan 10`,
    RECORDS: `
      interface GigabitEthernet0
       ip address 10.28.10.10 255.255.255.0
      exit
      ip default-gateway 10.28.10.1`,
    AP1: `${apSettings(1)}
      wlan range 20`,
    AP2: apSettings(11),
    LT1: onAir.replace(PASS, "paws-and-claws-25"),
    LT2: onAir,
    LT3: onAir,
  },
  faults: [
    "LT1 still has last year's passphrase saved. Type the new one on LT1; do not change the access points back.",
    "AP1's range was turned down to 20 m, and the exam room is about 32 m away. Raise it (`wlan range 40`, or `no wlan range`). Moving the trolley is not a fix: it stays in the exam room.",
    "SW1 Fa0/2 has `power inline never`, so AP2 is off. Set `power inline auto`.",
    "SW1 Fa0/2 is in VLAN 1, so AP2's laptops join the network but get no address. Put it in VLAN 10.",
  ],
  tasks: [
    {title: "Take each ticket", text: "Press +60 s below the map so the switch ports are carrying traffic. Then on each laptop run **show wifi**, then **show ip interface brief**. Note for each one whether it has joined a network, and whether it has an address. These are two different questions.", hint: "No network in range, a refused passphrase and a missing address point to different causes."},
    {title: "Compare the access points with the plan", text: "Run **show wlan** and **show wlan clients** on AP1 and AP2, and `show power inline` and `show vlan brief` on SW1. An access point that does not answer at all is also a finding."},
    {title: "Fix the reception laptop", text: "Get LT1 onto Clinic. The access points already use the new passphrase."},
    {title: "Fix the exam room laptop", text: "LT2 sits where it always has. Find why it no longer hears the network and correct the cause.", hint: "Compare what AP1 reports about itself with where LT2 is on the map. Select AP1 on the map to see how far it reaches, and type `wlan ?` on AP1."},
    {title: "Fix the treatment room", text: "Get AP2 running and LT3 onto the records server. There is more than one thing wrong here, and the second shows only after you fix the first.", hint: "Follow the path from the laptop: access point, its power, its switch port."},
    {title: "Confirm and close", text: "Ping RECORDS (10.28.10.10) from all three laptops. Check that both access points still require the new passphrase. For each ticket, write one sentence: what the user saw, the cause, and the fix."},
  ],
  answer: {
    SW1: `
      interface fa0/2
       power inline auto
       switchport access vlan 10`,
    AP1: `
      wlan range 40`,
    LT1: `
      wifi ssid Clinic psk ${PASS}`,
  },
  practice: [
    // Carrying the trolley to the access point is not a fix: the range that was too short still fails.
    {type: "config", task: 4, text: "The exam room laptop reaches the records server", device: "AP1", line: "wlan range 20", absent: true, exact: true, hint: "Select an access point on the map to see how far it reaches."},
    ...[["LT1", 3, "The reception laptop", "Check what the laptop says about its network and its address."], ["LT2", 4, "The exam room laptop", "Select an access point on the map to see how far it reaches."], ["LT3", 5, "The treatment room laptop", "Joining a network and getting an address are separate steps. Check both."]].flatMap(([device, task, who, hint]) => [
      {type: "ping", task, text: `${who} reaches the records server`, from: device, to: "10.28.10.10", hint},
      {type: "address", task, text: `${who} reaches the records server`, device, dhcp: true, hint},
    ]),
    ...["AP1", "AP2"].flatMap(device => [`wlan ssid Clinic`, `wlan security wpa2-psk ${PASS}`, `wlan channel ${device === "AP1" ? 1 : 11}`].map(line => ({type: "config", task: 6, text: PLAN, device, line, exact: true, hint: PLAN_HINT}))),
    {type: "config", task: 6, text: PLAN, device: "AP2", line: "wlan range", absent: true, hint: PLAN_HINT},
    ...["fa0/1", "fa0/3", "gi0/1"].map(port => ({type: "access", task: 6, text: PLAN, device: "SW1", port, vlan: 10, set: true, hint: PLAN_HINT})),
  ],
  checks: [
    {device: "SW1", command: "show power inline", wait: 45, expect: [/Fa0\/1\s+\S+\s+on/, /Fa0\/2\s+\S+\s+on/], says: "The access points' switch ports are as the plan needs."},
    {device: "AP1", command: "show wlan clients", expect: [/LT1\s.*associated/, /LT2\s.*associated/], says: "The reception and exam room laptops are associated with AP1.", sample: false},
    {device: "AP2", command: "show wlan clients", expect: /LT3\s.*associated/, says: "The treatment room laptop is associated with AP2.", sample: false},
    ping("LT1", "10.28.10.10", "The reception laptop reaches the records server."),
    ping("LT2", "10.28.10.10", "The exam room laptop reaches the records server."),
    ping("LT3", "10.28.10.10", "The treatment room laptop reaches the records server."),
  ],
  troubleshooting: [
    "A laptop that has joined but has no address: wait half a minute, then look again. If it still has none, follow the VLAN from the access point's switch port to the router's port.",
    "A port that was just turned on or moved takes about half a minute before it forwards frames (spanning tree).",
  ],
  further: ["Find the lowest range setting on AP1 that still reaches the exam room. Why would a clinic not simply use the highest setting everywhere?"],
};
