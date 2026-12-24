// Cable types for the Studio: the palette, which port fits which cable, and what to show for a link that is down.
// Pure functions (no DOM), so Node can import them. The spec fields follow the shared contract:
//   links[i] = [a, b, delayMs?, {cable: "straight"|"crossover"|"fiber"|"serial"|"auto", dce: "R1:s0/0/0"}]
//   node.media {port: "copper"|"fiber"|"serial"}, node.clockRate {port: bps}, node.autoMdix, top-level consoles [[pc, device]].

import {analyzeCable, mediaOf as engineMediaOf} from "../../engine/src/cable.js";
import {linkSpeed, modelOf, nodeModelPorts, shortName} from "../../engine/src/models.js";
import {portsOf} from "./ports.js";
import {isHomeRouter, homePorts} from "./homeRouter.js";

/** The palette. `media` is the port media the cable plugs into; `hint` is the one-line help under the palette. */
export const CABLES = [
  {id: "auto", label: "Auto", short: "Auto", media: "copper", hint: "Picks the right cable and the next free ports for you"},
  {id: "straight", label: "Straight-through", short: "Straight", media: "copper", hint: "Copper straight-through: unlike devices (PC to switch, router to switch)"},
  {id: "crossover", label: "Crossover", short: "Crossover", media: "copper", hint: "Copper crossover: like devices (switch to switch, PC to PC, router to router)"},
  {id: "fiber", label: "Fiber", short: "Fiber", media: "fiber", hint: "Fiber optic: needs a fiber port at both ends"},
  {id: "serial", label: "Serial", short: "Serial", media: "serial", hint: "Serial WAN cable between two routers: one end is the DCE (it sets the clock rate)"},
  {id: "console", label: "Console", short: "Console", media: null, hint: "Console (rollover) cable from a PC to a router or switch; opens the Terminal on the PC's Desktop"},
];
/** Cables that are not in the palette: chosen on a cable already there ("Change cable type"). */
export const MORE_CABLES = [
  {id: "dac", label: "Twinax (DAC)", short: "DAC", media: "fiber", hint: "Twinax direct attach: a short, fixed cable between two SFP ports, up to 7 m"},
  {id: "coax", label: "Coax", short: "Coax", media: "coax", hint: "Coax with BNC connectors: needs coax ports, 10 Mb/s up to 185 m"},
  {id: "catv", label: "Coaxial (TV)", short: "TV coax", media: "catv", hint: "Coaxial cable with F connectors: from a cable modem to the provider"},
  {id: "phone", label: "Telephone line", short: "Phone", media: "phone", hint: "Telephone wire with RJ-11 plugs: from a DSL modem to the provider"},
  {id: "cellular", label: "Cellular link", short: "Cellular", media: "cellular", hint: "The radio link from a cellular modem to the provider's tower"},
  {id: "rollover", label: "Rollover", short: "Rollover", media: "copper", hint: "Rollover: for a console port only; it carries no network link"},
];
export const cableInfo = id => [...CABLES, ...MORE_CABLES].find(c => c.id === id) || CABLES[0];
/** The cables a link can be changed to. */
export const LINK_CABLES = [...CABLES.filter(c => c.id !== "console"), ...MORE_CABLES];
/** The cable written on a link ("auto" when the spec has none). */
export const linkCable = l => (l[3] && l[3].cable) || "auto";

// ---------------------------------------------------------------- devices and ports

const GROUP = {host: "A", server: "A", router: "A", switch: "B", hub: "B",
  modem: "B",
  cloud: "B"};   // the copper rule: same group needs a crossover
const KIND_WORD = {host: "PC", server: "server", router: "router", switch: "switch",
  modem: "modem",
  cloud: "provider"};
export const kindWord = k => KIND_WORD[k] || k;
const nodeOf = (spec, name) => spec.nodes.find(n => n.name === name);
export const splitRef = ref => { const i = ref.indexOf(":"); return {node: ref.slice(0, i), port: ref.slice(i + 1)}; };

/** Which copper cable two kinds of device need: "straight" (unlike devices) or "crossover" (like devices). */
export const copperNeeds = (kindA, kindB) => GROUP[kindA] === GROUP[kindB] ? "crossover" : "straight";
export const mediaOf = engineMediaOf;   // explicit node.media first, then the hardware model's port, else copper
/** The cable Auto uses between two kinds of device: the copper one that fits them. */
export const autoCable = (kindA, kindB) => copperNeeds(kindA, kindB);

const naturalPort = (a, b) => a.localeCompare(b, undefined, {numeric: true});
const isRealPort = p => !p.startsWith("vlan") && !p.includes(".");

/** Every end already cabled, as {"R1:eth0": {peer: "SW1:p1", index}}. */
export function cabledMap(spec) {
  const m = new Map();
  spec.links.forEach((l, index) => { m.set(l[0], {peer: l[1], index}); m.set(l[1], {peer: l[0], index}); });
  return m;
}

