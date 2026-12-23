export default {
  id: "net-26-internet-connections",
  course: "NET",
  topic: "Internet connections",
  covers: ["wan-technologies"],
  title: "Connect a home and a branch to a provider",
  about: "Compare a DSL line and a cable line to the same server, and fix a home router that cannot sign in.",
  minutes: 30,
  goal: "Get both sites to the provider's server, then compare how fast each connection is. The line speeds and delays are a simplified model of real lines.",
  scenario: "A home and a small branch office buy internet service from the same provider. The home uses a DSL modem on its telephone line and must sign in with PPPoE. The branch uses a cable modem on the coaxial cable and is given an address by DHCP. The home router was set up by someone who mistyped something, and the branch router has not been set up at all.",
  roles: {HOME: "Home router", DSL: "DSL modem, 3000 m from the provider", "HOME-PC": "PC at home", BRANCH: "Branch router", CM: "Cable modem", "BR-PC": "PC at the branch", ISP: "Provider's access network", ISPR: "Provider's router", SRV: "Server on the internet"},
  nodes: [
    {name: "HOME-PC", kind: "host", model: "PC"},
    {name: "HOME", kind: "router", model: "R2"},
    {name: "DSL", kind: "modem", model: "DSL-MODEM"},
    {name: "BR-PC", kind: "host", model: "PC"},
    {name: "BRANCH", kind: "router", model: "R2"},
    {name: "CM", kind: "modem", model: "CABLE-MODEM"},
    {name: "ISP", kind: "cloud", model: "ISP"},
    {name: "ISPR", kind: "router", model: "R2"},
    {name: "SRV", kind: "server", model: "SERVER"},
  ],
  links: [
    ["HOME-PC:FastEthernet0", "HOME:GigabitEthernet0/0"],
    ["HOME:GigabitEthernet0/1", "DSL:Ethernet0"],
    ["DSL:Line0", "ISP:Phone1", 1, {length: 3000}],
    ["BR-PC:FastEthernet0", "BRANCH:GigabitEthernet0/0"],
    ["BRANCH:GigabitEthernet0/1", "CM:Ethernet0"],
    ["CM:Line0", "ISP:Coax1"],
    ["ISP:Uplink1", "ISPR:GigabitEthernet0/0"],
    ["ISPR:GigabitEthernet0/1", "SRV:GigabitEthernet0"],
  ],
  layout: {"HOME-PC": {x: 80, y: 100}, HOME: {x: 230, y: 100}, DSL: {x: 380, y: 100}, "BR-PC": {x: 80, y: 320}, BRANCH: {x: 230, y: 320}, CM: {x: 380, y: 320}, ISP: {x: 540, y: 210}, ISPR: {x: 690, y: 210}, SRV: {x: 840, y: 210}},
  plan: {
    columns: ["Device", "Interface", "IPv4 address", "Note"],
    rows: [["HOME", "Gi0/0", "192.168.1.1/24", "inside"], ["HOME", "Dialer1", "from the provider", "PPPoE, user home, password Maple-Drive-7"],
      ["HOME-PC", "Fa0", "192.168.1.10/24", "gateway 192.168.1.1"], ["BRANCH", "Gi0/0", "192.168.2.1/24", "inside"], ["BRANCH", "Gi0/1", "from the provider", "DHCP"],
      ["BR-PC", "Fa0", "192.168.2.10/24", "gateway 192.168.2.1"], ["SRV", "Gi0", "198.51.100.10/24", "gateway 198.51.100.1"]],
  },
  start: {
    ISPR: `
      hostname ISPR
      interface g0/0
       ip address 100.64.0.1 255.255.255.0
       pppoe-server address 203.0.113.1 pool 203.0.113.100 203.0.113.150
       pppoe-server authentication chap
       pppoe-server user home password Maple-Drive-7
       no shutdown
      interface g0/1
       ip address 198.51.100.1 255.255.255.0
       no shutdown
       exit
      ip dhcp pool CABLE
       network 100.64.0.0 255.255.255.0
       default-router 100.64.0.1
       exit`,
    SRV: `
      interface g0
       ip address 198.51.100.10 255.255.255.0
       exit
      ip default-gateway 198.51.100.1`,
    HOME: `
      hostname HOME
      interface g0/0
       ip address 192.168.1.1 255.255.255.0
       ip nat inside
       no shutdown
      interface g0/1
       pppoe enable
       pppoe-client dial-pool-number 1
       no shutdown
      interface dialer 1
       ip address negotiated
       mtu 1492
       encapsulation ppp
       dialer pool 1
       ppp chap hostname home
       ppp chap password Maple-Drive-1
       ip nat outside
       exit
      access-list 1 permit 192.168.1.0 0.0.0.255
      ip nat inside source list 1 interface dialer 1 overload
      ip route 0.0.0.0 0.0.0.0 dialer 1`,
    "HOME-PC": `
      interface fa0
       ip address 192.168.1.10 255.255.255.0
       exit
      ip default-gateway 192.168.1.1`,
    BRANCH: `
      hostname BRANCH
      interface g0/0
       ip address 192.168.2.1 255.255.255.0
       no shutdown
       exit`,
    "BR-PC": `
      interface fa0
       ip address 192.168.2.10 255.255.255.0
       exit
      ip default-gateway 192.168.2.1`,
  },
  faults: ["HOME signs in with the wrong CHAP password", "BRANCH has no configuration toward the provider"],
  tasks: [
    {title: "Trace both paths", text: "Follow the cables from each PC to the server. Say what kind of cable and connector leaves each modem (select the cable to see them)."},
    {title: "Find out why home is offline", text: "On HOME run `show pppoe session` and `show ip interface brief`. Read what the session says.", hint: "The provider checks the name and the password."},
    {title: "Fix the home router", text: "On the Dialer1 interface of HOME, set the CHAP password from the table. Then run `show pppoe session` again and ping 198.51.100.10 from HOME-PC.", hint: "interface dialer 1, then ppp chap password."},
    {title: "Set up the branch", text: "On BRANCH, make Gi0/1 take its address by DHCP, translate the inside network to that address (NAT overload: Gi0/0 is the inside, Gi0/1 the outside) and turn the port on.", hint: "ip nat inside on g0/0, ip nat outside and ip address dhcp on g0/1; access-list 1 permit 192.168.2.0 0.0.0.255; ip nat inside source list 1 interface g0/1 overload."},
    {title: "Compare the two connections", text: "From HOME-PC and then from BR-PC run `speedtest 198.51.100.10`. Write down download, upload and delay for each, and say which you would choose for a branch that sends large files to head office.", hint: "Upload matters for sending."},
    {title: "Look at the packet size limit", text: "From HOME-PC and from BR-PC run `ping 198.51.100.10 size 1472 df-bit`. One works and one does not. Say why PPPoE leaves less room.", hint: "PPPoE and PPP put 8 bytes in front of every packet."},
  ],
  answer: {
    HOME: `
      interface dialer 1
       ppp chap password Maple-Drive-7`,
    BRANCH: `
      interface g0/0
       ip nat inside
      interface g0/1
       ip address dhcp
       ip nat outside
       no shutdown
       exit
      access-list 1 permit 192.168.2.0 0.0.0.255
      ip nat inside source list 1 interface g0/1 overload`,
  },
  practice: [
    {type: "address", task: 3, text: "HOME's dialer has an address from the provider", device: "HOME", port: "Dialer1", hint: "Look at show pppoe session."},
    {type: "ping", task: 3, text: "The home PC reaches the server", from: "HOME-PC", to: "198.51.100.10", hint: "The dialer must be up."},
    {type: "address", task: 4, text: "BRANCH Gi0/1 has an address by DHCP", device: "BRANCH", port: "g0/1", dhcp: true, hint: "ip address dhcp, and turn the port on."},
    {type: "ping", task: 4, text: "The branch PC reaches the server", from: "BR-PC", to: "198.51.100.10", hint: "Check NAT on both of BRANCH's ports."},
    {type: "speed", task: 5, text: "The home connection downloads at its line speed", from: "HOME-PC", to: "198.51.100.10", down: 5, hint: "The home PC must reach the server."},
    {type: "speed", task: 5, text: "The branch connection downloads faster than the home one can", from: "BR-PC", to: "198.51.100.10", down: 20, hint: "The branch PC must reach the server."},
  ],
  checks: [
    {device: "HOME", command: "show pppoe session", expect: /Dialer1 over GigabitEthernet0\/1: up/, says: "The session is up, with an address from the provider."},
    {device: "HOME-PC", command: "ping 198.51.100.10", expect: /4 answered/, says: "The home PC reaches the server."},
    {device: "BR-PC", command: "ping 198.51.100.10", expect: /4 answered/, says: "The branch PC reaches the server."},
    {device: "HOME-PC", command: "speedtest 198.51.100.10", expect: /Download:.*Mb\/s/, says: "The download and upload speeds of the DSL line. Upload is much slower than download."},
    {device: "BR-PC", command: "speedtest 198.51.100.10", expect: /Download:.*Mb\/s/, says: "The cable line is faster in both directions and answers sooner."},
    {device: "HOME-PC", command: "ping 198.51.100.10 size 1472 df-bit", expect: /fragmentation needed/, says: "A packet of 1500 bytes does not fit through PPPoE."},
    {device: "BR-PC", command: "ping 198.51.100.10 size 1472 df-bit", expect: /4 answered/, says: "The same packet fits over the cable line."},
  ],
  troubleshooting: [
    "On HOME, if `show pppoe session` says the provider did not answer, check the cables from HOME through the DSL modem, and the modem's lights.",
    "If the branch port has no address, turn it on with `no shutdown` and wait a few seconds.",
    "If a PC reaches its own router but not the server, look at NAT: the inside port, the outside port and the access list.",
  ],
  further: ["Open the DSL modem and turn on \"A telephone shares this line\" without a filter. Watch the Line light and the session, then add the filter.", "Change the DSL line's length to 5000 m and run the speed test again."],
};
