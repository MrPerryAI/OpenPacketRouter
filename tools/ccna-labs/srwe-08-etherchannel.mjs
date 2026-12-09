import {ping} from "./lib.mjs";

export default {
  id: "srwe-08-etherchannel",
  course: "SRWE",
  topic: "Spanning tree and EtherChannel",
  covers: ["switch-features", "lan-technologies"],
  title: "Bundle two links with LACP",
  about: "Configure an LACP EtherChannel and verify that both member ports join.",
  minutes: 20,
  goal: "Connect two switches with one logical link built from two physical links.",
  scenario: "A warehouse has one switch at receiving and another at packing. Two cables join the switches, and one PC is cabled to each switch. The warehouse wants the uplink to keep carrying traffic if one member link fails.",
  roles: {RECV: "Receiving switch", PACK: "Packing switch", DOCK: "Receiving PC", LABEL: "Packing PC"},
  nodes: [
    {name: "RECV", kind: "switch", model: "S8"},
    {name: "PACK", kind: "switch", model: "S8"},
    {name: "DOCK", kind: "host", model: "PC"},
    {name: "LABEL", kind: "host", model: "PC"},
  ],
  links: [
    ["RECV:FastEthernet0/7", "PACK:FastEthernet0/7"],
    ["RECV:FastEthernet0/8", "PACK:FastEthernet0/8"],
    ["DOCK:FastEthernet0", "RECV:FastEthernet0/1"],
    ["LABEL:FastEthernet0", "PACK:FastEthernet0/1"],
  ],
  plan: {
    columns: ["PC", "Interface", "Address"],
    rows: [["DOCK", "Fa0", "10.28.1.11/24"], ["LABEL", "Fa0", "10.28.1.12/24"]],
  },
  tasks: [
    {title: "Group the uplinks", text: "On both switches, add Fa0/7 and Fa0/8 to channel group 1 in LACP active mode before sending any test traffic."},
    {title: "Check the bundle", text: "Run `show etherchannel summary` at both ends and identify Port-channel 1 and its two member interfaces."},
    {title: "Test the data path", text: "Address both PCs from the plan with no default gateway and ping LABEL from DOCK."},
  ],
  answer: {
    RECV: `
      interface range fa0/7-8
       channel-group 1 mode active`,
    PACK: `
      interface range fa0/7-8
       channel-group 1 mode active`,
    DOCK: `
      interface FastEthernet0
       ip address 10.28.1.11 255.255.255.0`,
    LABEL: `
      interface FastEthernet0
       ip address 10.28.1.12 255.255.255.0`,
  },
  checks: [
    {device: "RECV", command: "show etherchannel summary", expect: [/Po1\(SU\).*LACP/, /Fa0\/7\(P\)/, /Fa0\/8\(P\)/], says: "Port-channel 1 is up at Layer 2 and both links are bundled."},
    {device: "PACK", command: "show etherchannel summary", expect: [/Po1\(SU\).*LACP/, /Fa0\/7\(P\)/, /Fa0\/8\(P\)/], says: "Packing also has two bundled links in Port-channel 1."},
    ping("DOCK", "10.28.1.12", "The receiving PC reaches the packing PC through the bundle."),
  ],
  troubleshooting: ["If a port is missing from the bundle, check the channel group and LACP mode at both ends of that cable."],
  further: ["On RECV, select interface Po1 and set the LACP rate to fast. Confirm the rate and both bundled ports in the summary."],
};
