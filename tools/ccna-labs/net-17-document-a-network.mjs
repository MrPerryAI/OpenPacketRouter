export default {
  id: "net-17-document-a-network",
  course: "NET",
  topic: "Network documentation",
  covers: ["diagrams-baselines", "evaluate-documentation", "physical-topologies"],
  title: "Document a network from CDP",
  about: "Find out how an undocumented network is connected, then record it on the map with notes and boxes.",
  minutes: 30,
  goal: "Use CDP to list every link with its ports and addresses, then draw the two sites and label the links on the map.",
  scenario: "You have taken over a small two-site network and nobody left a diagram. The routers already have their names and addresses. Head office has the router HQ and a switch; the branch has the router BRANCH and a switch. Find out which port leads where, and leave a diagram the next technician can trust.",
  roles: {HQ: "Head office router", BRANCH: "Branch router", SW1: "A switch", SW2: "A switch"},
  nodes: [
    {name: "HQ", kind: "router", model: "R2"},
    {name: "BRANCH", kind: "router", model: "R2"},
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "SW2", kind: "switch", model: "S8"},
  ],
  links: [
    ["HQ:GigabitEthernet0/0", "SW1:GigabitEthernet0/1"],
    ["HQ:GigabitEthernet0/1", "BRANCH:GigabitEthernet0/0"],
    ["BRANCH:GigabitEthernet0/1", "SW2:GigabitEthernet0/1"],
  ],
  layout: {HQ: {x: 300, y: 200}, SW1: {x: 300, y: 370}, BRANCH: {x: 600, y: 200}, SW2: {x: 600, y: 370}},
  start: {
    HQ: `
      hostname HQ
      no cdp run
      interface g0/0
       ip address 10.71.1.1 255.255.255.0
       no shutdown
      interface g0/1
       ip address 10.71.0.1 255.255.255.252
       no shutdown`,
    BRANCH: `
      hostname BRANCH
      interface g0/0
       ip address 10.71.0.2 255.255.255.252
       no shutdown
      interface g0/1
       ip address 10.71.2.1 255.255.255.0
       shutdown`,
    SW1: `
      hostname SW1`,
    SW2: `
      hostname SW2`,
  },
  faults: [
    "CDP was turned off on HQ, so it lists no neighbors and nobody lists it.",
    "BRANCH Gi0/1, the port to the branch switch, is shut down.",
  ],
  tasks: [
    {title: "Make discovery work", text: "Run `show cdp neighbors` on HQ and BRANCH. Turn CDP on wherever it is off (`cdp run`). On each router, check the ports with `show ip interface brief` and turn on any port that should be in use."},
    {title: "Collect the facts", text: "On HQ and BRANCH, run `show cdp neighbors` and `show cdp neighbors detail`. For each link write down both device names, both ports and the addresses."},
    {title: "Draw the sites", text: "Use + Box above the map (on a phone, inside Add device) to draw one box around each site, label it, and give the two sites different colors. Drag a box by its edge or label, and resize it from its bottom right corner."},
    {title: "Label the links", text: "Use + Note to write beside each link its two ports and its subnet. Save the project, so the diagram travels with the network."},
  ],
  answer: {
    HQ: `
      cdp run`,
    BRANCH: `
      interface g0/1
       no shutdown`,
  },
  practice: [
    {type: "neighbor", task: 1, text: "HQ sees SW1 with CDP", device: "HQ", protocol: "cdp", neighbor: "SW1", hint: "CDP has to run on both ends of the link."},
    {type: "neighbor", task: 1, text: "HQ sees BRANCH with CDP", device: "HQ", protocol: "cdp", neighbor: "BRANCH", hint: "Check whether CDP is running at each end."},
    {type: "neighbor", task: 1, text: "BRANCH sees SW2 with CDP", device: "BRANCH", protocol: "cdp", neighbor: "SW2", hint: "A port that is turned off has no neighbor."},
  ],
  checks: [
    {device: "HQ", command: "show cdp neighbors", expect: /SW1[\s\S]*BRANCH|BRANCH[\s\S]*SW1/, says: "HQ lists SW1 and BRANCH with the local and remote port of each."},
    {device: "BRANCH", command: "show cdp neighbors", expect: /SW2[\s\S]*HQ|HQ[\s\S]*SW2/, says: "BRANCH lists HQ and SW2."},
    {device: "HQ", command: "show cdp neighbors detail", expect: /10\.71\.0\.2/, says: "The detail view gives BRANCH's address on the link between the routers."},
  ],
  troubleshooting: [
    "A neighbor is missing: check that CDP is on at both ends and that the port is up. A new neighbor can take up to a minute to appear; use +60 s below the map.",
  ],
  further: ["Unplug one cable and see how long the old entry stays in the neighbor table. What does that mean for a diagram made from it?"],
};
