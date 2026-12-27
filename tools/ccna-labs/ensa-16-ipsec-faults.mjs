import {ping} from "./lib.mjs";

const VPN = "Both routers are set up for one matching VPN on their links to the provider";
const VPN_HINT = "Compare show running-config on BRANCH and HQ. Use HQ as the reference. Compare the Diffie-Hellman number and the shared key character by character.";

export default {
  id: "ensa-16-ipsec-faults",
  course: "ENSA",
  topic: "Troubleshooting",
  covers: ["encryption", "access-security", "wan-technologies", "troubleshooting-methodology"],
  faultFinding: true,
  title: "Repair a broken IPsec VPN",
  about: "Two offices should be joined by an encrypted link. Five faults stop it.",
  minutes: 50,
  goal: "Use the state of the negotiation, the packet counters and debug output to find each fault, and prove each fix.",
  scenario: "Use HQ as the reference for the agreed phase 1 settings. The IPsec VPN between the head office and a branch was set up in a hurry and has never carried a packet. Both offices use NAT to reach the internet, and that must keep working. All cables and addresses are correct. The simulator shows the negotiation and the packet sizes of real IPsec, but it does not actually encrypt anything.",
  roles: {HQ: "Head office router", ISP: "Provider router", BRANCH: "Branch router", HPC: "Head office PC", BPC: "Branch PC"},
  nodes: [
    {name: "HQ", kind: "router", model: "R2"},
    {name: "ISP", kind: "router", model: "R2"},
    {name: "BRANCH", kind: "router", model: "R2"},
    {name: "HPC", kind: "host", model: "PC"},
    {name: "BPC", kind: "host", model: "PC"},
  ],
  links: [
    ["HPC:FastEthernet0", "HQ:GigabitEthernet0/0"],
    ["HQ:GigabitEthernet0/1", "ISP:GigabitEthernet0/0"],
    ["ISP:GigabitEthernet0/1", "BRANCH:GigabitEthernet0/1"],
    ["BRANCH:GigabitEthernet0/0", "BPC:FastEthernet0"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address", "Default gateway"],
    rows: [
      ["HQ", "Gi0/0", "10.16.1.1/24", ""],
      ["HQ", "Gi0/1", "203.0.113.1/30", "203.0.113.2"],
      ["ISP", "Gi0/0", "203.0.113.2/30", ""],
      ["ISP", "Gi0/1", "198.51.100.2/30", ""],
      ["BRANCH", "Gi0/1", "198.51.100.1/30", "198.51.100.2"],
      ["BRANCH", "Gi0/0", "10.16.2.1/24", ""],
      ["HPC", "Fa0", "10.16.1.10/24", "10.16.1.1"],
      ["BPC", "Fa0", "10.16.2.10/24", "10.16.2.1"],
    ],
  },
  start: {
    HQ: `
      hostname HQ
      interface g0/0
       ip address 10.16.1.1 255.255.255.0
       ip nat inside
       no shutdown
      interface g0/1
       ip address 203.0.113.1 255.255.255.252
       ip nat outside
       no shutdown
      exit
      ip route 0.0.0.0 0.0.0.0 203.0.113.2
      access-list 101 permit ip 10.16.1.0 0.0.0.255 any
      ip nat inside source list 101 interface g0/1 overload
      crypto isakmp policy 10
       encryption aes 256
       hash sha256
       authentication pre-share
       group 14
       exit
      crypto isakmp key Office-Link-16 address 198.51.100.1
      crypto ipsec transform-set SITE esp-aes 256 esp-sha256-hmac
       exit
      access-list 110 permit ip 10.16.1.0 0.0.0.255 10.16.2.0 0.0.0.255
      crypto map VPN 10 ipsec-isakmp
       set peer 198.51.100.1
       set transform-set SITE
       match address 110
       exit
      interface g0/1
       crypto map VPN`,
    ISP: `
      hostname ISP
      interface g0/0
       ip address 203.0.113.2 255.255.255.252
       no shutdown
      interface g0/1
       ip address 198.51.100.2 255.255.255.252
       no shutdown`,
    BRANCH: `
      hostname BRANCH
      interface g0/0
       ip address 10.16.2.1 255.255.255.0
       ip nat inside
       no shutdown
      interface g0/1
       ip address 198.51.100.1 255.255.255.252
       ip nat outside
       no shutdown
      exit
      ip route 0.0.0.0 0.0.0.0 198.51.100.2
      access-list 101 deny ip 10.16.2.0 0.0.0.255 10.16.1.0 0.0.0.255
      access-list 101 permit ip 10.16.2.0 0.0.0.255 any
      ip nat inside source list 101 interface g0/1 overload
      crypto isakmp policy 10
       encryption aes 256
       hash sha256
       authentication pre-share
       group 5
       exit
      crypto isakmp key Office-Link-61 address 203.0.113.1
      crypto ipsec transform-set SITE esp-aes 256 esp-sha256-hmac
       exit
      access-list 110 permit ip 10.16.2.0 0.0.0.255 10.16.11.0 0.0.0.255
      crypto map VPN 10 ipsec-isakmp
       set peer 203.0.113.1
       set transform-set SITE
       match address 110
       exit
      interface g0/0
       crypto map VPN`,
    HPC: `
      interface fa0
       ip address 10.16.1.10 255.255.255.0
      ip default-gateway 10.16.1.1`,
    BPC: `
      interface fa0
       ip address 10.16.2.10 255.255.255.0
      ip default-gateway 10.16.2.1`,
  },
  faults: [
    "BRANCH has its crypto map on the LAN interface Gi0/0 instead of the provider-facing Gi0/1.",
    "HQ's NAT list 101 translates packets for the branch, so they no longer match the crypto access list.",
    "BRANCH's ISAKMP policy uses group 5 and HQ's uses group 14.",
    "The two routers have different pre-shared keys. The key both should use is Office-Link-16.",
    "BRANCH's access list 110 names 10.16.11.0/24, so it is not the mirror image of HQ's list.",
  ],
  tasks: [
    {title: "Start a conversation", text: "Ping from HPC to BPC and from BPC to HPC. Then run `show crypto isakmp sa` and `show crypto ipsec sa` on both routers. Does either router start to negotiate? A router starts only when a packet the tunnel should protect leaves through an interface that has the crypto map. Check on each router that this can happen.", hint: "On each router, compare `show crypto map` with `show ip route`: by which interface does a packet for the other office leave?"},
    {title: "Watch HQ's packets leave", text: "Ping BPC from HPC. On HQ compare `show ip nat translations` and `show access-lists` before and after the ping. Which rules counted that packet? Change what is needed so the tunnel can take it, and leave internet traffic working.", hint: "Compare the source address the packet leaves with and the addresses the crypto access list names."},
    {title: "Read the state of phase 1", text: "Turn on `debug crypto isakmp` on BRANCH with `terminal monitor`, ping again, and read what BRANCH says. Which policy settings must match for the exchange to begin?"},
    {title: "Read it again", text: "Ping again. How far does the negotiation get now? Compare how each router proves its identity to its peer."},
    {title: "Check phase 2", text: "`show crypto isakmp sa` now says QM_IDLE, but the PCs still cannot talk. Use `debug crypto ipsec` and compare `show access-lists` on both routers."},
    {title: "Prove it", text: "Ping in both directions, then show that the counters in `show crypto ipsec sa` rise, and that HPC still reaches 203.0.113.2 through NAT. For each fault write the symptom, the command that showed it and the command that fixed it."},
  ],
  answer: {
    BRANCH: `
      interface g0/0
       no crypto map VPN
      interface g0/1
       crypto map VPN
      crypto isakmp policy 10
       group 14
       exit
      no crypto isakmp key Office-Link-61 address 203.0.113.1
      crypto isakmp key Office-Link-16 address 203.0.113.1
      no access-list 110
      access-list 110 permit ip 10.16.2.0 0.0.0.255 10.16.1.0 0.0.0.255`,
    HQ: `
      ip access-list extended 101
       5 deny ip 10.16.1.0/24 10.16.2.0/24`,
  },
  practice: [
    {type: "config", task: 1, text: VPN, device: "BRANCH", under: "interface g0/1", line: "crypto map VPN", hint: VPN_HINT},
    {type: "config", task: 1, text: VPN, device: "BRANCH", under: "interface g0/0", line: "crypto map", absent: true, hint: VPN_HINT},
    {type: "config", task: 1, text: VPN, device: "HQ", under: "interface g0/1", line: "crypto map VPN", hint: VPN_HINT},
    {type: "config", task: 3, text: VPN, device: "BRANCH", under: "crypto isakmp policy 10", line: "group 14", hint: VPN_HINT},
    {type: "config", task: 4, text: VPN, device: "BRANCH", line: "crypto isakmp key Office-Link-16 address 203.0.113.1", hint: VPN_HINT},
    {type: "config", task: 5, text: VPN, device: "BRANCH", line: "access-list 110 permit ip 10.16.2.0 0.0.0.255 10.16.11.0 0.0.0.255", absent: true, hint: VPN_HINT},
    {type: "ping", task: 2, text: "Both offices still reach the provider", from: "HPC", to: "203.0.113.2", hint: "The rest of each office's traffic must still be translated."},
    {type: "ping", task: 2, text: "Both offices still reach the provider", from: "BPC", to: "198.51.100.2", hint: "The rest of each office's traffic must still be translated."},
    {type: "ping", task: 5, text: "HPC can reach BPC through the tunnel", from: "HPC", to: "10.16.2.10", hint: "Fix one thing, ping again, and read the state again."},
    {type: "ping", task: 6, text: "BPC can reach HPC through the tunnel", from: "BPC", to: "10.16.1.10", hint: "Fix one thing, ping again, and read the state again."},
  ],
  checks: [
    ping("HPC", "10.16.2.10", "The head office PC reaches the branch PC."),
    ping("BPC", "10.16.1.10", "The branch PC reaches the head office PC."),
    {device: "BRANCH", command: "show crypto map", expect: /Interfaces using map VPN: GigabitEthernet0\/1/, says: "BRANCH's crypto map is applied as the design needs."},
    {device: "HQ", command: "show access-lists", expect: /deny ip 10\.16\.1\.0 0\.0\.0\.255 10\.16\.2\.0 0\.0\.0\.255[\s\S]*permit ip 10\.16\.1\.0 0\.0\.0\.255 any/, says: "HQ's access lists treat each kind of traffic as the design needs."},
    {device: "HQ", command: "show crypto isakmp sa", expect: /QM_IDLE\s+\d+\s+ACTIVE/, says: "Phase 1 is up."},
    {device: "HQ", command: "show crypto ipsec sa", expect: [/#pkts encaps: [1-9]\d*, #pkts decaps: [1-9]/, /outbound ESP SPI/], says: "Traffic between the offices is being encrypted and decrypted."},
    {device: "HQ", command: "show running-config", expect: /ip nat inside source list 101 interface GigabitEthernet0\/1 overload/, says: "HQ still translates internet traffic with NAT."},
  ],
  troubleshooting: [
    "Fix one thing, ping again, and read the state again. A later fault shows only after the earlier ones are gone.",
    "An old failed negotiation stays listed for a minute as ACTIVE (deleted). `clear crypto isakmp` removes it.",
  ],
  further: ["Break the link again with a transform set that differs on one router, and compare what you see with your earlier observations."],
};
