import {ping} from "./lib.mjs";

const UPLINKS = [/Po1\(SU\).*LACP/, /Fa0\/7\(P\)/, /Fa0\/8\(P\)/];
const trunk = `
      vlan 10
      vlan 20
      interface FastEthernet0/1
       switchport mode access
       switchport access vlan 10
      interface FastEthernet0/2
       switchport mode access
       switchport access vlan 20
      interface range fa0/7-8
       channel-group 1 mode active
      interface port-channel 1
       switchport mode trunk
       switchport trunk allowed vlan 10,20`;
const address = ip => `
      interface FastEthernet0
       ip address ${ip} 255.255.255.0`;

export default {
  id: "srwe-08-etherchannel",
  course: "SRWE",
  topic: "Spanning tree and EtherChannel",
  covers: ["switch-features", "lan-technologies"],
  title: "Bundle two links with LACP",
  about: "Bundle two cables with LACP, carry two VLANs over the bundle, and keep them working with one cable unplugged.",
  minutes: 30,
  goal: "Connect two switches with one logical trunk built from two physical links.",
  scenario: "A warehouse has one switch at receiving and another at packing. Two cables join the switches. Each switch has an office PC in VLAN 10 and a scanner PC in VLAN 20. The warehouse wants both VLANs to cross the uplink, and to keep working if one cable fails.",
  roles: {RECV: "Receiving switch", PACK: "Packing switch", DOCK: "Receiving office PC", SCAN: "Receiving scanner PC", LABEL: "Packing office PC", SCALE: "Packing scanner PC"},
  nodes: [
    {name: "RECV", kind: "switch", model: "S8"},
    {name: "PACK", kind: "switch", model: "S8"},
    {name: "DOCK", kind: "host", model: "PC"},
    {name: "SCAN", kind: "host", model: "PC"},
    {name: "LABEL", kind: "host", model: "PC"},
    {name: "SCALE", kind: "host", model: "PC"},
  ],
  links: [
    ["RECV:FastEthernet0/7", "PACK:FastEthernet0/7"],
    ["RECV:FastEthernet0/8", "PACK:FastEthernet0/8"],
    ["DOCK:FastEthernet0", "RECV:FastEthernet0/1"],
    ["SCAN:FastEthernet0", "RECV:FastEthernet0/2"],
    ["LABEL:FastEthernet0", "PACK:FastEthernet0/1"],
    ["SCALE:FastEthernet0", "PACK:FastEthernet0/2"],
  ],
  plan: {
    columns: ["PC", "Switch port", "VLAN", "Address"],
    rows: [["DOCK", "RECV Fa0/1", "10", "10.28.10.11/24"], ["LABEL", "PACK Fa0/1", "10", "10.28.10.12/24"],
      ["SCAN", "RECV Fa0/2", "20", "10.28.20.11/24"], ["SCALE", "PACK Fa0/2", "20", "10.28.20.12/24"]],
  },
  tasks: [
    {title: "Put the PC ports in their VLANs", text: "On both switches, create VLANs 10 and 20 and make Fa0/1 and Fa0/2 access ports as the plan shows."},
    {title: "Group the uplinks", text: "On both switches, add Fa0/7 and Fa0/8 to channel group 1 in LACP active mode."},
    {title: "Make the bundle a trunk", text: "On both switches, configure `interface port-channel 1` as a trunk that allows VLANs 10 and 20. The member ports take the same settings."},
    {title: "Test the data path", text: "Address the four PCs from the plan with no default gateway, then ping across the switches in each VLAN."},
    {title: "Fail a cable", text: "Unplug the cable on Fa0/7 and ping again. Plug it back in when you are done."},
  ],
  answer: {
    RECV: trunk,
    PACK: trunk,
    DOCK: address("10.28.10.11"),
    SCAN: address("10.28.20.11"),
    LABEL: address("10.28.10.12"),
    SCALE: address("10.28.20.12"),
  },
  practice: [
    {type: "port", text: "RECV's Fa0/7 is part of a port-channel", device: "RECV", port: "fa0/7", state: "in a port-channel", hint: "Both ends have to agree to form the bundle."},
    {type: "port", text: "RECV's Fa0/8 is part of the port-channel", device: "RECV", port: "fa0/8", state: "in a port-channel", hint: "Add both links to the same group."},
    {type: "trunk", text: "The bundle carries VLANs 10 and 20", device: "PACK", port: "fa0/8", vlans: "10,20", hint: "Configure the trunk on the port-channel interface."},
    {type: "ping", text: "DOCK can reach the packing office PC in VLAN 10", from: "DOCK", to: "10.28.10.12", hint: "Check the PC ports and the bundle."},
    {type: "ping", text: "SCAN can reach the packing scanner in VLAN 20", from: "SCAN", to: "10.28.20.12", hint: "Check the PC ports and the bundle."},
  ],
  checks: [
    {device: "RECV", command: "show etherchannel summary", expect: UPLINKS, says: "Port-channel 1 is up at Layer 2 and both links are bundled."},
    {device: "PACK", command: "show etherchannel summary", expect: UPLINKS, says: "Packing also has two bundled links in Port-channel 1."},
    {device: "RECV", command: "show interfaces trunk", expect: [/Po1\s.*trunking/, /Po1\s+10,20\s*$/m], says: "Port-channel 1 is a trunk that carries VLANs 10 and 20. The member ports are not listed on their own."},
    ping("DOCK", "10.28.10.12", "The receiving office PC reaches the packing office PC in VLAN 10."),
    ping("SCAN", "10.28.20.12", "The receiving scanner PC reaches the packing scanner PC in VLAN 20."),
    {device: "RECV", unplug: "RECV:FastEthernet0/7", wait: 5, command: "show etherchannel summary", expect: [/Po1\(SU\)/, /Fa0\/7\(D\)/, /Fa0\/8\(P\)/], says: "Fa0/7 is down and Port-channel 1 stays in use on Fa0/8."},
    ping("DOCK", "10.28.10.12", "With one cable unplugged, VLAN 10 still crosses the bundle."),
    ping("SCAN", "10.28.20.12", "VLAN 20 still crosses it too."),
  ],
  troubleshooting: [
    "If a port is missing from the bundle, check the channel group and LACP mode at both ends of that cable.",
    "A member shown with (s) is suspended: its VLAN settings differ from the port-channel's. Set them on `interface port-channel 1`, which copies them to the members.",
  ],
  further: [
    "Plug the cable back into Fa0/7 and watch it rejoin in `show etherchannel summary`.",
    "Change the native VLAN on Fa0/8 only, look at the summary, then repair it from `interface port-channel 1`.",
  ],
};
