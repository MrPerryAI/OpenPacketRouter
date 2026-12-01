// Cable types for the Studio: the palette, which port fits which cable, and what to show for a link that is down.
// Pure functions (no DOM), so Node can import them. The spec fields follow the shared contract:
//   links[i] = [a, b, delayMs?, {cable: "straight"|"crossover"|"fiber"|"serial"|"auto", dce: "R1:s0/0/0"}]
//   node.media {port: "copper"|"fiber"|"serial"}, node.clockRate {port: bps}, node.autoMdix, top-level consoles [[pc, device]].
import {validateSpec} from "../../engine/src/spec.js";

/** The palette. `media` is the port media the cable plugs into; `hint` is the one-line help under the palette. */
export const CABLES = [
  {id: "auto", label: "Auto", short: "Auto", media: "copper", hint: "Picks the right cable and the next free ports for you"},
  {id: "straight", label: "Straight-through", short: "Straight", media: "copper", hint: "Copper straight-through: unlike devices (PC to switch, router to switch)"},
  {id: "crossover", label: "Crossover", short: "Crossover", media: "copper", hint: "Copper crossover: like devices (switch to switch, PC to PC, router to router)"},
  {id: "fiber", label: "Fiber", short: "Fiber", media: "fiber", hint: "Fiber optic: needs a fiber port at both ends"},
  {id: "serial", label: "Serial", short: "Serial", media: "serial", hint: "Serial WAN cable between two routers: one end is the DCE (it sets the clock rate)"},
  {id: "console", label: "Console", short: "Console", media: null, hint: "Console cable from a PC to a router or switch; opens the Terminal on the PC's Desktop"},
];
export const cableInfo = id => CABLES.find(c => c.id === id) || CABLES[0];
/** The cable written on a link ("auto" when the spec has none). */
export const linkCable = l => (l[3] && l[3].cable) || "auto";

// ---------------------------------------------------------------- does the engine understand the new keys yet?

let supported = null;
/** True when the engine's spec validator knows `opts.cable` and `consoles`. Until then Studio keeps those keys out of what it sends the engine. */
export function engineSupportsCables() {
  if (supported === null) {
    try {
      const v = validateSpec({version: 1, nodes: [{name: "A", kind: "host", ifaces: {eth0: "dhcp"}}, {name: "B", kind: "switch"}],
        links: [["A:eth0", "B:p1", 1, {cable: "straight"}]], consoles: [["A", "B"]]});
      supported = v.ok && !v.warnings.some(w => /cable|console/i.test(`${w.path} ${w.message}`));
    } catch { supported = false; }
  }
  return supported;
}
export function _resetSupportForTests(v = null) { supported = v; }

const NODE_KEYS = ["media", "clockRate", "encapsulation", "autoMdix"];
/** The spec as the engine can take it: with the cable fields removed when the engine does not support them yet (link order is kept). */
export function forEngine(spec) {
  if (!spec || engineSupportsCables()) return spec;
  const needs = spec.consoles !== undefined || (spec.links || []).some(l => Array.isArray(l) && l[3] && (l[3].cable !== undefined || l[3].dce !== undefined)) ||
    spec.nodes.some(n => NODE_KEYS.some(k => n[k] !== undefined));
  if (!needs) return spec;
  const out = {...spec};
  delete out.consoles;
  out.links = spec.links.map(l => {
    if (!Array.isArray(l) || !l[3]) return l;
    const {cable, dce, ...rest} = l[3];   // eslint-disable-line no-unused-vars
    return Object.keys(rest).length ? [l[0], l[1], l[2] ?? 1, rest] : [l[0], l[1], l[2] ?? 1];
  });
  out.nodes = spec.nodes.map(n => { if (!NODE_KEYS.some(k => n[k] !== undefined)) return n; const c = {...n}; for (const k of NODE_KEYS) delete c[k]; return c; });
  return out;
}

