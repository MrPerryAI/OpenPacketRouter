import {ping} from "./lib.mjs";

export default {
  id: "net-10-osi-layers",
  course: "NET",
  topic: "Network models",
  covers: ["osi-tcpip-layers", "tcpip-suite", "well-known-ports", "cli-tools"],
  title: "Find each layer of the OSI model in one request",
  about: "Send one request across a switch and a router and find the evidence for each layer, in Simulation mode and on the command line.",
  minutes: 40,
  goal: "Match the layers of the OSI and TCP/IP models to what a device shows: the link, the MAC address, the IP address, the port and the application.",
  scenario: "A PC asks a server for a name lookup and a file list. The request crosses a switch and a router. At each step a different layer decides what happens: the cable carries bits, the switch reads the MAC address, the router reads the IP address, the server reads the port and answers the application.",
  roles: {PC1: "Client PC", SW1: "Switch (Layer 2)", R1: "Router (Layer 3)", SRV: "Server (DNS and FTP)"},
  nodes: [
    {name: "PC1", kind: "host", model: "PC"},
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "R1", kind: "router", model: "R2"},
    {name: "SRV", kind: "server", model: "SERVER"},
  ],
  links: [
    ["PC1:FastEthernet0", "SW1:FastEthernet0/1"],
    ["SW1:GigabitEthernet0/1", "R1:GigabitEthernet0/0"],
    ["R1:GigabitEthernet0/1", "SRV:GigabitEthernet0"],
  ],
  plan: {
    columns: ["Device", "Interface", "IPv4 address", "Gateway"],
    rows: [
      ["PC1", "Fa0", "10.93.1.10/24", "10.93.1.1"],
      ["R1", "Gi0/0", "10.93.1.1/24", ""],
      ["R1", "Gi0/1", "10.93.2.1/24", ""],
      ["SRV", "Gi0", "10.93.2.10/24", "10.93.2.1"],
    ],
  },
  tasks: [
    {title: "Build the network", text: "Address the devices from the plan and bring up the router ports. On SRV start DNS with the name `files.lab.test` for 10.93.2.10, and start the FTP service with the user `lab` and password `osi93`. In Services, add a file named `readme.txt` under FTP."},
    {title: "Layer 1: the link", text: "On SW1 run `show interfaces status`. The ports that connect are up at a speed and duplex. A cable that is unplugged or shut down stops everything above it."},
    {title: "Layer 2: the MAC address", text: "Ping SRV from PC1, then run `show mac address-table` on SW1 and `show arp` on PC1. The switch forwards by MAC address, and the PC maps its gateway's IP address to a MAC address. The MAC address of SRV never reaches PC1: a router replaces the Ethernet header at each hop."},
    {title: "Layer 3: the IP address", text: "Run `show ip route` on R1 and `traceroute 10.93.2.10` on PC1. The router decides by IP address and TTL, and it appears as a hop; the switch does not."},
    {title: "Layers 4 and 7: the port and the application", text: "From PC1 run `nslookup files.lab.test 10.93.2.10` (DNS, UDP port 53) and `ftp 10.93.2.10 passive lab osi93 ls` (FTP, TCP port 21). The port number tells the server which program receives the data, and the application defines what the data means."},
    {title: "See it in a frame", text: "In Studio switch to Simulation mode, ping SRV from PC1 and step forward. Select a frame, choose Inspect frame, and read its Ethernet, IP and ICMP parts. Compare the frame leaving PC1 with the frame leaving R1: the MAC addresses change, the IP addresses stay the same. Then run a DNS lookup in Simulation mode and find the UDP port."},
  ],
  answer: {
    R1: `
      interface g0/0
       ip address 10.93.1.1 255.255.255.0
       no shutdown
      interface g0/1
       ip address 10.93.2.1 255.255.255.0
       no shutdown`,
    PC1: `
      interface fa0
       ip address 10.93.1.10 255.255.255.0
      ip default-gateway 10.93.1.1`,
    SRV: `
      interface gi0
       ip address 10.93.2.10 255.255.255.0
      ip default-gateway 10.93.2.1
      ip dns server
      ip host files.lab.test 10.93.2.10
      service ftp
      ftp user lab osi93
      ftp file readme.txt %22Layers%22`,
  },
  practice: [
    {type: "ping", task: 3, text: "PC1 can reach the server", from: "PC1", to: "10.93.2.10", hint: "Work up from the cables: ports, addresses, gateway."},
    {type: "lookup", task: 5, text: "PC1 can look up files.lab.test", from: "PC1", name: "files.lab.test", server: "10.93.2.10", hint: "The server needs the DNS service and a record."},
    {type: "connect", task: 5, text: "PC1 can connect to the file service", from: "PC1", to: "10.93.2.10", port: 21, hint: "Turn the file service on."},
    {type: "address", task: 1, text: "R1 g0/1 has its address", device: "R1", port: "g0/1", address: "10.93.2.1/24", hint: "Use the address in the plan."},
    {type: "config", task: 1, text: "SRV has the FTP user lab", device: "SRV", line: "ftp user lab osi93", exact: true, hint: "Add the account."},
    {type: "file", task: 1, text: "SRV publishes readme.txt", device: "SRV", name: "readme.txt", hint: "Publish the file on SRV."},
  ],
  checks: [
    {device: "SW1", command: "show interfaces status", expect: [/Fa0\/1\s+connected/, /Gi0\/1\s+connected/], says: "Layer 1: both used ports are connected.", sample: false},
    ping("PC1", "10.93.2.10", "Layers 1 to 3 work end to end."),
    {device: "SW1", command: "show mac address-table", expect: [/FastEthernet0\/1/, /GigabitEthernet0\/1/], says: "Layer 2: the switch learned one MAC address on the PC's port and the router's MAC address on the uplink."},
    {device: "PC1", command: "show arp", expect: /10\.93\.1\.1\s+[\da-f:]{17}/, reject: /10\.93\.2\.10/, says: "Layer 2: the PC knows only its gateway's MAC address, not the server's. In the State column, `reachable` means the gateway answered recently and `stale` means it has not; the PC still uses it."},
    {device: "PC1", command: "traceroute 10.93.2.10", expect: [/^\s*1\s+10\.93\.1\.1\b/m, /^\s*2\s+10\.93\.2\.10\b/m], says: "Layer 3: the router is hop 1 and the server is hop 2. The switch is not a hop."},
    {device: "R1", command: "show ip route", expect: [/C\s+10\.93\.1\.0\/24/, /C\s+10\.93\.2\.0\/24/], says: "Layer 3: R1 holds a connected route for each subnet."},
    {device: "PC1", command: "nslookup files.lab.test 10.93.2.10", expect: "Address: 10.93.2.10", says: "Layers 4 and 7: DNS answers over UDP port 53."},
    {device: "PC1", command: "ftp 10.93.2.10 passive lab osi93 ls", expect: "readme.txt", says: "Layers 4 and 7: FTP lists the files over TCP port 21."},
  ],
  troubleshooting: [
    "If the MAC table on SW1 is empty, run the ping first: a switch learns addresses from the frames it sees.",
    "If traceroute shows the server as hop 1, the router is missing from the path: check the cabling and the gateway.",
  ],
  further: ["Fill in a table with the rows Application, Transport, Network, Data link and Physical, and write the evidence you found for each next to the command that showed it."],
};
