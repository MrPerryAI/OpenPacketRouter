import {noPing, ping} from "./lib.mjs";

export default {
  id: "ensa-03-standard-acl",
  course: "ENSA",
  topic: "IPv4 access lists",
  covers: ["access-security", "firewall-features"],
  title: "Filter source addresses near the destination",
  about: "Use numbered and named access lists to enforce different source policies on two destination networks.",
  minutes: 25,
  goal: "Keep a guest PC away from records while letting it reach the help desk.",
  scenario: "A training center gives staff and guests a shared access switch connected to one router. The records server and help desk server each plug into a separate routed port, so permissions can differ by destination network.",
  roles: {R1: "LAN router", SW: "Client switch", STAFF: "Staff PC", GUEST: "Guest PC", RECORDS: "Records server", HELP: "Help desk server"},
  nodes: [
    {name: "R1", kind: "router", model: "R4"},
    {name: "SW", kind: "switch", model: "S8"},
    {name: "STAFF", kind: "host", model: "PC"},
    {name: "GUEST", kind: "host", model: "PC"},
    {name: "RECORDS", kind: "server", model: "SERVER"},
    {name: "HELP", kind: "server", model: "SERVER"},
  ],
  links: [
    ["STAFF:FastEthernet0", "SW:FastEthernet0/1"],
    ["GUEST:FastEthernet0", "SW:FastEthernet0/2"],
    ["SW:GigabitEthernet0/1", "R1:GigabitEthernet0/0"],
    ["R1:GigabitEthernet0/1", "RECORDS:GigabitEthernet0"],
    ["R1:GigabitEthernet0/2", "HELP:GigabitEthernet0"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address", "Default gateway"],
    rows: [
      ["R1", "Gi0/0", "10.13.1.1/24", ""],
      ["R1", "Gi0/1", "10.13.2.1/24", ""],
      ["R1", "Gi0/2", "10.13.3.1/24", ""],
      ["STAFF", "Fa0", "10.13.1.10/24", "10.13.1.1"],
      ["GUEST", "Fa0", "10.13.1.20/24", "10.13.1.1"],
      ["RECORDS", "Gi0", "10.13.2.10/24", "10.13.2.1"],
      ["HELP", "Gi0", "10.13.3.10/24", "10.13.3.1"],
    ],
  },
  tasks: [
    {title: "Set up routing between the LANs", text: "Use the addressing plan and bring up the router ports. Confirm that both PCs can ping both servers before adding filters."},
    {title: "Protect records with a numbered standard ACL", text: "On R1, add list 10. Deny the guest host 10.13.1.20 first, then permit the 10.13.1.0/24 subnet. Apply the list outbound on Gi0/1.", hint: "Use a wildcard of 0.0.0.255 for the subnet."},
    {title: "Allow the client subnet to reach the help desk", text: "Create a standard named list with `ip access-list standard HELP-CLIENTS`. Permit the 10.13.1.0/24 source subnet and leave other sources to the implicit deny. Apply it outbound on Gi0/2.", hint: "A standard list names the source only: `permit 10.13.1.0 0.0.0.255`."},
    {title: "Compare the results", text: "Ping both servers from each PC and look up where each list is applied."},
  ],
  answer: {
    R1: `
      access-list 10 deny host 10.13.1.20
      access-list 10 permit 10.13.1.0 0.0.0.255
      ip access-list standard HELP-CLIENTS
       permit 10.13.1.0 0.0.0.255
       exit
      interface g0/0
       ip address 10.13.1.1 255.255.255.0
       no shutdown
      interface g0/1
       ip address 10.13.2.1 255.255.255.0
       ip access-group 10 out
       no shutdown
      interface g0/2
       ip address 10.13.3.1 255.255.255.0
       ip access-group HELP-CLIENTS out
       no shutdown`,
    STAFF: `
      interface fa0
       ip address 10.13.1.10 255.255.255.0
      ip default-gateway 10.13.1.1`,
    GUEST: `
      interface fa0
       ip address 10.13.1.20 255.255.255.0
      ip default-gateway 10.13.1.1`,
    RECORDS: `
      interface GigabitEthernet0
       ip address 10.13.2.10 255.255.255.0
      ip default-gateway 10.13.2.1`,
    HELP: `
      interface GigabitEthernet0
       ip address 10.13.3.10 255.255.255.0
      ip default-gateway 10.13.3.1`,
  },
  practice: [
    {type: "config", task: 3, text: "HELP-CLIENTS is a standard list", device: "R1", line: "ip access-list standard HELP-CLIENTS", exact: true, hint: "Select the list type that checks only the source."},
    {type: "ping", task: 1, text: "The staff PC can reach the records server", from: "STAFF", to: "10.13.2.10", hint: "Check addresses first, then what the access list permits."},
    {type: "ping", task: 2, text: "The guest PC cannot reach the records server", from: "GUEST", to: "10.13.2.10", reach: false, hint: "Deny the one host, permit the rest, and apply the list near the server."},
    {type: "ping", task: 3, text: "The staff PC can reach the help desk", from: "STAFF", to: "10.13.3.10", hint: "An access list ends with a hidden deny."},
    {type: "ping", task: 4, text: "The guest PC can still reach the help desk", from: "GUEST", to: "10.13.3.10", hint: "Permit the whole client network to the help desk."},
    {type: "config", task: 2, text: "The port to the records server filters outgoing traffic", device: "R1", under: "interface g0/1", line: "ip access-group 10 out", hint: "A standard list goes close to the destination."},
    {type: "config", task: 2, text: "List 10 denies the guest host", device: "R1", line: "access-list 10 deny host 10.13.1.20", hint: "Deny the one host before the permit line."},
    {type: "config", task: 3, text: "HELP-CLIENTS is applied toward HELP", device: "R1", under: "interface g0/2", line: "ip access-group HELP-CLIENTS out", hint: "Apply the list on the port that faces the server."},
  ],
  checks: [
    ping("STAFF", "10.13.2.10", "The staff PC can reach the records server."),
    noPing("GUEST", "10.13.2.10", "The guest PC cannot reach the records server."),
    ping("STAFF", "10.13.3.10", "The staff PC can reach the help desk."),
    ping("GUEST", "10.13.3.10", "The guest PC can still reach the help desk."),
    {device: "R1", command: "show access-lists", expect: [/Standard access list 10 \(applied out on GigabitEthernet0\/1\)/, /10\s+deny host 10\.13\.1\.20/, /20\s+permit 10\.13\.1\.0 0\.0\.0\.255/, /Standard access list HELP-CLIENTS \(applied out on GigabitEthernet0\/2\)/, /HELP-CLIENTS[^\n]*\n\s+10\s+permit 10\.13\.1\.0 0\.0\.0\.255/], says: "List 10 and HELP-CLIENTS are attached to the two server-facing ports."},
  ],
  troubleshooting: [
    "If the guest can reach records, check that the host deny precedes the subnet permit.",
    "If the guest loses access to both servers, check that list 10 is outbound on Gi0/1.",
  ],
  further: ["Try pinging HELP from RECORDS and explain which rule or implicit action applies."],
};
