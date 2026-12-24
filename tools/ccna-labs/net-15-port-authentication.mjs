import {ping, noPing} from "./lib.mjs";

const PORT = ` switchport mode access
       switchport access vlan 10
       dot1x pae authenticator
       mab
       authentication port-control auto
       dot1x timeout tx-period 5`;

export default {
  id: "net-15-port-authentication",
  course: "NET",
  topic: "Port authentication (802.1X)",
  covers: ["authentication", "switch-features", "access-security"],
  title: "Let only known devices use a switch port",
  about: "Turn on 802.1X so a switch asks a RADIUS server before a port passes traffic: a known laptop gets its VLAN from the server, an unknown one is refused, a printer is let in by its MAC address, and then the server is unplugged.",
  minutes: 50,
  goal: "Keep switch ports closed until the server accepts the device behind them, and decide what happens when the server cannot be reached.",
  scenario: "A school office has wall ports that anyone can plug into. Staff laptops sign in with an account, the printer cannot sign in, and a visitor's laptop should get nowhere. One server in the management VLAN keeps the accounts.",
  roles: {SW1: "Access switch that checks each port", SRV: "RADIUS server", FILES: "File server for staff", LAPTOP: "Staff laptop", VISITOR: "Visitor's laptop", PRINTER: "Office printer"},
  nodes: [
    {name: "SRV", kind: "server", model: "SERVER"},
    {name: "FILES", kind: "server", model: "SERVER"},
    {name: "LAPTOP", kind: "host", model: "LAPTOP"},
    {name: "VISITOR", kind: "host", model: "LAPTOP"},
    {name: "PRINTER", kind: "host", model: "PC"},
    {name: "SW1", kind: "switch", model: "S8"},
  ],
  links: [
    ["LAPTOP:FastEthernet0", "SW1:FastEthernet0/1"],
    ["VISITOR:FastEthernet0", "SW1:FastEthernet0/2"],
    ["PRINTER:FastEthernet0", "SW1:FastEthernet0/3"],
    ["FILES:GigabitEthernet0", "SW1:FastEthernet0/4"],
    ["SRV:GigabitEthernet0", "SW1:FastEthernet0/8"],
  ],
  plan: {
    columns: ["Device", "Switch port", "VLAN", "IPv4 address", "Account and key"],
    rows: [
      ["SW1", "", "10, 20, 99", "VLAN 10: 10.15.10.2/24, VLAN 99: 10.15.99.2/24", "RADIUS key `Office15Key`"],
      ["SRV", "Fa0/8", "99", "10.15.99.10/24", ""],
      ["FILES", "Fa0/4", "20 STAFF", "10.15.20.10/24", ""],
      ["LAPTOP", "Fa0/1", "from the server", "10.15.20.11/24", "`alice`, password `Staff15Pass`"],
      ["VISITOR", "Fa0/2", "10 OFFICE", "10.15.10.40/24", "none"],
      ["PRINTER", "Fa0/3", "10 OFFICE", "10.15.10.30/24", "its MAC address"],
    ],
  },
  tasks: [
    {title: "Prepare VLANs and addresses", text: "On SW1, create VLAN 10 `OFFICE`, VLAN 20 `STAFF` and VLAN 99, give interfaces `vlan 10` and `vlan 99` their addresses, put Fa0/4 in VLAN 20 and Fa0/8 in VLAN 99. Address SRV, FILES, LAPTOP, VISITOR and PRINTER from the plan."},
    {title: "Set up the server", text: "On SRV, open **Services** and turn on **RADIUS**. Add the client 10.15.99.2 with the key, and the user `alice` with her password and VLAN 20."},
    {title: "Point the switch at the server", text: "On SW1, run `aaa new-model`, describe the server with `radius server` (`address ipv4` and `key`), set `aaa authentication dot1x default group radius` and turn 802.1X on with `dot1x system-auth-control`."},
    {title: "Close the three user ports", text: "On Fa0/1, Fa0/2 and Fa0/3 set `switchport mode access`, VLAN 10, `dot1x pae authenticator`, `mab` and `authentication port-control auto`. Set `dot1x timeout tx-period 5` so you do not wait long for devices that cannot sign in.", hint: "The switch asks for a sign-in three times before it tries the MAC address."},
    {title: "Sign the laptop in", text: "On LAPTOP, open **Desktop**, **IP Configuration**, and save the account under **802.1X sign-in on the cable**. Then look at `show authentication sessions` on SW1 and ping FILES from the laptop. In Simulation mode you can watch the EAPOL frames and the RADIUS messages."},
    {title: "Let the printer in", text: "The printer cannot sign in, so the switch offers its MAC address to the server, which refuses it. Read the MAC address in `show authentication sessions`, then add a RADIUS user whose name and password are both that address, written as twelve characters with no colons. On SW1, run `clear authentication sessions interface FastEthernet0/3`."},
    {title: "Keep staff working without the server", text: "On Fa0/1 add `authentication event server dead action authorize vlan 20`. Unplug SRV, run `clear authentication sessions interface FastEthernet0/1`, wait about half a minute and look at the sessions again. The laptop is let in without being checked, and the visitor is still refused. Plug SRV back in before you use Check my work: the server has to be reachable again for every check to pass."},
  ],
  answer: {
    SRV: `
      interface GigabitEthernet0
       ip address 10.15.99.10 255.255.255.0
       exit
      radius server
      radius client 10.15.99.2 secret Office15Key
      radius user alice password Staff15Pass
      radius user alice vlan 20
      radius user 020000000005 password 020000000005`,
    FILES: `
      interface GigabitEthernet0
       ip address 10.15.20.10 255.255.255.0`,
    VISITOR: `
      interface fa0
       ip address 10.15.10.40 255.255.255.0`,
    PRINTER: `
      interface fa0
       ip address 10.15.10.30 255.255.255.0`,
    SW1: `
      vlan 10
       name OFFICE
       exit
      vlan 20
       name STAFF
       exit
      vlan 99
       exit
      interface vlan 10
       ip address 10.15.10.2 255.255.255.0
       no shutdown
       exit
      interface vlan 99
       ip address 10.15.99.2 255.255.255.0
       no shutdown
       exit
      interface FastEthernet0/4
       switchport mode access
       switchport access vlan 20
       exit
      interface FastEthernet0/8
       switchport mode access
       switchport access vlan 99
       exit
      aaa new-model
      radius server SRV
       address ipv4 10.15.99.10
       key Office15Key
       exit
      aaa authentication dot1x default group radius
      dot1x system-auth-control
      interface FastEthernet0/1
      ${PORT}
       authentication event server dead action authorize vlan 20
       exit
      interface FastEthernet0/2
      ${PORT}
       exit
      interface FastEthernet0/3
      ${PORT}`,
    LAPTOP: `
      interface fa0
       ip address 10.15.20.11 255.255.255.0
       exit
      dot1x supplicant username alice password Staff15Pass`,
  },
  practice: [
    {type: "vlan", task: 1, text: "SW1 has VLAN 10 named OFFICE", device: "SW1", vlan: 10, name: "OFFICE", hint: "Create the VLAN and give it its name."},
    {type: "vlan", task: 1, text: "SW1 has VLAN 20 named STAFF", device: "SW1", vlan: 20, name: "STAFF", hint: "Create the VLAN and give it its name."},
    {type: "config", task: 1, text: "SW1 has its VLAN 10 address", device: "SW1", under: "interface vlan10", line: "ip address 10.15.10.2 255.255.255.0", hint: "Use the address in the plan."},
    {type: "config", task: 1, text: "SW1 has its VLAN 99 address", device: "SW1", under: "interface vlan99", line: "ip address 10.15.99.2 255.255.255.0", hint: "Use the address in the plan."},
    {type: "access", task: 1, text: "SW1 fa0/4 is an access port in VLAN 20", device: "SW1", port: "fa0/4", vlan: 20, set: true, hint: "Set the port to access mode and give it its VLAN."},
    {type: "access", task: 1, text: "SW1 fa0/8 is an access port in VLAN 99", device: "SW1", port: "fa0/8", vlan: 99, set: true, hint: "Set the port to access mode and give it its VLAN."},
    {type: "address", task: 1, text: "SRV g0 has its address", device: "SRV", port: "g0", address: "10.15.99.10/24", hint: "Use the address in the plan."},
    {type: "address", task: 1, text: "FILES g0 has its address", device: "FILES", port: "g0", address: "10.15.20.10/24", hint: "Use the address in the plan."},
    {type: "address", task: 1, text: "LAPTOP fa0 has its address", device: "LAPTOP", port: "fa0", address: "10.15.20.11/24", hint: "Use the address in the plan."},
    {type: "address", task: 1, text: "VISITOR fa0 has its address", device: "VISITOR", port: "fa0", address: "10.15.10.40/24", hint: "Use the address in the plan."},
    {type: "address", task: 1, text: "PRINTER fa0 has its address", device: "PRINTER", port: "fa0", address: "10.15.10.30/24", hint: "Use the address in the plan."},
    {type: "config", task: 2, text: "SRV runs RADIUS", device: "SRV", line: "radius server", hint: "Turn RADIUS on under Services."},
    {type: "config", task: 2, text: "SRV has the switch as a client", device: "SRV", line: "radius client 10.15.99.2 secret Office15Key", exact: true, hint: "Add the client with its key."},
    {type: "config", task: 2, text: "SRV has the user alice", device: "SRV", line: "radius user alice password Staff15Pass", exact: true, hint: "Add the user."},
    {type: "config", task: 2, text: "alice is given VLAN 20", device: "SRV", line: "radius user alice vlan 20", hint: "Set the VLAN on the user."},
    {type: "config", task: 3, text: "SW1 uses AAA", device: "SW1", line: "aaa new-model", hint: "Turn on the AAA model."},
    {type: "config", task: 3, text: "SW1 knows the server address", device: "SW1", under: "radius server *", line: "address ipv4 10.15.99.10", hint: "Describe the server."},
    {type: "config", task: 3, text: "SW1 has the server key", device: "SW1", under: "radius server *", line: "key Office15Key", exact: true, hint: "Set the key."},
    {type: "config", task: 3, text: "802.1X asks the RADIUS server", device: "SW1", line: "aaa authentication dot1x default group radius", hint: "Set the method list."},
    {type: "config", task: 3, text: "802.1X is on for the switch", device: "SW1", line: "dot1x system-auth-control", hint: "Turn it on globally."},
    {type: "config", task: 4, text: "The user ports are access ports", device: "SW1", under: "interface fa0/1, fa0/2, fa0/3", line: "switchport mode access", hint: "Set the mode."},
    {type: "config", task: 4, text: "The user ports start in VLAN 10", device: "SW1", under: "interface fa0/1, fa0/2, fa0/3", line: "switchport access vlan 10", hint: "Set the VLAN."},
    {type: "config", task: 4, text: "The user ports check who connects", device: "SW1", under: "interface fa0/1, fa0/2, fa0/3", line: "dot1x pae authenticator", hint: "Make the port an authenticator."},
    {type: "config", task: 4, text: "The user ports can try the MAC address", device: "SW1", under: "interface fa0/1, fa0/2, fa0/3", line: "mab", hint: "Turn on MAC authentication bypass."},
    {type: "config", task: 4, text: "The user ports stay closed until accepted", device: "SW1", under: "interface fa0/1, fa0/2, fa0/3", line: "authentication port-control auto", hint: "Set port control."},
    {type: "config", task: 4, text: "The user ports wait 5 seconds between requests", device: "SW1", under: "interface fa0/1, fa0/2, fa0/3", line: "dot1x timeout tx-period 5", hint: "Set the timer."},
    {type: "config", task: 5, text: "The laptop has the sign-in account", device: "LAPTOP", line: "dot1x supplicant username alice password Staff15Pass", exact: true, hint: "Save the account on the laptop."},
    {type: "ping", task: 5, text: "The staff laptop reaches the file server", from: "LAPTOP", to: "10.15.20.10", hint: "Check the session on SW1."},
    {type: "config", task: 6, text: "SRV has an account for the printer", device: "SRV", line: "radius user 020000000005 password 020000000005", hint: "Use the MAC address as name and password."},
    {type: "ping", task: 6, text: "The printer reaches the switch", from: "PRINTER", to: "10.15.10.2", hint: "The switch offers its MAC address after the sign-in requests go unanswered."},
    {type: "ping", task: 6, text: "The visitor's laptop gets no answer", from: "VISITOR", to: "10.15.10.2", reach: false, hint: "A device the server does not know stays blocked."},
    {type: "config", task: 7, text: "Fa0/1 still works if the server is gone", device: "SW1", under: "interface fa0/1", line: "authentication event server dead action authorize vlan 20", hint: "Set what the port does when no server answers."},
  ],
  checks: [
    {device: "SW1", wait: 120, command: "show authentication sessions", expect: [/FastEthernet0\/1\s+\S+\s+dot1x\s+data\s+Authorized\s+20\s+alice/, /FastEthernet0\/2\s+\S+\s+mab\s+data\s+Refused/, /FastEthernet0\/3\s+\S+\s+mab\s+data\s+Authorized\s+10/], says: "The laptop is in VLAN 20 as alice, the printer is let in by its MAC address, and the visitor is refused."},
    ping("LAPTOP", "10.15.20.10", "The staff laptop reaches the file server."),
    ping("PRINTER", "10.15.10.2", "The printer reaches the switch's address in VLAN 10."),
    noPing("VISITOR", "10.15.10.2", "The visitor's laptop gets no answer."),
    {device: "SW1", unplug: "SRV:GigabitEthernet0", command: "clear authentication sessions interface FastEthernet0/1", expect: "cleared", says: "With the server unplugged, the laptop's port starts over.", sample: false},
    {device: "SW1", wait: 60, command: "show authentication sessions interface FastEthernet0/1 details", expect: [/Status\s+Authorized/, /critical access/, /VLAN\s+20/], says: "No server answers, so the port gives the laptop critical access in VLAN 20.", sample: false},
    ping("LAPTOP", "10.15.20.10", "Staff can still work."),
  ],
  troubleshooting: [
    "Nothing is authorized: check that the switch can ping 10.15.99.10 and that the key is the same on both, and that `dot1x system-auth-control` is set.",
    "The laptop is refused: check the password on SRV and on the laptop, then run `clear authentication sessions` on SW1.",
    "A port shows no session: the switch asks three times, five seconds apart, before it tries the MAC address. Wait half a minute.",
  ],
  further: ["Add `authentication violation restrict` to a port and think about what would happen if someone put a small switch behind it."],
};
