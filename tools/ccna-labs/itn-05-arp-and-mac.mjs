import {ping} from "./lib.mjs";

export default {
  id: "itn-05-arp-and-mac",
  course: "ITN",
  topic: "Ethernet and ARP",
  covers: ["address-formats", "osi-tcpip-layers", "lan-technologies"],
  title: "Watch ARP and MAC addresses relearn",
  about: "Compare a PC's ARP cache with a switch's MAC table before and after sending traffic.",
  minutes: 20,
  goal: "Use a peer's IPv4 address to find its MAC address on a PC and its learned port on a switch.",
  scenario: "A repair bench has three PCs connected to SW1 on a single LAN. The technician uses the bench to see what the sender and the switch learn when two PCs exchange traffic.",
  roles: {SW1: "Bench switch", PC1: "Sender", PC2: "First peer", PC3: "Second peer"},
  nodes: [
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "PC1", kind: "host", model: "PC"},
    {name: "PC2", kind: "host", model: "PC"},
    {name: "PC3", kind: "host", model: "PC"},
  ],
  links: [
    ["PC1:FastEthernet0", "SW1:FastEthernet0/1"],
    ["PC2:FastEthernet0", "SW1:FastEthernet0/2"],
    ["PC3:FastEthernet0", "SW1:FastEthernet0/3"],
  ],
  plan: {
    columns: ["Device", "Interface", "IPv4 address"],
    rows: [
      ["PC1", "FastEthernet0", "192.168.50.11/24"],
      ["PC2", "FastEthernet0", "192.168.50.12/24"],
      ["PC3", "FastEthernet0", "192.168.50.13/24"],
    ],
  },
  tasks: [
    {title: "Address the PCs", text: "Assign each PC its address and mask from the plan. Leave the default gateway unset because all three PCs share one subnet."},
    {title: "Follow an address through both tables", text: "Give the switch ports 30 seconds in Realtime to start forwarding. From PC1, ping PC2. Use `show arp` on PC1 to find PC2's MAC address, then use `show mac address-table` on SW1 to find the port associated with that MAC. On PC1, the State column of `show arp` reads `reachable` when the address answered recently, `stale` when it has not (it is still used), and `delay` or `probe` while the PC is checking it."},
    {title: "Clear and relearn", text: "Wait about 10 seconds after your last ping: a few seconds after talking, the PCs check each other's address once more, and that would put an entry straight back. Then, in privileged mode, clear PC1's ARP cache with `clear arp` and SW1's learned entries with `clear mac address-table dynamic`. Run both show commands before sending more traffic and check that PC2's entries are gone. Ping PC3 from PC1 and find the new entries for PC3 in both tables."},
  ],
  answer: {
    PC1: `
      interface fa0
       ip address 192.168.50.11 255.255.255.0`,
    PC2: `
      interface fa0
       ip address 192.168.50.12 255.255.255.0`,
    PC3: `
      interface fa0
       ip address 192.168.50.13 255.255.255.0`,
  },
  practice: [
    {type: "ping", task: 2, text: "PC1 can reach PC2", from: "PC1", to: "192.168.50.12", hint: "Both PCs need an address from the same network."},
    {type: "ping", task: 3, text: "PC1 can reach PC3", from: "PC1", to: "192.168.50.13", hint: "Check PC3's address and mask."},
    {type: "ping", task: 1, text: "PC3 can reach PC2", from: "PC3", to: "192.168.50.12", hint: "Check all three masks match."},
    {type: "address", task: 1, text: "PC1 fa0 has its address", device: "PC1", port: "fa0", address: "192.168.50.11/24", hint: "Use the address in the plan."},
    {type: "address", task: 1, text: "PC2 fa0 has its address", device: "PC2", port: "fa0", address: "192.168.50.12/24", hint: "Use the address in the plan."},
    {type: "address", task: 1, text: "PC3 fa0 has its address", device: "PC3", port: "fa0", address: "192.168.50.13/24", hint: "Use the address in the plan."},
  ],
  checks: [
    ping("PC1", "192.168.50.12", "PC2 answers PC1 on the local LAN."),
    {device: "PC1", command: "show arp", expect: /192\.168\.50\.12\s+([0-9a-f]{2}:){5}[0-9a-f]{2}/i, says: "PC1 has an IPv4-to-MAC mapping for PC2."},
    {device: "SW1", command: "show mac address-table", expect: [/Fa(?:stEthernet)?0\/1/i, /Fa(?:stEthernet)?0\/2/i], says: "SW1 has learned MAC addresses on the ports facing PC1 and PC2."},
    ping("PC1", "192.168.50.12", "PC2 still answers. This gives the PCs' own address check time to finish before you clear."),
    {device: "PC1", command: "clear arp", expect: /Cleared [1-9][0-9]* neighbor entr/, says: "PC1 clears its learned ARP entries."},
    {device: "SW1", command: "clear mac address-table dynamic", expect: /Cleared [1-9][0-9]* MAC address entr/, says: "SW1 clears its dynamic MAC entries."},
    ping("PC1", "192.168.50.13", "PC3 answers and provides new traffic for both tables."),
    {device: "PC1", command: "show arp", expect: /192\.168\.50\.13\s+([0-9a-f]{2}:){5}[0-9a-f]{2}/i, reject: /192\.168\.50\.12/, says: "PC1 now has a mapping for PC3. The old mapping for PC2 is absent."},
    {device: "SW1", command: "show mac address-table", expect: [/Fa(?:stEthernet)?0\/1/i, /Fa(?:stEthernet)?0\/3/i], reject: /Fa(?:stEthernet)?0\/2/i, says: "SW1 has learned the MAC addresses on PC1's and PC3's ports. PC2's port has no learned MAC address."},
  ],
  troubleshooting: [
    "If the ping fails, check that both PCs are up and have distinct addresses in 192.168.50.0/24.",
    "If the tables are empty after a clear, repeat the ping before checking them again.",
  ],
  further: ["After the checks, ping PC2 again and watch PC2's mappings return while PC3's entries are still present."],
};
