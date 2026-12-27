// Hardware models: devices with a fixed set of ports (docs/spec-format.md, "Hardware models").
//
// A node with `"model": "S24"` has every port of that model from the moment the network loads, cabled or not. An uncabled port
// is "notconnect": no carrier, no frames, and spanning tree treats it as disabled. A node without a model keeps the old
// behaviour: its ports exist only when a cable or an address creates them (p1, p2 ... on a switch, eth0 ... elsewhere).
//
// THIS IS THE ONE PLACE THAT LISTS THE MODELS. To add a model, add an entry to MODELS below: nothing else needs to change
// (the engine, the CLI and Studio read this table). All names and texts here are our own; interface names such as
// FastEthernet0/1, GigabitEthernet0/1 and Serial0/1/0 are the industry-standard ones.
//
// A model is {kind, title, about, autoMdix, groups}. `groups` lists the ports in order, each group being
//   {type, prefix, first, count, media, speed, role}
//   type    interface type: "FastEthernet", "GigabitEthernet", "Serial"
//   prefix  what comes between the type and the port number: "0/" gives FastEthernet0/1 ... FastEthernet0/24; "" gives FastEthernet0
//   first   number of the first port in the group (default 1)
//   count   how many ports (a "first": 0 group of 2 is 0 and 1)
//   media   "copper" | "fiber" | "serial" | "wireless"
//   speed   the port's rated speed in Mbit/s (null for serial: that is the clock rate). Shown by the CLI; the engine does not
//           limit a copper link to it (a fiber link does run at 1 Gbit/s, see cable.js)
//   role    "access" (a switch port for hosts), "uplink", "routed" (a router or Layer 3 port), "wan" (serial), "nic" (a host's own port)
// `switchportDefault` (switch models): the mode of a port nobody configured, "dynamic-auto" as on a real Catalyst 2960-class switch (defaultSwitchportMode below).
// `autoMdix` is the model's default for the whole device (cable.js): modern switches and routers sense the cable, PCs do not, so
// "PC to PC with a straight cable stays down" remains a lesson. A node's own `autoMdix` key overrides it.

const RADIO_NIC = {type: "Wlan", prefix: "", first: 0, count: 1, media: "wireless", speed: null, role: "nic"};
const DEVICE_NIC = {type: "FastEthernet", prefix: "", first: 0, count: 1, media: "copper", speed: 100, role: "nic"};
// The small devices (things.js). Each has one network port; with `wifi` settings it has a radio in its place.
const thing = (title, about) => ({kind: "host", iot: true, title, autoMdix: true, about, groups: [DEVICE_NIC]});
const AP_ETHERNET = {type: "Ethernet", prefix: "", first: 0, count: 1, media: "copper", speed: 100, role: "uplink"};

