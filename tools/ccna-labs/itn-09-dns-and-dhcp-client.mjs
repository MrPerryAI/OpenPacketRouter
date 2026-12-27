import {ping} from "./lib.mjs";

export default {
  named: ["SW1"],
  id: "itn-09-dns-and-dhcp-client",
  course: "ITN",
  topic: "Network services",
  covers: ["tcpip-suite", "addressing-schemes"],
  title: "Get an address and resolve a name",
  about: "Give two PCs IPv4 and DNS settings through DHCP, then look up and ping a server by name.",
  minutes: 25,
  goal: "Verify that each PC receives its own lease and can use the DNS server advertised by DHCP.",
  scenario: "A makerspace wants two shared PCs to get their network settings automatically and reach the inventory server by name. Both PCs and the server are cabled to SW1 on the same LAN. The server provides DHCP and DNS on this LAN.",
  roles: {SW1: "Makerspace switch", INVENTORY: "DHCP and DNS server", PC1: "First DHCP client", PC2: "Second DHCP client"},
  nodes: [
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "INVENTORY", kind: "server", model: "SERVER"},
    {name: "PC1", kind: "host", model: "PC"},
    {name: "PC2", kind: "host", model: "PC"},
  ],
  links: [
    ["INVENTORY:GigabitEthernet0", "SW1:GigabitEthernet0/1"],
    ["PC1:FastEthernet0", "SW1:FastEthernet0/1"],
    ["PC2:FastEthernet0", "SW1:FastEthernet0/2"],
  ],
  plan: {
    columns: ["Device", "Interface", "IPv4 address", "DNS server"],
    rows: [
      ["INVENTORY", "GigabitEthernet0", "192.168.90.53/24", ""],
      ["PC1", "FastEthernet0", "DHCP from 192.168.90.100–192.168.90.109/24", "192.168.90.53 via DHCP"],
      ["PC2", "FastEthernet0", "DHCP from 192.168.90.100–192.168.90.109/24", "192.168.90.53 via DHCP"],
    ],
  },
  tasks: [
    {title: "Set up the DNS server", text: "Assign INVENTORY its static address. Enable its DNS service and add the name inventory.makerspace.example for 192.168.90.53.", hint: "Use `ip dns server` and `ip host`."},
    {title: "Define the DHCP pool", text: "On INVENTORY, create a pool named MAKERS with a range from 192.168.90.100 through 192.168.90.109 and a /24 mask. Offer 192.168.90.53 as the DNS server. Leave the gateway unset because this LAN has no router.", hint: "Under `ip dhcp pool`, use `range`, `netmask`, and `dns-server`."},
    {title: "Request a lease from each PC", text: "Configure FastEthernet0 on each PC to use `ip address dhcp`. Use `ipconfig /all` on both PCs and compare the leased addresses, subnet mask, and DNS setting."},
    {title: "Resolve and reach the server", text: "Use `nslookup` on PC1 to find the address of inventory.makerspace.example. Ping the name from PC2 and compare the reply address with the lookup result."},
  ],
  answer: {
    INVENTORY: `
      interface g0
       ip address 192.168.90.53 255.255.255.0
      exit
      ip dns server
      ip host inventory.makerspace.example 192.168.90.53
      ip dhcp pool MAKERS
       range 192.168.90.100 192.168.90.109
       netmask 255.255.255.0
       dns-server 192.168.90.53`,
    PC1: `
      interface fa0
       ip address dhcp`,
    PC2: `
      interface fa0
       ip address dhcp`,
  },
  practice: [
    {type: "address", task: 3, text: "PC1 got an address from DHCP", device: "PC1", port: "fa0", dhcp: true, hint: "The server needs a pool, and the PC has to ask for an address."},
    {type: "address", task: 3, text: "PC2 got an address from DHCP", device: "PC2", port: "fa0", dhcp: true, hint: "The PC has to ask for an address."},
    {type: "lookup", task: 4, text: "PC1 can look up the inventory server by name", from: "PC1", name: "inventory.makerspace.example", address: "192.168.90.53", hint: "The server needs a DNS record, and the pool hands out the DNS server's address."},
    {type: "ping", task: 4, text: "PC2 can reach the inventory server by name", from: "PC2", to: "inventory.makerspace.example", hint: "Test the name lookup and the ping separately."},
    {type: "address", task: 1, text: "INVENTORY g0 has its address", device: "INVENTORY", port: "g0", address: "192.168.90.53/24", hint: "Use the address in the plan."},
    {type: "config", task: 2, text: "The pool uses a /24 mask", device: "INVENTORY", under: "ip dhcp pool MAKERS", line: "netmask 255.255.255.0", hint: "Set the mask inside the pool."},
  ],
  checks: [
    {device: "PC1", command: "ipconfig /all", expect: [/192\.168\.90\.10[0-9]\b/, "255.255.255.0", /DNS[^\n]+192\.168\.90\.53/i], says: "PC1 has an address from the pool, a /24 mask, and 192.168.90.53 as its DNS server."},
    {device: "PC2", command: "ipconfig /all", expect: [/192\.168\.90\.10[0-9]\b/, "255.255.255.0", /DNS[^\n]+192\.168\.90\.53/i], says: "PC2 also has settings from the pool."},
    {device: "INVENTORY", command: "show ip dhcp binding", expect: /192\.168\.90\.10([0-9])\b[\s\S]*192\.168\.90\.10(?!\1\b)[0-9]\b/, says: "The server lists two distinct leased addresses."},
    {device: "PC1", command: "nslookup inventory.makerspace.example", expect: /Name:\s+inventory\.makerspace\.example\s+Address:\s+192\.168\.90\.53/, says: "The lookup returns 192.168.90.53 for inventory.makerspace.example."},
    ping("PC2", "inventory.makerspace.example", "The name resolves and the inventory server replies."),
  ],
  troubleshooting: [
    "If a PC has no lease, check that its port uses DHCP and that the pool range is on the server's subnet.",
    "If an IP ping to 192.168.90.53 works but the name lookup fails, check the offered DNS server and the record on INVENTORY.",
  ],
  further: ["Use `ipconfig /release` on one PC and check the bindings on INVENTORY. Use `ipconfig /renew` to request a lease again."],
};
