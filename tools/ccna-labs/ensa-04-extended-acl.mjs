import {noPing, ping} from "./lib.mjs";

export default {
  named: ["SW"],
  id: "ensa-04-extended-acl",
  course: "ENSA",
  topic: "IPv4 access lists",
  covers: ["access-security", "firewall-features", "well-known-ports"],
  title: "Filter web, echo and management traffic",
  about: "Filter routed traffic by protocol and port and restrict remote logins with a separate line ACL.",
  minutes: 35,
  goal: "Allow readers to reach the web service while reserving TCP echo and router management for the administrator.",
  scenario: "A community media center has a reader PC and an administrator PC on a shared switch. The switch plugs into the router's client port, and a server offering web and TCP echo services plugs into its other port.",
  roles: {R1: "Policy router", SW: "Client switch", ADMIN: "Administrator PC", READER: "Reader PC", WEB: "Web and echo server"},
  nodes: [
    {name: "R1", kind: "router", model: "R2"},
    {name: "SW", kind: "switch", model: "S8"},
    {name: "ADMIN", kind: "host", model: "PC"},
    {name: "READER", kind: "host", model: "PC"},
    {name: "WEB", kind: "server", model: "SERVER"},
  ],
  links: [
    ["ADMIN:FastEthernet0", "SW:FastEthernet0/1"],
    ["READER:FastEthernet0", "SW:FastEthernet0/2"],
    ["SW:GigabitEthernet0/1", "R1:GigabitEthernet0/0"],
    ["R1:GigabitEthernet0/1", "WEB:GigabitEthernet0"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address", "Default gateway"],
    rows: [
      ["R1", "Gi0/0", "10.14.1.1/24", ""],
      ["R1", "Gi0/1", "10.14.2.1/24", ""],
      ["ADMIN", "Fa0", "10.14.1.10/24", "10.14.1.1"],
      ["READER", "Fa0", "10.14.1.20/24", "10.14.1.1"],
      ["WEB", "Gi0", "10.14.2.10/24", "10.14.2.1"],
    ],
  },
  tasks: [
    {title: "Address the devices and start the services", text: "Use the addressing plan and bring up both routed ports. On WEB, enable TCP echo on port 7 and HTTP on port 80. Serve the text `Reading room` at path `/` with `http page / Reading%20room`; %20 stands for the space."},
    {title: "Filter client requests", text: "On R1, create CLIENT-IN. Permit TCP from the client subnet to WEB port 80, TCP from ADMIN to WEB port 7, ICMP from ADMIN to WEB, and TCP from the client subnet to the router’s own port 22. Apply it inbound on Gi0/0 and let the implicit deny cover other traffic.", hint: "Name the port after the destination, for example `permit tcp 10.14.1.0 0.0.0.255 host 10.14.2.10 eq 80`."},
    {title: "Filter server replies", text: "Create CLIENT-OUT and apply it outbound on Gi0/0. Permit TCP from WEB to the client subnet only when the ACK or RST flag is set, permit ICMP from WEB to ADMIN, and permit established TCP from the router’s port 22 to the client subnet.", hint: "Add `established` after the TCP endpoints."},
    {title: "Restrict remote logins", text: "On R1, set the name with `hostname R1` (the RSA key needs it). Create the local user `operator` with password `ops14lab`, set the domain to `lab.example`, generate an RSA identity and select SSH version 2. Set vty lines 0 through 15 to use local login and SSH. Apply a numbered standard ACL 14 with `access-class` to allow only ADMIN to open a session. Try `ssh -l operator 10.14.1.1` from both PCs and sign in from ADMIN."},
    {title: "Test the ports in Studio", text: "In the right panel, open Send a packet. Send HTTP GET requests for `/` from both PCs to WEB on port 80. Both should succeed. Send a TCP connection to WEB port 7 from each PC and confirm that only ADMIN gets an echo."},
  ],
  answer: {
    R1: `
      hostname R1
      username operator password ops14lab
      ip domain-name lab.example
      crypto key generate rsa
      ip ssh version 2
      access-list 14 permit host 10.14.1.10
      line vty 0 15
       login local
       transport input ssh
       access-class 14 in
       exit
      ip access-list CLIENT-IN
       permit tcp 10.14.1.0/24 10.14.2.10:80
       permit tcp 10.14.1.10 10.14.2.10:7
       permit icmp 10.14.1.10 10.14.2.10
       permit tcp 10.14.1.0/24 10.14.1.1:22
       exit
      ip access-list CLIENT-OUT
       permit tcp 10.14.2.10 10.14.1.0/24 established
       permit icmp 10.14.2.10 10.14.1.10
       permit tcp 10.14.1.1:22 10.14.1.0/24 established
       exit
      interface g0/0
       ip address 10.14.1.1 255.255.255.0
       ip access-group CLIENT-IN in
       ip access-group CLIENT-OUT out
       no shutdown
      interface g0/1
       ip address 10.14.2.1 255.255.255.0
       no shutdown`,
    ADMIN: `
      interface fa0
       ip address 10.14.1.10 255.255.255.0
      ip default-gateway 10.14.1.1`,
    READER: `
      interface fa0
       ip address 10.14.1.20 255.255.255.0
      ip default-gateway 10.14.1.1`,
    WEB: `
      interface GigabitEthernet0
       ip address 10.14.2.10 255.255.255.0
      ip default-gateway 10.14.2.1
      service tcp-http 80
      http page / Reading%20room
      service tcp-echo 7`,
  },
  practice: [
    {type: "ping", task: 5, text: "ADMIN can ping the web server", from: "ADMIN", to: "10.14.2.10", hint: "Permit ICMP from ADMIN, and let the replies back."},
    {type: "ping", task: 2, text: "READER cannot ping the web server", from: "READER", to: "10.14.2.10", reach: false, hint: "Only ADMIN gets an ICMP rule."},
    {type: "connect", task: 5, text: "READER can open the web page", from: "READER", to: "10.14.2.10", port: 80, hint: "Permit the web port from the whole client network and the returning traffic."},
    {type: "connect", task: 5, text: "ADMIN can reach the echo service", from: "ADMIN", to: "10.14.2.10", port: 7, hint: "Permit this port for ADMIN only."},
    {type: "connect", task: 2, text: "READER cannot reach the echo service", from: "READER", to: "10.14.2.10", port: 7, reach: false, hint: "Only ADMIN gets a rule for this port."},
    {type: "config", task: 4, text: "Only the listed address may sign in to R1", device: "R1", under: "line vty 0 15", line: "access-class 14 in", hint: "Apply an access list to the remote lines."},
    {type: "connect", task: 1, text: "ADMIN can open the web page", from: "ADMIN", to: "10.14.2.10", port: 80, hint: "Start the web service and permit it."},
    {type: "config", task: 1, text: "WEB serves the page", device: "WEB", line: "http page /", hint: "Add the page on WEB."},
    {type: "connect", task: 2, text: "ADMIN can open an SSH connection to R1", from: "ADMIN", to: "10.14.1.1", port: 22, hint: "Permit port 22 to R1 inbound and its replies outbound."},
    {type: "config", task: 3, text: "CLIENT-OUT is applied on Gi0/0", device: "R1", under: "interface g0/0", line: "ip access-group CLIENT-OUT out", hint: "Apply the list outbound."},
    {type: "config", task: 3, text: "CLIENT-OUT lets R1 answer SSH sessions", device: "R1", under: "ip access-list CLIENT-OUT", line: "permit tcp 10.14.1.1:22 10.14.1.0/24 established", hint: "Permit established TCP from port 22."},
    {type: "config", task: 4, text: "R1 has the user operator", device: "R1", line: "username operator", hint: "Create a local user."},
    {type: "config", task: 4, text: "R1 has its domain name", device: "R1", line: "ip domain-name lab.example", hint: "Set the domain name."},
    {type: "config", task: 4, text: "R1 uses SSH version 2", device: "R1", line: "ip ssh version 2", hint: "Select the version."},
    {type: "config", task: 4, text: "Remote lines ask for a local user", device: "R1", under: "line vty 0 15", line: "login local", hint: "Set this on the vty lines."},
    {type: "config", task: 4, text: "Remote lines accept SSH only", device: "R1", under: "line vty 0 15", line: "transport input ssh", hint: "Set this on the vty lines."},
    {type: "config", task: 4, text: "List 14 permits ADMIN", device: "R1", line: "access-list 14 permit host 10.14.1.10", hint: "Create the standard list."},
  ],
  checks: [
    ping("ADMIN", "10.14.2.10", "ADMIN can ping WEB."),
    noPing("READER", "10.14.2.10", "READER cannot ping WEB."),
    {device: "R1", command: "show access-lists", expect: [/CLIENT-IN \(applied in on GigabitEthernet0\/0\)/, /host 10\.14\.2\.10 eq 80/, /host 10\.14\.2\.10 eq 7/, /CLIENT-OUT \(applied out on GigabitEthernet0\/0\)/, /established/], says: "The client port has both directional filters, including the web and echo port rules and the TCP return rule."},
    {device: "WEB", command: "show running-config", expect: [/service tcp-http 80/, /service tcp-echo 7/, /http page \/ Reading%20room/], says: "WEB has both services configured."},
    {device: "READER", command: "ssh -l operator 10.14.1.1", expect: /SSH connection failed: refused/, says: "The router refuses the reader's SSH connection."},
    {device: "R1", command: "show running-config", expect: [/line vty 0 15/, /access-class 14 in/], says: "The vty configuration applies list 14 to incoming sessions."},
  ],
  troubleshooting: [
    "If HTTP fails for both PCs, check the port 80 permit and the established TCP rule in the reverse direction.",
    "If ADMIN cannot open an SSH session, compare the source address in list 14 with the addressing plan and check `show ip ssh`.",
  ],
  further: ["Try initiating a TCP connection from WEB to a TCP echo service on ADMIN and explain why the first SYN is denied."],
};
