const SECRET = "Ledger-Door-29";
const PCS = {ANNA: 21, BEN: 22, PRINTER: 30, FILES: 10};
const port = name => name === "FILES" ? "GigabitEthernet0" : "FastEthernet0";
const host = (name, last) => `
  interface ${port(name)}
   ip address 10.29.10.${last} 255.255.255.0
  exit
  ip default-gateway 10.29.10.1`;
const used = (n, name) => `
  interface fa0/${n}
   switchport mode access
   switchport access vlan 10
   description ${name}`;
const off = range => `
  interface range fa0/${range}
   switchport mode access
   switchport access vlan 999
   shutdown`;

const UNUSED = "interface fa0/2, fa0/6, fa0/7, fa0/8";
const USED = "interface fa0/1, fa0/3, fa0/4, fa0/5, gi0/1";
const PORTS = "SW1's ports are set as the policy says";
const DEVICES = "Every computer and the printer has its recorded address and reaches the file server";
const MANAGE = "R1 is managed as the policy says";
const SAVED = "Both configurations are saved";
const HINT = {
  [PORTS]: "Go through every port with the port map, the policy and the change log.",
  [DEVICES]: "Compare each device with the port map, and try the file server from each computer.",
  [MANAGE]: "Read the policy and the change log beside R1's configuration.",
  [SAVED]: "Save after your last change.",
};
const rule = (type, text, more) => ({type, task: text === SAVED ? 4 : 3, text, ...more, hint: HINT[text]});
const line = (text, device, under, config, more = {}) => rule("config", text, {device, ...(under ? {under} : {}), line: config, exact: true, ...more});

