import {ping, noPing} from "./lib.mjs";

export default {
  id: "net-08-mac-flooding",
  course: "NET",
  topic: "Network attacks and defences",
  covers: ["tcpip-vulnerabilities", "device-security", "switch-features"],
  title: "Limit how many MAC addresses a port may use",
  about: "Four PCs sit behind one access port of a switch. Port security keeps that port from filling the switch's address table.",
  minutes: 35,
  goal: "Explain why a flood of different source addresses is a problem for a switch, and cap a port with port security in restrict mode.",
  scenario: "A switch learns one MAC address per source it hears and keeps them in a table of fixed size. A device that sends frames from thousands of invented MAC addresses can fill the table. A full table forces the switch to send frames for unknown destinations out of every port, so other users' traffic can be read from any port. Here four PCs on a small switch stand in for the many addresses: each one has its own MAC address, and they all arrive on one port of SW1.",
  roles: {SW1: "Access switch", MINI: "Small switch under a desk", FLOOD1: "PC behind MINI", FLOOD2: "PC behind MINI", FLOOD3: "PC behind MINI", FLOOD4: "PC behind MINI", SRV: "File server"},
  nodes: [
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "MINI", kind: "switch", model: "S8"},
    {name: "FLOOD1", kind: "host", model: "PC"},
    {name: "FLOOD2", kind: "host", model: "PC"},
    {name: "FLOOD3", kind: "host", model: "PC"},
    {name: "FLOOD4", kind: "host", model: "PC"},
    {name: "SRV", kind: "server", model: "SERVER"},
  ],
  links: [
    ["MINI:GigabitEthernet0/1", "SW1:FastEthernet0/1"],
    ["FLOOD1:FastEthernet0", "MINI:FastEthernet0/1"],
    ["FLOOD2:FastEthernet0", "MINI:FastEthernet0/2"],
    ["FLOOD3:FastEthernet0", "MINI:FastEthernet0/3"],
    ["FLOOD4:FastEthernet0", "MINI:FastEthernet0/4"],
    ["SRV:GigabitEthernet0", "SW1:FastEthernet0/2"],
  ],
  plan: {
    columns: ["Device", "Interface", "IPv4 address"],
    rows: [
      ["SRV", "Gi0", "10.91.0.10/24"],
      ["FLOOD1", "Fa0", "10.91.0.11/24"], ["FLOOD2", "Fa0", "10.91.0.12/24"],
      ["FLOOD3", "Fa0", "10.91.0.13/24"], ["FLOOD4", "Fa0", "10.91.0.14/24"],
    ],
  },
  tasks: [
    {title: "Address the hosts", text: "Set the addresses from the plan. Ping SRV from FLOOD1 through FLOOD4 and look at `show mac address-table` on SW1. Every PC behind MINI appears on Fa0/1."},
    {title: "Cap the port", text: "Clear the learned table with `clear mac address-table dynamic`. On SW1 make Fa0/1 an access port, turn on port security, allow at most 2 addresses, and set the violation mode to restrict. Restrict drops frames from extra addresses and counts them, and the port stays up."},
    {title: "Test the limit", text: "Ping SRV from FLOOD1, then FLOOD2, then FLOOD3, then FLOOD4. The first two addresses are learned and secured. The third and fourth are over the limit."},
    {title: "Read the evidence", text: "Run `show port-security interface fa0/1` and `show mac address-table` on SW1. Count the addresses on Fa0/1 and the violations."},
  ],
  answer: {
    SW1: `
      do clear mac address-table dynamic
      interface fa0/1
       switchport mode access
       switchport port-security
       switchport port-security maximum 2
       switchport port-security violation restrict`,
    SRV: `
      interface gi0
       ip address 10.91.0.10 255.255.255.0`,
    FLOOD1: `
      interface fa0
       ip address 10.91.0.11 255.255.255.0`,
    FLOOD2: `
      interface fa0
       ip address 10.91.0.12 255.255.255.0`,
    FLOOD3: `
      interface fa0
       ip address 10.91.0.13 255.255.255.0`,
    FLOOD4: `
      interface fa0
       ip address 10.91.0.14 255.255.255.0`,
  },
  practice: [
    {type: "ping", task: 1, text: "The first PC works", from: "FLOOD1", to: "10.91.0.10", hint: "Check the address."},
    {type: "ping", task: 1, text: "The second PC works", from: "FLOOD2", to: "10.91.0.10", hint: "Allow two addresses on the port."},
    {type: "ping", task: 3, text: "A third PC is turned away", from: "FLOOD3", to: "10.91.0.10", reach: false, hint: "Limit how many addresses the port may learn."},
    {type: "ping", task: 3, text: "A fourth PC is turned away", from: "FLOOD4", to: "10.91.0.10", reach: false, hint: "Limit how many addresses the port may learn."},
    {type: "config", task: 2, text: "The port drops the extra PCs without shutting down", device: "SW1", under: "interface fa0/1", line: "switchport port-security violation restrict", hint: "One violation mode drops frames and counts them."},
    {type: "access", task: 2, text: "SW1 fa0/1 is an access port in VLAN 1", device: "SW1", port: "fa0/1", vlan: 1, set: true, hint: "Set the port to access mode and give it its VLAN."},
    {type: "config", task: 2, text: "Fa0/1 allows two addresses", device: "SW1", under: "interface fa0/1", line: "switchport port-security maximum 2", hint: "Set the limit on the port."},
  ],
  checks: [
    ping("FLOOD1", "10.91.0.10", "The first address on the port is learned and works."),
    ping("FLOOD2", "10.91.0.10", "The second address is within the limit."),
    noPing("FLOOD3", "10.91.0.10", "The third address is over the limit and is dropped."),
    noPing("FLOOD4", "10.91.0.10", "The fourth address is over the limit and is dropped."),
    {device: "SW1", command: "show port-security interface fa0/1", expect: [/Maximum addresses: 2/, /Secured addresses now: 2/, /Violation mode: restrict/, /Violation count: [1-9]/], says: "Fa0/1 allows 2 addresses, has secured 2, runs in restrict mode and has counted violations."},
    {device: "SW1", command: "show mac address-table", expect: /FastEthernet0\/1/, reject: /(^.*FastEthernet0\/1.*\n){3}/m, says: "No more than two addresses are on Fa0/1."},
  ],
  troubleshooting: [
    "If FLOOD3 still works, the port-security limit was probably set after the table was filled. Run `clear mac address-table dynamic`, then ping in the order FLOOD1, FLOOD2, FLOOD3, FLOOD4.",
    "If FLOOD1 fails, check that Fa0/1 is an access port and that the addresses match the plan.",
  ],
  further: ["Change the violation mode to shutdown and ping from FLOOD3. Which port goes down, and who loses service?"],
};
