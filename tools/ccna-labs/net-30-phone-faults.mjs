import {ping} from "./lib.mjs";
import {Network} from "../../engine/src/network.js";

const phone = name => ({name, kind: "host", model: "IP-PHONE", powerAdapter: false});
const nodes = [
  {name: "R1", kind: "router", model: "R2"},
  {name: "SW1", kind: "switch", model: "S8-PoE"},
  phone("FRONT"), phone("OFFICE"), phone("KITCHEN"),
];
const links = [
  ["R1:GigabitEthernet0/0", "SW1:GigabitEthernet0/1"],
  ["FRONT:FastEthernet0", "SW1:FastEthernet0/1"],
  ["OFFICE:FastEthernet0", "SW1:FastEthernet0/2"],
  ["KITCHEN:FastEthernet0", "SW1:FastEthernet0/3"],
];
// A phone's address is fixed by its place in the list of devices until it is written to the project (engine/src/macs.js).
const built = Network.fromSpec({version: 1, nodes: structuredClone(nodes), links: structuredClone(links)});
const dotted = name => built.node(name).ifaces.FastEthernet0.mac.replace(/:/g, "").match(/.{4}/g).join(".");
const phonePort = (n, voice) => `
  interface fa0/${n}
   switchport mode access
   switchport access vlan 10
   switchport voice vlan ${voice}`;
const ephone = (n, mac) => `
  ephone ${n}
   mac-address ${mac}
   button 1:${n}`;

const PHONES = "Every phone is powered by the switch and set up as the plan says";
const PHONE_PORTS = "interface fa0/1, fa0/2, fa0/3";
const phoneRule = (task, check) => ({...check, task, text: PHONES, hint: "Follow each phone from its switch port to the router, and compare each step with the plan."});

