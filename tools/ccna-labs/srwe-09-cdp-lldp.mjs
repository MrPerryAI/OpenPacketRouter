import {ping} from "./lib.mjs";

export default {
  id: "srwe-09-cdp-lldp",
  course: "SRWE",
  topic: "Device discovery",
  covers: ["physical-topologies", "diagrams-baselines"],
  title: "Map direct neighbours with CDP and LLDP",
  about: "Use discovery tables to identify the device and port at the far end of a cable.",
  minutes: 15,
  goal: "Map a router's two Ethernet links and compare CDP and LLDP on the router-to-router link.",
  scenario: "A museum technician is checking a replacement router against the patch schedule. EDGE is cabled to SW1 on one port and to WAN on the other. The technician needs to confirm the neighbour and remote port on each link.",
  roles: {EDGE: "Museum edge router", WAN: "Upstream router", SW1: "Access switch"},
  nodes: [
    {name: "EDGE", kind: "router", model: "R2"},
    {name: "WAN", kind: "router", model: "R2"},
    {name: "SW1", kind: "switch", model: "S8"},
  ],
  links: [
    ["EDGE:GigabitEthernet0/0", "SW1:GigabitEthernet0/1"],
    ["EDGE:GigabitEthernet0/1", "WAN:GigabitEthernet0/0"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address"],
    rows: [["EDGE", "Gi0/1", "10.29.0.1/30"], ["WAN", "Gi0/0", "10.29.0.2/30"]],
  },
  tasks: [
    {title: "Identify the devices", text: "Set the three hostnames to match the device labels. Bring up EDGE Gi0/0 and Gi0/1 and WAN Gi0/0. Address the router-to-router link from the plan."},
    {title: "Map both cables with CDP", text: "Enable CDP globally on all three devices. On EDGE, use `show cdp neighbors` to record the local port, neighbour name and remote port for both links."},
    {title: "Compare LLDP on the router link", text: "Enable LLDP globally on EDGE and WAN and compare their neighbour tables. Use both protocols to identify WAN's port, then ping its address from EDGE."},
  ],
  answer: {
    EDGE: `
      hostname EDGE
      cdp run
      lldp run
      interface gi0/0
       no shutdown
      interface gi0/1
       ip address 10.29.0.1 255.255.255.252
       no shutdown`,
    WAN: `
      hostname WAN
      cdp run
      lldp run
      interface gi0/0
       ip address 10.29.0.2 255.255.255.252
       no shutdown`,
    SW1: `
      hostname SW1
      cdp run`,
  },
  practice: [
    {type: "ping", task: 3, text: "EDGE can reach the upstream router", from: "EDGE", to: "10.29.0.2", hint: "Check both addresses and that the ports are on."},
    {type: "neighbor", task: 2, text: "EDGE sees SW1 with CDP", device: "EDGE", protocol: "cdp", neighbor: "SW1", hint: "CDP has to run on both devices and the link has to be up."},
    {type: "neighbor", task: 3, text: "EDGE sees WAN with LLDP", device: "EDGE", protocol: "lldp", neighbor: "WAN", hint: "LLDP is off until you turn it on, on both routers."},
    {type: "neighbor", task: 3, text: "WAN sees EDGE with LLDP", device: "WAN", protocol: "lldp", neighbor: "EDGE", hint: "Turn LLDP on at both ends."},
    {type: "config", task: 1, text: "EDGE has its hostname", device: "EDGE", line: "hostname EDGE", hint: "Set the hostname."},
    {type: "config", task: 1, text: "WAN has its hostname", device: "WAN", line: "hostname WAN", hint: "Set the hostname."},
    {type: "config", task: 1, text: "SW1 has its hostname", device: "SW1", line: "hostname SW1", hint: "Set the hostname."},
  ],
  checks: [
    ping("EDGE", "10.29.0.2", "EDGE reaches the upstream router."),
    {device: "EDGE", command: "show cdp neighbors", expect: [/SW1.*(?:Gi|GigabitEthernet)0\/0.*(?:Gi|GigabitEthernet)0\/1/, /WAN.*(?:Gi|GigabitEthernet)0\/1.*(?:Gi|GigabitEthernet)0\/0/], says: "CDP lists SW1 on EDGE Gi0/0 and WAN on EDGE Gi0/1, with their remote ports."},
    {device: "EDGE", command: "show lldp neighbors", expect: /^GigabitEthernet0\/1\s+WAN\s+GigabitEthernet0\/0\s/m, says: "LLDP lists WAN on EDGE Gi0/1 and shows the remote port under Neighbor port."},
    {device: "WAN", command: "show lldp neighbors", expect: /^GigabitEthernet0\/0\s+EDGE\s+GigabitEthernet0\/1\s/m, says: "WAN hears EDGE on Gi0/0 and sees EDGE Gi0/1 as the remote port."},
  ],
  troubleshooting: ["If a neighbour is missing, check that the link is up and the protocol is enabled at both ends. CDP sends every 60 seconds and LLDP every 30, so allow up to a minute after a change."],
  further: ["Turn CDP off on EDGE Gi0/1 with `no cdp enable`. EDGE drops WAN from its CDP table at once and keeps SW1. Look at WAN again after three minutes, when its CDP entry for EDGE has expired. The LLDP tables do not change."],
};
