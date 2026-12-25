import {ping} from "./lib.mjs";

export default {
  id: "net-20-network-monitoring",
  course: "NET",
  topic: "Network monitoring",
  covers: ["network-monitoring", "scanners"],
  title: "Find a busy port and a failing link with SNMP",
  about: "Set up SNMP and a monitoring server, record what a quiet network looks like, then use the numbers to find what slows it down.",
  minutes: 45,
  goal: "Monitor the router and the switch, take a baseline, then find and fix the port that carries far more than it should and the link that collects errors.",
  scenario: "Staff say that reaching the file server is slow in the mornings. Nobody watches this network. You are going to: the server NMS sits on the office switch SW1 and can poll the router R1 and the switch. The two office PCs are still switched off at the switch (ports FastEthernet0/2 and 0/3), so you can measure the network before the day starts. The file server already sends NMS a steady feed of about 200 kbit/s, which is normal.",
  roles: {R1: "Office router", SW1: "Office switch", NMS: "Monitoring server", PC1: "Office PC", PC2: "Office PC", FILES: "File server"},
  nodes: [
    {name: "R1", kind: "router", model: "R2"},
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "NMS", kind: "server", ifaces: {eth0: "10.90.0.10/24"}, gw: "10.90.0.1"},
    {name: "PC1", kind: "host", ifaces: {eth0: "10.90.0.21/24"}, gw: "10.90.0.1"},
    {name: "PC2", kind: "host", ifaces: {eth0: "10.90.0.22/24"}, gw: "10.90.0.1"},
    {name: "FILES", kind: "server", ifaces: {eth0: "10.90.1.10/24"}, gw: "10.90.1.1"},
  ],
  links: [
    ["R1:GigabitEthernet0/0", "SW1:GigabitEthernet0/1"],
    ["SW1:FastEthernet0/1", "NMS:eth0"],
    ["SW1:FastEthernet0/2", "PC1:eth0"],
    ["SW1:FastEthernet0/3", "PC2:eth0"],
    ["R1:GigabitEthernet0/1", "FILES:eth0"],
  ],
  layout: {R1: {x: 450, y: 180}, SW1: {x: 300, y: 320}, FILES: {x: 640, y: 320}, NMS: {x: 150, y: 450}, PC1: {x: 300, y: 450}, PC2: {x: 450, y: 450}},
  start: {
    R1: `
      hostname R1
      interface g0/0
       ip address 10.90.0.1 255.255.255.0
       no shutdown
      interface g0/1
       ip address 10.90.1.1 255.255.255.0
       speed 100
       duplex full
       no shutdown`,
    SW1: `
      hostname SW1
      interface vlan 1
       ip address 10.90.0.2 255.255.255.0
       no shutdown
      exit
      interface range fa0/2 - 3
       shutdown`,
    PC2: `
      traffic 10.90.1.10 rate 800kbit size 1000`,
    FILES: `
      interface eth0
       speed 100
       duplex half
      exit
      traffic 10.90.0.10 rate 200kbit size 1000`,
  },
  faults: [
    "PC2 is running a copy to the file server that was left on, and it takes most of what the office sends.",
    "The file server's card is forced to half duplex while R1's port is forced to full, so the link collects errors once both directions are busy.",
  ],
  tasks: [
    {title: "Let the monitor in", text: "Allow reading with SNMP, but only from NMS. On R1: `access-list 10 permit host 10.90.0.10`, `snmp-server community netops ro 10`, `snmp-server location Office cupboard`, `snmp-server contact Help desk`, and so that R1 reports changes by itself, `snmp-server host 10.90.0.10 version 2c netops` and `snmp-server enable traps`. The switch needs the first two lines as well."},
    {title: "Start monitoring", text: "On NMS, enter `configure terminal`, then use `monitor device 10.90.0.1 community netops`, `monitor device 10.90.0.2 community netops` and `netflow collector` (the first two can also be added under Services, Monitoring). Then have the router count flows: set NetFlow version 9 with ip flow-export version 9, send the records to NMS with ip flow-export destination 10.90.0.10 2055, and type ip flow ingress under interface G0/0."},
    {title: "Record the baseline", text: "Let the network run for a minute (+60 s), then on NMS run `show monitoring`. Write down the In and Out rate and the input errors of each port that is up. This is what a quiet network looks like."},
    {title: "Open the office", text: "On SW1, turn the PC ports on: `interface range fa0/2 - 3`, `no shutdown`. Let the network run for two minutes, then on NMS read `show monitoring` again."},
    {title: "Find the busy port", text: "Which port's rate changed most? Follow it to the device on that cable, and confirm on NMS with `show netflow` which address is sending. Then go to that PC, list its streams with show traffic, and stop the copy that should not be running with no traffic."},
    {title: "Find the failing link", text: "On which router port does the input error count keep growing? (A few from start-up may already be in the baseline; what matters is that it rises now. Compare readings a minute apart. Even one error more counts.) On R1 read `show interfaces g0/1`, compare the duplex settings at both ends of that cable, and make them match."},
    {title: "Why the community name matters", text: "Save a capture while NMS polls (switch to Simulation below the map, then Save capture), or open one SNMP frame there. The community name is written in every SNMP message in plain text: anyone who can capture the traffic can read it, and with a read-write name a real device could be changed. That is why it is limited to NMS by an access list, and why SNMP version 3, which encrypts, is preferred on real networks."},
  ],
  answer: {
    R1: `
      access-list 10 permit host 10.90.0.10
      snmp-server community netops ro 10
      snmp-server location Office cupboard
      snmp-server contact Help desk
      snmp-server host 10.90.0.10 version 2c netops
      snmp-server enable traps
      ip flow-export version 9
      ip flow-export destination 10.90.0.10 2055
      interface g0/0
       ip flow ingress`,
    SW1: `
      access-list 10 permit host 10.90.0.10
      snmp-server community netops ro 10
      interface range fa0/2 - 3
       no shutdown`,
    NMS: `
      netflow collector
      monitor device 10.90.0.1 community netops
      monitor device 10.90.0.2 community netops
      do wait 60`,
    PC1: `
      do wait 1`,
    PC2: `
      no traffic`,
    FILES: `
      interface eth0
       duplex full`,
  },
  practice: [
    {type: "config", task: 1, text: "R1 lets NMS read it, through access list 10", device: "R1", line: "snmp-server community netops ro 10", exact: true, hint: "The access list name or number goes after ro."},
    {type: "config", task: 1, text: "SW1 lets NMS read it, through access list 10", device: "SW1", line: "snmp-server community netops ro 10", exact: true, hint: "The switch needs the community and the access list too."},
    {type: "config", task: 1, text: "Only NMS is permitted by access list 10 on R1", device: "R1", line: "access-list 10 permit host 10.90.0.10", hint: "Permit the one address of the monitoring server."},
    {type: "config", task: 1, text: "Only NMS is permitted by access list 10 on SW1", device: "SW1", line: "access-list 10 permit host 10.90.0.10", hint: "Each device has its own access lists."},
    {type: "config", task: 1, text: "R1 has its location set", device: "R1", line: "snmp-server location", hint: "snmp-server location, then any words."},
    {type: "config", task: 1, text: "R1 has a contact set", device: "R1", line: "snmp-server contact", hint: "snmp-server contact, then any words."},
    {type: "config", task: 1, text: "R1 sends traps to NMS", device: "R1", line: "snmp-server host 10.90.0.10 version 2c netops", hint: "The trap receiver is the monitoring server."},
    {type: "config", task: 1, text: "R1 sends traps when a link changes", device: "R1", line: "snmp-server enable traps snmp", hint: "snmp-server enable traps turns them on."},
    {type: "config", task: 1, text: "R1 sends traps when its configuration changes", device: "R1", line: "snmp-server enable traps config", hint: "snmp-server enable traps turns on both kinds."},
    {type: "config", task: 2, text: "NMS polls R1", device: "NMS", line: "monitor device 10.90.0.1 community netops", hint: "Add R1 by its address on the office network."},
    {type: "config", task: 2, text: "NMS polls SW1", device: "NMS", line: "monitor device 10.90.0.2 community netops", hint: "The switch is reached at its VLAN 1 address."},
    {type: "config", task: 2, text: "NMS collects flow records", device: "NMS", line: "netflow collector", hint: "The server has to be listening for the records."},
    {type: "config", task: 2, text: "R1 writes flow records as version 9", device: "R1", line: "ip flow-export version 9", hint: "ip flow-export version 9."},
    {type: "config", task: 2, text: "R1 sends flow records to NMS", device: "R1", line: "ip flow-export destination 10.90.0.10 2055", hint: "The address of NMS and port 2055."},
    {type: "config", task: 2, text: "R1 counts what arrives from the office", device: "R1", under: "interface GigabitEthernet0/0", line: "ip flow ingress", hint: "The command goes under the port that faces the switch."},
    {type: "ping", task: 4, text: "PC1 reaches the file server", from: "PC1", to: "10.90.1.10", hint: "Both PC ports on SW1 have to be turned on."},
    {type: "ping", task: 4, text: "PC2 reaches the file server", from: "PC2", to: "10.90.1.10", hint: "Both PC ports on SW1 have to be turned on."},
    {type: "config", task: 5, text: "No computer is sending traffic it should not", device: "PC2", line: "traffic", absent: true, hint: "Compare what each port carries with your baseline.", quiet: true},
    {type: "duplex", task: 6, text: "Both ends of the link agree on duplex", device: "FILES", port: "eth0", hint: "Compare the error counters, then both ends of the link that has them.", quiet: true},
  ],
  checks: [
    ping("PC1", "10.90.1.10", "PC1 reaches the file server."),
    {device: "NMS", command: "show monitoring", expect: /R1 \(10\.90\.0\.1\): answering[\s\S]*SW1 \(10\.90\.0\.2\): answering/, says: "Both devices answer the monitor."},
    {device: "NMS", command: "show netflow", expect: /Top talkers/, says: "The server has flow records from R1.", sample: false},
    ...["PC1", "PC2"].map(device => ({device, command: "show traffic", expect: /No traffic/, says: `${device} is sending nothing it should not.`})),
  ],
  troubleshooting: [
    "A device shows no answer: check the community name is the same on both sides, and that access list 10 permits NMS.",
    "No errors appear: they need traffic in both directions, so both PC ports have to be on. Let the network run for a minute.",
    "The monitor shows the last trap each device sent. After you change settings on R1 that is often \"configuration changed\".",
  ],
  further: ["Shut down a PC port and look for the trap on NMS. SW1 does not send traps here: turn them on and compare."],
};
