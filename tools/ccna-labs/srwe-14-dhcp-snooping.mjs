import {ping, noPing} from "./lib.mjs";

export default {
  id: "srwe-14-dhcp-snooping",
  course: "SRWE",
  topic: "Switch security",
  covers: ["device-security", "tcpip-vulnerabilities"],
  title: "Filter DHCP replies and validate ARP",
  about: "Trust the authorised DHCP uplink and use its client bindings to check ARP.",
  minutes: 30,
  goal: "Keep a client on an authorised lease and verify that unbound ARP is dropped on access ports.",
  scenario: "A media workshop uses its router to lease addresses to workstations. The router, a second DHCP server, a DHCP client and a PC with a fixed address are cabled to one switch. The second server represents a device that was connected without the workshop's approval.",
  roles: {SW1: "Workshop switch", R1: "Authorised DHCP server", EXTRA: "Unapproved DHCP server", CLIENT: "DHCP workstation", FIXED: "Fixed-address test PC"},
  nodes: [
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "R1", kind: "router", model: "R2"},
    {name: "EXTRA", kind: "server", model: "SERVER"},
    {name: "CLIENT", kind: "host", model: "PC"},
    {name: "FIXED", kind: "host", model: "PC"},
  ],
  links: [
    ["R1:GigabitEthernet0/0", "SW1:GigabitEthernet0/1"],
    ["EXTRA:GigabitEthernet0", "SW1:FastEthernet0/2"],
    ["CLIENT:FastEthernet0", "SW1:FastEthernet0/1"],
    ["FIXED:FastEthernet0", "SW1:FastEthernet0/3"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address"],
    rows: [
      ["R1", "Gi0/0", "10.34.34.1/24"], ["EXTRA", "Gi0", "10.34.34.2/24"],
      ["CLIENT", "Fa0", "DHCP in 10.34.34.0/24"], ["FIXED", "Fa0", "10.34.34.50/24"],
    ],
  },
  tasks: [
    {title: "Set up both DHCP servers", text: "Address and enable the server-facing interfaces from the plan. On R1 create pool WORKSHOP with range 10.34.34.100 through 10.34.34.109 and gateway 10.34.34.1. On EXTRA create pool EXTRA with range 10.34.34.200 through 10.34.34.209 and gateway 10.34.34.2."},
    {title: "Filter DHCP replies", text: "Set the four cabled SW1 ports to access VLAN 34. Enable DHCP snooping globally and for VLAN 34. Trust DHCP replies only on Gi0/1, the link to R1. Turn off option 82 insertion for this LAN with `no ip dhcp snooping information option`."},
    {title: "Validate ARP in VLAN 34", text: "Enable dynamic ARP inspection for VLAN 34. Trust ARP on Gi0/1 because R1 uses a fixed address. Set CLIENT to DHCP and give FIXED its static address with no gateway."},
    {title: "Test the two controls", text: "Find CLIENT's lease and the dropped DHCP replies on SW1. Ping R1 from each PC and compare the results with the ARP inspection counters."},
  ],
  answer: {
    SW1: `
      interface range fa0/1-3,gi0/1
       switchport mode access
       switchport access vlan 34
      exit
      ip dhcp snooping
      ip dhcp snooping vlan 34
      no ip dhcp snooping information option
      ip arp inspection vlan 34
      interface gi0/1
       ip dhcp snooping trust
       ip arp inspection trust`,
    R1: `
      interface gi0/0
       ip address 10.34.34.1 255.255.255.0
       no shutdown
      exit
      ip dhcp pool WORKSHOP
       range 10.34.34.100 10.34.34.109
       default-router 10.34.34.1`,
    EXTRA: `
      interface GigabitEthernet0
       ip address 10.34.34.2 255.255.255.0
      exit
      ip dhcp pool EXTRA
       range 10.34.34.200 10.34.34.209
       default-router 10.34.34.2`,
    CLIENT: `
      interface FastEthernet0
       ip address dhcp`,
    FIXED: `
      interface FastEthernet0
       ip address 10.34.34.50 255.255.255.0`,
  },
  practice: [
    {type: "config", task: 2, text: "Only the link to R1 accepts DHCP replies", device: "SW1", under: "interface fa0/1, fa0/2, fa0/3", line: "ip dhcp snooping trust", absent: true, hint: "Check trust on each access port."},
    {type: "address", task: 4, text: "CLIENT got an address from R1's pool", device: "CLIENT", port: "fa0", dhcp: true, hint: "Snooping has to trust the port that leads to the real server."},
    {type: "ping", task: 4, text: "CLIENT can reach R1", from: "CLIENT", to: "10.34.34.1", hint: "Check which DHCP server answered."},
    {type: "ping", task: 4, text: "The PC with a typed-in address cannot reach R1", from: "FIXED", to: "10.34.34.1", reach: false, hint: "ARP inspection checks senders against the DHCP bindings."},
    {type: "config", task: 2, text: "SW1 runs DHCP snooping on VLAN 34", device: "SW1", line: "ip dhcp snooping vlan 34", hint: "Turn it on and name the VLAN."},
    {type: "config", task: 2, text: "The four cabled ports are in VLAN 34", device: "SW1", under: "interface fa0/1, fa0/2, fa0/3, g0/1", line: "switchport access vlan 34", hint: "Set the access VLAN."},
    {type: "config", task: 2, text: "The four cabled ports are access ports", device: "SW1", under: "interface fa0/1, fa0/2, fa0/3, g0/1", line: "switchport mode access", hint: "Set the mode."},
    {type: "config", task: 2, text: "Gi0/1 is trusted for DHCP replies", device: "SW1", under: "interface g0/1", line: "ip dhcp snooping trust", hint: "Trust the port to R1."},
    {type: "config", task: 2, text: "Option 82 insertion is off", device: "SW1", line: "no ip dhcp snooping information option", hint: "Turn it off for this LAN."},
    {type: "config", task: 3, text: "ARP inspection covers VLAN 34", device: "SW1", line: "ip arp inspection vlan 34", hint: "Turn it on for the VLAN."},
    {type: "config", task: 1, text: "EXTRA has its address pool", device: "EXTRA", under: "ip dhcp pool EXTRA", line: "range 10.34.34.200 10.34.34.209", hint: "Set the range in the pool."},
    {type: "config", task: 1, text: "R1 has its address pool", device: "R1", under: "ip dhcp pool WORKSHOP", line: "range 10.34.34.100 10.34.34.109", hint: "Set the range in the pool."},
    {type: "config", task: 1, text: "The pool on R1 gives out its gateway", device: "R1", under: "ip dhcp pool WORKSHOP", line: "default-router 10.34.34.1", hint: "Set the default router."},
    {type: "config", task: 1, text: "The pool on EXTRA gives out its gateway", device: "EXTRA", under: "ip dhcp pool EXTRA", line: "default-router 10.34.34.2", hint: "Set the default router."},
  ],
  checks: [
    ping("CLIENT", "10.34.34.1", "The client reaches R1 using its authorised lease."),
    noPing("FIXED", "10.34.34.1", "ARP inspection stops the unbound PC from resolving R1."),
    {device: "SW1", command: "show ip dhcp snooping", expect: [/^Gi0\/1\s+yes\s/m, /^Fa0\/2\s+no\s+unlimited\s+[1-9]\d*$/m], says: "Gi0/1 is trusted and snooping has dropped DHCP server traffic on Fa0/2.", sample: false},
    {device: "SW1", command: "show ip dhcp snooping binding", expect: /10\.34\.34\.100\s+\d+\s+dhcp-snooping\s+34\s+Fa0\/1/, says: "The binding for 10.34.34.100 belongs to VLAN 34 on the client port."},
    {device: "SW1", command: "show ip arp inspection", expect: [/inspection is on for VLAN 34/, /^34\s+[1-9]\d*\s+[1-9]\d*$/m], says: "For VLAN 34, both the forwarded and dropped ARP counters are above zero."},
  ],
  troubleshooting: ["If CLIENT gets no lease, check the server range and DHCP trust on Gi0/1. If the lease exists but the gateway fails, check the gateway port's ARP trust."],
  further: ["Switch FIXED Fa0 to DHCP and repeat its ping after confirming a new snooping binding."],
};
