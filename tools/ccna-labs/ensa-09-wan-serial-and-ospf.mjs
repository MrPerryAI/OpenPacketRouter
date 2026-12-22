import {ping} from "./lib.mjs";

export default {
  id: "ensa-09-wan-serial-and-ospf",
  course: "ENSA",
  topic: "OSPF",
  covers: ["wan-technologies", "routing-protocols"],
  title: "Route between sites over a serial WAN",
  about: "Bring up a clocked serial link and exchange LAN routes over it with OSPF.",
  minutes: 25,
  goal: "Make two site LANs reachable over a point-to-point OSPF adjacency on a serial line.",
  scenario: "A water utility connects its dispatch office to a pump station over a serial line. A PC at each site plugs into its local router's Ethernet port. The dispatch router is cabled to the DCE end of the serial line.",
  roles: {DISPATCH: "Dispatch router and DCE", PUMP: "Pump station router and DTE", DESK: "Dispatch PC", CONTROL: "Pump station PC"},
  nodes: [
    {name: "DISPATCH", kind: "router", model: "R2"},
    {name: "PUMP", kind: "router", model: "R2"},
    {name: "DESK", kind: "host", model: "PC"},
    {name: "CONTROL", kind: "host", model: "PC"},
  ],
  links: [
    ["DESK:FastEthernet0", "DISPATCH:GigabitEthernet0/0"],
    ["DISPATCH:Serial0/1/0", "PUMP:Serial0/1/0", 1, {cable: "serial", dce: "DISPATCH:Serial0/1/0"}],
    ["PUMP:GigabitEthernet0/0", "CONTROL:FastEthernet0"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address", "Default gateway"],
    rows: [
      ["DISPATCH", "Gi0/0", "10.19.1.1/24", ""],
      ["DISPATCH", "Se0/1/0", "10.19.12.1/30", ""],
      ["PUMP", "Se0/1/0", "10.19.12.2/30", ""],
      ["PUMP", "Gi0/0", "10.19.2.1/24", ""],
      ["DESK", "Fa0", "10.19.1.10/24", "10.19.1.1"],
      ["CONTROL", "Fa0", "10.19.2.10/24", "10.19.2.1"],
    ],
  },
  tasks: [
    {title: "Address the LANs", text: "Configure the router Ethernet ports and both PCs from the plan. Bring the Ethernet ports up and confirm each PC can ping its local gateway."},
    {title: "Bring up the serial line", text: "Address both Se0/1/0 ports and use HDLC on both. Configure a clock rate of 64000 bits per second on DISPATCH only. Bring both ports up and check the line protocol."},
    {title: "Exchange routes", text: "Run OSPF in area 0 on both routers and include both connected networks on each. Set the router IDs to 1.1.1.1 on DISPATCH and 2.2.2.2 on PUMP. Make each PC-facing interface passive."},
    {title: "Verify the WAN path", text: "Confirm that the serial adjacency comes up as point-to-point and that each router learns the opposite LAN. Ping between the PCs in both directions."},
  ],
  answer: {
    DISPATCH: `
      interface g0/0
       ip address 10.19.1.1 255.255.255.0
       no shutdown
      interface s0/1/0
       ip address 10.19.12.1 255.255.255.252
       encapsulation hdlc
       clock rate 64000
       no shutdown
      router ospf
       router-id 1.1.1.1
       passive-interface g0/0
       network 10.19.1.0/24 area 0
       network 10.19.12.0/30 area 0`,
    PUMP: `
      interface g0/0
       ip address 10.19.2.1 255.255.255.0
       no shutdown
      interface s0/1/0
       ip address 10.19.12.2 255.255.255.252
       encapsulation hdlc
       no shutdown
      router ospf
       router-id 2.2.2.2
       passive-interface g0/0
       network 10.19.2.0/24 area 0
       network 10.19.12.0/30 area 0`,
    DESK: `
      interface fa0
       ip address 10.19.1.10 255.255.255.0
      ip default-gateway 10.19.1.1`,
    CONTROL: `
      interface fa0
       ip address 10.19.2.10 255.255.255.0
      ip default-gateway 10.19.2.1`,
  },
  practice: [
    {type: "ping", task: 4, text: "The dispatch PC can reach the pump station PC", from: "DESK", to: "10.19.2.10", hint: "Check the serial link first, then routing."},
    {type: "ping", task: 4, text: "The pump station PC can reach the dispatch PC", from: "CONTROL", to: "10.19.1.10", hint: "A serial link needs a clock rate on one end."},
    {type: "neighbor", task: 4, text: "DISPATCH and PUMP are OSPF neighbors", device: "DISPATCH", protocol: "ospf", neighbor: "PUMP", hint: "Include the serial network in OSPF on both routers."},
    {type: "route", task: 4, text: "DISPATCH learned the pump station LAN", device: "DISPATCH", prefix: "10.19.2.0/24", protocol: "ospf", hint: "PUMP has to include its LAN."},
    {type: "ping", task: 1, text: "DESK can reach its gateway", from: "DESK", to: "10.19.1.1", hint: "Check the address and that the port is up."},
    {type: "config", task: 2, text: "DISPATCH sets the serial clock rate", device: "DISPATCH", under: "interface s0/1/0", line: "clock rate 64000", hint: "Set it on the DCE end."},
    {type: "config", task: 3, text: "DISPATCH uses router ID 1.1.1.1", device: "DISPATCH", under: "router ospf", line: "router-id 1.1.1.1", hint: "Set the router ID inside the routing process."},
    {type: "config", task: 3, text: "PUMP uses router ID 2.2.2.2", device: "PUMP", under: "router ospf", line: "router-id 2.2.2.2", hint: "Set the router ID inside the routing process."},
    {type: "config", task: 3, text: "DISPATCH sends no hellos toward its PC", device: "DISPATCH", under: "router ospf", line: "passive-interface GigabitEthernet0/0", hint: "Make the LAN port passive."},
    {type: "config", task: 3, text: "PUMP sends no hellos toward its PC", device: "PUMP", under: "router ospf", line: "passive-interface GigabitEthernet0/0", hint: "Make the LAN port passive."},
  ],
  checks: [
    {device: "DISPATCH", command: "show interfaces s0/1/0", expect: [/line protocol is up/i, /64000/, /hdlc/i], says: "The serial line protocol is up and DISPATCH uses HDLC at 64000 bits per second."},
    {device: "DISPATCH", command: "show ip ospf interface", expect: /Serial0\/1\/0.*point-to-point/, says: "OSPF treats the serial interface as point-to-point."},
    {device: "DISPATCH", command: "show ip ospf neighbor", expect: /2\.2\.2\.2\s+Full.*Serial0\/1\/0/, says: "PUMP is fully adjacent on the serial port."},
    {device: "DISPATCH", command: "show ip route", expect: /O\s+10\.19\.2\.0\/24 via 10\.19\.12\.2.*Serial0\/1\/0/, says: "DISPATCH learns the pump station LAN across the WAN."},
    {device: "PUMP", command: "show ip route", expect: /O\s+10\.19\.1\.0\/24 via 10\.19\.12\.1.*Serial0\/1\/0/, says: "PUMP learns the dispatch LAN across the WAN."},
    ping("DESK", "10.19.2.10", "The dispatch PC reaches the pump station PC."),
    ping("CONTROL", "10.19.1.10", "The pump station PC reaches the dispatch PC."),
  ],
  troubleshooting: [
    "If line protocol is down, check the clock rate on DISPATCH, matching HDLC encapsulation and that both serial ports are enabled.",
    "If the line is up but there is no neighbor, check that both serial addresses belong to 10.19.12.0/30 and that both routers include it in area 0.",
  ],
  further: ["Change encapsulation to PPP on one end, check line protocol, then match it on the other end and verify that connectivity returns."],
};
