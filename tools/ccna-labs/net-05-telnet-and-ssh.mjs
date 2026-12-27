import {ping} from "./lib.mjs";

export default {
  named: ["SW1"],
  id: "net-05-telnet-and-ssh",
  course: "NET",
  topic: "Remote management",
  covers: ["remote-management", "device-security", "encryption", "tcpip-suite"],
  title: "Manage two routers with Telnet and SSH",
  about: "Open a remote session over Telnet on an old router and over SSH on a new one, then see why each router refuses the other protocol.",
  minutes: 35,
  goal: "Set up each remote login method, connect with it and compare what each one protects.",
  scenario: "A server closet holds an old router and a new one on the same management LAN. The old router only supports Telnet. The new router supports SSH. An administrator PC manages both from the same switch.",
  roles: {SW1: "Management switch", LEGACY: "Old router, Telnet", MODERN: "New router, SSH", ADMIN: "Administrator PC"},
  nodes: [
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "LEGACY", kind: "router", model: "R2"},
    {name: "MODERN", kind: "router", model: "R2"},
    {name: "ADMIN", kind: "host", model: "PC"},
  ],
  links: [
    ["ADMIN:FastEthernet0", "SW1:FastEthernet0/1"],
    ["LEGACY:GigabitEthernet0/0", "SW1:FastEthernet0/2"],
    ["MODERN:GigabitEthernet0/0", "SW1:FastEthernet0/3"],
  ],
  plan: {
    columns: ["Device", "Interface", "IPv4 address", "Remote login"],
    rows: [
      ["ADMIN", "Fa0", "10.80.1.10/24", ""],
      ["LEGACY", "Gi0/0", "10.80.1.1/24", "Telnet, line password `closet80`"],
      ["MODERN", "Gi0/0", "10.80.1.2/24", "SSH version 2, user `admin80`, secret `Mgmt80Lab`"],
    ],
  },
  tasks: [
    {title: "Address the devices", text: "Set the addresses from the plan and bring up the router ports. Ping both routers from ADMIN."},
    {title: "Allow Telnet on the old router", text: "On LEGACY set the hostname, then the password `closet80` on the remote lines 0 to 4, require it with `login`, and allow only Telnet with `transport input telnet`. Telnet sends everything, including the password, as readable text. Use it only on a network you control, and only where nothing else is possible."},
    {title: "Allow SSH on the new router", text: "On MODERN set the hostname, the domain `closet.example`, generate an RSA key, select SSH version 2, create the user `admin80` with the secret `Mgmt80Lab`, then on the remote lines require the local user and allow only SSH. SSH encrypts the session, including the login."},
    {title: "Connect to each router", text: "From ADMIN run `telnet 10.80.1.1` and enter the password. Run `exit` to come back. Then run `ssh -l admin80 10.80.1.2` and enter the secret. On each router run `show users` while a session is open."},
    {title: "Try the wrong protocol", text: "From ADMIN try `ssh` to LEGACY and `telnet` to MODERN. Each router refuses a protocol its remote lines do not allow."},
  ],
  answer: {
    LEGACY: `
      hostname LEGACY
      interface g0/0
       ip address 10.80.1.1 255.255.255.0
       no shutdown
      exit
      line vty 0 4
       password closet80
       login
       transport input telnet`,
    MODERN: `
      hostname MODERN
      interface g0/0
       ip address 10.80.1.2 255.255.255.0
       no shutdown
      exit
      ip domain-name closet.example
      crypto key generate rsa
      ip ssh version 2
      username admin80 secret Mgmt80Lab
      line vty 0 4
       login local
       transport input ssh`,
    ADMIN: `
      interface fa0
       ip address 10.80.1.10 255.255.255.0`,
  },
  practice: [
    {type: "connect", task: 4, text: "LEGACY accepts Telnet", from: "ADMIN", to: "10.80.1.1", port: 23, hint: "Telnet needs a line password."},
    {type: "connect", task: 5, text: "LEGACY refuses SSH", from: "ADMIN", to: "10.80.1.1", port: 22, reach: false, hint: "Choose which protocols its remote lines accept."},
    {type: "connect", task: 4, text: "MODERN accepts SSH", from: "ADMIN", to: "10.80.1.2", port: 22, hint: "SSH needs a domain name, a key pair and a user."},
    {type: "connect", task: 5, text: "MODERN refuses Telnet", from: "ADMIN", to: "10.80.1.2", port: 23, reach: false, hint: "Choose which protocols its remote lines accept."},
    {type: "address", task: 1, text: "MODERN g0/0 has its address", device: "MODERN", port: "g0/0", address: "10.80.1.2/24", hint: "Use the address in the plan."},
    {type: "config", task: 2, text: "LEGACY has its hostname", device: "LEGACY", line: "hostname LEGACY", hint: "Set the hostname."},
    {type: "config", task: 2, text: "LEGACY asks for a password on remote lines", device: "LEGACY", under: "line vty 0 4", line: "login", exact: true, hint: "A password alone is not asked for."},
    {type: "config", task: 2, text: "LEGACY's remote lines have a password", device: "LEGACY", under: "line vty 0 4", line: "password", hint: "Set it on the vty lines."},
    {type: "config", task: 3, text: "MODERN has its hostname", device: "MODERN", line: "hostname MODERN", hint: "Set the hostname."},
    {type: "config", task: 3, text: "MODERN has the user admin80", device: "MODERN", line: "username admin80", hint: "Create a local user."},
    {type: "config", task: 3, text: "MODERN has its domain name", device: "MODERN", line: "ip domain-name closet.example", hint: "Set the domain name."},
    {type: "config", task: 3, text: "MODERN uses SSH version 2", device: "MODERN", line: "ip ssh version 2", hint: "Select the version."},
    {type: "config", task: 3, text: "MODERN allows SSH only", device: "MODERN", under: "line vty 0 4", line: "transport input ssh", hint: "Set this on the vty lines."},
    {type: "config", task: 3, text: "MODERN asks for a local user", device: "MODERN", under: "line vty 0 4", line: "login local", hint: "Set this on the vty lines."},
  ],
  checks: [
    ping("ADMIN", "10.80.1.1", "LEGACY answers."),
    ping("ADMIN", "10.80.1.2", "MODERN answers."),
    {device: "ADMIN", command: "telnet 10.80.1.1", expect: /^$/, says: "ADMIN prompts for the line password.", sample: false},
    {device: "ADMIN", reply: true, command: "closet80", expect: "Connected to LEGACY.", says: "LEGACY accepts the line password over Telnet."},
    {device: "LEGACY", command: "show users", expect: /vty/, says: "LEGACY lists the remote session on a vty line.", sample: false},
    {device: "ADMIN", command: "exit", expect: "Returned from LEGACY.", says: "The Telnet session ends.", sample: false},
    {device: "ADMIN", command: "ssh -l admin80 10.80.1.2", expect: /^$/, says: "ADMIN prompts for the password of admin80.", sample: false},
    {device: "ADMIN", reply: true, command: "Mgmt80Lab", expect: "Connected to MODERN.", says: "MODERN accepts the user over SSH."},
    {device: "ADMIN", command: "exit", expect: "Returned from MODERN.", says: "The SSH session ends.", sample: false},
    {device: "ADMIN", command: "telnet 10.80.1.2", expect: "TELNET connection failed: refused.", says: "MODERN refuses Telnet."},
    {device: "ADMIN", command: "ssh -l admin80 10.80.1.1", expect: "SSH connection failed: refused.", says: "LEGACY refuses SSH."},
  ],
  troubleshooting: [
    "If Telnet times out, check the address of LEGACY and ping it first.",
    "If SSH is refused on MODERN, check the domain name, the RSA key and `transport input ssh` on the remote lines.",
  ],
  further: ["Make LEGACY refuse Telnet from every address except ADMIN with an access list on its remote lines."],
};