// ---------------------------------------------------------------- devices and ports

const GROUP = {host: "A", server: "A", router: "A", switch: "B"};   // the copper rule: same group needs a crossover
const KIND_WORD = {host: "PC", server: "server", router: "router", switch: "switch"};
export const kindWord = k => KIND_WORD[k] || k;
const nodeOf = (spec, name) => spec.nodes.find(n => n.name === name);
export const splitRef = ref => { const i = ref.indexOf(":"); return {node: ref.slice(0, i), port: ref.slice(i + 1)}; };

/** Which copper cable two kinds of device need: "straight" (unlike devices) or "crossover" (like devices). */
export const copperNeeds = (kindA, kindB) => GROUP[kindA] === GROUP[kindB] ? "crossover" : "straight";
export const mediaOf = (n, port) => (n && n.media && n.media[port]) || "copper";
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

/** Why `cable` cannot be plugged into a port of this media (null when it fits). */
export function mediaProblem(cable, media, port) {
  const need = cableInfo(cable).media;
  if (!need || media === need) return null;
  const noun = {copper: "copper", fiber: "fiber", serial: "serial"};
  return `${port} is a ${noun[media]} port; a ${cableInfo(cable).short.toLowerCase()} cable needs a ${noun[need]} port.`;
}

/**
 * The picker's list for one device: every port it has, with what each one connects to and whether the chosen cable fits.
 * Returns {rows: [{name, media, peer, index, disabled, reason}], add: {name, media} | null, note}.
 * A switch makes ports when they are cabled (p1, p2…), so it lists p1…p8 and then an "add port" row.
 */
export function portChoices(spec, name, cable) {
  const n = nodeOf(spec, name), used = cabledMap(spec), need = cableInfo(cable).media || "copper";
  const names = new Set();
  const cabled = spec.links.flatMap(l => l.slice(0, 2)).filter(r => r.startsWith(name + ":")).map(r => r.slice(name.length + 1));
  cabled.forEach(p => names.add(p)); Object.keys(n.media || {}).forEach(p => names.add(p));
  let note = "";
  if (n.kind === "switch") {
    let top = 0; for (const p of names) { const m = /^p(\d+)$/.exec(p); if (m) top = Math.max(top, +m[1]); }
    for (let i = 1; i <= Math.max(8, top + 1); i++) names.add("p" + i);
  } else Object.keys(n.ifaces || {}).filter(isRealPort).forEach(p => names.add(p));
  const serialOk = cable !== "serial" || n.kind === "router";
  if (!serialOk) note = `Serial cables connect routers; ${name} is a ${kindWord(n.kind)}.`;
  const rows = [...names].sort(naturalPort).map(p => {
    const media = mediaOf(n, p), u = used.get(`${name}:${p}`);
    const reason = u ? `${p} is cabled to ${u.peer}` : !serialOk ? note : mediaProblem(cable, media, p);
    return {name: p, media, peer: u ? u.peer : null, index: u ? u.index : -1, disabled: !!reason, reason: reason || ""};
  });
  // a new port: switches make them on demand; other devices get a new interface (fiber/serial ones with the right media)
  let addName = serialOk ? nextPortName(spec, name, need) : null;
  if (addName && n.kind === "switch" && need !== "serial") { let top = 0; for (const p of names) { const m = /^p(\d+)$/.exec(p); if (m) top = Math.max(top, +m[1]); } addName = "p" + (top + 1); }   // beyond the ports listed
  const add = addName ? {name: addName, media: need} : null;
  return {rows, add, note};
}

/** The next free port of a given media, for Auto: the first uncabled interface, else a new one. */
export function autoPort(spec, name, media = "copper") {
  const n = nodeOf(spec, name), used = cabledMap(spec);
  const names = n.kind === "switch" ? Array.from({length: 64}, (_, i) => "p" + (i + 1)) : Object.keys(n.ifaces || {}).filter(isRealPort);
  for (const p of names) if (!used.has(`${name}:${p}`) && mediaOf(n, p) === media) return p;
  return nextPortName(spec, name, media);
}

