import {ping} from "./lib.mjs";

export default {
  id: "srwe-11-dhcpv4-relay",
  course: "SRWE",
  topic: "DHCPv4",
  covers: ["addressing-schemes", "tcpip-suite"],
  title: "Relay DHCP to a server on another subnet",
  about: "Forward client DHCP requests to a server beyond the local subnet.",
  minutes: 25,
  goal: "Use a helper address on the client-facing router interface to obtain a lease from a remote pool.",
  scenario: "A community centre keeps its DHCP server in a separate subnet from the front desk. The desk PC is cabled through a switch to R1 Gi0/0. R1 Gi0/1, the server and a maintenance PC are cabled to the server-room switch.",
  roles: {R1: "DHCP relay", SW1: "Desk access switch", DESK: "DHCP client", LEASES: "DHCP server", SW2: "Server-room switch", MAINT: "Maintenance PC"},
  nodes: [
    {name: "R1", kind: "router", model: "R2"},
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "DESK", kind: "host", model: "PC"},
    {name: "LEASES", kind: "server", model: "SERVER"},
    {name: "SW2", kind: "switch", model: "S8"},
    {name: "MAINT", kind: "host", model: "PC"},
  ],
  links: [
    ["DESK:FastEthernet0", "SW1:FastEthernet0/1"],
    ["R1:GigabitEthernet0/0", "SW1:GigabitEthernet0/1"],
    ["R1:GigabitEthernet0/1", "SW2:GigabitEthernet0/1"],
    ["LEASES:GigabitEthernet0", "SW2:FastEthernet0/1"],
    ["MAINT:FastEthernet0", "SW2:FastEthernet0/2"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address", "Default gateway"],
    rows: [
      ["R1", "Gi0/0", "10.31.10.1/24", ""],
      ["R1", "Gi0/1", "10.31.20.1/24", ""],
      ["LEASES", "Gi0", "10.31.20.10/24", "10.31.20.1"],
      ["MAINT", "Fa0", "DHCP in 10.31.20.0/24", "10.31.20.1 via DHCP"],
      ["DESK", "Fa0", "DHCP in 10.31.10.0/24", "10.31.10.1 via DHCP"],
    ],
  },
  tasks: [
    {title: "Configure both subnets", text: "Address and enable both router interfaces. Set the DHCP server's fixed address and gateway from the plan."},
    {title: "Set up both pools", text: "On LEASES, exclude .1 through .20 in each subnet. Create the local MAINT pool for 10.31.20.0/24 first, with gateway 10.31.20.1. Then create the DESK pool for 10.31.10.0/24 with gateway 10.31.10.1."},
    {title: "Relay and test DHCP", text: "Set a helper address of 10.31.20.10 on R1 Gi0/0. Set both PCs to DHCP on Fa0. Confirm the client lease on LEASES, then ping LEASES from DESK."},
  ],
  answer: {
    R1: `
      interface gi0/0
       ip address 10.31.10.1 255.255.255.0
       no shutdown
       ip helper-address 10.31.20.10
      interface gi0/1
       ip address 10.31.20.1 255.255.255.0
       no shutdown`,
    LEASES: `
      interface GigabitEthernet0
       ip address 10.31.20.10 255.255.255.0
      exit
      ip default-gateway 10.31.20.1
      ip dhcp excluded-address 10.31.10.1 10.31.10.20
      ip dhcp excluded-address 10.31.20.1 10.31.20.20
      ip dhcp pool MAINT
       network 10.31.20.0 255.255.255.0
       default-router 10.31.20.1
      exit
      ip dhcp pool DESK
       network 10.31.10.0 255.255.255.0
       default-router 10.31.10.1`,
    MAINT: `
      interface FastEthernet0
       ip address dhcp`,
    DESK: `
      interface FastEthernet0
       ip address dhcp`,
  },
  practice: [
    {type: "address", task: 3, text: "DESK got an address from the server on the other network", device: "DESK", port: "fa0", dhcp: true, hint: "Broadcasts stop at a router unless it passes them on."},
    {type: "address", task: 3, text: "MAINT got an address", device: "MAINT", port: "fa0", dhcp: true, hint: "The server needs a pool for its own network too."},
    {type: "ping", task: 3, text: "DESK can reach its gateway", from: "DESK", to: "10.31.10.1", hint: "Check the DESK pool."},
    {type: "ping", task: 3, text: "DESK can reach the server", from: "DESK", to: "10.31.20.10", hint: "The server needs a default gateway to answer."},
    {type: "address", task: 1, text: "LEASES g0 has its address", device: "LEASES", port: "g0", address: "10.31.20.10/24", hint: "Use the address in the plan."},
    {type: "config", task: 2, text: "The first 20 addresses of the DESK subnet are excluded", device: "LEASES", line: "ip dhcp excluded-address 10.31.10.1 10.31.10.20", hint: "Exclude them before the pool."},
    {type: "config", task: 2, text: "The first 20 addresses of the MAINT subnet are excluded", device: "LEASES", line: "ip dhcp excluded-address 10.31.20.1 10.31.20.20", hint: "Exclude them before the pool."},
    {type: "config", task: 2, text: "The MAINT pool gives out its gateway", device: "LEASES", under: "ip dhcp pool MAINT", line: "default-router 10.31.20.1", hint: "Set the default router in the pool."},
  ],
  checks: [
    {device: "R1", command: "show running-config", expect: /interface GigabitEthernet0\/0\n(?: [^\n]+\n)* ip helper-address 10\.31\.20\.10/, says: "The helper address is on the client-facing interface."},
    ping("DESK", "10.31.10.1", "DESK can reach the gateway it learned by DHCP."),
    ping("DESK", "10.31.20.10", "DESK can reach LEASES across the router."),
    {device: "LEASES", command: "show ip dhcp binding", expect: [/^10\.31\.10\.21\s+\S+\s+DESK\s/m, /^10\.31\.20\.21\s+\S+\s+MAINT\s/m], says: "The server has a lease for each client, from the remote DESK pool and the local MAINT pool."},
  ],
  troubleshooting: ["If DESK gets no lease, check that the helper is on Gi0/0 and the server has a route back through 10.31.20.1."],
  further: ["Check `show ip route` on DESK and identify the default route supplied by the remote pool."],
};