/** The next name for a new port with this media: SW1 p9, a router's eth3, a serial s0/0/1. */
export function nextPortName(spec, name, media = "copper") {
  const n = nodeOf(spec, name), used = new Set([...Object.keys(n.ifaces || {}), ...Object.keys(n.media || {}),
    ...spec.links.flatMap(l => l.slice(0, 2)).filter(r => r.startsWith(name + ":")).map(r => r.slice(name.length + 1))]);
  if (media === "serial") { for (let i = 0; ; i++) if (!used.has(`s0/0/${i}`)) return `s0/0/${i}`; }
  if (n.kind === "switch") { for (let i = 1; ; i++) if (!used.has("p" + i)) return "p" + i; }
  for (let i = 0; ; i++) if (!used.has(`eth${i}`)) return `eth${i}`;
}

/** The ports only an internet connection has. */
export const LINE_MEDIA = ["catv", "phone", "pon", "cellular"];

/** Why `cable` cannot be plugged into a port of this media (null when it fits). */
export function mediaProblem(cable, media, port) {
  const need = cableInfo(cable).media;
  if (!need || media === need || cable === "fiber" && media === "pon" || cable === "auto" && LINE_MEDIA.includes(media)) return null;
  return `${port} is a ${media} port; ${cable === "dac" ? "a twinax (DAC) cable needs an SFP port" : `a ${cableInfo(cable).short.toLowerCase()} cable needs a ${need} port`}.`;
}

/**
 * The picker's list for one device: every port it has, with what each one connects to and whether the chosen cable fits.
 * Returns {rows: [{name, media, peer, index, disabled, reason}], add: {name, media} | null, note}.
 * A switch makes ports when they are cabled (p1, p2…), so it lists p1…p8 and then an "add port" row.
 */
export function portChoices(spec, name, cable) {
  if (isHomeRouter(spec, name)) {   // a home router shows Internet and LAN1..LAN4, whichever of its parts they are on
    const used = cabledMap(spec), need = cableInfo(cable).media || "copper";
    const rows = homePorts(name).map(h => { const u = used.get(`${h.node}:${h.port}`), reason = u ? `${h.name} is cabled to ${u.peer}` : need !== "copper" ? `${h.name} is a copper port; a ${cableInfo(cable).short.toLowerCase()} cable needs a ${need} port.` : "";
      return {name: h.name, short: h.name, media: "copper", peer: u ? u.peer : null, index: u ? u.index : -1, disabled: !!reason, reason}; });
    return {rows, add: null, note: ""};
  }
  const n = nodeOf(spec, name), used = cabledMap(spec), need = cableInfo(cable).media || "copper", model = !!modelOf(n);
  // the ports come from portsOf (ports.js): a hardware model lists ALL its fixed ports, cabled or not, with the model's media
  const listed = portsOf(n, spec).filter(r => isRealPort(r.name));
  const names = new Map(listed.map(r => [r.name, r]));
  let note = "";
  if (!model && n.kind === "switch") {   // a generic switch makes ports when they are cabled (p1, p2…), so it lists p1…p8 and then an "add port" row
    let top = 0; for (const p of names.keys()) { const m = /^p(\d+)$/.exec(p); if (m) top = Math.max(top, +m[1]); }
    for (let i = 1; i <= Math.max(8, top + 1); i++) if (!names.has("p" + i)) names.set("p" + i, null);
  }
  const serialOk = cable !== "serial" || n.kind === "router";
  if (!serialOk) note = `Serial cables connect routers; ${name} is a ${kindWord(n.kind)}.`;
  const rows = [...names.keys()].sort(model ? () => 0 : naturalPort).map(p => {
    const media = names.get(p) ? names.get(p).media : mediaOf(n, p), u = used.get(`${name}:${p}`);
    const reason = u ? `${p} is cabled to ${u.peer}` : !serialOk ? note : mediaProblem(cable, media, p);
    return {name: p, short: shortName(p), media, peer: u ? u.peer : null, index: u ? u.index : -1, disabled: !!reason, reason: reason || ""};
  });
  // a new port: only a device without a hardware model makes them (switches on demand, others get a new interface, fiber/serial ones with the right media)
  let addName = serialOk && !model ? nextPortName(spec, name, need) : null;
  if (addName && n.kind === "switch" && need !== "serial") { let top = 0; for (const p of names.keys()) { const m = /^p(\d+)$/.exec(p); if (m) top = Math.max(top, +m[1]); } addName = "p" + (top + 1); }   // beyond the ports listed
  const add = addName ? {name: addName, media: need} : null;
  return {rows, add, note};
}