export default {
  id: "net-30-phone-faults",
  course: "NET",
  topic: "Voice over IP faults",
  covers: ["unified-communications", "poe-and-vlans", "troubleshooting-methodology"],
  faultFinding: true,
  title: "Get a restaurant's phones working",
  about: "Three IP phones cannot make calls. Follow each one from power to line number and fix what stops it.",
  minutes: 40,
  goal: "Get all three phones registered with their numbers, so that the front desk can call the office and the kitchen.",
  scenario: "A restaurant has three IP phones, powered by the switch SW1; none has its own power supply. The router R1 gives them addresses and manages the calls. Since the weekend none of the calls go through. The handover note says: \"Electrician was in the switch cupboard. New handset in the kitchen, the old one was dropped in the sink.\" The front desk is line 1001, the office 1002 and the kitchen 1003.",
  roles: {R1: "Router, DHCP server and call manager", SW1: "PoE switch", FRONT: "Front desk phone", OFFICE: "Office phone", KITCHEN: "Kitchen phone"},
  nodes,
  links,
  layout: {R1: {x: 120, y: 220}, SW1: {x: 340, y: 220}, FRONT: {x: 580, y: 90}, OFFICE: {x: 580, y: 220}, KITCHEN: {x: 580, y: 350}},
  plan: {
    columns: ["VLAN", "Use", "SW1 ports", "Gateway on R1", "DHCP pool"],
    rows: [
      ["10", "DATA", "Fa0/1 to Fa0/3", "Gi0/0.10, 10.30.10.1/24", "DATA"],
      ["20", "VOICE", "Fa0/1 to Fa0/3", "Gi0/0.20, 10.30.20.1/24", "VOICE, with the call manager at 10.30.20.1"],
    ],
  },
  start: {
    SW1: `
      hostname SW1
      vlan 10
       name DATA
      vlan 20
       name VOICE
      interface gi0/1
       switchport mode trunk
       switchport trunk allowed vlan 1,10,20,30
      ${phonePort(1, 20)}
       power inline never
      ${phonePort(2, 30)}
      ${phonePort(3, 20)}`,
    R1: `
      hostname R1
      interface gi0/0
       no shutdown
      interface gi0/0.10
       encapsulation dot1q 10
       ip address 10.30.10.1 255.255.255.0
      interface gi0/0.20
       encapsulation dot1q 20
       ip address 10.30.20.1 255.255.255.0
      exit
      ip dhcp pool DATA
       network 10.30.10.0 255.255.255.0
       default-router 10.30.10.1
      ip dhcp pool VOICE
       network 10.30.20.0 255.255.255.0
       default-router 10.30.20.1
       option 150 ip 10.30.20.10
      telephony-service
       max-ephones 3
       max-dn 3
       ip source-address 10.30.20.1 port 2000
      ephone-dn 1
       number 1001
      ephone-dn 2
       number 1002
      ephone-dn 3
       number 1003
      ${ephone(1, dotted("FRONT"))}
      ${ephone(2, dotted("OFFICE"))}
      ${ephone(3, "001a.2f3c.9b10")}`,
  },
  faults: [
    "SW1 Fa0/1 has `power inline never`, so the front desk phone is off.",
    "SW1 Fa0/2 has voice VLAN 30, which leads nowhere, so the office phone gets no address. It should be 20.",
    "The VOICE pool gives out 10.30.20.10 as the call manager; R1 listens on 10.30.20.1. A phone that already has an address picks up the correction when it next asks, which takes a minute or two; turning its port's power off and on does it sooner.",
    "ephone 3 still has the old kitchen handset's MAC address, so the new one has no line number. Read it with `show phone` on KITCHEN.",
  ],
  tasks: [
    {title: "Look before changing", text: "Press +60 s below the map so the switch ports and phones have had time to start. Then open each phone and run **show phone**. On SW1 run `show power inline` and `show vlan brief`. Write down, for each phone, how far it gets: power, voice VLAN, address, call manager, line number.", hint: "A phone needs each of those in that order, so the first one missing is where to look."},
    {title: "Power and VLAN", text: "Fix the phones that are dark or have no address. No power adapters are available, so the switch must power them.", hint: "Compare each phone's switch port with one that gets further."},
    {title: "Call manager", text: "With addresses in place, find why no phone registers.", hint: "**show phone** says which call manager address the phone was given. Compare it with `telephony-service` on R1."},
    {title: "Line numbers", text: "Run `show ephone` on R1. Make sure every phone has its number.", hint: "R1 knows a phone only by its MAC address."},
    {title: "Test the calls", text: "From FRONT call 1002 and answer on OFFICE, then hang up. Do the same with 1003 and KITCHEN, then call 1001 from KITCHEN. In the Phone tab of each phone, or with `call`, `answer` and `hangup` at its console."},
  ],
  answer: {
    SW1: `
      interface fa0/1
       power inline auto
      interface fa0/2
       switchport voice vlan 20`,
    R1: `
      ip dhcp pool VOICE
       option 150 ip 10.30.20.1
      exit
      ephone 3
       mac-address ${dotted("KITCHEN")}`,
  },
  practice: [
    ...["FRONT", "OFFICE", "KITCHEN"].map(device => phoneRule(2, {type: "address", device, dhcp: true})),
    phoneRule(2, {type: "config", device: "SW1", under: PHONE_PORTS, line: "power inline never", absent: true, exact: true}),
    ...["switchport voice vlan 20", "switchport access vlan 10"].map(line => phoneRule(2, {type: "config", device: "SW1", under: PHONE_PORTS, line, exact: true})),
    phoneRule(3, {type: "config", device: "R1", under: "ip dhcp pool VOICE", line: "option 150 ip 10.30.20.1", exact: true}),
    ...["range 10.30.10.1 10.30.10.254", "default-router 10.30.10.1"].map(line => phoneRule(3, {type: "config", device: "R1", under: "ip dhcp pool DATA", line, exact: true})),
    phoneRule(3, {type: "config", device: "R1", under: "interface GigabitEthernet0/0.10", line: "ip address 10.30.10.1 255.255.255.0", exact: true}),
    ...[[4, "FRONT", "OFFICE", "The front desk can call the office on 1002", "1002"], [4, "FRONT", "KITCHEN", "The front desk can call the kitchen on 1003", "1003"], [5, "KITCHEN", "FRONT", "The kitchen can call the front desk on 1001", "1001"]]
      .map(([task, from, to, text, number]) => ({type: "call", task, text, from, to, number, hint: "A call needs both phones registered, each with its number."})),
  ],
  checks: [
    {device: "R1", command: "show ephone", wait: 90, expect: [/1001[^\n]*/, /1002/, /1003/], reject: /not registered|Line: none|No ephone entry/, says: "All three phones are registered, each with its number.", sample: false},
    {device: "FRONT", command: "call 1002", expect: /Calling 1002/, says: "The front desk is calling the office."},
    {device: "OFFICE", command: "answer", expect: /Connected to 1001/, says: "The office takes the call."},
    {device: "FRONT", command: "hangup", wait: 5, expect: /You hung up/, says: "The call ends."},
    {device: "FRONT", command: "call 1003", wait: 3, expect: /Calling 1003/, says: "The front desk is calling the kitchen."},
    {device: "KITCHEN", command: "answer", expect: /Connected to 1001/, says: "The new kitchen handset takes the call."},
    {device: "KITCHEN", command: "hangup", wait: 5, expect: /You hung up/, says: "The call ends."},
  ],
  troubleshooting: [
    "A phone learns its voice VLAN from the switch's next CDP message, which can take a minute after you set it.",
    "A phone that still shows an old setting has not asked for it again yet. Wait two minutes (+60 s below the map), or turn its switch port's power off and on again.",
  ],
  further: ["Make a call, then turn off the power to the front desk phone's port while you are talking. What does the other phone report?"],
};