// ---------------------------------------------------------------- what the link is doing

/**
 * A link as the map and the info card see it: the spec entry plus what is needed to judge it.
 * S is the store's state (spec, cut).
 */
export function linkView(S, index) {
  const l = S.spec.links[index], a = splitRef(l[0]), b = splitRef(l[1]);
  return {index, a, b, refs: [l[0], l[1]], cable: linkCable(l), dce: l[3] && l[3].dce, delay: l[2] ?? 1, shape: l[3], spec: S.spec, cut: S.cut.has(index)};
}

/**
 * THE ADAPTER: is this link up, and if not, why? Returns {state: "up"|"cut"|"wrong-cable"|"no-clock"|"mismatch", up, reason}.
 * Hook-up after the engine merge: if the engine reports the reason itself (check / the link's state), return it from
 * engineLinkReason(link) below; until then Studio judges the link from the contract's rules (copper rule, auto-MDIX, DCE clock rate, framing).
 */
export function linkState(link) {
  if (link.cut) return {state: "cut", up: false, reason: "Unplugged. Replug it to bring the link back."};
  const fromEngine = engineLinkReason(link);
  if (fromEngine) return fromEngine;
  if (!engineSupportsCables() || link.cable === "auto") return {state: "up", up: true, reason: ""};
  const A = nodeOf(link.spec, link.a.node), B = nodeOf(link.spec, link.b.node);
  if (!A || !B) return {state: "up", up: true, reason: ""};
  if (link.cable === "straight" || link.cable === "crossover") {
    const need = copperNeeds(A.kind, B.kind), word = `${kindWord(A.kind)} to ${kindWord(B.kind)}`;
    if (need !== link.cable && !A.autoMdix && !B.autoMdix)
      return {state: "wrong-cable", up: false, reason: `wrong cable: ${link.refs[0]}–${link.refs[1]} needs ${need === "straight" ? "straight-through" : "crossover"} (${word}); ${link.cable === "straight" ? "straight-through" : "crossover"} used`};
  }
  if (link.cable === "serial" && link.dce) {
    const d = splitRef(link.dce), dn = nodeOf(link.spec, d.node);
    if (dn && !(dn.clockRate && dn.clockRate[d.port])) return {state: "no-clock", up: false, reason: `no clock rate: ${link.dce} is the DCE end and has no clock rate, so the line protocol stays down`};
    const enc = n => (n.encapsulation && n.encapsulation[n.port]) || "hdlc", ea = enc({encapsulation: A.encapsulation, port: link.a.port}), eb = enc({encapsulation: B.encapsulation, port: link.b.port});
    if (ea !== eb) return {state: "mismatch", up: false, reason: `framing mismatch: ${link.refs[0]} uses ${ea.toUpperCase()}, ${link.refs[1]} uses ${eb.toUpperCase()}`};
  }
  return {state: "up", up: true, reason: ""};
}

/** AFTER THE ENGINE MERGE: return {state, up: false, reason} straight from the engine's own report for this link (null while it has none). */
// eslint-disable-next-line no-unused-vars
function engineLinkReason(link) { return null; }

/** "Auto (straight-through)", "Fiber", … for the info card. */
export function cableName(link) {
  if (link.cable !== "auto") return cableInfo(link.cable).label;
  const A = nodeOf(link.spec, link.a.node), B = nodeOf(link.spec, link.b.node);
  return A && B && mediaOf(A, link.a.port) === "copper" ? `Auto (${autoCable(A.kind, B.kind) === "straight" ? "straight-through" : "crossover"})` : "Auto";
}
export const linkMedia = link => { const A = nodeOf(link.spec, link.a.node); return link.cable === "fiber" ? "fiber" : link.cable === "serial" ? "serial" : mediaOf(A, link.a.port); };
