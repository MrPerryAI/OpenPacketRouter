import {ping} from "./lib.mjs";

export default {
  named: ["SW1"],
  id: "itn-02-ssh-access",
  course: "ITN",
  topic: "Basic device configuration",
  covers: ["remote-management", "device-security", "encryption"],
  title: "Manage a router over SSH",
  about: "Set up a local account and use SSH to sign in to a router from a PC.",
  minutes: 20,
  goal: "Sign in to the router over SSH from ADMIN and verify that the router refuses Telnet.",
  scenario: "A library technician needs to manage the circulation desk router from an administrator PC. ADMIN and the router R1 are cabled to the same access switch.",
  roles: {R1: "Library router", SW1: "Access switch", ADMIN: "Administrator PC"},
  nodes: [
    {name: "R1", kind: "router", model: "R2"},
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "ADMIN", kind: "host", model: "PC"},
  ],
  links: [
    ["R1:GigabitEthernet0/0", "SW1:GigabitEthernet0/1"],
    ["ADMIN:FastEthernet0", "SW1:FastEthernet0/1"],
  ],
  plan: {
    columns: ["Device", "Interface", "IPv4 address"],
    rows: [
      ["R1", "GigabitEthernet0/0", "192.168.12.1/24"],
      ["ADMIN", "FastEthernet0", "192.168.12.10/24"],
    ],
  },
  tasks: [
    {title: "Set up the management link", text: "Configure the addresses in the plan and bring up R1's GigabitEthernet0/0. Ping R1 from ADMIN before setting up remote access."},
    {title: "Set the SSH identity", text: "Set the router hostname to R1 and its domain to `library.example`. Generate the RSA key. SSH uses version 2 by default. Confirm it with `show ip ssh`.", hint: "`ip domain-name`, `crypto key generate rsa`."},
    {title: "Secure the remote lines", text: "Create the local account `operator` with the lab secret `Library42`. On VTY lines 0 through 4, select local authentication and allow SSH only.", hint: "`username` with `secret`, then `login local` and `transport input ssh` under `line vty 0 4`."},
    {title: "Sign in from ADMIN", text: "Start SSH with the operator account. Enter the lab secret at the Password prompt, check that the prompt changes to R1, and use `exit` to return to ADMIN. Try Telnet to the same address."},
  ],
  answer: {
    R1: `
      hostname R1
      interface g0/0
       ip address 192.168.12.1 255.255.255.0
       no shutdown
      exit
      ip domain-name library.example
      crypto key generate rsa
      username operator secret Library42
      line vty 0 4
       login local
       transport input ssh`,
    ADMIN: `
      interface fa0
       ip address 192.168.12.10 255.255.255.0`,
  },
  practice: [
    {type: "ping", task: 1, text: "ADMIN can reach R1", from: "ADMIN", to: "192.168.12.1", hint: "Both ends need an address in the same network, and the router interface must be on."},
    {type: "connect", task: 4, text: "R1 accepts SSH connections", from: "ADMIN", to: "192.168.12.1", port: 22, hint: "SSH needs a domain name, a key pair and remote lines that allow it."},
    {type: "connect", task: 4, text: "R1 refuses Telnet connections", from: "ADMIN", to: "192.168.12.1", port: 23, reach: false, hint: "Choose which protocols the remote lines accept."},
    {type: "config", task: 3, text: "R1 checks remote logins against its own user list", device: "R1", under: "line vty 0 4", line: "login local", hint: "Look under the remote lines."},
    {type: "config", task: 2, text: "R1 has its hostname", device: "R1", line: "hostname R1", hint: "Set the hostname."},
    {type: "config", task: 2, text: "R1 has its domain name", device: "R1", line: "ip domain-name library.example", hint: "Set the domain name."},
    {type: "config", task: 3, text: "R1 has the user operator", device: "R1", line: "username operator", hint: "Create a local user."},
    {type: "config", task: 3, text: "Remote lines accept SSH only", device: "R1", under: "line vty 0 4", line: "transport input ssh", hint: "Set this on the vty lines."},
  ],
  checks: [
    ping("ADMIN", "192.168.12.1", "R1 answers from the local subnet."),
    {device: "R1", command: "show ip ssh", expect: [/SSH identity ready/i, /R1\.library\.example/i], says: "SSH is enabled for R1.library.example."},
    {device: "ADMIN", command: "ssh -l operator 192.168.12.1", expect: /^$/, says: "ADMIN prompts for the operator password.", sample: false},
    {device: "ADMIN", reply: true, command: "Library42", expect: "Connected to R1.", says: "Enter the lab secret at the Password prompt. The router accepts the login and shows the R1 prompt."},
    {device: "ADMIN", command: "exit", expect: "Returned from R1.", says: "The SSH session ends and the ADMIN prompt returns."},
    {device: "ADMIN", command: "telnet 192.168.12.1", expect: "TELNET connection failed: refused.", says: "R1 refuses Telnet on the remote lines."},
  ],
  troubleshooting: [
    "If SSH fails to connect after a successful ping, check the domain, RSA key, and VTY transport settings.",
    "If the password is rejected, check that the account name matches and the VTY lines use local authentication.",
  ],
  further: ["While signed in over SSH, use `show users` to find the operator session on a VTY line."],
};