export const MODELS = {
  S8: {
    kind: "switch", title: "S8 access switch", autoMdix: true, switchportDefault: "dynamic-auto",
    about: "Eight Fast Ethernet access ports and one Gigabit uplink. A small-office or classroom-bench switch: the uplink is a copper port.",
    groups: [
      {type: "FastEthernet", prefix: "0/", count: 8, media: "copper", speed: 100, role: "access"},
      {type: "GigabitEthernet", prefix: "0/", count: 1, media: "copper", speed: 1000, role: "uplink"},
    ],
  },
  S24: {
    kind: "switch", title: "S24 access switch", autoMdix: true, switchportDefault: "dynamic-auto",
    about: "Twenty-four Fast Ethernet access ports and two Gigabit fiber uplinks (SFP cages). The wiring-closet switch of a small campus.",
    groups: [
      {type: "FastEthernet", prefix: "0/", count: 24, media: "copper", speed: 100, role: "access"},
      {type: "GigabitEthernet", prefix: "0/", count: 2, media: "fiber", speed: 1000, role: "uplink"},
    ],
  },
  "L3-24": {
    kind: "switch", layer3: true, title: "L3-24 multilayer switch", autoMdix: true, loadBalance: "src-mac", switchportDefault: "dynamic-auto",
    about: "Twenty-four Gigabit copper ports and four Gigabit fiber uplinks. It routes between VLANs: give it SVIs (interface vlan10) and it acts as a Layer 3 switch.",
    groups: [
      {type: "GigabitEthernet", prefix: "1/0/", count: 24, media: "copper", speed: 1000, role: "access"},
      {type: "GigabitEthernet", prefix: "1/1/", count: 4, media: "fiber", speed: 1000, role: "uplink"},
    ],
  },
  R2: {
    serialIPv6: true,
    kind: "router", title: "R2 branch router", autoMdix: true,
    about: "Two Gigabit copper ports (LAN and uplink) and two serial WAN ports. The small router of a branch office.",
    groups: [
      {type: "GigabitEthernet", prefix: "0/", first: 0, count: 2, media: "copper", speed: 1000, role: "routed"},
      {type: "Serial", prefix: "0/1/", first: 0, count: 2, media: "serial", speed: null, role: "wan"},
    ],
  },
  R4: {
    serialIPv6: true,
    kind: "router", title: "R4 edge router", autoMdix: true,
    about: "Four Gigabit copper ports and two serial WAN ports. A router with room for several LANs and two WAN lines.",
    groups: [
      {type: "GigabitEthernet", prefix: "0/", first: 0, count: 4, media: "copper", speed: 1000, role: "routed"},
      {type: "Serial", prefix: "0/1/", first: 0, count: 2, media: "serial", speed: null, role: "wan"},
    ],
  },
  FW: {
    kind: "router", title: "FW firewall", autoMdix: true,
    about: "Four Gigabit copper ports, meant for an inside network, an outside network and a DMZ. It routes, and filters what crosses between zones: give each port a zone and write a policy for each direction. Stateful by default, with an optional port-scan detector.",
    groups: [{type: "GigabitEthernet", prefix: "0/", first: 0, count: 4, media: "copper", speed: 1000, role: "routed"}],
  },
  PC: {
    kind: "host", title: "Desktop PC", autoMdix: false,
    about: "One Fast Ethernet network card. It does not sense the cable: plugged straight into another PC it needs a crossover cable.",
    groups: [{type: "FastEthernet", prefix: "", first: 0, count: 1, media: "copper", speed: 100, role: "nic"}],
  },
  LAPTOP: {
    kind: "host", title: "Laptop", autoMdix: false,
    about: "One Fast Ethernet network port, like the desktop PC.",
    groups: [{type: "FastEthernet", prefix: "", first: 0, count: 1, media: "copper", speed: 100, role: "nic"}],
  },
  WPC: {kind: "host", title: "Wireless PC", about: "One wireless network interface.", autoMdix: false, groups: [RADIO_NIC]},
  WLAPTOP: {kind: "host", title: "Wireless laptop", about: "One wireless network interface.", autoMdix: false, groups: [RADIO_NIC]},
  AP: {kind: "host", title: "Access point", about: "One radio and one Ethernet uplink.", autoMdix: true, groups: [AP_ETHERNET, RADIO_NIC]},
  LAP: {kind: "host", title: "Lightweight access point", about: "One radio and one Ethernet uplink. Gets its WLANs from a controller.", autoMdix: true, groups: [AP_ETHERNET, RADIO_NIC]},
  WLC: {kind: "server", title: "Wireless LAN controller", about: "Manages WLANs on lightweight access points.", autoMdix: true,
    groups: [{type: "GigabitEthernet", prefix: "", first: 0, count: 1, media: "copper", speed: 1000, role: "nic"}]},
  "IP-PHONE": {
    kind: "host", title: "IP phone", autoMdix: true, phone: true,
    about: "A desk IP phone (teaching model): FastEthernet0 goes to the switch, FastEthernet1 to a PC behind it. It learns its voice VLAN from the switch's CDP, gets an address by DHCP in that VLAN, and passes the PC's traffic through untagged. It registers with a call manager (option 150 gives the address) and calls other phones; there is no sound.",
    groups: [
      {type: "FastEthernet", prefix: "", first: 0, count: 1, media: "copper", speed: 100, role: "uplink"},
      {type: "FastEthernet", prefix: "", first: 1, count: 1, media: "copper", speed: 100, role: "pc"},
    ],
  },
  HUB: {
    kind: "hub", title: "Hub, 10 Mb/s", autoMdix: false,
    about: "Eight Ethernet ports that repeat every frame out of every other port. No settings and no console. All ports share one collision domain and run at half duplex, 10 Mb/s.",
    groups: [{type: "Ethernet", prefix: "0/", count: 8, media: "copper", speed: 10, role: "access"}],
  },
  "HUB-100": {
    kind: "hub", title: "Hub, 100 Mb/s", autoMdix: false,
    about: "Eight Fast Ethernet ports that repeat every frame out of every other port. No settings and no console. All ports share one collision domain and run at half duplex, 100 Mb/s.",
    groups: [{type: "FastEthernet", prefix: "0/", count: 8, media: "copper", speed: 100, role: "access"}],
  },
  REPEATER: {
    kind: "hub", title: "Repeater", autoMdix: false,
    about: "Two Ethernet ports: what arrives on one is repeated out of the other, to make a cable run longer. 10 Mb/s, half duplex. No settings and no console.",
    groups: [{type: "Ethernet", prefix: "0/", count: 2, media: "copper", speed: 10, role: "access"}],
  },
  // ---- the provider's side and the modems (wan.js): a teaching model
  "ISP": {
    kind: "cloud", title: "Internet provider", autoMdix: true,
    about: "A provider's access network: customer ports for coaxial cable, telephone lines, access fiber, Ethernet and cellular radio, and one Uplink to the provider's router. Customers reach the provider's router, not each other. No settings and no console.",
    groups: [
      {type: "Coax", prefix: "", count: 2, media: "catv", speed: null, role: "access"},
      {type: "Phone", prefix: "", count: 2, media: "phone", speed: null, role: "access"},
      {type: "Fiber", prefix: "", count: 2, media: "pon", speed: null, role: "access"},
      {type: "Ethernet", prefix: "", count: 2, media: "copper", speed: 1000, role: "access"},
      {type: "Cellular", prefix: "", count: 2, media: "cellular", speed: null, role: "access"},
      {type: "Uplink", prefix: "", count: 1, media: "copper", speed: 1000, role: "uplink"},
    ],
  },
  "CABLE-MODEM": {
    kind: "modem", title: "Cable modem", autoMdix: true, line: "catv",
    about: "A coaxial Line port with an F connector and one Ethernet port. It passes Ethernet frames between them at the speed of the provider's plan.",
    groups: [{type: "Line", prefix: "", first: 0, count: 1, media: "catv", speed: null, role: "wan"}, {type: "Ethernet", prefix: "", first: 0, count: 1, media: "copper", speed: 1000, role: "nic"}],
  },
  "DSL-MODEM": {
    kind: "modem", title: "DSL modem", autoMdix: true, line: "phone",
    about: "A telephone Line port and one Ethernet port. The farther the home is from the provider, the slower it is. A telephone on the same line needs a splitter or filter.",
    groups: [{type: "Line", prefix: "", first: 0, count: 1, media: "phone", speed: null, role: "wan"}, {type: "Ethernet", prefix: "", first: 0, count: 1, media: "copper", speed: 100, role: "nic"}],
  },
  ONT: {
    kind: "modem", title: "Fiber terminal", autoMdix: true, line: "pon",
    about: "The box where the provider's fiber ends (an optical network terminal): an access fiber Line port and one Ethernet port.",
    groups: [{type: "Line", prefix: "", first: 0, count: 1, media: "pon", speed: null, role: "wan"}, {type: "Ethernet", prefix: "", first: 0, count: 1, media: "copper", speed: 1000, role: "nic"}],
  },
  "CELL-MODEM": {
    kind: "modem", title: "Cellular modem", autoMdix: true, line: "cellular",
    about: "A radio Line port that links to the provider's tower, and one Ethernet port. The radio link is drawn as a cable.",
    groups: [{type: "Line", prefix: "", first: 0, count: 1, media: "cellular", speed: null, role: "wan"}, {type: "Ethernet", prefix: "", first: 0, count: 1, media: "copper", speed: 1000, role: "nic"}],
  },
  "IOT-LAMP": thing("Smart lamp", "A lamp with a network connection. It reports whether it is on and switches when an MQTT message tells it to."),
  "IOT-LOCK": thing("Door lock", "An electric door lock. It reports locked or unlocked and obeys MQTT messages. It stays as it was when the power goes."),
  "IOT-MOTION": thing("Motion sensor", "Reports movement over MQTT: on when something moves, off again ten seconds later."),
  "IOT-TEMP": thing("Temperature sensor", "Reports the temperature in degrees Celsius over MQTT."),
  "IOT-CAMERA": thing("Camera", "A network camera. It reports whether it is recording and starts or stops on an MQTT message. No picture is simulated."),
  "IOT-PLC": thing("PLC", "A programmable logic controller with four inputs, four outputs and four holding registers, read and written with Modbus TCP, which asks for no password."),
  "IOT-HMI": thing("Operator panel", "An operator's screen for a PLC: it reads the PLC every five seconds over Modbus TCP and can write an output or a register."),
  SERVER: {
    kind: "server", title: "Server", autoMdix: false,
    about: "One Gigabit Ethernet network card.",
    groups: [{type: "GigabitEthernet", prefix: "", first: 0, count: 1, media: "copper", speed: 1000, role: "nic"}],
  },
};

