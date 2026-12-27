import {ping} from "./lib.mjs";

export default {
  named: ["SW1"],
  id: "net-14-server-logins",
  course: "NET",
  topic: "Authentication servers",
  covers: ["authentication", "access-security", "remote-management"],
  title: "Check router logins on a server",
  about: "Sign in to a router over SSH with an account kept on a server, unplug the server and sign in with the local account, then compare RADIUS and TACACS+ frames.",
  minutes: 45,
  goal: "Have a router ask a server who may sign in, keep a local account for when the server cannot be reached, and see what each protocol shows on the wire.",
  scenario: "A company keeps administrator accounts on one server so that a new password does not have to be typed into every router. The router still needs one local account for the day the server is down.",
  roles: {SW1: "Management switch", R1: "Router that asks the server", SRV: "Authentication server", ADMIN: "Administrator PC"},
  nodes: [
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "R1", kind: "router", model: "R2"},
    {name: "SRV", kind: "server", model: "SERVER"},
    {name: "ADMIN", kind: "host", model: "PC"},
  ],
  links: [
    ["R1:GigabitEthernet0/0", "SW1:FastEthernet0/1"],
    ["SRV:GigabitEthernet0", "SW1:FastEthernet0/2"],
    ["ADMIN:FastEthernet0", "SW1:FastEthernet0/3"],
  ],
  plan: {
    columns: ["Device", "Interface", "IPv4 address", "Accounts and key"],
    rows: [
      ["R1", "Gi0/0", "10.90.1.1/24", "local user `local90`, secret `Spare90Lab`"],
      ["SRV", "Gi0", "10.90.1.10/24", "user `netadmin`, password `Server90Lab`; key `Shared90Key`"],
      ["ADMIN", "Fa0", "10.90.1.20/24", ""],
    ],
  },
  tasks: [
    {title: "Address the devices", text: "Set the addresses from the plan, name the router R1 and bring its port up. Ping the router from ADMIN."},
    {title: "Set up the server", text: "On SRV, open **Services**. Under **TACACS+**, turn the service on, add the client 10.90.1.1 with the key, and add the user `netadmin` with full access. Do the same under **RADIUS**. In a console, the same settings are `tacacs service`, `tacacs client`, `tacacs user` and `radius server`, `radius client`, `radius user`."},
    {title: "Prepare SSH and the local account", text: "On R1, set the domain `corp.example`, generate an RSA key, select SSH version 2, create `local90` with `username local90 privilege 15 secret Spare90Lab`, and allow only SSH on lines 0 to 4."},
    {title: "Turn on server checks", text: "On R1, run `aaa new-model`. Use the names SRV-TACACS and SRV-RADIUS. Describe the server twice with `tacacs server` and `radius server`, each with `address ipv4` and `key`. Then set `aaa authentication login default group tacacs+ local`, `aaa authorization exec default group tacacs+ local` and `aaa accounting exec default start-stop group tacacs+`. Keep your console session open until a second login works, or you may lock yourself out."},
    {title: "Sign in with the server account", text: "From ADMIN run `ssh -l netadmin 10.90.1.1`. Look at the accounting log on SRV, then `exit`."},
    {title: "See that a refusal is final", text: "While the server is connected, try `ssh -l local90 10.90.1.1`. It fails, although the password is right on R1: the server answered and said no, so R1 does not go on to `local`."},
    {title: "Unplug the server", text: "Unplug the cable from SRV and try `local90` again. After a few seconds without an answer R1 uses its own list and lets you in."},
    {title: "Compare what travels on the cable", text: "Plug the server back in. Sign in as `netadmin` again and open a TACACS+ frame: only the header can be read. Then on R1 set `aaa authentication login default group radius local`, sign in again and open the RADIUS Access-Request: the user name can be read, the password cannot."},
  ],
  answer: {
    SRV: `
      interface GigabitEthernet0
       ip address 10.90.1.10 255.255.255.0
       exit
      tacacs service
      tacacs client 10.90.1.1 key Shared90Key
      tacacs user netadmin password Server90Lab
      tacacs user netadmin privilege 15
      radius server
      radius client 10.90.1.1 secret Shared90Key
      radius user netadmin password Server90Lab
      radius user netadmin privilege 15`,
    ADMIN: `
      interface fa0
       ip address 10.90.1.20 255.255.255.0`,
    R1: `
      hostname R1
      interface g0/0
       ip address 10.90.1.1 255.255.255.0
       no shutdown
       exit
      ip domain-name corp.example
      crypto key generate rsa
      ip ssh version 2
      username local90 privilege 15 secret Spare90Lab
      aaa new-model
      tacacs server SRV-TACACS
       address ipv4 10.90.1.10
       key Shared90Key
       exit
      radius server SRV-RADIUS
       address ipv4 10.90.1.10 auth-port 1812 acct-port 1813
       key Shared90Key
       exit
      aaa authentication login default group tacacs+ local
      aaa authorization exec default group tacacs+ local
      aaa accounting exec default start-stop group tacacs+
      line vty 0 4
       transport input ssh`,
  },
  practice: [
    {type: "ping", task: 1, text: "ADMIN can reach R1", from: "ADMIN", to: "10.90.1.1", hint: "Check the addresses."},
    {type: "connect", task: 3, text: "R1 accepts SSH", from: "ADMIN", to: "10.90.1.1", port: 22, hint: "SSH needs a domain name, a key pair and remote lines that allow it."},
    {type: "serverLogin", task: 4, text: "R1 checks SSH logins with the server and has a local backup", device: "R1", hint: "The method list names the server group, then local."},
    {type: "config", task: 4, text: "R1 knows where the server is", device: "R1", under: "tacacs server SRV-TACACS", line: "address ipv4 10.90.1.10", hint: "Define the server by name."},
    {type: "config", task: 4, text: "R1 reports sessions to the server", device: "R1", line: "aaa accounting exec default start-stop group tacacs+", hint: "Look at the accounting commands."},
    {type: "config", task: 2, text: "SRV runs TACACS+", device: "SRV", line: "tacacs service", hint: "Add this under Services on SRV."},
    {type: "config", task: 2, text: "SRV has R1 as a TACACS+ client", device: "SRV", line: "tacacs client 10.90.1.1 key Shared90Key", exact: true, hint: "Add this under Services on SRV."},
    {type: "config", task: 2, text: "SRV has the TACACS+ user netadmin", device: "SRV", line: "tacacs user netadmin password Server90Lab", exact: true, hint: "Add this under Services on SRV."},
    {type: "config", task: 2, text: "The TACACS+ user has full access", device: "SRV", line: "tacacs user netadmin privilege 15", hint: "Add this under Services on SRV."},
    {type: "config", task: 2, text: "SRV runs RADIUS", device: "SRV", line: "radius server", hint: "Add this under Services on SRV."},
    {type: "config", task: 2, text: "SRV has R1 as a RADIUS client", device: "SRV", line: "radius client 10.90.1.1 secret Shared90Key", exact: true, hint: "Add this under Services on SRV."},
    {type: "config", task: 2, text: "SRV has the RADIUS user netadmin", device: "SRV", line: "radius user netadmin password Server90Lab", exact: true, hint: "Add this under Services on SRV."},
    {type: "config", task: 2, text: "The RADIUS user has full access", device: "SRV", line: "radius user netadmin privilege 15", hint: "Add this under Services on SRV."},
    {type: "config", task: 1, text: "R1 has its name", device: "R1", line: "hostname R1", hint: "Set the hostname."},
    {type: "config", task: 3, text: "R1 has its domain name", device: "R1", line: "ip domain-name corp.example", hint: "Set the domain name."},
    {type: "config", task: 3, text: "R1 uses SSH version 2", device: "R1", line: "ip ssh version 2", hint: "Select the version."},
    {type: "config", task: 3, text: "R1 has the local user", device: "R1", line: "username local90 privilege 15 secret Spare90Lab", exact: true, hint: "Create the user."},
    {type: "config", task: 3, text: "R1 allows SSH only", device: "R1", under: "line vty 0 4", line: "transport input ssh", hint: "Set this on the vty lines."},
    {type: "config", task: 4, text: "R1 knows the RADIUS server address", device: "R1", under: "radius server SRV-RADIUS", line: "address ipv4 10.90.1.10", hint: "Describe the server."},
    {type: "config", task: 4, text: "R1 has the TACACS+ key", device: "R1", under: "tacacs server SRV-TACACS", line: "key Shared90Key", exact: true, hint: "Set the key."},
    {type: "config", task: 4, text: "R1 has the RADIUS key", device: "R1", under: "radius server SRV-RADIUS", line: "key Shared90Key", exact: true, hint: "Set the key."},
    {type: "config", task: 4, text: "R1 asks the server what a user may do", device: "R1", line: "aaa authorization exec default group tacacs+ local", hint: "Set exec authorization."},
    {type: "address", task: 1, text: "SRV g0 has its address", device: "SRV", port: "g0", address: "10.90.1.10/24", hint: "Use the address in the plan."},
  ],
  checks: [
    ping("ADMIN", "10.90.1.1", "R1 answers."),
    {device: "ADMIN", command: "ssh -l netadmin 10.90.1.1", expect: /^$/, says: "R1 asks for the password of netadmin.", sample: false},
    {device: "ADMIN", reply: true, command: "Server90Lab", expect: "Connected to R1.", says: "The server accepts netadmin."},
    {device: "SRV", command: "show accounting log", expect: /start\s+netadmin\s+from 10\.90\.1\.1/, says: "SRV has a record that netadmin's session started."},
    {device: "ADMIN", command: "exit", expect: "Returned from R1.", says: "The session ends.", sample: false},
    {device: "ADMIN", command: "ssh -l local90 10.90.1.1", expect: /^$/, says: "R1 asks for the password of local90.", sample: false},
    {device: "ADMIN", reply: true, command: "Spare90Lab", expect: "Credentials did not match.", says: "The server does not know local90 and refuses. R1 does not try its local account."},
    {device: "ADMIN", reply: true, command: "Spare90Lab", expect: "Credentials did not match.", says: "The second try is refused too.", sample: false},
    {device: "ADMIN", reply: true, command: "Spare90Lab", expect: "Sign-in stopped", says: "After three tries the connection ends.", sample: false},
    {device: "ADMIN", unplug: "SRV:GigabitEthernet0", command: "ssh -l local90 10.90.1.1", expect: /^$/, says: "With the server unplugged, R1 still asks for a password.", sample: false},
    {device: "ADMIN", reply: true, command: "Spare90Lab", expect: "Connected to R1.", says: "The server does not answer, so R1 checks its local account."},
    {device: "R1", command: "show tacacs", expect: [/No answer\s+1/, /Accepted\s+1/], says: "R1 counted the accepted login and the one that got no answer."},
  ],
  troubleshooting: [
    "If the server account is refused, check the password on SRV. A refusal never falls back to the local account.",
    "If every server login takes several seconds and then fails, the server is not answering: compare the key on both devices and check that SRV lists R1's address as a client.",
    "If you are locked out of R1, reload it before saving the configuration.",
  ],
  further: ["Save the configuration, set a wrong key on R1 and predict which account works before you try it."],
};