export default {
  id: "net-29-check-the-records",
  course: "NET",
  topic: "Network documentation",
  covers: ["evaluate-documentation", "diagrams-baselines", "device-security"],
  faultFinding: true,
  title: "Check an office network against its records",
  about: "Compare a working network with its port map, policy and change log, and put right what does not match.",
  minutes: 35,
  startNote: "Every device is cabled and configured. Some of it does not match the records.",
  goal: "Find every place where the network and the records disagree, correct the network, and save it.",
  scenario: `You look after the network of a small accounting office. Everything seems to work, and the yearly review is tomorrow. You have three records. Where an approved entry in the change log is newer than the port map, the change log wins.

**Policy**

- A port in use is an access port in VLAN 10, and its description is the name of the device on it.
- A port not in use is shut down, in VLAN 999, and has no description.
- Addresses are as listed in the port map.
- R1 is managed over SSH only. Its only account is \`admin\`.
- Configurations are saved on the device after every change.

**Change log**

- 3 November: Ben moved to the window desk. His cable now goes to Fa0/5. Approved by the office manager. The port map is not yet updated.
- 10 November: account \`vendor\` added to R1 for the phone installer's visit of 12 November. To be removed after the visit.
- 17 November: the installer's visit of 12 November was completed.
- 1 December: a visitor asked for a network port to show slides. Request refused.`,
  roles: {R1: "Office router", SW1: "Office switch", ANNA: "Anna's computer", BEN: "Ben's computer", PRINTER: "Printer", FILES: "File server", LAPTOP: "A laptop"},
  nodes: [
    {name: "R1", kind: "router", model: "R2"},
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "ANNA", kind: "host", model: "PC"},
    {name: "BEN", kind: "host", model: "PC"},
    {name: "PRINTER", kind: "host", model: "PC"},
    {name: "FILES", kind: "server", model: "SERVER"},
    {name: "LAPTOP", kind: "host", model: "LAPTOP"},
  ],
  links: [
    ["R1:GigabitEthernet0/0", "SW1:GigabitEthernet0/1"],
    ["ANNA:FastEthernet0", "SW1:FastEthernet0/1"],
    ["BEN:FastEthernet0", "SW1:FastEthernet0/5"],
    ["PRINTER:FastEthernet0", "SW1:FastEthernet0/3"],
    ["FILES:GigabitEthernet0", "SW1:FastEthernet0/4"],
    ["LAPTOP:FastEthernet0", "SW1:FastEthernet0/6"],
  ],
  layout: {R1: {x: 120, y: 90}, SW1: {x: 360, y: 210}, ANNA: {x: 120, y: 350}, BEN: {x: 280, y: 380}, PRINTER: {x: 440, y: 380}, FILES: {x: 600, y: 90}, LAPTOP: {x: 600, y: 350}},
  plan: {
    columns: ["SW1 port", "Device (port map of 1 October)", "Address"],
    rows: [
      ["Gi0/1", "R1 Gi0/0", "10.29.10.1/24"],
      ["Fa0/1", "ANNA", "10.29.10.21/24"],
      ["Fa0/2", "BEN", "10.29.10.22/24"],
      ["Fa0/3", "PRINTER", "10.29.10.30/24"],
      ["Fa0/4", "FILES", "10.29.10.10/24"],
      ["Fa0/5 to Fa0/8", "not in use", ""],
    ],
  },
  start: {
    R1: `
      hostname R1
      interface g0/0
       ip address 10.29.10.1 255.255.255.0
       no shutdown
      exit
      ip domain-name ledger.example
      crypto key generate rsa
      ip ssh version 2
      username admin secret ${SECRET}
      username vendor secret Install-29
      line vty 0 4
       login local
       transport input all`,
    SW1: `
      hostname SW1
      vlan 10
       name OFFICE
      vlan 999
       name UNUSED
      ${used(1, "ANNA")}
      ${used(2, "BEN")}
      ${used(3, "PRINTER")}
      ${used(4, "FILES")}
      interface fa0/5
       switchport mode access
       switchport access vlan 10
      interface fa0/6
       switchport mode access
       switchport access vlan 10
      ${off("7 - 8")}
      interface gi0/1
       switchport mode access
       switchport access vlan 10
       description R1`,
    ANNA: host("ANNA", PCS.ANNA),
    BEN: host("BEN", PCS.BEN),
    PRINTER: host("PRINTER", 40),
    FILES: host("FILES", PCS.FILES),
    LAPTOP: host("LAPTOP", 66).replace("GigabitEthernet0", "FastEthernet0"),
  },
  faults: [
    "Fa0/2, Ben's old port, is still on, in VLAN 10, with his name. It is no longer in use: shut it down, move it to VLAN 999 and remove the description.",
    "Fa0/5, where Ben is now, has no description.",
    "Fa0/6 has an unrecorded laptop in VLAN 10. The only request for a visitor's port was refused: shut the port down and put it in VLAN 999.",
    "PRINTER uses 10.29.10.40; the port map says 10.29.10.30.",
    "R1 still has the account `vendor`, although the visit it was for is over.",
    "R1's remote lines accept Telnet as well as SSH.",
    "Neither R1 nor SW1 has its configuration saved.",
  ],
  tasks: [
    {title: "Collect what the network says", text: "On SW1 run **show vlan brief**, **show interfaces status** and **show interfaces description**. On each computer and the printer run **show ip interface brief**. On R1 run `show running-config`."},
    {title: "List the differences", text: "Set what you found beside the port map, the policy and the change log. For each difference, write down what the record says, what the network does, and which record you relied on. Not every difference from the port map is wrong.", hint: "Read the change log against the policy too: an entry can leave work to be done later."},
    {title: "Correct the network", text: "Change the network so that it meets the policy and the approved changes. Do not move cables."},
    {title: "Save", text: "Save the configuration on R1 and on SW1."},
    {title: "Update the records", text: "Use + Note above the map (on a phone, inside Add device) to write the new port map lines for Ben's two ports beside SW1. Save the project, so the note travels with the network."},
  ],
  answer: {
    R1: `
      no username vendor
      line vty 0 4
       transport input ssh
       end
      write memory`,
    SW1: `
      interface fa0/2
       switchport access vlan 999
       no description
       shutdown
      interface fa0/5
       description BEN
      interface fa0/6
       switchport access vlan 999
       shutdown
       end
      write memory`,
    PRINTER: `
      interface fa0
       ip address 10.29.10.30 255.255.255.0`,
  },
  // One check for each rule, so that the list does not point at the port or device that breaks it.
  // Few sentences with many tests behind each, so that the list does not point at the port or device that breaks a rule.
  practice: [
    ...["shutdown", "switchport access vlan 999"].map(config => line(PORTS, "SW1", UNUSED, config)),
    line(PORTS, "SW1", UNUSED, "description", {exact: false, absent: true}),
    line(PORTS, "SW1", USED, "shutdown", {absent: true}),
    ...[1, 3, 4, 5].map(n => rule("access", PORTS, {device: "SW1", port: `fa0/${n}`, vlan: 10, set: true})),
    rule("access", PORTS, {device: "SW1", port: "gi0/1", vlan: 10, set: true}),
    ...[["fa0/1", "ANNA"], ["fa0/3", "PRINTER"], ["fa0/4", "FILES"], ["fa0/5", "BEN"], ["gi0/1", "R1"]].map(([p, name]) => line(PORTS, "SW1", `interface ${p}`, `description ${name}`)),
    ...Object.entries(PCS).flatMap(([name, last]) => [
      rule("address", DEVICES, {device: name, port: name === "FILES" ? "gi0" : "fa0", address: `10.29.10.${last}/24`}),
      line(DEVICES, name, null, "ip default-gateway 10.29.10.1"),
      ...(name === "FILES" ? [] : [rule("ping", DEVICES, {from: name, to: "10.29.10.10"})]),
    ]),
    rule("address", DEVICES, {device: "R1", port: "g0/0", address: "10.29.10.1/24"}),
    line(MANAGE, "R1", null, "username vendor", {exact: false, absent: true}),
    line(MANAGE, "R1", null, "username admin", {exact: false}),
    line(MANAGE, "R1", "line vty 0 4", "login local"),
    rule("connect", MANAGE, {from: "FILES", to: "10.29.10.1", port: 22}),
    rule("connect", MANAGE, {from: "FILES", to: "10.29.10.1", port: 23, reach: false}),
    rule("saved", SAVED, {device: "R1"}),
    rule("saved", SAVED, {device: "SW1"}),
  ],
  checks: [
    {device: "SW1", command: "show vlan brief", expect: [/10\s+OFFICE\s+active\s+Fa0\/1, Fa0\/3, Fa0\/4, Fa0\/5, Gi0\/1\s*$/m, /999\s+UNUSED\s+active\s+Fa0\/2, Fa0\/6, Fa0\/7, Fa0\/8/], says: "Each port is in the VLAN the policy and the approved changes call for."},
    {device: "SW1", command: "show interfaces description", expect: [/Fa0\/2\s+administratively down\s+down\s*$/m, /Fa0\/5\s+up\s+up\s+BEN/, /Fa0\/6\s+administratively down\s+down\s*$/m], says: "Each port is up or shut down, and named or not, as the policy says."},
    ...["ANNA", "BEN", "PRINTER"].map(device => ({device, command: "show ip interface brief", expect: new RegExp(`10\\.29\\.10\\.${PCS[device]}\\b`), says: `${device} has the address in the port map.`})),
    {device: "R1", command: "show running-config", expect: /username admin /, reject: /username vendor/, says: "The account list meets the policy.", sample: false},
    {device: "R1", command: "show running-config", expect: /transport input ssh/, reject: /transport input (all|telnet)/, says: "The remote lines meet the policy.", sample: false},
    {device: "R1", command: "show startup-config", expect: /transport input ssh/, reject: /username vendor|transport input all/, says: "The saved configuration is the corrected one.", sample: false},
    {device: "SW1", command: "show startup-config", expect: /interface FastEthernet0\/5\n(?: .*\n)*? description BEN\n/, says: "The switch has saved the corrected ports.", sample: false},
  ],
  troubleshooting: [
    "A computer that lost its connection after your change was probably on a port you took out of use. Check the change log for where it is plugged in now.",
    "If Check my work says a device is not saved, save it again after your last change.",
  ],
  further: ["Which of the differences could you have found without logging in to any device? Which would a wiring diagram never show?"],
};
