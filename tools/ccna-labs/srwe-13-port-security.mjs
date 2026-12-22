import {noPing} from "./lib.mjs";

export default {
  id: "srwe-13-port-security",
  course: "SRWE",
  topic: "Switch security",
  covers: ["device-security", "switch-features", "access-security"],
  title: "Secure an access port with sticky MAC learning",
  about: "Limit an access port to one learned MAC address and recover it after a violation.",
  minutes: 25,
  goal: "Observe a port-security shutdown and restore service after removing the extra device.",
  scenario: "A stockroom has a small desk switch cabled to the building access switch. STOCK and an extra PC named EXTRA are cabled to the desk switch, and a file server is on the building switch. Only STOCK should use the desk uplink.",
  roles: {SW1: "Building access switch", DESKSW: "Desk switch", STOCK: "Authorised PC", EXTRA: "Unauthorised PC", FILES: "File server"},
  nodes: [
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "DESKSW", kind: "switch", model: "S8"},
    {name: "STOCK", kind: "host", model: "PC"},
    {name: "EXTRA", kind: "host", model: "PC"},
    {name: "FILES", kind: "server", model: "SERVER"},
  ],
  links: [
    ["SW1:FastEthernet0/8", "DESKSW:FastEthernet0/8"],
    ["STOCK:FastEthernet0", "DESKSW:FastEthernet0/1"],
    ["EXTRA:FastEthernet0", "DESKSW:FastEthernet0/2"],
    ["FILES:GigabitEthernet0", "SW1:GigabitEthernet0/1"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address"],
    rows: [["FILES", "Gi0", "10.33.0.10/24"], ["STOCK", "Fa0", "10.33.0.11/24"], ["EXTRA", "Fa0", "10.33.0.12/24"]],
  },
  tasks: [
    {title: "Prepare the access link", text: "Set the cabled ports on both switches to access mode in VLAN 1 and disable CDP on DESKSW so the secured uplink sees the test PCs' traffic. Give the server and PCs their addresses from the plan with no gateways."},
    {title: "Learn the authorised address", text: "On SW1 Fa0/8, enable port security with maximum 1, sticky learning and shutdown on violation. Ping FILES from STOCK first, then look for STOCK's sticky entry in `show port-security address`."},
    {title: "Observe the violation", text: "Ping FILES from EXTRA. Check `show port-security` and the err-disabled port list on SW1 before recovering the port."},
    {title: "Recover the port", text: "After the checks, shut down DESKSW Fa0/2 to isolate EXTRA. Shut down and re-enable SW1 Fa0/8, then confirm that STOCK can reach FILES again."},
  ],
  // Task 4's lasting step. The answer stops after task 3, where Fa0/8 is err-disabled for the guide's checks.
  finish: {DESKSW: "interface fa0/2\n shutdown"},
  answer: {
    DESKSW: `
      no cdp run
      interface range fa0/1-2,fa0/8
       switchport mode access`,
    SW1: `
      interface gi0/1
       switchport mode access
      interface fa0/8
       switchport mode access
       switchport port-security
       switchport port-security maximum 1
       switchport port-security mac-address sticky
       switchport port-security violation shutdown`,
    FILES: `
      interface GigabitEthernet0
       ip address 10.33.0.10 255.255.255.0`,
    STOCK: `
      interface FastEthernet0
       ip address 10.33.0.11 255.255.255.0
      do ping 10.33.0.10`,
    EXTRA: `
      interface FastEthernet0
       ip address 10.33.0.12 255.255.255.0
      do ping 10.33.0.10`,
  },
  practice: [
    {type: "ping", task: 4, text: "STOCK can reach the file server", from: "STOCK", to: "10.33.0.10", hint: "The small switch must not send frames of its own towards SW1."},
    {type: "config", task: 2, text: "SW1 remembers the address it learned", device: "SW1", under: "interface fa0/8", line: "switchport port-security mac-address sticky", hint: "Sticky learning does this."},
    {type: "config", task: 1, text: "CDP is off on DESKSW", device: "DESKSW", line: "no cdp run", hint: "Disable CDP globally."},
    {type: "config", task: 1, text: "DESKSW ports are access ports", device: "DESKSW", under: "interface fa0/1, fa0/2, fa0/8", line: "switchport mode access", hint: "Set the mode."},
    {type: "config", task: 1, text: "SW1 cabled ports are access ports", device: "SW1", under: "interface fa0/8, g0/1", line: "switchport mode access", hint: "Set the mode."},
    {type: "config", task: 2, text: "Port security is on for Fa0/8", device: "SW1", under: "interface fa0/8", line: "switchport port-security", exact: true, hint: "Turn it on."},
    {type: "address", task: 1, text: "EXTRA fa0 has its address", device: "EXTRA", port: "fa0", address: "10.33.0.12/24", hint: "Use the address in the plan."},
    {type: "config", task: 4, text: "EXTRA is cut off at DESKSW", device: "DESKSW", under: "interface fa0/2", line: "shutdown", hint: "Shut down DESKSW Fa0/2."},
  ],
  checks: [
    {device: "SW1", command: "show port-security", expect: [/^Fa0\/8\s+1\s+1\s+[1-9]\d*\s+shutdown\s+secure-shutdown/m], says: "SW1 reports a shutdown-mode violation on Fa0/8."},
    {device: "SW1", command: "show port-security address", expect: /^1\s+[\da-f:]+\s+sticky\s+Fa0\/8$/im, says: "The secured address on Fa0/8 was learned as sticky."},
    {device: "SW1", command: "show interfaces status err-disabled", expect: [/Fa0\/8|FastEthernet0\/8/, /psecure-violation/], says: "Fa0/8 is err-disabled because of a port-security violation."},
    noPing("STOCK", "10.33.0.10", "The shutdown also interrupts the authorised PC."),
  ],
  troubleshooting: ["If the first ping causes a violation, check which address was learned and make sure STOCK sends the first test traffic."],
  further: ["After recovery, try restrict mode, re-enable DESKSW Fa0/2 and compare both PCs' pings and the violation counter."],
};