/** The next free port of a given media, for Auto: the first uncabled interface, else a new one. */
export function autoPort(spec, name, media = "copper") {
  const n = nodeOf(spec, name), used = cabledMap(spec);
  if (modelOf(n)) {   // a hardware model has its ports: the first free one of this media, never a new one
    const p = nodeModelPorts(n).find(x => !used.has(`${name}:${x.name}`) && mediaOf(n, x.name) === media);
    if (!p) throw new Error(`${name} has no free ${media} port left`);
    return p.name;
  }
  const names = n.kind === "switch" ? Array.from({length: 64}, (_, i) => "p" + (i + 1)) : Object.keys(n.ifaces || {}).filter(isRealPort);
  for (const p of names) if (!used.has(`${name}:${p}`) && mediaOf(n, p) === media) return p;
  return nextPortName(spec, name, media);
}

// ---------------------------------------------------------------- what the link is doing

/**
 * A link as the map and the info card see it: the spec entry plus the engine's own report for it (`status`, from net.linkStatus()
 * at rest, kept in the store as `an.links`).
 */
export function linkView(S, index) {
  const l = S.spec.links[index], a = splitRef(l[0]), b = splitRef(l[1]);
  return {index, a, b, refs: [l[0], l[1]], cable: linkCable(l), dce: l[3] && l[3].dce, delay: l[2] ?? 1, shape: l[3], spec: S.spec, cut: S.cut.has(index), shut: !!(S.shut && S.shut.has(index)),
    adminEnds: l.slice(0, 2).filter(ref => { const e = splitRef(ref), n = nodeOf(S.spec, e.node); return n && n.kind === "switch" && (n.blocked || []).includes(e.port); }),
    status: S.an && S.an.links ? S.an.links[index] : null};
}

/**
 * THE ADAPTER: is this link up, and if not, why? Returns {state: "up"|"cut"|"admin-down"|"wrong-cable"|"line-down"|"down", up, reason, admin?}.
 * The reason is the engine's own (net.linkStatus(): "wrong cable: R1:eth0–SW1:p1 needs straight-through (router to switch); crossover used",
 * "line protocol down: no clock rate on the DCE end R1:s0/0/0", ...). An unplugged cable is Studio's own state.
 */
export function linkState(link) {
  // shut down (the student's `shutdown`, a setting the device keeps) and unplugged (a physical fault) look and read differently
  if (link.shut) return {state: "admin-down", up: false, admin: true, reason: "Shut down: a shutdown command is set on one end. Bring it up here, or type no shutdown on that port."};
  if (link.cut) return {state: "cut", up: false, reason: "Unplugged. Replug it to bring the link back."};
  if (link.adminEnds && link.adminEnds.length) return {state: "admin-down", up: false, admin: true, reason: `${link.adminEnds.join(" and ")} is shut down. Type no shutdown on the port to bring it up.`};
  const st = link.status;
  if (!st || st.up) return {state: "up", up: true, reason: ""};
  const reason = st.reason || "the link is down";
  return {state: /^wrong cable/.test(reason) ? "wrong-cable" : /^line protocol/.test(reason) ? "line-down" : "down", up: false, reason};
}

/** A telephone, TV cable, provider fiber or cellular run has no speed of its own: the modem's plan sets it (the modem shows it). */
export const speedFromModem = media => ["phone", "catv", "pon", "cellular"].includes(media);

/** The type, connector and length of the cable `l`, its best speed (bits/s) and what it runs at now (Mb/s, null when down,
 *  undefined when the modem sets it). */
export function linkFacts(spec, l, status) {
  const [a, b] = l.slice(0, 2).map(ref => ({ref, node: nodeOf(spec, splitRef(ref).node)}));
  const {facts, media} = analyzeCable(a, b, l[3] || {});
  if (!facts) return null;
  const serial = status && status.serial, set = [a, b].map(e => e.node.ethernet?.[splitRef(e.ref).port]?.speed ?? Infinity);
  const speed = status && !status.up ? null : serial ? (serial.clockRate ? serial.clockRate / 1e6 : null)
    : Math.min(linkSpeed(spec, l[0], l[1]) ?? 1000, ...set, engineMediaOf(a.node, splitRef(a.ref).port) === "coax" ? 10 : Infinity);
  return {...facts, speed: speed !== null && speedFromModem(media) ? undefined : speed};
}

/** "Auto (straight-through)", "Fiber", … for the info card. */
export function cableName(link) {
  if (link.cable !== "auto") return cableInfo(link.cable).label;
  const A = nodeOf(link.spec, link.a.node), B = nodeOf(link.spec, link.b.node);
  return A && B && mediaOf(A, link.a.port) === "copper" ? `Auto (${autoCable(A.kind, B.kind) === "straight" ? "straight-through" : "crossover"})` : "Auto";
}
export const linkMedia = link => mediaOf(nodeOf(link.spec, link.a.node), link.a.port);
