import {ping} from "./lib.mjs";

const USER_HINT = "Work outward from USER one hop at a time, and compare what each device says with the plan.";

export default {
  id: "net-02-fix-address-faults",
  course: "NET",
  topic: "Troubleshooting",
  covers: ["troubleshooting-methodology", "connectivity-faults", "addressing-schemes", "cli-tools"],
  faultFinding: true,
  title: "Find three addressing faults",
  about: "A user cannot reach a file server. Work from the PC to the server and fix each fault you find.",
  minutes: 40,
  goal: "Use ping, ipconfig and the router's tables to find a shut interface, a wrong mask and a wrong default gateway, one layer at a time.",
  scenario: "A records clerk at USER cannot open files on FILES. The network was working yesterday. A technician changed settings on the router and the PC during the night. Everything is cabled correctly, so the faults are in the configuration.",
  roles: {USER: "Records clerk PC", R1: "Office router", FILES: "File server"},
  nodes: [
    {name: "USER", kind: "host", model: "PC"},
    {name: "R1", kind: "router", model: "R2"},
    {name: "FILES", kind: "server", model: "SERVER"},
  ],
  links: [
    ["USER:FastEthernet0", "R1:GigabitEthernet0/0"],
    ["R1:GigabitEthernet0/1", "FILES:GigabitEthernet0"],
  ],
  plan: {
    columns: ["Device", "Interface", "IPv4 address", "Default gateway"],
    rows: [
      ["USER", "Fa0", "10.60.1.10/24", "10.60.1.1"],
      ["R1", "Gi0/0", "10.60.1.1/24", ""],
      ["R1", "Gi0/1", "10.60.2.1/24", ""],
      ["FILES", "Gi0", "10.60.2.200/24", "10.60.2.1"],
    ],
  },
  start: {
    R1: `
      hostname R1
      interface g0/0
       ip address 10.60.1.1 255.255.255.0
       no shutdown
      interface g0/1
       ip address 10.60.2.1 255.255.255.128
       shutdown`,
    USER: `
      interface fa0
       ip address 10.60.1.10 255.255.255.0
      ip default-gateway 10.60.1.254`,
    FILES: `
      interface gi0
       ip address 10.60.2.200 255.255.255.0
      ip default-gateway 10.60.2.1`,
  },
  faults: [
    "R1 Gi0/1 is shut down.",
    "R1 Gi0/1 has the mask 255.255.255.128, so the server at 10.60.2.200 is not on its subnet.",
    "USER's default gateway is 10.60.1.254 instead of 10.60.1.1.",
  ],
  tasks: [
    {title: "Confirm the symptom", text: "On USER, ping FILES at 10.60.2.200. Note what the PC prints. Then run `ipconfig` and compare each value with the plan."},
    {title: "Test the nearest device first", text: "From USER, ping its own router port, 10.60.1.1. If that works, the cable, the PC address and the router's LAN port are fine. Check the PC's default gateway: a PC sends everything for another subnet to it."},
    {title: "Check the router", text: "On R1, run `show ip interface brief` and `show ip route`. Look for an interface that is down and a connected route with the wrong prefix length."},
    {title: "Fix one fault at a time", text: "After each fix, repeat the ping from USER. The first fix will not make the ping work, because the faults hide each other."},
    {title: "Confirm both directions", text: "Ping FILES from USER and USER from FILES."},
  ],
  answer: {
    R1: `
      interface g0/1
       ip address 10.60.2.1 255.255.255.0
       no shutdown`,
    USER: `
      ip default-gateway 10.60.1.1`,
  },
  practice: [
    {type: "port", task: 3, text: "USER can reach the file server", device: "R1", port: "g0/1", state: "up", hint: USER_HINT},
    {type: "ping", task: 5, text: "USER can reach the file server", from: "USER", to: "10.60.2.200", hint: USER_HINT},
    {type: "ping", task: 5, text: "The file server can reach USER", from: "FILES", to: "10.60.1.10", hint: "Replies need a working path too."},
  ],
  checks: [
    {device: "USER", command: "ipconfig", expect: /10\.60\.1\.1\b/, reject: /10\.60\.1\.254/, says: "USER's default gateway is the router's LAN address."},
    {device: "R1", command: "show ip interface brief", expect: /Gi0\/1\s+10\.60\.2\.1\/24\s+manual\s+up\s+up\s+up/, says: "Gi0/1 is up with its address."},
    {device: "R1", command: "show ip route", expect: /C\s+10\.60\.2\.0\/24/, reject: /10\.60\.2\.0\/25/, says: "The connected route for the server subnet is a /24."},
    ping("USER", "10.60.2.200", "FILES answers USER."),
    ping("FILES", "10.60.1.10", "USER answers FILES."),
  ],
  troubleshooting: [
    "If ping to 10.60.1.1 fails, check USER's address and mask before anything on the router.",
    "If the router shows Gi0/1 up but the ping to FILES still fails, compare the mask on Gi0/1 with the mask in the plan.",
  ],
  further: ["Break one fault again on purpose, then predict which of USER's pings will fail before you run them."],
};
