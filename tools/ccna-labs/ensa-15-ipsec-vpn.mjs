import {ping} from "./lib.mjs";

export default {
  id: "ensa-15-ipsec-vpn",
  course: "ENSA",
  topic: "Site-to-site VPN",
  covers: ["encryption", "access-security", "wan-technologies"],
  title: "Encrypt the link between two offices with IPsec",
  about: "Build an IPsec site-to-site VPN across a provider network, keep NAT out of its way, and watch the packets change.",
  minutes: 45,
  goal: "Protect the traffic between two office LANs so that the provider can carry it but not read it.",
  scenario: "The head office and a branch each have a router connected to the same internet provider. Both offices use NAT to reach the internet. Traffic between the two offices must now cross the provider encrypted. The simulator shows the negotiation and the packet sizes of real IPsec, but it does not actually encrypt anything.",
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
      ["HQ", "Gi0/0", "10.15.1.1/24", ""],
      ["HQ", "Gi0/1", "203.0.113.1/30", "203.0.113.2"],
      ["ISP", "Gi0/0", "203.0.113.2/30", ""],
      ["ISP", "Gi0/1", "198.51.100.2/30", ""],
      ["BRANCH", "Gi0/1", "198.51.100.1/30", "198.51.100.2"],
      ["BRANCH", "Gi0/0", "10.15.2.1/24", ""],
      ["HPC", "Fa0", "10.15.1.10/24", "10.15.1.1"],
      ["BPC", "Fa0", "10.15.2.10/24", "10.15.2.1"],
    ],
  },
  tasks: [
    {title: "Address the network", text: "Give every cabled interface and both PCs their addresses from the plan, and bring up the router interfaces. Add a default route to the provider on HQ and on BRANCH."},
    {title: "Give each office internet access", text: "On each office router, translate the office LAN to the address of the provider-facing interface. Use extended access list 101 to say which packets are translated. It must not translate packets that go to the other office, so deny those first and then permit the rest of the LAN.", hint: "`access-list 101 deny ip` (this LAN) (other LAN), then `access-list 101 permit ip` (this LAN) `any`, then `ip nat inside source list 101 interface g0/1 overload`. Mark the interfaces with `ip nat inside` and `ip nat outside`."},
    {title: "Agree how to protect the negotiation", text: "On both office routers create ISAKMP policy 10 with AES 256, SHA-256, a pre-shared key and group 14. Then give each router the key `Office-Link-15` for the address of the other router.", hint: "`crypto isakmp policy 10`, then `encryption aes 256`, `hash sha256`, `authentication pre-share` and `group 14`. The key: `crypto isakmp key ... address ...`."},
    {title: "Say how to protect the data, and which data", text: "On each router create transform set SITE with `esp-aes 256` and `esp-sha256-hmac`. Make access list 110 permit traffic from this office's LAN to the other office's LAN. The two routers' lists must be mirror images of each other."},
    {title: "Put it together and apply it", text: "Create crypto map VPN, entry 10, with the other router as peer, your transform set and list 110. Apply the map to the interface that faces the provider.", hint: "`crypto map VPN 10 ipsec-isakmp`, then `set peer`, `set transform-set SITE` and `match address 110`. On the interface: `crypto map VPN`."},
    {title: "Bring the tunnel up", text: "Ping from HPC to BPC. The first packet is lost while the routers negotiate. Then check `show crypto isakmp sa` and `show crypto ipsec sa` on HQ and compare the packet counters after another ping."},
    {title: "Look at what the provider sees", text: "Open a packet on a cable next to the provider. Find the outer addresses and the ESP header. Look for the PCs' addresses, and explain where they went. Then ping 203.0.113.2 from HPC and compare: which list sent this packet through NAT instead?"},
  ],
  answer: {
    ISP: `
      interface g0/0
       ip address 203.0.113.2 255.255.255.252
       no shutdown
      interface g0/1
       ip address 198.51.100.2 255.255.255.252
       no shutdown`,
    HQ: `
      interface g0/0
       ip address 10.15.1.1 255.255.255.0
       ip nat inside
       no shutdown
      interface g0/1
       ip address 203.0.113.1 255.255.255.252
       ip nat outside
       no shutdown
      exit
      ip route 0.0.0.0 0.0.0.0 203.0.113.2
      access-list 101 deny ip 10.15.1.0 0.0.0.255 10.15.2.0 0.0.0.255
      access-list 101 permit ip 10.15.1.0 0.0.0.255 any
      ip nat inside source list 101 interface g0/1 overload
      crypto isakmp policy 10
       encryption aes 256
       hash sha256
       authentication pre-share
       group 14
       exit
      crypto isakmp key Office-Link-15 address 198.51.100.1
      crypto ipsec transform-set SITE esp-aes 256 esp-sha256-hmac
       exit
      access-list 110 permit ip 10.15.1.0 0.0.0.255 10.15.2.0 0.0.0.255
      crypto map VPN 10 ipsec-isakmp
       set peer 198.51.100.1
       set transform-set SITE
       match address 110
       exit
      interface g0/1
       crypto map VPN`,
    BRANCH: `
      interface g0/0
       ip address 10.15.2.1 255.255.255.0
       ip nat inside
       no shutdown
      interface g0/1
       ip address 198.51.100.1 255.255.255.252
       ip nat outside
       no shutdown
      exit
      ip route 0.0.0.0 0.0.0.0 198.51.100.2
      access-list 101 deny ip 10.15.2.0 0.0.0.255 10.15.1.0 0.0.0.255
      access-list 101 permit ip 10.15.2.0 0.0.0.255 any
      ip nat inside source list 101 interface g0/1 overload
      crypto isakmp policy 10
       encryption aes 256
       hash sha256
       authentication pre-share
       group 14
       exit
      crypto isakmp key Office-Link-15 address 203.0.113.1
      crypto ipsec transform-set SITE esp-aes 256 esp-sha256-hmac
       exit
      access-list 110 permit ip 10.15.2.0 0.0.0.255 10.15.1.0 0.0.0.255
      crypto map VPN 10 ipsec-isakmp
       set peer 203.0.113.1
       set transform-set SITE
       match address 110
       exit
      interface g0/1
       crypto map VPN`,
    HPC: `
      interface fa0
       ip address 10.15.1.10 255.255.255.0
      ip default-gateway 10.15.1.1`,
    BPC: `
      interface fa0
       ip address 10.15.2.10 255.255.255.0
      ip default-gateway 10.15.2.1`,
  },
  checks: [
    ping("HPC", "10.15.2.10", "The head office PC reaches the branch PC."),
    ping("BPC", "10.15.1.10", "The branch PC reaches the head office PC."),
    {device: "HQ", command: "show crypto isakmp sa", expect: /QM_IDLE\s+\d+\s+ACTIVE/, says: "HQ and BRANCH have an ISAKMP security association."},
    {device: "HQ", command: "show crypto ipsec sa", expect: [/#pkts encaps: [1-9]\d*, #pkts decaps: [1-9]/, /outbound ESP SPI/], says: "Traffic between the offices is being encrypted and decrypted."},
    ping("HPC", "203.0.113.2", "The head office PC still reaches the provider through NAT."),
  ],
  troubleshooting: [
    "`show crypto isakmp sa` empty: no packet has matched the crypto map. Check the access list, that the map is on the provider-facing interface, and that NAT is not translating the packets first.",
    "The state stops at MM_NO_STATE: the two ISAKMP policies have nothing in common. It stops at MM_KEY_EXCH: the pre-shared keys differ.",
    "The state is QM_IDLE but `show crypto ipsec sa` has no security association: the transform sets differ, or the two access lists are not mirror images. `debug crypto ipsec` says which.",
    "The same picture for less than a minute, and then `show crypto isakmp sa` is empty: the other router has forgotten this association, for example because it was reloaded. It is given up after three tries, and the next ping negotiates again.",
    "The other router was reloaded and this one still shows an IPsec security association: nothing has told it. Run `clear crypto sa` here. `crypto isakmp keepalive 10` makes a router notice a silent peer by itself.",
  ],
  further: [
    "Turn on `debug crypto isakmp`, run `clear crypto isakmp` and `clear crypto sa` on HQ, and ping again. Match each line with a step of the negotiation.",
    "Protect a GRE tunnel instead of using a crypto map: `crypto ipsec profile`, `set transform-set`, and on the tunnel `tunnel protection ipsec profile`.",
  ],
};
