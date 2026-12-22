import {ping} from "./lib.mjs";

export default {
  id: "ensa-08-device-hardening",
  course: "ENSA",
  topic: "Network management",
  covers: ["device-security", "remote-management", "access-security"],
  title: "Harden a routed office network",
  about: "Protect console and remote access and secure unused and host-facing switch ports.",
  minutes: 40,
  goal: "Keep the office network reachable while allowing only the administrator to open remote sessions on the router and switch.",
  scenario: "An office PC plugs into an access switch, and the switch uplink connects to the site router. The administrator's PC plugs into a separate routed port so management sessions to the switch cross the router.",
  roles: {R1: "Site router", SW1: "Office switch", ADMIN: "Administrator PC", OFFICE: "Office PC"},
  nodes: [
    {name: "R1", kind: "router", model: "R2"},
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "ADMIN", kind: "host", model: "PC"},
    {name: "OFFICE", kind: "host", model: "PC"},
  ],
  links: [
    ["ADMIN:FastEthernet0", "R1:GigabitEthernet0/0"],
    ["R1:GigabitEthernet0/1", "SW1:GigabitEthernet0/1"],
    ["OFFICE:FastEthernet0", "SW1:FastEthernet0/1"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address", "Default gateway"],
    rows: [
      ["R1", "Gi0/0", "10.18.1.1/24", ""],
      ["R1", "Gi0/1", "10.18.30.1/24", ""],
      ["SW1", "VLAN 30", "10.18.30.2/24", "10.18.30.1"],
      ["ADMIN", "Fa0", "10.18.1.10/24", "10.18.1.1"],
      ["OFFICE", "Fa0", "10.18.30.10/24", "10.18.30.1"],
    ],
  },
  tasks: [
    {title: "Build the office VLAN and route to it", text: "On SW1, create VLAN 30 and put Fa0/1 and Gi0/1 in it as access ports. Configure the VLAN 30 interface, the router ports and both PCs using the plan. Bring up the routed ports and the VLAN interface, and set SW1's default gateway."},
    {title: "Protect the local consoles", text: "On R1 and SW1, set their hostnames, create user `netadmin` with password `net18lab`, and set enable secret `enable18lab`. Turn on password encryption. Require local login on console 0 and set its idle timeout to five minutes. Add a banner reading `Authorised staff only`."},
    {title: "Allow SSH from ADMIN", text: "On both devices, use domain `lab.example`, generate an RSA identity and select SSH version 2. Create standard ACL 18 permitting ADMIN alone. Set vty lines 0 through 15 to local login and SSH only, with a five-minute idle timeout and ACL 18 as the inbound access class."},
    {title: "Secure the switch ports", text: "Shut down SW1 Fa0/2 through Fa0/8. Use rapid PVST+ and enable PortFast and BPDU Guard on the OFFICE port Fa0/1. Enable errdisable recovery for BPDU Guard with a 60-second interval."},
    {title: "Test and save", text: "Use `ssh -l netadmin` from ADMIN to sign into R1 at 10.18.1.1 and SW1 at 10.18.30.2. From OFFICE, try SSH to R1 at 10.18.30.1 and confirm it is refused. Save the configuration on R1 and SW1."},
  ],
  answer: {
    R1: `
      hostname R1
      enable secret enable18lab
      username netadmin password net18lab
      service password-encryption
      banner motd ^Authorised staff only^
      line console 0
       login local
       exec-timeout 5
       exit
      ip domain-name lab.example
      crypto key generate rsa
      ip ssh version 2
      access-list 18 permit host 10.18.1.10
      line vty 0 15
       login local
       transport input ssh
       exec-timeout 5
       access-class 18 in
       exit
      interface g0/0
       ip address 10.18.1.1 255.255.255.0
       no shutdown
      interface g0/1
       ip address 10.18.30.1 255.255.255.0
       no shutdown
      do copy running-config startup-config`,
    SW1: `
      hostname SW1
      enable secret enable18lab
      username netadmin password net18lab
      service password-encryption
      banner motd ^Authorised staff only^
      line console 0
       login local
       exec-timeout 5
       exit
      ip domain-name lab.example
      crypto key generate rsa
      ip ssh version 2
      access-list 18 permit host 10.18.1.10
      line vty 0 15
       login local
       transport input ssh
       exec-timeout 5
       access-class 18 in
       exit
      vlan 30
       exit
      spanning-tree mode rapid-pvst
      errdisable recovery cause bpduguard
      errdisable recovery interval 60
      interface fa0/1
       switchport mode access
       switchport access vlan 30
       spanning-tree portfast
       spanning-tree bpduguard enable
      interface g0/1
       switchport mode access
       switchport access vlan 30
      interface range fa0/2 - 8
       shutdown
       exit
      interface vlan30
       ip address 10.18.30.2 255.255.255.0
       no shutdown
      ip default-gateway 10.18.30.1
      do copy running-config startup-config`,
    ADMIN: `
      interface fa0
       ip address 10.18.1.10 255.255.255.0
      ip default-gateway 10.18.1.1`,
    OFFICE: `
      interface fa0
       ip address 10.18.30.10 255.255.255.0
      ip default-gateway 10.18.30.1`,
  },
  practice: [
    {type: "ping", text: "ADMIN can reach the office PC", from: "ADMIN", to: "10.18.30.10", hint: "Check addresses and the access VLAN."},
    {type: "ping", text: "ADMIN can reach the switch", from: "ADMIN", to: "10.18.30.2", hint: "The switch needs a VLAN interface and a gateway."},
    {type: "connect", text: "R1 accepts SSH from ADMIN", from: "ADMIN", to: "10.18.1.1", port: 22, hint: "SSH needs a domain name, a key pair and a user."},
    {type: "connect", text: "R1 refuses Telnet", from: "ADMIN", to: "10.18.1.1", port: 23, reach: false, hint: "Choose which protocols the remote lines accept."},
    {type: "config", text: "An unused switch port is turned off", device: "SW1", under: "interface fa0/5", line: "shutdown", hint: "Unused ports can be shut down as a range."},
    {type: "config", text: "A port that shuts after BPDU Guard comes back by itself", device: "SW1", line: "errdisable recovery cause bpduguard", hint: "Turn on recovery for that cause."},
  ],
  checks: [
    ping("ADMIN", "10.18.30.10", "ADMIN reaches the office PC across the router."),
    ping("ADMIN", "10.18.30.2", "ADMIN reaches the switch management address across the router."),
    {device: "R1", command: "show ip ssh", expect: /SSH.*(ready|enabled)/i, says: "SSH is ready on R1."},
    {device: "OFFICE", command: "ssh -l netadmin 10.18.30.1", expect: /SSH connection failed: refused/, says: "The vty access class refuses SSH from OFFICE."},
    {device: "ADMIN", command: "telnet 10.18.1.1", expect: /TELNET connection failed: refused/, says: "R1 refuses Telnet even from ADMIN."},
    {device: "SW1", command: "show interfaces status", expect: Array.from({length: 7}, (_, i) => new RegExp(`Fa0/${i + 2}\\s+disabled\\b`)), says: "All seven unused FastEthernet ports are disabled."},
    {device: "SW1", command: "show errdisable recovery", expect: [/bpduguard.*enabled/i, /Recovery interval: 60 s/], says: "BPDU Guard recovery is enabled with a 60-second interval."},
    {device: "SW1", command: "show startup-config", expect: [/banner motd/, /line console 0\n login local\n exec-timeout 5 0/, /transport input ssh/, /access-class 18 in/, /spanning-tree bpdu-guard/], reject: /net18lab|enable18lab/, says: "The saved switch configuration includes the banner, login rules and BPDU Guard, with the passwords hidden."},
  ],
  troubleshooting: [
    "If ADMIN cannot reach the switch, check VLAN 30 membership on both cabled switch ports and SW1's default gateway.",
    "If the administrator can ping but cannot connect by SSH, check the SSH identity, local user and source address in ACL 18.",
  ],
  further: ["In Studio, temporarily replace OFFICE on Fa0/1 with a switch running rapid PVST+. Check `show interfaces status err-disabled`, then remove the extra switch and observe recovery."],
};
