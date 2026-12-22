import {ping, noPing} from "./lib.mjs";

const trunk = `
  spanning-tree mode rapid-pvst
  interface gi0/1
   switchport mode trunk`;
const address = host => `
  interface FastEthernet0
   ip address 192.0.2.${host} 255.255.255.0`;

export default {
  id: "net-13-port-mirroring", course: "NET",
  covers: ["switch-features", "network-monitoring", "scanners"],
  topic: "Traffic capture", title: "Watch a ping across a trunk", minutes: 20,
  about: "Use a spare switch port to copy both directions of a conversation to a monitoring PC.",
  goal: "Identify the original echo request and reply and their copies in Simulation.",
  scenario: "A technician at WATCH needs to observe traffic between EAST and WEST without interrupting either PC.",
  roles: {S1:"Capture switch", S2:"Remote switch", EAST:"Sender", WEST:"Responder", WATCH:"Monitoring PC"},
  nodes: [
    ...["S1","S2"].map(name => ({name, kind:"switch", model:"S24"})),
    ...["EAST","WEST","WATCH"].map(name => ({name, kind:"host", model:"PC"})),
  ],
  links: [["EAST:FastEthernet0","S1:FastEthernet0/1"], ["S1:GigabitEthernet0/1","S2:GigabitEthernet0/1"],
    ["WEST:FastEthernet0","S2:FastEthernet0/1"], ["WATCH:FastEthernet0","S1:FastEthernet0/3"]],
  tasks: [
    {title:"Connect the switches", text:"Enable rapid PVST on both switches and make Gi0/1 a static trunk on each. Use VLAN 1. Give EAST, WEST and WATCH addresses 192.0.2.1, .2 and .3 with a /24 mask."},
    {title:"Copy traffic", text:"On S1 set session 1 to copy both directions of Fa0/1 to Fa0/3. Check the ports with `show monitor`."},
    {title:"Follow the copies", text:"After spanning tree converges, ping WEST from EAST in Simulation. Find the copies going to WATCH. Compare their destination MAC addresses with the originals. Try pinging EAST from WATCH and explain the result."},
    {title:"Recognize a scan", text:"From EAST run `portscan 192.0.2.2 20-25`. Look for TCP probes to successive ports in the copies. How do these differ from a ping?"},
  ],
  answer: {S1: trunk + `
    exit
    monitor session 1 source interface fa0/1 both
    monitor session 1 destination interface fa0/3`, S2: trunk, EAST:address(1), WEST:address(2), WATCH:address(3)},
  practice: [
    {type: "trunk", task: 1, text: "S1's uplink is a trunk", device: "S1", port: "g0/1", hint: "Set the port mode on both switches."},
    {type: "ping", task: 3, text: "EAST can reach WEST", from: "EAST", to: "192.0.2.2", hint: "Check the trunk and the PC addresses."},
    {type: "config", task: 2, text: "S1 copies EAST's traffic in both directions", device: "S1", line: "monitor session 1 source interface FastEthernet0/1 both", hint: "Name the source port of the session."},
    {type: "config", task: 2, text: "The copies go to WATCH", device: "S1", line: "monitor session 1 destination interface FastEthernet0/3", hint: "Name the destination port."},
    {type: "ping", task: 3, text: "WATCH's own frames go nowhere", from: "WATCH", to: "192.0.2.1", reach: false, hint: "A monitor destination does not forward what it receives."},
    {type: "config", task: 1, text: "S1 runs rapid PVST+", device: "S1", line: "spanning-tree mode rapid-pvst", hint: "Change the mode."},
    {type: "config", task: 1, text: "S2 runs rapid PVST+", device: "S2", line: "spanning-tree mode rapid-pvst", hint: "Change the mode."},
    {type: "config", task: 1, text: "S1 Gi0/1 is set as a trunk", device: "S1", under: "interface g0/1", line: "switchport mode trunk", hint: "Use `switchport mode trunk` on each of those ports."},
    {type: "config", task: 1, text: "S2 Gi0/1 is set as a trunk", device: "S2", under: "interface g0/1", line: "switchport mode trunk", hint: "Use `switchport mode trunk` on each of those ports."},
    {type: "address", task: 1, text: "WATCH fa0 has its address", device: "WATCH", port: "fa0", address: "192.0.2.3/24", hint: "Use the address in the plan."},
  ],
  checks: [
    ...["S1","S2"].map(device => ({device, command:"show interfaces trunk", expect:/Gi0\/1 +on +802.1q +trunking +1/, says:"Gi0/1 carries VLAN 1."})),
    {device:"S1", command:"show monitor", expect:/FastEthernet0\/3.*FastEthernet0\/1\(both\)/, says:"The session copies both directions to WATCH."},
    ping("EAST","192.0.2.2"), noPing("WATCH","192.0.2.1","The monitor port discards frames from WATCH."),
  ],
};
