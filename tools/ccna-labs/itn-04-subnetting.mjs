import {ping} from "./lib.mjs";

export default {
  id: "itn-04-subnetting",
  course: "ITN",
  topic: "IPv4 addressing",
  covers: ["addressing-schemes", "address-formats"],
  title: "Divide a /24 into four /26 subnets",
  about: "Calculate four equal subnets and use three of them on a router and its attached PCs.",
  minutes: 30,
  goal: "Derive the network, usable host range, and broadcast address for each /26 and route between three of them.",
  scenario: "A community centre wants separate subnets for the office, studio, and classroom, with one block reserved for later. Each room's PC is cabled directly to a different port on R1 for the initial setup.",
  roles: {R1: "Centre router", OFFICE: "Office PC", STUDIO: "Studio PC", CLASS: "Classroom PC"},
  nodes: [
    {name: "R1", kind: "router", model: "R4"},
    {name: "OFFICE", kind: "host", model: "PC"},
    {name: "STUDIO", kind: "host", model: "PC"},
    {name: "CLASS", kind: "host", model: "PC"},
  ],
  links: [
    ["R1:GigabitEthernet0/0", "OFFICE:FastEthernet0"],
    ["R1:GigabitEthernet0/1", "STUDIO:FastEthernet0"],
    ["R1:GigabitEthernet0/2", "CLASS:FastEthernet0"],
  ],
  tasks: [
    {title: "Calculate four blocks", text: "Start with 192.168.10.0/24 and borrow two host bits to create four /26 subnets. Convert /26 to a dotted-decimal subnet mask and use the six remaining host bits to calculate the block size.", hint: "Each block has 2 to the power of 6 addresses, including its network and broadcast addresses."},
    {title: "Write the subnet table", text: "Starting at 192.168.10.0, add one block size to find each next subnet. Record the subnet, first usable address, last usable address, and broadcast address for all four blocks. The last address in each block is its broadcast address."},
    {title: "Assign three blocks", text: "Use the first block for OFFICE on R1's GigabitEthernet0/0, the second for STUDIO on GigabitEthernet0/1, and the third for CLASS on GigabitEthernet0/2. Reserve the fourth block. Assign the first usable address in each active block to R1 and the last usable address to the PC."},
    {title: "Bring up the LANs", text: "Configure the addresses and /26 masks on R1 and the PCs, enable the three router ports, and set each PC's default gateway to R1's address on its subnet. Ping between the PCs and compare the connected routes with your subnet table."},
  ],
  answer: {
    R1: `
      interface g0/0
       ip address 192.168.10.1 255.255.255.192
       no shutdown
      interface g0/1
       ip address 192.168.10.65 255.255.255.192
       no shutdown
      interface g0/2
       ip address 192.168.10.129 255.255.255.192
       no shutdown`,
    OFFICE: `
      interface fa0
       ip address 192.168.10.62 255.255.255.192
      exit
      ip default-gateway 192.168.10.1`,
    STUDIO: `
      interface fa0
       ip address 192.168.10.126 255.255.255.192
      exit
      ip default-gateway 192.168.10.65`,
    CLASS: `
      interface fa0
       ip address 192.168.10.190 255.255.255.192
      exit
      ip default-gateway 192.168.10.129`,
  },
  practice: [
    {type: "ping", task: 4, text: "OFFICE can reach STUDIO", from: "OFFICE", to: "192.168.10.126", hint: "Check each mask and gateway against your subnet table."},
    {type: "ping", task: 4, text: "STUDIO can reach CLASS", from: "STUDIO", to: "192.168.10.190", hint: "Each PC's gateway is the router address in its own block."},
    {type: "ping", task: 4, text: "CLASS can reach OFFICE", from: "CLASS", to: "192.168.10.62", hint: "Check each mask and gateway against your subnet table."},
    {type: "address", task: 3, text: "R1's first interface uses a /26 mask", device: "R1", port: "g0/0", address: "192.168.10.1/26", hint: "Work out the mask for four equal blocks."},
    {type: "address", task: 3, text: "R1 g0/1 has its address", device: "R1", port: "g0/1", address: "192.168.10.65/26", hint: "Use the address in the plan."},
    {type: "address", task: 3, text: "R1 g0/2 has its address", device: "R1", port: "g0/2", address: "192.168.10.129/26", hint: "Use the address in the plan."},
    {type: "address", task: 3, text: "OFFICE fa0 has its address", device: "OFFICE", port: "fa0", address: "192.168.10.62/26", hint: "Use the address in the plan."},
    {type: "address", task: 3, text: "STUDIO fa0 has its address", device: "STUDIO", port: "fa0", address: "192.168.10.126/26", hint: "Use the address in the plan."},
    {type: "address", task: 3, text: "CLASS fa0 has its address", device: "CLASS", port: "fa0", address: "192.168.10.190/26", hint: "Use the address in the plan."},
  ],
  checks: [
    {device: "R1", command: "show ip route", expect: [/C\s+192\.168\.10\.0\/26/, /C\s+192\.168\.10\.64\/26/, /C\s+192\.168\.10\.128\/26/], reject: /192\.168\.10\.192\/26/, says: "R1 has three connected /26 routes. The reserved fourth block is absent."},
    ping("OFFICE", "192.168.10.126", "OFFICE reaches STUDIO at the last usable address in the second block."),
    ping("STUDIO", "192.168.10.190", "STUDIO reaches CLASS at the last usable address in the third block."),
  ],
  troubleshooting: [
    "If R1 lists a /24 route, check that the mask on every cabled router port is 255.255.255.192.",
    "If a PC can reach its gateway only, check the other PC's mask and default gateway.",
  ],
  further: [
    "Compare your calculations with the completed plan.\n\n" +
      "  | Subnet | First host | Last host | Broadcast |\n" +
      "  |---|---|---|---|\n" +
      "  | 192.168.10.0/26 | 192.168.10.1 | 192.168.10.62 | 192.168.10.63 |\n" +
      "  | 192.168.10.64/26 | 192.168.10.65 | 192.168.10.126 | 192.168.10.127 |\n" +
      "  | 192.168.10.128/26 | 192.168.10.129 | 192.168.10.190 | 192.168.10.191 |\n" +
      "  | 192.168.10.192/26 | 192.168.10.193 | 192.168.10.254 | 192.168.10.255 |\n",
    "Temporarily give OFFICE a /24 mask, ping STUDIO, then restore the /26. The ping fails: explain why OFFICE tries to reach STUDIO directly with the /24. A Cisco router with proxy ARP turned on would answer for STUDIO and hide this mistake.",
  ],
};