// The same switches with Power over Ethernet on their access ports (poe.js). `budget` is the watts the whole switch can supply at once.
const withPoe = (model, budget, title, extra) => ({...MODELS[model], title, poe: {budget}, about: `${MODELS[model].about} ${extra}`});
const courseRouter = (number, count) => ({
  ...MODELS.R2, title: 'R' + number + ' course router',
  about: count + ' Gigabit ports starting at G0/0/0 and two serial ports starting at S0/1/0.',
  groups: [
    {...MODELS.R2.groups[0], prefix: "0/0/"},
    ...(count === 3 ? [{...MODELS.R2.groups[0], prefix: "0/0/", first: 2, count: 1, media: "fiber"}] : []),
    MODELS.R2.groups[1],
  ],
});
// Older course activities use the 1941/2911 onboard copper ports and
// a two-port serial card (HWIC-2T) in slot 0. Model that combination as fixed.
const olderCourseRouter = (number, count) => ({
  ...MODELS.R2, title: `R${number} course router`,
  about: `${count} copper Gigabit ports starting at G0/0 and two serial ports starting at S0/0/0.`,
  groups: [
    {...MODELS.R2.groups[0], count},
    {...MODELS.R2.groups[1], prefix: "0/0/"},
  ],
});
Object.assign(MODELS, {
  R4321: courseRouter(4321, 2),
  R4331: courseRouter(4331, 3),
  R1941: olderCourseRouter(1941, 2),
  R2911: olderCourseRouter(2911, 3),
  S2960: {...MODELS.S24, loadBalance: "src-mac", title: "S2960 course switch", about: "24 Fast Ethernet ports and two copper Gigabit uplinks.",
    groups: MODELS.S24.groups.map(g => ({...g, media: "copper"}))},
  "S8-PoE": withPoe("S8", 67, "S8-PoE access switch", "Its eight access ports also supply power (802.3af and 802.3at), 67 W in all."),
  "S24-PoE": withPoe("S24", 370, "S24-PoE access switch", "Its access ports also supply power (802.3af and 802.3at), 370 W in all."),
  "L3-24-PoE": withPoe("L3-24", 370, "L3-24-PoE multilayer switch", "Its copper ports also supply power (802.3af and 802.3at), 370 W in all."),
});

