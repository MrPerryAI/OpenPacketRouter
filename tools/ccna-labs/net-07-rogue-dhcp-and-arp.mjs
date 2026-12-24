import {ping, noPing} from "./lib.mjs";

export default {
  id: "net-07-rogue-dhcp-and-arp",
  course: "NET",
  topic: "Network attacks and defences",
  covers: ["tcpip-vulnerabilities", "device-security", "addressing-schemes"],
  title: "Stop a rogue DHCP server and a false gateway claim",
  about: "A new PC is plugged into a switch that has two DHCP servers and a device claiming the router's address. Switch features block both.",
  minutes: 40,
  goal: "See why DHCP and ARP trust every answer by default, and use DHCP snooping and ARP inspection to trust only the right ports.",
  scenario: "A workshop switch joins the real router R1, an unapproved server ROGUE that also answers DHCP, a PC named SPOOF that was given the router's address 10.90.9.1, and a new PC named VICTIM. DHCP and ARP have no login: a client takes the first answer it hears. The switch is cabled and has VLAN 90 on every port, but no protection.",
  roles: {SW1: "Workshop switch", R1: "Real router and DHCP server", ROGUE: "Unapproved DHCP server", SPOOF: "Device using the router's address", VICTIM: "New PC, gets its address by DHCP"},
  nodes: [
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "R1", kind: "router", model: "R2"},
    {name: "ROGUE", kind: "server", model: "SERVER"},
    {name: "SPOOF", kind: "host", model: "PC"},
    {name: "VICTIM", kind: "host", model: "PC"},
  ],
  links: [
    ["R1:GigabitEthernet0/0", "SW1:GigabitEthernet0/1"],
    ["ROGUE:GigabitEthernet0", "SW1:FastEthernet0/2"],
    ["SPOOF:FastEthernet0", "SW1:FastEthernet0/3"],
    ["VICTIM:FastEthernet0", "SW1:FastEthernet0/1"],
  ],
  plan: {
    columns: ["Device", "Port", "Address", "Role"],
    rows: [
      ["R1", "Gi0/0 to SW1 Gi0/1", "10.90.9.1/24", "real gateway; leases 10.90.9.100 to .109"],
      ["ROGUE", "Gi0 to SW1 Fa0/2", "10.90.9.66/24", "leases 10.90.9.200 to .209 with itself as gateway"],
      ["SPOOF", "Fa0 to SW1 Fa0/3", "10.90.9.1/24", "uses the router's address"],
      ["VICTIM", "Fa0 to SW1 Fa0/1", "DHCP", "new PC"],
    ],
  },
  start: {
    SW1: `
      hostname SW1
      vlan 90
      exit
      interface range fa0/1-3,gi0/1
       switchport mode access
       switchport access vlan 90`,
    R1: `
      hostname R1
      interface gi0/0
       ip address 10.90.9.1 255.255.255.0
       no shutdown
      exit
      ip dhcp pool REAL
       range 10.90.9.100 10.90.9.109
       default-router 10.90.9.1`,
    ROGUE: `
      interface gi0
       ip address 10.90.9.66 255.255.255.0
      exit
      ip dhcp pool FAKE
       range 10.90.9.200 10.90.9.209
       default-router 10.90.9.66`,
    SPOOF: `
      interface fa0
       ip address 10.90.9.1 255.255.255.0`,
  },
  faults: [
    "SW1 does not restrict which port may answer DHCP, so ROGUE can lease addresses.",
    "SW1 does not check ARP, so SPOOF can use the router's address without any record of a lease for it.",
  ],
  tasks: [
    {title: "See the attack", text: "On VICTIM set the interface to DHCP and run `ipconfig /all`. Note the address, gateway and DHCP server. Compare them with the plan: a lease from 10.90.9.66 sends VICTIM's traffic to ROGUE."},
    {title: "Trust only the router port", text: "On SW1 turn on DHCP snooping globally and for VLAN 90. Trust the port to R1, Gi0/1. Turn off option 82 insertion with `no ip dhcp snooping information option`, because the router in this lab does not read it. Snooping drops DHCP server replies that arrive on a port that is not trusted, and it records every lease it sees as a binding of address, MAC address and port."},
    {title: "Check ARP against the bindings", text: "Turn on dynamic ARP inspection for VLAN 90 and trust Gi0/1. Inspection drops an ARP message whose address and MAC do not match a binding, so a device that has no lease cannot announce the router's address."},
    {title: "Renew and test", text: "On VICTIM run `ipconfig /release` and `ipconfig /renew`. The lease should now come from R1. Then ping R1 from VICTIM and ping VICTIM from SPOOF. SPOOF's ARP messages count as drops in `show ip arp inspection` on SW1."},
  ],
  answer: {
    SW1: `
      ip dhcp snooping
      ip dhcp snooping vlan 90
      no ip dhcp snooping information option
      ip arp inspection vlan 90
      interface gi0/1
       ip dhcp snooping trust
       ip arp inspection trust`,
    VICTIM: `
      interface fa0
       ip address dhcp`,
  },
  practice: [
    {type: "address", task: 4, text: "VICTIM has an address from DHCP", device: "VICTIM", dhcp: true, port: "fa0", hint: "The PC has to ask for an address."},
    {type: "route", task: 4, text: "VICTIM's gateway is the real router", device: "VICTIM", prefix: "0.0.0.0/0", via: "10.90.9.1", hint: "Only the port to the real server should be trusted."},
    {type: "ping", task: 4, text: "VICTIM can reach the router", from: "VICTIM", to: "10.90.9.1", hint: "Inspection needs a binding, which the PC gets with its lease."},
    {type: "ping", task: 4, text: "SPOOF cannot reach VICTIM", from: "SPOOF", to: "VICTIM", reach: false, hint: "Check the ARP messages on that VLAN."},
    {type: "config", task: 3, text: "SW1 checks ARP on VLAN 90", device: "SW1", line: "ip arp inspection vlan 90", hint: "Turn inspection on for the VLAN."},
    {type: "config", task: 2, text: "DHCP snooping covers VLAN 90", device: "SW1", line: "ip dhcp snooping vlan 90", hint: "Turn it on for the VLAN too."},
    {type: "config", task: 2, text: "Gi0/1 is trusted for DHCP", device: "SW1", under: "interface g0/1", line: "ip dhcp snooping trust", hint: "Trust the port to R1."},
  ],
  checks: [
    {device: "VICTIM", command: "ipconfig /all", expect: [/IPv4 address \.+ 10\.90\.9\.10\d\b/, /Default gateway \.+ 10\.90\.9\.1\b/, /DHCP server \.+ 10\.90\.9\.1\b/], says: "VICTIM's lease comes from R1: an address in 10.90.9.100 to .109 and the real gateway."},
    {device: "SW1", command: "show ip dhcp snooping", expect: [/^Gi0\/1\s+yes\s/m, /^Fa0\/2\s+no\s+unlimited\s+[1-9]\d*$/m], says: "Gi0/1 is trusted and snooping has dropped server replies that came in on Fa0/2.", sample: false},
    {device: "SW1", command: "show ip dhcp snooping binding", expect: /10\.90\.9\.10\d\s+\d+\s+dhcp-snooping\s+90\s+Fa0\/1/, says: "SW1 recorded VICTIM's lease on Fa0/1."},
    ping("VICTIM", "10.90.9.1", "VICTIM reaches the real router."),
    noPing("SPOOF", "10.90.9.100", "SPOOF sends ARP messages for VICTIM (10.90.9.100) and gets no answer. The counter in the next check shows what inspection did with them."),
    {device: "SW1", command: "show ip arp inspection", expect: [/inspection is on for VLAN 90/, /^90\s+[1-9]\d*\s+[1-9]\d*$/m], says: "For VLAN 90 the dropped ARP counter is above zero.", sample: false},
  ],
  troubleshooting: [
    "If VICTIM still leases from 10.90.9.66, check that snooping is on for VLAN 90 and that only Gi0/1 is trusted, then run `ipconfig /release` and `ipconfig /renew` again.",
    "If VICTIM gets no lease, check that Gi0/1 is trusted: without it, the replies from R1 are dropped too.",
  ],
  further: ["Move the real router to Fa0/2 and ROGUE to Gi0/1 on SW1 and explain what changes. Which port does snooping now trust?"],
};
