import {ping} from "./lib.mjs";
import room from "./itn-06-ipv6-addressing.mjs";

export default {
  id: "srwe-18-ipv6-link-local",
  course: "SRWE",
  topic: "IPv6 static routing",
  covers: ["address-formats", "routing-tables-paths"],
  title: "Choose the link for an IPv6 default route",
  about: "Find a router's link-local address and use it to reach another subnet.",
  minutes: 10,
  goal: "Explain why a link-local next hop needs an exit interface.",
  scenario: "Both PCs have IPv6 addresses. Neither PC has a route beyond its own subnet.",
  roles: room.roles, nodes: room.nodes, links: room.links,
  faults: ["PC1 lacks a default route toward Gi0/0.", "PC2 lacks a return route toward Gi0/1."],
  start: {
    R1: "hostname R1\n" + room.answer.R1,
    PC1: "interface fa0\n ipv6 address 2001:db8:60:1::10/64",
    PC2: "interface fa0\n ipv6 address 2001:db8:60:2::10/64",
  },
  tasks: [
    {title: "Identify the neighbor", text: "On R1 use `show ipv6 interface brief`. Find the fe80:: address on Gi0/0 facing PC1. How does it differ from the global address?"},
    {title: "Try the address alone", text: "In PC1 configuration mode try `ipv6 route ::/0 fe80::ff:fe00:1`. The same address could exist on another link. Read the refusal and identify PC1's local port."},
    {title: "Supply the exit", text: "Insert FastEthernet0 before the next hop. Repeat on PC2 using the link-local address of Gi0/1. Check each default in `show ipv6 route`, then from PC1 ping PC2 at 2001:db8:60:2::10."},
  ],
  answer: {PC1: "ipv6 route ::/0 FastEthernet0 fe80::ff:fe00:1", PC2: "ipv6 route ::/0 FastEthernet0 fe80::ff:fe00:2"},
  practice: [
    {type: "route", task: 3, text: "PC1 has an IPv6 default route", device: "PC1", prefix: "::/0", hint: "A link-local next hop needs the name of the exit interface."},
    {type: "route", task: 3, text: "PC2 has an IPv6 default route", device: "PC2", prefix: "::/0", hint: "Replies need a way back."},
    {type: "ping", task: 3, text: "PC1 can reach PC2", from: "PC1", to: "2001:db8:60:2::10", hint: "Compare each PC's next hop with R1's link-local address on that side."},
  ],
  checks: [
    {device: "PC1", command: "show ipv6 route", expect: /S\s+::\/0 via fe80::ff:fe00:1, out FastEthernet0/, says: "The default names PC1's exit and R1's address."},
    {device: "PC2", command: "show ipv6 route", expect: /S\s+::\/0 via fe80::ff:fe00:2, out FastEthernet0/, says: "The reply leaves through the second link."},
    ping("PC1", "2001:db8:60:2::10", "PC2 replies across R1."),
  ],
  troubleshooting: ["Use the router's address on the near link and the PC's own port name."],
  further: ["Remove the route with the same command prefixed by `no`. Which subnet can PC1 still reach?"],
};
