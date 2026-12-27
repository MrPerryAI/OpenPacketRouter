import {ping} from "./lib.mjs";

const up = "GigabitEthernet0/1";
const module = m => ({transceivers: [m, m]});
const rack = ["CORE:GigabitEthernet1/1/1", `RACK:${up}`, 1, {cable: "dac", length: 3}];
const office = ["CORE:GigabitEthernet1/0/1", "OFFICE:FastEthernet0", 1, {category: "cat6", length: 95, plenum: true}];
const ports = [
  ["SERVER:GigabitEthernet0", "RACK:FastEthernet0/1"],
  ["ANNEXPC:FastEthernet0", "ANNEX:FastEthernet0/1"],
  ["BRANCHPC:FastEthernet0", "BRANCH:FastEthernet0/1"],
];
const addresses = {SERVER: ["GigabitEthernet0", 10], OFFICE: ["FastEthernet0", 21], ANNEXPC: ["FastEthernet0", 31], BRANCHPC: ["FastEthernet0", 41]};

export default {
  id: "net-18-cables-and-connectors",
  course: "NET",
  topic: "Cables and connectors",
  covers: ["cable-types", "connector-types"],
  title: "Choose the right cable for four runs",
  about: "Read the type, connector and length of four cable runs, find the two that cannot work and replace them.",
  minutes: 25,
  goal: "Get every computer to the file server by choosing cable that suits each run.",
  scenario: "A company has its file server in a rack next to the core switch, an office down the hall, an annex at the far end of the same building and a second building across the parking lot. The installer's notes give the route of each run: 3 m in the rack, 95 m to the office, 160 m to the annex and 900 m to the other building. The office PC works. The annex and the other building do not.",
  roles: {CORE: "Core switch", RACK: "Server rack switch", ANNEX: "Annex switch", BRANCH: "Switch in the other building", SERVER: "File server", OFFICE: "Office PC", ANNEXPC: "Annex PC", BRANCHPC: "PC in the other building"},
  layout: {CORE:{x:420,y:260}, RACK:{x:210,y:100}, SERVER:{x:50,y:100}, OFFICE:{x:120,y:380},
    ANNEX:{x:640,y:100}, ANNEXPC:{x:820,y:100}, BRANCH:{x:640,y:420}, BRANCHPC:{x:820,y:420}},
  nodes: [
    {name: "CORE", kind: "switch", model: "L3-24"},
    {name: "RACK", kind: "switch", model: "S24"},
    {name: "ANNEX", kind: "switch", model: "S24"},
    {name: "BRANCH", kind: "switch", model: "S24"},
    {name: "SERVER", kind: "server", model: "SERVER"},
    {name: "OFFICE", kind: "host", model: "PC"},
    {name: "ANNEXPC", kind: "host", model: "PC"},
    {name: "BRANCHPC", kind: "host", model: "PC"},
  ],
  links: [rack, office,
    ["CORE:GigabitEthernet1/0/2", "ANNEX:FastEthernet0/24", 1, {category: "cat6", length: 160}],
    ["CORE:GigabitEthernet1/1/2", `BRANCH:${up}`, 1, {cable: "fiber", fiber: "om3", connector: "lc", length: 900, ...module("sx")}],
    ...ports],
  // the finished cabling: what the student makes in place of the two runs that cannot work
  fixedLinks: [rack, office,
    ["CORE:GigabitEthernet1/1/3", `ANNEX:${up}`, 1, {cable: "fiber", fiber: "om3", connector: "lc", length: 160, ...module("sx")}],
    ["CORE:GigabitEthernet1/1/2", `BRANCH:${up}`, 1, {cable: "fiber", fiber: "os2", connector: "lc", length: 900, ...module("lx")}],
    ...ports],
  cableFixes: [
    "Delete the cable from CORE Gi1/0/2 to ANNEX Fa0/24. Cable CORE Gi1/1/3 to ANNEX Gi0/1 with fiber: multimode OM3, LC, 160 m, 1000BASE-SX module at both ends.",
    "On the cable from CORE Gi1/1/2 to BRANCH Gi0/1, set single-mode OS2, 900 m, and a 1000BASE-LX module at both ends.",
  ],
  faults: ["The annex run is 160 m of twisted pair, which stops at 100 m.", "The run to the other building is 900 m of multimode fiber, which stops at 550 m at 1 Gb/s."],
  start: {
    BRANCH: "hostname BRANCH",
    ANNEX: "hostname ANNEX",
    RACK: "hostname RACK",
    CORE: "hostname CORE",
    ...Object.fromEntries(Object.entries(addresses).map(([name, [port, host]]) => [name, `
      interface ${port}
       ip address 192.168.14.${host} 255.255.255.0`]))},
  answer: {},
  plan: {
    columns: ["Device", "Address"],
    rows: Object.entries(addresses).map(([name, [, host]]) => [name, `192.168.14.${host}/24`]),
  },
  tasks: [
    {title: "Read the four runs", text: "Press +60 s below the map because the switch ports take about 30 seconds to start. Select each of the four cables that leave CORE and note its type, connector, length and speed. Ping the server (192.168.14.10) from OFFICE. Decide which two runs cannot work, and why.", hint: "A cable that cannot work is drawn as down, and its card gives the reason. The addresses are already set."},
    {title: "Replace the annex run", text: "Choose a cable that reaches 160 m and use it between CORE and ANNEX, on ports that take it. On the cable, open Type and length and give what you chose, the module at each end and the length of the run. Wait half a minute in Realtime for the ports to start, then ping the server from ANNEXPC.", hint: "Both switches have SFP ports. Delete the old cable, then cable the SFP ports with fiber."},
    {title: "Fix the run to the other building", text: "Choose fiber and modules that reach 900 m, and set them under Type and length, keeping the length of the run. Ping the server from BRANCHPC.", hint: "Put the same kind of module at both ends. An SX module works only on multimode fiber; LX works on both, within the fiber's reach."},
  ],
  practice: [
    // the cables themselves: the length of a run belongs to the building, so a cable with none (or no type) is not finished
    {type: "cable", task: 1, text: "The rack run is a cable of 3 m", device: "CORE", peer: "RACK", length: 3, hint: "The rack run is 3 m. Give the cable that length under Type and length."},
    {type: "cable", task: 1, text: "The office run is Cat 6 twisted pair of 95 m", device: "CORE", peer: "OFFICE", length: 95, category: "cat6", connector: "RJ-45", hint: "Leave the office cable's category and length as the installer noted them."},
    {type: "cable", task: 2, text: "The annex run has a fiber cable that covers 160 m, with its type and both ends given", device: "CORE", peer: "ANNEX", media: "fiber", length: 160, named: true, modules: true, hint: "Say what the cable is, how long the run is and what module is in each end."},
    {type: "cable", task: 3, text: "The other building's run has a cable that covers 900 m, with its type and both ends given", device: "CORE", peer: "BRANCH", length: 900, named: true, modules: true, hint: "Say what the cable is, how long the run is and what module is in each end."},
    {type: "ping", task: 1, text: "The office PC can reach the server", from: "OFFICE", to: "192.168.14.10", hint: "Check the office run and the rack run."},
    {type: "ping", task: 2, text: "The annex PC can reach the server", from: "ANNEXPC", to: "192.168.14.10", hint: "Twisted pair stops at 100 m."},
    {type: "ping", task: 3, text: "The PC in the other building can reach the server", from: "BRANCHPC", to: "192.168.14.10", hint: "Compare the length with what the fiber and the modules can reach."},
  ],
  checks: [
    {device: "CORE", command: "show interfaces GigabitEthernet1/0/1", wait: 40, expect: [/Cat 6 twisted pair, straight-through, plenum, RJ-45 connector, 95 m, running at 100 Mb\/s/], says: "The office run is Cat 6 and is up: 95 m is inside the 100 m limit."},
    ping("ANNEXPC", "192.168.14.10", "The annex PC reaches the server."),
    ping("BRANCHPC", "192.168.14.10", "The PC in the other building reaches the server."),
    {device: "CORE", command: "show interfaces GigabitEthernet1/1/2", expect: [/Single-mode fiber \(OS2\), LC connector, 900 m, running at 1 Gb\/s/], says: "The run to the other building is single-mode fiber and is up."},
  ],
  troubleshooting: [
    "If a new fiber cable stays down, read the reason on its card: both ends need the same kind of module, and SX works only on multimode fiber.",
    "If the annex PC still cannot reach the server, check that the new cable ends on ANNEX Gi0/1 or Gi0/2 and on a CORE SFP port.",
  ],
  further: ["Change the rack cable to 10 m and see what its card says about how far twinax reaches.", "Change the connector on a fiber run to SC and see what the card says."],
};