/** Interface type -> the short form shown in tables, and the letters a student may type. */
const SHORT = {FastEthernet: "Fa", GigabitEthernet: "Gi", Serial: "Se"};

const isObj = x => x !== null && typeof x === "object" && !Array.isArray(x);

/** Devices with no console and no addresses: hubs, the provider's access network and modems. */
export const isPlainBox = kind => kind === "hub" || kind === "cloud" || kind === "modem";

/** The model names, optionally only those of one device kind. */
export const modelNames = kind => Object.keys(MODELS).filter(m => !kind || MODELS[m].kind === kind);

/** 100 -> "100 Mb/s", 1000 -> "1 Gb/s" (from Mb/s). */
export const speedName = mbps => mbps >= 1000 ? `${mbps / 1000} Gb/s` : `${mbps} Mb/s`;

/** "FastEthernet0/1" -> "Fa0/1", "GigabitEthernet1/0/24" -> "Gi1/0/24". Names of other kinds (eth0, p1, vlan10) come back as they are. */
export function shortName(name) {
  const m = /^([A-Za-z]+)(\d.*)$/.exec(String(name));
  return m && SHORT[m[1]] ? SHORT[m[1]] + m[2] : String(name);
}

// Slot 1 on a 4300 ships with a serial card. An absent key keeps that factory layout.
export function moduleSlots(model) {
  return model === "R1941" ? [1] : model === "R2911" ? [1, 2, 3] :
    model === "R4321" || model === "R4331" ? [1, 2] : [];
}
export const defaultModule = (model, slot) => model.startsWith("R43") && slot === 1 ? "serial" : "empty";
export function moduleName(model, card) {
  if (card === "empty") return "Empty";
  if (model.startsWith("R43")) return card === "serial" ? "NIM-2T" : "NIM-1GE-CU-SFP";
  return card === "serial" ? "HWIC-2T" : "EHWIC-1GE-SFP-CU";
}
export function portGroups(model, modules) {
  const groups = MODELS[model].groups;
  if (!modules || !moduleSlots(model).length) return groups;
  const result = model.startsWith("R43") ? groups.slice(0, -1) : [...groups];
  for (const slot of moduleSlots(model)) {
    const card = modules[slot] ?? defaultModule(model, slot);
    if (card === "empty") continue;
    const serial = card === "serial";
    result.push({...MODELS.R2.groups[serial ? 1 : 0], prefix: `0/${slot}/`, count: serial ? 2 : 1, card});
  }
  return result;
}

