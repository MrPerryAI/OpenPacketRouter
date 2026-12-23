import {ping} from "./lib.mjs";

export default {
  id: "itn-01-first-config",
  course: "ITN",
  topic: "Basic device configuration",
  covers: ["connectivity-devices"],
  title: "First configuration of a switch and a router",
  about: "Name two devices, lock them with passwords and a banner, address them and save the result.",
  minutes: 30,
  goal: "Give a new switch and router a name, protect the console and privileged mode, put a management address on each and save the configuration.",
  scenario: "A branch office has one router (BR1), one switch (SW1) and an administrator's PC (ADMIN). Nothing is configured. The PC, the switch and the router share one subnet, 192.168.1.0/24, so you can reach each device from the PC once it has an address.",
  roles: {BR1: "Branch router", SW1: "Access switch", ADMIN: "Administrator PC"},
  nodes: [
    {name: "BR1", kind: "router", model: "R2"},
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "ADMIN", kind: "host", model: "PC"},
  ],
  links: [
    ["BR1:GigabitEthernet0/0", "SW1:GigabitEthernet0/1"],
    ["ADMIN:FastEthernet0", "SW1:FastEthernet0/1"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address", "Default gateway"],
    rows: [
      ["BR1", "GigabitEthernet0/0", "192.168.1.1/24", ""],
      ["SW1", "VLAN 1", "192.168.1.2/24", "192.168.1.1"],
      ["ADMIN", "FastEthernet0", "192.168.1.10/24", "192.168.1.1"],
    ],
  },
  tasks: [
    {title: "Name the devices", text: "On each console, go to privileged mode, then configuration mode, and set the hostnames to BR1 and SW1. Watch the prompt change.", hint: "`enable`, `configure terminal`, `hostname`."},
    {title: "Protect privileged mode", text: "On BR1 and SW1, set an enable secret of `class123`. Log out of privileged mode with `disable` and confirm that `enable` now asks for the secret."},
    {title: "Protect the console line", text: "On BR1 and SW1, require the password `cisco123` on the console line (`line console 0`, then `password` and `login`)."},
    {title: "Hide passwords in the configuration", text: "Turn on password encryption on both devices so line passwords are not shown in plain text by `show running-config`."},
    {title: "Add a login banner", text: "Set a message-of-the-day banner on both devices that warns that only authorised staff may log in."},
    {title: "Address BR1 and the PC", text: "Give BR1's GigabitEthernet0/0 the address from the plan and bring it up. Give ADMIN its address and default gateway."},
    {title: "Address the switch", text: "Set the default gateway and assign the management address to interface VLAN 1. Bring the interface up, then set the two cabled ports to access mode. The switch can answer on VLAN 1 once a port in that VLAN is forwarding."},
    {title: "Save", text: "Save the configuration on BR1 and SW1 so it survives a reload."},
  ],
  answer: {
    BR1: `
      hostname BR1
      enable secret class123
      service password-encryption
      banner motd ^Authorised staff only^
      line console 0
       password cisco123
       login
      interface GigabitEthernet0/0
       ip address 192.168.1.1 255.255.255.0
       no shutdown
      do copy running-config startup-config`,
    SW1: `
      hostname SW1
      enable secret class123
      service password-encryption
      banner motd ^Authorised staff only^
      line console 0
       password cisco123
       login
      ip default-gateway 192.168.1.1
      interface vlan1
       ip address 192.168.1.2 255.255.255.0
       no shutdown
      interface FastEthernet0/1
       switchport mode access
      interface GigabitEthernet0/1
       switchport mode access
      do copy running-config startup-config`,
    ADMIN: `
      interface FastEthernet0
       ip address 192.168.1.10 255.255.255.0
      ip default-gateway 192.168.1.1`,
  },
  practice: [
    {type: "config", task: 1, text: "BR1 is named BR1", device: "BR1", line: "hostname BR1", hint: "The name is set in global configuration mode."},
    {type: "ping", task: 6, text: "ADMIN can reach the router", from: "ADMIN", to: "192.168.1.1", hint: "Check the address and whether the router interface is turned on."},
    {type: "ping", task: 7, text: "ADMIN can reach the switch", from: "ADMIN", to: "192.168.1.2", hint: "A switch gets its address on a VLAN interface, which also has to be turned on."},
    {type: "config", task: 2, text: "SW1 asks for a secret before privileged mode", device: "SW1", line: "enable secret", hint: "Use the form of the command that hides the secret."},
    {type: "config", task: 5, text: "BR1 shows a banner at login", device: "BR1", line: "banner motd", hint: "Look up the banner command with ?."},
    {type: "config", task: 7, text: "SW1 has a default gateway", device: "SW1", line: "ip default-gateway", hint: "A switch needs one to answer devices on other networks."},
    {type: "config", task: 2, text: "BR1 has an enable secret", device: "BR1", line: "enable secret", hint: "Set the enable secret."},
    {type: "config", task: 3, text: "BR1's console has a password", device: "BR1", under: "line console 0", line: "password", hint: "Set it on line console 0."},
    {type: "config", task: 3, text: "BR1's console asks for the password", device: "BR1", under: "line console 0", line: "login", exact: true, hint: "A password alone is not asked for."},
    {type: "config", task: 4, text: "BR1 hides stored passwords", device: "BR1", line: "service password-encryption", hint: "Turn on password encryption."},
    {type: "saved", task: 8, text: "BR1's configuration is saved", device: "BR1", hint: "Copy the running configuration to the startup configuration."},
    {type: "config", task: 2, text: "SW1 has an enable secret", device: "SW1", line: "enable secret", hint: "Set the enable secret."},
    {type: "config", task: 3, text: "SW1's console has a password", device: "SW1", under: "line console 0", line: "password", hint: "Set it on line console 0."},
    {type: "config", task: 3, text: "SW1's console asks for the password", device: "SW1", under: "line console 0", line: "login", exact: true, hint: "A password alone is not asked for."},
    {type: "config", task: 4, text: "SW1 hides stored passwords", device: "SW1", line: "service password-encryption", hint: "Turn on password encryption."},
    {type: "saved", task: 8, text: "SW1's configuration is saved", device: "SW1", hint: "Copy the running configuration to the startup configuration."},
    {type: "config", task: 1, text: "SW1 has its hostname", device: "SW1", line: "hostname SW1", hint: "Set the hostname."},
    {type: "config", task: 5, text: "SW1 shows a login banner", device: "SW1", line: "banner motd", hint: "Add a message-of-the-day banner."},
    {type: "config", task: 7, text: "The two cabled ports are access ports", device: "SW1", under: "interface fa0/1, g0/1", line: "switchport mode access", hint: "Set the mode on both ports."},
    {type: "config", task: 6, text: "ADMIN has its default gateway", device: "ADMIN", line: "ip default-gateway 192.168.1.1", hint: "Use the router address."},
  ],
  checks: [
    {device: "BR1", command: "show ip interface brief", expect: /Gi0\/0\s+192\.168\.1\.1\/24\s+manual\s+up\s+up/, says: "GigabitEthernet0/0 has 192.168.1.1/24 and is up and up."},
    {device: "SW1", command: "show running-config", expect: [/hostname SW1/, /enable secret/, /banner motd/], reject: /class123/, says: "The hostname, an enable secret and the banner are there, and the secret itself is not shown in plain text."},
    {device: "BR1", command: "show startup-config", expect: /hostname BR1/, says: "The saved configuration has the hostname, so it survives a reload."},
    ping("ADMIN", "192.168.1.1", "The router answers the PC."),
    ping("ADMIN", "192.168.1.2", "The switch answers the PC."),
    ping("BR1", "192.168.1.10", "The router reaches the PC."),
  ],
  troubleshooting: [
    "A ping to the router fails: check `show ip interface brief` on BR1. An interface that is administratively down needs `no shutdown`.",
    "A ping to the switch fails: the VLAN 1 interface also needs `no shutdown`.",
  ],
  further: ["Run `copy running-config startup-config`, then `reload`, and see which settings survive.", "Change the enable secret and look at how it appears in `show running-config`."],
};
