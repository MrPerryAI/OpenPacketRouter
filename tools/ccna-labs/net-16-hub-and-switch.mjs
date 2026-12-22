import {ping} from "./lib.mjs";

const address = host => `
  interface FastEthernet0
   ip address 192.0.2.${host} 255.255.255.0`;

export default {
  id: "net-16-hub-and-switch", course: "NET",
  covers: ["lan-technologies", "connectivity-devices", "physical-topologies"],
  topic: "Hubs and switches", title: "Compare a hub with a switch", minutes: 25,
  about: "See what a hub repeats, count collisions when two PCs send at once, then put a switch in its place.",
  goal: "Explain why a PC on a hub can capture other people's traffic and why a shared cable has collisions.",
  scenario: "Three PCs are cabled to an old hub. PC1 and PC2 are talking. The third PC, WATCH, only listens.",
  roles: {HUB1: "Hub", PC1: "Sender", PC2: "Second sender", WATCH: "Listener"},
  nodes: [
    {name: "HUB1", kind: "hub", model: "HUB"},
    ...["PC1", "PC2", "WATCH"].map(name => ({name, kind: "host", model: "PC"})),
  ],
  links: ["PC1", "PC2", "WATCH"].map((name, i) => [`${name}:FastEthernet0`, `HUB1:Ethernet0/${i + 1}`]),
  tasks: [
    {title: "Address the PCs", text: "Give PC1, PC2 and WATCH the addresses 192.0.2.1, .2 and .3 with a /24 mask. The hub has nothing to set up."},
    {title: "Listen on the hub", text: "In Simulation, ping PC2 from PC1 and step through the frames. Each one reaches WATCH too. Click a frame to see why, then run `show interfaces` on WATCH and note how many frames it received."},
    {title: "Send at the same time", text: "In Simulation, send a ping from PC1 to WATCH and another from PC2 to WATCH before you step forward. The two frames collide, and each PC waits and sends again. Run `show interfaces` on PC1 and find the collisions and the duplex."},
    {title: "Use a switch instead", text: "Delete HUB1. Add an S8 switch and cable PC1 to Fa0/1, PC2 to Fa0/2 and WATCH to Fa0/3. Give the new switch a few seconds to start. Ping PC2 from PC1 again: only broadcasts reach WATCH."},
    {title: "Compare", text: "Open the console on PC1, type `enable`, then `clear counters`. Send the two pings at the same time again. `show interfaces` on PC1 no longer mentions half duplex or collisions. Say what changed for WATCH and why."},
  ],
  answer: {PC1: address(1), PC2: address(2), WATCH: address(3)},
  practice: [
    ...[["PC1", 1], ["PC2", 2], ["WATCH", 3]].map(([device, host]) => ({type: "address", task: 1, text: `${device} has its address`, device, address: `192.0.2.${host}/24`, hint: "Use a /24 mask."})),
    {type: "ping", task: 1, text: "PC1 can reach PC2", from: "PC1", to: "192.0.2.2", hint: "Check both addresses and cables."},
    {type: "ping", task: 1, text: "PC2 can reach WATCH", from: "PC2", to: "192.0.2.3", hint: "Check both addresses and cables."},
  ],
  checks: [
    ping("PC1", "192.0.2.2"),
    {device: "WATCH", command: "show interfaces", expect: /, \d{2,} received/, says: "WATCH received the whole conversation between PC1 and PC2, though none of it was meant for it. Your counts will differ.", sample: false},
    {device: "PC1", atOnce: [["PC1", "192.0.2.3"], ["PC2", "192.0.2.3"]], command: "show interfaces", expect: [/Running at half duplex/, /[1-9]\d* collisions/], says: "PC1 runs at half duplex and has counted at least one collision. Your counts will differ.", sample: false},
  ],
};
