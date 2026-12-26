import {ping} from "./lib.mjs";
import {Network} from "../../engine/src/network.js";

const phone = name => ({name, kind: "host", model: "IP-PHONE", powerAdapter: false});

const nodes = [
  {name: "R1", kind: "router", model: "R2"},
  {name: "SW1", kind: "switch", model: "S24-PoE"},
  phone("PH1"), phone("PH2"),
  {name: "PC1", kind: "host", model: "PC"},
];
const links = [
  ["R1:GigabitEthernet0/0", "SW1:FastEthernet0/24"],
  ["PH1:FastEthernet0", "SW1:FastEthernet0/1"],
  ["PH2:FastEthernet0", "SW1:FastEthernet0/2"],
  ["PC1:FastEthernet0", "PH1:FastEthernet1"],
];
// A phone's address is fixed by its place in the list of devices until it is written to the project (engine/src/macs.js).
const built = Network.fromSpec({version: 1, nodes: structuredClone(nodes), links: structuredClone(links)});
const dotted = name => built.node(name).ifaces.FastEthernet0.mac.replace(/:/g, "").match(/.{4}/g).join(".");

export default {
  id: "net-19-ip-phones",
  course: "NET",
  topic: "Voice over IP",
  covers: ["unified-communications"],
  title: "Set up IP phones and make a call",
  about: "Give two IP phones a voice VLAN and addresses, make a router their call manager, then call from one to the other and read the capture.",
  minutes: 45,
  goal: "Get two IP phones to register with a router that manages calls, place a call, and see how voice and call signalling are carried.",
  scenario: "A small office has two IP phones on one switch, SW1, which powers them. The office PC is plugged into the back of the first phone. The router R1 is to hand out addresses and manage the calls. The reception phone, PH1, is to be line 1001 and the workshop phone, PH2, line 1002.",
  roles: {R1: "Router, DHCP server and call manager", SW1: "PoE switch", PH1: "Reception phone", PH2: "Workshop phone", PC1: "Office PC behind PH1"},
  nodes,
  links,
  layout: {R1: {x: 120, y: 160}, SW1: {x: 340, y: 160}, PH1: {x: 560, y: 80}, PH2: {x: 560, y: 260}, PC1: {x: 760, y: 80}},
  plan: {
    columns: ["VLAN", "Use", "SW1 ports", "Gateway on R1"],
    rows: [
      ["10", "Computers", "Fa0/1, Fa0/2", "Gi0/0.10, 10.19.10.1/24"],
      ["20", "Voice", "Fa0/1, Fa0/2", "Gi0/0.20, 10.19.20.1/24"],
    ],
  },
  tasks: [
    {title: "Set up the switch", text: "On SW1 create VLAN 10 (DATA) and VLAN 20 (VOICE). Make Fa0/1 and Fa0/2 access ports in VLAN 10 with voice VLAN 20, and make Fa0/24 a trunk."},
    {title: "Route and hand out addresses", text: "On R1 bring up Gi0/0 and create subinterfaces Gi0/0.10 and Gi0/0.20 with the addresses in the plan. Create DHCP pools DATA and VOICE. The VOICE pool must also give out option 150, the address of the call manager: 10.19.20.1. Give PC1 an address by DHCP.", hint: "Type `option ?` in the DHCP pool."},
    {title: "Start the call manager", text: "On R1 enter `telephony-service`. Allow two phones and two numbers, and set the source address to 10.19.20.1, port 2000."},
    {title: "Give each phone its number", text: "Create ephone-dn 1 with number 1001 and ephone-dn 2 with number 1002. Then create ephone 1 for PH1 and ephone 2 for PH2: each needs the phone's MAC address and button 1 tied to its ephone-dn. Read the MAC address with `show phone` on each phone. `show ephone` on R1 shows what registered.", hint: "`button 1:2` puts ephone-dn 2 on the first button."},
    {title: "Make a call", text: "Open PH1, choose the Phone tab, dial 1002 and press Call. Answer on PH2. Talk for a few seconds in Simulation mode and open a voice packet and a call control packet: compare their priority markings and the path each one takes. Hang up and read the figures for the call."},
  ],
  answer: {
    SW1: `
      vlan 10
       name DATA
      vlan 20
       name VOICE
      interface fa0/24
       switchport mode trunk
      interface fa0/1
       switchport mode access
       switchport access vlan 10
       switchport voice vlan 20
      interface fa0/2
       switchport mode access
       switchport access vlan 10
       switchport voice vlan 20`,
    R1: `
      interface gi0/0
       no shutdown
      interface gi0/0.10
       encapsulation dot1q 10
       ip address 10.19.10.1 255.255.255.0
      interface gi0/0.20
       encapsulation dot1q 20
       ip address 10.19.20.1 255.255.255.0
      exit
      ip dhcp pool DATA
       network 10.19.10.0 255.255.255.0
       default-router 10.19.10.1
      ip dhcp pool VOICE
       network 10.19.20.0 255.255.255.0
       default-router 10.19.20.1
       option 150 ip 10.19.20.1
      telephony-service
       max-ephones 2
       max-dn 2
       ip source-address 10.19.20.1 port 2000
      ephone-dn 1
       number 1001
      ephone-dn 2
       number 1002
      ephone 1
       mac-address ${dotted("PH1")}
       button 1:1
      ephone 2
       mac-address ${dotted("PH2")}
       button 1:2`,
    PC1: `
      interface fa0
       ip address dhcp`,
  },
  practice: [
    {type: "vlan", task: 1, text: "SW1 has VLAN 10 named DATA", device: "SW1", vlan: 10, name: "DATA", hint: "Create the VLAN and give it its name."},
    {type: "vlan", task: 1, text: "SW1 has VLAN 20 named VOICE", device: "SW1", vlan: 20, name: "VOICE", hint: "Create the VLAN and give it its name."},
    {type: "config", task: 1, text: "The phone ports are access ports", device: "SW1", under: "interface fa0/1, fa0/2", line: "switchport mode access", hint: "Set the port mode."},
    {type: "config", task: 1, text: "The phone ports are in VLAN 10 for computers", device: "SW1", under: "interface fa0/1, fa0/2", line: "switchport access vlan 10", hint: "Set the access VLAN."},
    {type: "config", task: 1, text: "The phone ports carry voice VLAN 20", device: "SW1", under: "interface fa0/1, fa0/2", line: "switchport voice vlan 20", hint: "Set the voice VLAN."},
    {type: "config", task: 1, text: "SW1 Fa0/24 is set as a trunk", device: "SW1", under: "interface fa0/24", line: "switchport mode trunk", hint: "The router needs both VLANs."},
    {type: "address", task: 2, text: "PC1 has an address from DHCP", device: "PC1", dhcp: true, hint: "Check the DATA pool and Gi0/0.10."},
    {type: "address", task: 2, text: "PH1 has an address from DHCP", device: "PH1", dhcp: true, hint: "Check the voice VLAN, Gi0/0.20 and the VOICE pool."},
    {type: "config", task: 2, text: "The DATA pool gives out its gateway", device: "R1", under: "ip dhcp pool DATA", line: "default-router 10.19.10.1", hint: "Set the default router."},
    {type: "config", task: 2, text: "The VOICE pool gives out its gateway", device: "R1", under: "ip dhcp pool VOICE", line: "default-router 10.19.20.1", hint: "Set the default router."},
    {type: "config", task: 2, text: "The VOICE pool gives out option 150", device: "R1", under: "ip dhcp pool VOICE", line: "option 150 ip 10.19.20.1", hint: "Phones need to be told where the call manager is."},
    {type: "config", task: 3, text: "The call manager allows two phones", device: "R1", under: "telephony-service", line: "max-ephones 2", hint: "Set the number of phones."},
    {type: "config", task: 3, text: "The call manager allows two numbers", device: "R1", under: "telephony-service", line: "max-dn 2", hint: "Set the number of ephone-dns."},
    {type: "config", task: 3, text: "The call manager listens on 10.19.20.1", device: "R1", under: "telephony-service", line: "ip source-address 10.19.20.1", hint: "Set the source address."},
    {type: "config", task: 4, text: "ephone 1 is tied to ephone-dn 1", device: "R1", under: "ephone 1", line: "button 1:1", hint: "Tie the button to the number."},
    {type: "config", task: 4, text: "ephone 2 is tied to ephone-dn 2", device: "R1", under: "ephone 2", line: "button 1:2", hint: "Tie the button to the number."},
    {type: "call", task: 5, text: "PH1 can call PH2", from: "PH1", to: "PH2", number: "1002", hint: "Both phones must show as registered with a number in `show ephone`."},
    {type: "call", task: 5, text: "PH2 can call PH1", from: "PH2", to: "PH1", number: "1001", hint: "Both phones must show as registered with a number in `show ephone`."},
  ],
  checks: [
    {device: "R1", command: "show ephone", wait: 60, expect: [/1001/, /1002/, /registered/i], says: "Both phones are registered, each with its number."},
    {device: "PH1", command: "show phone", expect: /Registered as 1001/, says: "The reception phone knows its number."},
    {device: "PH1", command: "call 1002", expect: /1002/, says: "PH1 is calling line 1002."},
    {device: "PH2", command: "answer", expect: /1001/, says: "PH2 takes the call from 1001."},
    {device: "PH1", command: "hangup", wait: 5, expect: /You hung up/, says: "The call ends."},
    {device: "PH2", command: "show phone", wait: 3, expect: /loss 0 %/, says: "PH2 reports how the voice arrived: nothing lost, with its delay and jitter."},
    ping("PC1", "10.19.10.1", "The PC behind the phone reaches its own gateway."),
  ],
  troubleshooting: [
    "A phone learns its voice VLAN from the switch's next CDP message, which can take a minute after you set it.",
    "A phone with no address: check the voice VLAN on its port, that Fa0/24 is a trunk and that the VOICE pool matches Gi0/0.20.",
    "A phone that says it has no call manager address: the pool it uses has no option 150.",
    "A phone that is registered but has no line number: the MAC address on its ephone does not match `show phone`, or the ephone has no button.",
    "A call that connects but is silent: look for an access list that blocks UDP ports 16384 to 32767.",
  ],
  further: [
    "Start a call, then run `no telephony-service` on R1. Can the two people still hear each other? Can a new call be made? To restore service, recreate the ephone-dns and ephones too.",
    "Set the voice VLAN on Fa0/2 to 30, wait a minute, and run `show phone` on PH2. Which VLAN is it in, and why does it have no address? Then set it back to 20.",
    "Block TCP port 2000 with an access list on Gi0/0.20 and watch what the phones report.",
  ],
};
