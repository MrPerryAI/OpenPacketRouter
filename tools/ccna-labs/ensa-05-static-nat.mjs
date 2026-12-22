import {noPing, ping} from "./lib.mjs";

export default {
  id: "ensa-05-static-nat",
  course: "ENSA",
  topic: "IPv4 address translation",
  covers: ["addressing-schemes"],
  title: "Publish a server with static NAT",
  about: "Map one private server to a fixed outside address and test the mapping in both directions.",
  minutes: 20,
  goal: "Make an inside server reachable from the outside by its assigned public address.",
  scenario: "A surveying firm keeps its reports server on a private subnet. The server plugs into the inside port of the edge router, and a partner's test PC plugs into the outside port.",
  roles: {EDGE: "NAT router", REPORTS: "Inside server", PARTNER: "Outside test PC"},
  nodes: [
    {name: "EDGE", kind: "router", model: "R2"},
    {name: "REPORTS", kind: "server", model: "SERVER"},
    {name: "PARTNER", kind: "host", model: "PC"},
  ],
  links: [
    ["EDGE:GigabitEthernet0/0", "REPORTS:GigabitEthernet0"],
    ["EDGE:GigabitEthernet0/1", "PARTNER:FastEthernet0"],
  ],
  plan: {
    columns: ["Device", "Interface or mapping", "Address", "Default gateway"],
    rows: [
      ["EDGE", "Gi0/0", "10.15.1.1/24", ""],
      ["EDGE", "Gi0/1", "203.0.113.1/24", ""],
      ["REPORTS", "Gi0", "10.15.1.10/24", "10.15.1.1"],
      ["REPORTS", "Static outside address", "203.0.113.10", ""],
      ["PARTNER", "Fa0", "203.0.113.50/24", ""],
    ],
  },
  tasks: [
    {title: "Address the devices", text: "Use the addresses and gateway in the plan. Leave PARTNER with only its directly connected network. Use 203.0.113.10 for the NAT mapping in the final step."},
    {title: "Identify the NAT sides", text: "On EDGE, mark Gi0/0 as inside and Gi0/1 as outside."},
    {title: "Add a fixed mapping", text: "Translate 10.15.1.10 to 203.0.113.10 with a static inside source rule. Confirm that PARTNER can ping the mapped address and REPORTS can ping PARTNER.", hint: "Enter the private address first in `ip nat inside source static`."},
  ],
  answer: {
    EDGE: `
      interface g0/0
       ip address 10.15.1.1 255.255.255.0
       ip nat inside
       no shutdown
      interface g0/1
       ip address 203.0.113.1 255.255.255.0
       ip nat outside
       no shutdown
      ip nat inside source static 10.15.1.10 203.0.113.10`,
    REPORTS: `
      interface GigabitEthernet0
       ip address 10.15.1.10 255.255.255.0
      ip default-gateway 10.15.1.1`,
    PARTNER: `
      interface fa0
       ip address 203.0.113.50 255.255.255.0`,
  },
  practice: [
    {type: "ping", task: 3, text: "PARTNER can reach the public address of REPORTS", from: "PARTNER", to: "203.0.113.10", hint: "Map the private address to the public one and mark the inside and outside ports."},
    {type: "ping", task: 3, text: "REPORTS can reach PARTNER", from: "REPORTS", to: "203.0.113.50", hint: "Check the server's gateway."},
    {type: "config", task: 2, text: "Gi0/0 is the NAT inside port", device: "EDGE", under: "interface g0/0", line: "ip nat inside", hint: "Mark the side the server is on."},
    {type: "config", task: 2, text: "Gi0/1 is the NAT outside port", device: "EDGE", under: "interface g0/1", line: "ip nat outside", hint: "Mark the side that faces the partner."},
    {type: "address", task: 1, text: "PARTNER fa0 has its address", device: "PARTNER", port: "fa0", address: "203.0.113.50/24", hint: "Use the address in the plan."},
  ],
  checks: [
    ping("PARTNER", "203.0.113.10", "PARTNER reaches the mapped address."),
    noPing("PARTNER", "10.15.1.10", "PARTNER has no route to the private address."),
    ping("REPORTS", "203.0.113.50", "REPORTS reaches PARTNER and receives a reply."),
    {device: "EDGE", command: "show ip nat translations", expect: /203\.0\.113\.10\s+10\.15\.1\.10.*never/, says: "The inside global and inside local addresses appear as a permanent mapping."},
  ],
  troubleshooting: [
    "If neither ping works, check the inside and outside markings on EDGE.",
    "If the public address fails, check the order of the two addresses in the mapping and the server's default gateway.",
  ],
  further: ["Change the mapping to 203.0.113.11 and check which address PARTNER can now reach.", "Continue with interface overload to see how dynamic per-flow translations share an address. Dynamic NAT pools are unavailable."],
};
