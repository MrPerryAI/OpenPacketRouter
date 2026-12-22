import {noPing, ping} from "./lib.mjs";

export default {
  id: "net-11-dmz-stateful-firewall",
  course: "NET",
  covers: ["security-devices", "firewall-features", "specialized-devices", "access-security"],
  topic: "Firewalls and zones",
  title: "Build a DMZ with a stateful firewall",
  about: "Put a firewall between an inside network, the internet and a DMZ, and write the policy that decides what crosses each boundary.",
  minutes: 30,
  goal: "Let the office reach the internet and the web server, let the internet reach only the web server's web port, and keep the DMZ from starting anything towards the office.",
  scenario: "A small company runs its public web server in a separate DMZ network. One firewall joins the office network (inside), the internet (outside) and the DMZ. A firewall drops every packet between zones until a policy permits it, and it remembers the connections it permitted, so replies come back without extra rules.",
  roles: {FW: "Firewall", PC1: "Office PC", WEB: "Public web server", OUTSIDE: "Host on the internet"},
  nodes: [
    {name: "FW", kind: "router", model: "FW"},
    {name: "PC1", kind: "host", model: "PC"},
    {name: "WEB", kind: "server", model: "SERVER"},
    {name: "OUTSIDE", kind: "server", model: "SERVER"},
  ],
  links: [
    ["PC1:FastEthernet0", "FW:GigabitEthernet0/0"],
    ["OUTSIDE:GigabitEthernet0", "FW:GigabitEthernet0/1"],
    ["WEB:GigabitEthernet0", "FW:GigabitEthernet0/2"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address", "Default gateway", "Zone"],
    rows: [
      ["FW", "Gi0/0", "10.50.1.1/24", "", "inside"],
      ["FW", "Gi0/1", "203.0.113.1/24", "", "outside"],
      ["FW", "Gi0/2", "10.50.2.1/24", "", "dmz"],
      ["PC1", "Fa0", "10.50.1.10/24", "10.50.1.1", ""],
      ["WEB", "Gi0", "10.50.2.10/24", "10.50.2.1", ""],
      ["OUTSIDE", "Gi0", "203.0.113.50/24", "203.0.113.1", ""],
    ],
  },
  tasks: [
    {title: "Address the network", text: "Give every device its address from the plan and bring up the firewall ports. On WEB, start a web service on TCP port 80 and an echo service on port 22. Then ping WEB from PC1: it does not answer, because a firewall forwards nothing until its interfaces are in zones and a policy permits the traffic."},
    {title: "Put each firewall port in its zone", text: "On FW, put Gi0/0 in zone inside, Gi0/1 in zone outside and Gi0/2 in zone dmz.", hint: "In interface configuration mode: `zone inside`."},
    {title: "Write the policy for the office", text: "Let the inside zone send anything to the outside. Towards the DMZ, permit TCP to the web server's port 80 and ICMP, so the office can browse and ping.", hint: "`policy inside to outside permit ip any any`. A port goes after the address: `10.50.2.10:80`."},
    {title: "Write the policy for the internet", text: "Permit the outside zone to reach only TCP port 80 of the web server. Write nothing from the outside to the inside and nothing from the DMZ to the inside: the default is to drop."},
    {title: "Watch the firewall remember", text: "Ping the internet host from PC1, then show the connections FW remembers. Check that the DMZ cannot reach the office, and that the internet can open port 80 on WEB but not port 22.", hint: "`portscan 10.50.2.10 22,80` on OUTSIDE tries both ports and says which are open and which are filtered."},
  ],
  answer: {
    FW: `
      interface g0/0
       ip address 10.50.1.1 255.255.255.0
       zone inside
       no shutdown
      interface g0/1
       ip address 203.0.113.1 255.255.255.0
       zone outside
       no shutdown
      interface g0/2
       ip address 10.50.2.1 255.255.255.0
       zone dmz
       no shutdown
      exit
      policy inside to outside permit ip any any
      policy inside to dmz permit tcp any 10.50.2.10:80
      policy inside to dmz permit icmp any any
      policy outside to dmz permit tcp any 10.50.2.10:80`,
    PC1: `
      interface fa0
       ip address 10.50.1.10 255.255.255.0
      ip default-gateway 10.50.1.1`,
    WEB: `
      interface GigabitEthernet0
       ip address 10.50.2.10 255.255.255.0
      ip default-gateway 10.50.2.1
      service tcp-http 80
      service tcp-echo 22`,
    OUTSIDE: `
      interface GigabitEthernet0
       ip address 203.0.113.50 255.255.255.0
      ip default-gateway 203.0.113.1`,
  },
  practice: [
    {type: "ping", task: 5, text: "The office PC can reach the internet host", from: "PC1", to: "203.0.113.50", hint: "Put each port in a zone and allow traffic from inside to outside."},
    {type: "connect", task: 3, text: "The office PC can open the web page", from: "PC1", to: "10.50.2.10", port: 80, hint: "Allow the web port from inside to the DMZ."},
    {type: "ping", task: 4, text: "The DMZ cannot reach the office", from: "WEB", to: "10.50.1.10", reach: false, hint: "Nothing should permit traffic starting in the DMZ."},
    {type: "ping", task: 4, text: "The internet cannot reach the office", from: "OUTSIDE", to: "10.50.1.10", reach: false, hint: "Nothing should permit traffic starting outside."},
    {type: "connect", task: 4, text: "The internet can open the web page", from: "OUTSIDE", to: "10.50.2.10", port: 80, hint: "Permit that one port from outside."},
    {type: "connect", task: 4, text: "The internet cannot reach port 22 of the web server", from: "OUTSIDE", to: "10.50.2.10", port: 22, reach: false, hint: "Permit only the web port from outside."},
    {type: "config", task: 2, text: "FW g0/0 is in zone inside", device: "FW", under: "interface g0/0", line: "zone inside", hint: "Set the zone on the interface."},
    {type: "config", task: 2, text: "FW g0/1 is in zone outside", device: "FW", under: "interface g0/1", line: "zone outside", hint: "Set the zone on the interface."},
    {type: "config", task: 2, text: "FW g0/2 is in zone dmz", device: "FW", under: "interface g0/2", line: "zone dmz", hint: "Set the zone on the interface."},
    {type: "config", task: 1, text: "WEB runs an echo service on port 22", device: "WEB", line: "service tcp-echo 22", hint: "Start the service on WEB."},
    {type: "ping", task: 3, text: "The office PC can ping the web server", from: "PC1", to: "10.50.2.10", hint: "Permit ICMP from inside to the DMZ."},
  ],
  checks: [
    ping("PC1", "203.0.113.50", "The office PC reaches the internet host."),
    {device: "FW", command: "show firewall sessions", expect: [/icmp\s+10\.50\.1\.10\s+203\.0\.113\.50\s+inside to outside\s+established/], says: "The firewall remembers the ping, from the inside zone to the outside zone."},
    ping("PC1", "10.50.2.10", "The office PC reaches the web server."),
    noPing("WEB", "10.50.1.10", "The DMZ cannot reach the office."),
    noPing("OUTSIDE", "10.50.1.10", "The internet cannot reach the office."),
    {device: "OUTSIDE", command: "portscan 10.50.2.10 22,80", expect: [/open\s+80/, /filtered\s+22/], says: "From the internet only port 80 of the web server answers; port 22 is filtered, which means dropped without a reply."},
    {device: "FW", command: "show firewall policy", expect: [/Zone dmz: GigabitEthernet0\/2/, /From outside to dmz/, /permit tcp any 10\.50\.2\.10:80/, /anything else: dropped/], says: "The zones and the rule for the internet are in place."},
  ],
  troubleshooting: [
    "If nothing crosses the firewall, show firewall policy lists the zones. A port with no zone drops everything.",
    "If the web server is reachable from the office but not from the internet, check the outside to dmz policy and the address in it.",
    "If a reply never arrives, remember that policies describe who may start a connection: the reply of a permitted connection needs no rule.",
  ],
  further: ["Run `firewall stateless` on FW and ping the internet host from PC1 again. Why does it fail now, and what rule would make it work?"],
};
