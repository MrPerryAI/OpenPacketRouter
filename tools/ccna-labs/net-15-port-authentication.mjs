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
    {title: "Keep staff working without the server", text: "On Fa0/1 add `authentication event server dead action authorize vlan 20`. Unplug SRV, run `clear authentication sessions interface FastEthernet0/1`, wait about half a minute and look at the sessions again. The laptop is let in without being checked, and the visitor is still refused."},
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
  checks: [
    {device: "SW1", wait: 120, command: "show authentication sessions", expect: [/FastEthernet0\/1\s+\S+\s+dot1x\s+data\s+Authorized\s+20\s+alice/, /FastEthernet0\/2\s+\S+\s+mab\s+data\s+Refused/, /FastEthernet0\/3\s+\S+\s+mab\s+data\s+Authorized\s+10/], says: "The laptop is in VLAN 20 as alice, the printer is let in by its MAC address, and the visitor is refused."},
    ping("LAPTOP", "10.15.20.10", "The staff laptop reaches the file server."),
    ping("PRINTER", "10.15.10.2", "The printer reaches the switch's address in VLAN 10."),
    noPing("VISITOR", "10.15.10.2", "The visitor's laptop gets no answer."),
    {device: "SW1", unplug: "SRV:GigabitEthernet0", command: "clear authentication sessions interface FastEthernet0/1", expect: "cleared", says: "With the server unplugged, the laptop's port starts over.", sample: false},
    {device: "SW1", wait: 60, command: "show authentication sessions interface FastEthernet0/1 details", expect: [/Status\s+Authorized/, /critical access/, /VLAN\s+20/], says: "No server answers, so the port gives the laptop critical access in VLAN 20."},
    ping("LAPTOP", "10.15.20.10", "Staff can still work."),
  ],
  troubleshooting: [
    "Nothing is authorized: check that the switch can ping 10.15.99.10 and that the key is the same on both, and that `dot1x system-auth-control` is set.",
    "The laptop is refused: check the password on SRV and on the laptop, then run `clear authentication sessions` on SW1.",
    "A port shows no session: the switch asks three times, five seconds apart, before it tries the MAC address. Wait half a minute.",
  ],
  further: ["Add `authentication violation restrict` to a port and think about what would happen if someone put a small switch behind it."],
};
