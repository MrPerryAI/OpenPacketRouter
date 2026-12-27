import {ping} from "./lib.mjs";

const pc = name => ({name, kind: "host", model: "PC"});
const sw = name => ({name, kind: "switch", model: "S24"});
const address = n => "192.168.33." + n;
const common = [
  ["TEST:FastEthernet0", "CORE:GigabitEthernet1/0/1", 1, {category: "cat6", length: 4}],
  ["A:FastEthernet0", "EAST:FastEthernet0/1", 1, {category: "cat6", shielded: true, length: 4}],
  ["B:FastEthernet0", "WEST:FastEthernet0/1"],
  ["MODEM:Line0", "ISP:Coax1", 1, {cable: "catv"}],
];
const trunks = (connector, far) => [
  ["CORE:GigabitEthernet1/1/1", "EAST:GigabitEthernet0/1", 1,
    {cable: "fiber", fiber: "om3", length: 30, connector, transceivers: ["sx", "sx"]}],
  ["CORE:GigabitEthernet1/1/2", "WEST:GigabitEthernet0/1", 1,
    {cable: "fiber", fiber: "os2", length: 30, connector: "lc", transceivers: ["lx", far]}],
];
const runs = [
  ["C", "AUX", {category: "cat6", unshielded: true, connector: "RJ-45", length: 6}],
  ["A", "EAST", {fiber: "om3", connector: "LC", module: "sx", length: 30}],
  ["B", "WEST", {fiber: "os2", connector: "LC", module: "lx", length: 30}],
];

export default {
  id: "net-33-patch-room", course: "NET", topic: "Matching plugs and ports",
  covers: ["connector-types", "cable-types"],
  title: "Finish one run and repair two dark links",
  about: "Read the plugs in a patch room. Separate a bad fit from a pair of modules that cannot talk.",
  minutes: 30,
  goal: "Get replies from TEST at all three desks. Keep the installed fiber and the modules at CORE.",
  startNote: "The PCs are ready. One uplink is missing and two need repairs. Use Studio for cable changes.",
  scenario: "After a move, two switch links are dark. A third switch has no uplink. The modem and provider line are separate samples on the bench. Leave them in place. All PCs already have addresses.",
  roles: {TEST: "Test PC", CORE: "Central switch", EAST: "East switch", WEST: "West switch", AUX: "Spare switch", A: "East desk", B: "West desk", C: "New desk", MODEM: "Cable modem", ISP: "Provider"},
  layout: {TEST: {x: 80, y: 100}, CORE: {x: 380, y: 100}, MODEM: {x: 620, y: 100}, ISP: {x: 820, y: 100},
    EAST: {x: 120, y: 280}, WEST: {x: 380, y: 280}, AUX: {x: 640, y: 280},
    A: {x: 120, y: 450}, B: {x: 380, y: 450}, C: {x: 640, y: 450}},
  nodes: [{name: "CORE", kind: "switch", model: "L3-24"}, ...["EAST","WEST","AUX"].map(sw),
    ...["TEST","A","B","C"].map(pc), {name: "MODEM", kind: "modem", model: "CABLE-MODEM"}, {name: "ISP", kind: "cloud", model: "ISP"}],
  links: [...common, ...trunks("sc", "sx"), ["C:FastEthernet0", "AUX:FastEthernet0/1"]],
  fixedLinks: [...common, ...trunks("lc", "lx"), ["C:FastEthernet0", "AUX:FastEthernet0/1"],
    ["CORE:GigabitEthernet1/0/2", "AUX:FastEthernet0/2", 1, {category: "cat6", length: 6}]],
  cableFixes: ["Join CORE Gi1/0/2 to AUX Fa0/2 with 6 m of Cat 6 UTP.", "Change EAST's uplink connector to LC.", "Fit LX at WEST Gi0/1."],
  faults: ["AUX has no uplink.", "SC does not fit the EAST link.", "WEST has SX opposite LX on single-mode fiber."],
  start: {
    AUX: "hostname AUX",
    WEST: "hostname WEST",
    EAST: "hostname EAST",
    CORE: "hostname CORE",
    ...Object.fromEntries(["TEST","A","B","C"].map((name,i) => [name, "interface FastEthernet0\nip address " + address(i+1) + " 255.255.255.0"])),
  },
  answer: {},
  plan: {columns: ["PC", "Address", "Switch run to CORE"], rows: [
    ["TEST", address(1)+"/24", "4 m Cat 6 UTP"], ["A", address(2)+"/24", "EAST, 30 m OM3"],
    ["B", address(3)+"/24", "WEST, 30 m OS2"], ["C", address(4)+"/24", "AUX, 6 m Cat 6 UTP"]]},
  tasks: [
    {title: "Choose sockets for AUX", text: "Select the cables at TEST, A and MODEM. Record the port and plug at each end. Compare unshielded twisted pair (UTP), shielded twisted pair (STP) and coaxial cable. Which two share a plug shape? Join AUX to CORE with a Cat 6 cable using free copper ports. Set the category and length under Type and length. Wait 40 seconds in Realtime and run `ping 192.168.33.1` from C.", hint: "Compare the socket on TEST with the uplink slots on EAST."},
    {title: "Check the fit at EAST", text: "Try the same ping from A. Read the warning on the EAST uplink. Sketch the path from fiber plug to removable module to switch slot. Circle the part that fails to fit. Change just that part under Type and length. Wait 40 seconds and repeat the ping.", hint: "Read which plug the slots accept before changing either module."},
    {title: "Check the light at WEST", text: "Predict whether the EAST repair would help B. Select each fiber link and open Type and length to compare the plug, fiber and both module labels. Read the WEST warning. Replace only the incompatible part. After 40 seconds repeat the ping from B, then A and C. Record the three reply counts and explain why a plug can fit while a link stays down.", hint: "A transceiver sends and receives light. Check both the wavelength and the kind of glass."},
  ],
  practice: runs.flatMap(([from,peer,details],i) => [
    {type: "cable", task: i+1, device: "CORE", peer, ...details, text: peer+" has a working uplink that matches the plan", hint: "Compare the cable card with the run listed for desk "+from+"."},
    {type: "ping", task: i+1, from, to: address(1), text: from+" reaches TEST", hint: "Follow both links from "+from+" to CORE and check the TEST lead."},
  ]),
  checks: runs.map(([from],i) => ({...ping(from,address(1)), ...(i ? {} : {wait: 40, sayWait: true})})),
  troubleshooting: ["If the port list rules out a cable, compare the sockets at both ends.", "If a link is up but the first ping fails, let the switch finish starting the port."],
  further: ["Compare the modem plug with the BNC plug used on old thin Ethernet. Why would ordering just 'coax' be risky?"],
};
