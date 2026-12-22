import {ping} from "./lib.mjs";

export default {
  id: "srwe-10-dhcpv4-server",
  course: "SRWE",
  topic: "DHCPv4",
  covers: ["addressing-schemes", "tcpip-suite"],
  title: "Lease IPv4 addresses from a branch router",
  about: "Set aside fixed addresses and verify that two PCs receive leases from a router.",
  minutes: 20,
  goal: "Use a DHCP pool to give clients an IPv4 address, subnet mask and default gateway.",
  scenario: "A training room needs automatic addressing for two PCs. Both PCs and the LAN port of the branch router are cabled to the same switch. The first five usable addresses are reserved for infrastructure.",
  roles: {R1: "Branch router and DHCP server", SW1: "Training room switch", SEAT1: "Training PC", SEAT2: "Training PC"},
  nodes: [
    {name: "R1", kind: "router", model: "R2"},
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "SEAT1", kind: "host", model: "PC"},
    {name: "SEAT2", kind: "host", model: "PC"},
  ],
  links: [
    ["R1:GigabitEthernet0/0", "SW1:GigabitEthernet0/1"],
    ["SEAT1:FastEthernet0", "SW1:FastEthernet0/1"],
    ["SEAT2:FastEthernet0", "SW1:FastEthernet0/2"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address", "Default gateway"],
    rows: [
      ["R1", "Gi0/0", "10.30.0.1/28", ""],
      ["SEAT1", "Fa0", "DHCP in 10.30.0.0/28", "10.30.0.1 via DHCP"],
      ["SEAT2", "Fa0", "DHCP in 10.30.0.0/28", "10.30.0.1 via DHCP"],
    ],
  },
  tasks: [
    {title: "Bring up the gateway", text: "Configure R1 Gi0/0 with the address in the plan and bring up the port."},
    {title: "Define the DHCP pool", text: "Exclude 10.30.0.1 through 10.30.0.5. Create a pool named TRAINING for 10.30.0.0/28 and advertise 10.30.0.1 as its default router."},
    {title: "Request and verify leases", text: "Set Fa0 on both PCs to use DHCP. Check the leases on R1, then confirm that each PC can reach the gateway.", hint: "Use `ip address dhcp` on the PC interface."},
  ],
  answer: {
    R1: `
      interface gi0/0
       ip address 10.30.0.1 255.255.255.240
       no shutdown
      exit
      ip dhcp excluded-address 10.30.0.1 10.30.0.5
      ip dhcp pool TRAINING
       network 10.30.0.0 255.255.255.240
       default-router 10.30.0.1`,
    SEAT1: `
      interface FastEthernet0
       ip address dhcp`,
    SEAT2: `
      interface FastEthernet0
       ip address dhcp`,
  },
  practice: [
    {type: "address", task: 3, text: "SEAT1 got an address from DHCP", device: "SEAT1", port: "fa0", dhcp: true, hint: "The router needs a pool for this network."},
    {type: "address", task: 3, text: "SEAT2 got an address from DHCP", device: "SEAT2", port: "fa0", dhcp: true, hint: "The PC has to ask for an address."},
    {type: "ping", task: 3, text: "SEAT1 can reach its gateway", from: "SEAT1", to: "10.30.0.1", hint: "Check the router's address and the pool's network."},
    {type: "route", task: 3, text: "SEAT1 learned a default gateway", device: "SEAT1", prefix: "0.0.0.0/0", hint: "The pool can hand one out."},
    {type: "config", task: 2, text: "The low addresses are kept out of the pool", device: "R1", line: "ip dhcp excluded-address 10.30.0.1 10.30.0.5", hint: "Exclude them before the clients ask."},
    {type: "address", task: 1, text: "R1 g0/0 has its address", device: "R1", port: "g0/0", address: "10.30.0.1/28", hint: "Use the address in the plan."},
  ],
  checks: [
    ping("SEAT1", "10.30.0.1", "The first PC can reach its gateway."),
    ping("SEAT2", "10.30.0.1", "The second PC can also reach its gateway."),
    {device: "R1", command: "show ip dhcp binding", expect: [/^10\.30\.0\.6\s/m, /^10\.30\.0\.7\s/m], says: "The two leases use the first available addresses, 10.30.0.6 and 10.30.0.7."},
    {device: "SEAT1", command: "show ip route", expect: /^S\s+0\.0\.0\.0\/0.*10\.30\.0\.1/m, says: "The first PC has a default route through the gateway learned by DHCP."},
  ],
  troubleshooting: ["If only the leases are missing, check the pool network and mask against R1 Gi0/0 and verify that both PCs request DHCP."],
  further: ["Compare the addresses in `show ip dhcp binding` with the addresses shown on the two PCs by `show ip interface brief`."],
};