/** The ports of a model, in order: [{name, short, media, speed, type, role, index}]. [] for an unknown model. */
export function modelPorts(model, modules) {
  const m = MODELS[model]; if (!m) return [];
  const out = [];
  for (const g of portGroups(model, modules)) for (let k = 0; k < g.count; k++) {
    const name = `${g.type}${g.prefix}${(g.first ?? 1) + k}`;
    out.push({name, short: shortName(name), media: g.media, speed: g.speed, type: g.type, role: g.role, index: out.length});
  }
  return out;
}

/** A switch model that only switches: it cannot run routing protocols, backup gateways or a DHCP server. A switch with no model is not one. */
export const isLayer2 = node => node?.kind === "switch" && !!modelOf(node) && !modelOf(node).layer3;

/** The model of a spec node, or null. */
export const modelOf = node => (isObj(node) && typeof node.model === "string" && MODELS[node.model] ? MODELS[node.model] : null);

/** Model ports and the ports supplied by wireless settings on generic hosts. */
export const nodeModelPorts = node => modelOf(node)?.iot && node.wifi !== undefined ? [{...RADIO_NIC, name: "Wlan0", short: "Wlan0", index: 0}]
  : modelOf(node) ? modelPorts(node.model, node.modules)
  : node?.kind === "host" && (node.wifi !== undefined || node.wlan !== undefined)
    ? [...(node.wlan !== undefined ? [{...AP_ETHERNET, name: "Ethernet0", short: "Ethernet0", index: 0}] : []),
      {...RADIO_NIC, name: "Wlan0", short: "Wlan0", index: node.wlan === undefined ? 0 : 1}]
    : [];

/** The rated speed (Mbit/s) of "NODE:PORT" in a spec, or null (no model, serial, unknown port). */
export const ratingOf = (spec, ref) => { const [n, p] = String(ref).split(":"); return nodeModelPorts((spec?.nodes || []).find(x => x.name === n)).find(x => x.name === p)?.speed ?? null; };

/** What a cable between two ports runs at: the slower of the two ratings (a Gigabit port on a Fast Ethernet one gives 100); null when neither end says. */
export const linkSpeed = (spec, a, b) => { const r = [ratingOf(spec, a), ratingOf(spec, b)].filter(Boolean); return r.length ? Math.min(...r) : null; };

/** The mode a switch port has when nothing was configured on it: a model's `switchportDefault` ("dynamic-auto" on a real Catalyst 2960-class
 *  switch), or null (a switch with no model: static access ports in VLAN 1, no DTP). THE ONE PLACE TO FLIP THE DEFAULT: change it on the model
 *  entries above. See engine/src/dtp.js. */
export const defaultSwitchportMode = node => modelOf(node)?.switchportDefault ?? null;

/** Does this node's autoMdix apply? Its own key wins, then the model's default, then false (cable.js). */
export const autoMdixOf = node => (typeof node?.autoMdix === "boolean" ? node.autoMdix : modelOf(node)?.autoMdix ?? false);

/**
 * Which of `names` does `word` mean? An exact name wins (any case); otherwise a unique prefix of one; otherwise the abbreviation
 * form: letters that start the interface type, then the number: fa0/1, Gi1/0/24, g0/1, s0/1/0, se0/1/0. Returns the name, or null
 * when nothing or more than one name fits.
 */
export function resolvePortName(names, word) {
  const w = String(word), lw = w.toLowerCase();
  const exact = names.find(n => n === w) ?? names.find(n => n.toLowerCase() === lw);
  if (exact) return exact;
  const pre = names.filter(n => n.toLowerCase().startsWith(lw));
  if (pre.length === 1) return pre[0];
  const m = /^([A-Za-z]+)(\d[\d/]*)$/.exec(w);
  if (!m) return null;
  const hits = names.filter(n => { const p = /^([A-Za-z]+)(\d[\d/]*)$/.exec(n); return p && p[2] === m[2] && p[1].toLowerCase().startsWith(m[1].toLowerCase()); });
  return hits.length === 1 ? hits[0] : null;
}
