import {ping} from "./lib.mjs";

const HOP_HINT = "Ping one hop further each time, and compare what each router shows with the plan.";

export default {
  id: "net-04-fix-wan-faults",
  course: "NET",
  topic: "Troubleshooting",
  covers: ["wan-faults", "troubleshooting-methodology", "routing-tables-paths", "wan-technologies"],
  faultFinding: true,
  title: "Restore a branch office WAN link",
  about: "A branch cannot reach headquarters or its server names. Four faults hide on the serial link address, the routes and the PC's DNS setting.",
  minutes: 45,
  goal: "Work from the cable up: link address, next hop, return route and name server, and prove each fix with a show command.",
  scenario: "A branch office reaches the headquarters server over a serial WAN link between two routers. Since a maintenance window, the branch PC cannot reach the server by address or by name. Both routers are powered and cabled correctly.",
  roles: {BRPC: "Branch PC", BR: "Branch router", HQ: "Headquarters router", SRV: "Headquarters server and DNS"},
  nodes: [
    {name: "BRPC", kind: "host", model: "PC"},
    {name: "BR", kind: "router", model: "R2"},
    {name: "HQ", kind: "router", model: "R2"},
    {name: "SRV", kind: "server", model: "SERVER"},
  ],
  links: [
    ["BRPC:FastEthernet0", "BR:GigabitEthernet0/0"],
    ["BR:Serial0/1/0", "HQ:Serial0/1/0", 1, {cable: "serial", dce: "BR:Serial0/1/0"}],
    ["HQ:GigabitEthernet0/0", "SRV:GigabitEthernet0"],
  ],
  plan: {
    columns: ["Device", "Interface", "IPv4 address", "Gateway or route"],
    rows: [
      ["BRPC", "Fa0", "10.70.1.10/24", "gateway 10.70.1.1, DNS 10.70.2.53"],
      ["BR", "Gi0/0", "10.70.1.1/24", ""],
      ["BR", "Se0/1/0", "10.70.12.1/30", "default route via 10.70.12.2, HDLC, clock rate 64000"],
      ["HQ", "Se0/1/0", "10.70.12.2/30", "route to 10.70.1.0/24 via 10.70.12.1, HDLC"],
      ["HQ", "Gi0/0", "10.70.2.1/24", ""],
      ["SRV", "Gi0", "10.70.2.53/24", "gateway 10.70.2.1; answers DNS for www.hq.test"],
    ],
  },
  start: {
    BR: `
      hostname BR
      interface g0/0
       ip address 10.70.1.1 255.255.255.0
       no shutdown
      interface s0/1/0
       ip address 10.70.12.1 255.255.255.252
       encapsulation hdlc
       clock rate 64000
       no shutdown
      exit
      ip route 0.0.0.0/0 10.70.12.3`,
    HQ: `
      hostname HQ
      interface g0/0
       ip address 10.70.2.1 255.255.255.0
       no shutdown
      interface s0/1/0
       ip address 10.70.12.6 255.255.255.252
       encapsulation hdlc
       no shutdown`,
    BRPC: `
      interface fa0
       ip address 10.70.1.10 255.255.255.0
      ip default-gateway 10.70.1.1
      ip name-server 10.70.2.35`,
    SRV: `
      interface gi0
       ip address 10.70.2.53 255.255.255.0
      ip default-gateway 10.70.2.1
      ip dns server
      ip host www.hq.test 10.70.2.53`,
  },
  faults: [
    "HQ Se0/1/0 has the address 10.70.12.6/30, which is not in the same subnet as BR Se0/1/0 (10.70.12.1/30).",
    "BR's default route points at 10.70.12.3, which is not HQ.",
    "HQ has no route back to the branch LAN 10.70.1.0/24.",
    "BRPC asks a DNS server at 10.70.2.35 instead of 10.70.2.53.",
  ],
  tasks: [
    {title: "Start at the bottom", text: "On BR run `show interfaces s0/1/0` and `show ip interface brief`. Both ends of a serial link need the same encapsulation, and addresses in the same subnet. Compare the address and encapsulation with HQ."},
    {title: "Follow the path out", text: "From BRPC ping its gateway, then the BR serial address, then the HQ serial address 10.70.12.2, then SRV at 10.70.2.53. The first address that fails marks the layer to look at. Read `show ip route` on BR for the next hop of the default route."},
    {title: "Follow the path back", text: "A reply needs a route too. Run `show ip route` on HQ and look for the branch LAN."},
    {title: "Check names last", text: "When ping to SRV works, run `nslookup www.hq.test` from BRPC. A failure here with a working ping points to the DNS setting on the PC."},
    {title: "Record the fix", text: "For each fault write the symptom, the command that showed it and the command that fixed it."},
  ],
  answer: {
    HQ: `
      interface s0/1/0
       ip address 10.70.12.2 255.255.255.252
      exit
      ip route 10.70.1.0/24 10.70.12.1`,
    BR: `
      no ip route 0.0.0.0/0 10.70.12.3
      ip route 0.0.0.0/0 10.70.12.2`,
    BRPC: `
      ip name-server 10.70.2.53`,
  },
  practice: [
    {type: "ping", task: 2, text: "The branch PC can reach the HQ end of the WAN", from: "BRPC", to: "10.70.12.2", hint: HOP_HINT},
    {type: "config", task: 2, text: "The branch PC can reach the HQ end of the WAN", device: "BR", line: "ip route 0.0.0.0 0.0.0.0 10.70.12.3", absent: true, hint: HOP_HINT},
    {type: "ping", task: 3, text: "The branch PC can reach the server", from: "BRPC", to: "10.70.2.53", hint: "A ping needs a path there and a path back."},
    {type: "lookup", task: 4, text: "The branch PC can look up www.hq.test", from: "BRPC", name: "www.hq.test", hint: "Test by address first, then by name, and compare the settings with the plan."},
  ],
  checks: [
    {device: "HQ", command: "show interfaces s0/1/0", expect: [/line protocol is up/i, /IPv4 address 10\.70\.12\.2\/30/], says: "The serial line is up and HQ has the second address of the 10.70.12.0/30 subnet."},
    {device: "BR", command: "show ip route", expect: /S\s+0\.0\.0\.0\/0 via 10\.70\.12\.2/, reject: /10\.70\.12\.3/, says: "BR's default route uses HQ as the next hop."},
    {device: "HQ", command: "show ip route", expect: /S\s+10\.70\.1\.0\/24 via 10\.70\.12\.1/, says: "HQ has a route to the branch LAN."},
    ping("BRPC", "10.70.12.2", "BRPC reaches the HQ end of the WAN."),
    ping("BRPC", "10.70.2.53", "BRPC reaches the server across the WAN."),
    {device: "BRPC", command: "nslookup www.hq.test", expect: "Address: 10.70.2.53", says: "The name resolves through the headquarters DNS server."},
  ],
  troubleshooting: [
    "If the first hop fails, compare `show interfaces s0/1/0` on both routers: the address, the subnet, the encapsulation and the clock rate.",
    "If BRPC reaches HQ's serial address but not SRV, HQ probably has no route back to the branch LAN.",
  ],
  further: ["Replace the static routes with OSPF on both routers and repeat the checks."],
};
