// Pure spec edits for the Studio topology editor (no DOM; Node can import it).
// Every function returns a new spec and leaves its argument alone. Callers validate the result with validateSpec.

import {renamedInCheck} from "../../cli/src/checks.js";
import {autoPort, cableInfo, mediaOf, mediaProblem, LINE_MEDIA} from "./cables.js";
import {analyzeCable, DETAIL_KEYS} from "../../engine/src/cable.js";
import {nodeModelPorts, MODELS, moduleSlots, defaultModule} from "../../engine/src/models.js";
import {POWERED} from "../../engine/src/poe.js";
import {newPhoneMac} from "../../engine/src/macs.js";
import {resolveHomePort, isHomeRouter, homeRouterParts} from "./homeRouter.js";

const clone = x => JSON.parse(JSON.stringify(x));
const PREFIX = {switch: "SW", router: "R", host: "PC", server: "SRV", hub: "HUB",
  modem: "MODEM",
  cloud: "ISP"};
const MODEL_PREFIX = {LAPTOP: "LT", WLAPTOP: "LT", AP: "AP", LAP: "LAP", WLC: "WLC", "IP-PHONE": "PH",
  "IOT-LAMP": "Lamp", "IOT-LOCK": "Lock", "IOT-MOTION": "Motion", "IOT-TEMP": "Temp", "IOT-CAMERA": "Camera", "IOT-PLC": "PLC", "IOT-HMI": "HMI"};

/** A node name not used yet: SW1, SW2, … (a laptop model gets LT1, LT2, …) */
export function freeName(spec, kind, model) {
  const used = new Set(spec.nodes.map(n => n.name)), prefix = MODEL_PREFIX[model] || PREFIX[kind];
  for (let i = 1; ; i++) if (!used.has(prefix + i)) return prefix + i;
}

/** Ports and interfaces already cabled on a node. */
export const cabledPorts = (spec, node) => spec.links.flatMap(l => l.slice(0, 2)).filter(r => r.startsWith(node + ":")).map(r => r.slice(node.length + 1));

/** The next unused port: the first uncabled port of a hardware model (models.js), or p1, p2… on a switch, the first uncabled interface (or a new ethN) elsewhere.
 *  `media` limits the choice to ports of that media ("copper", "fiber", "serial"); a model with no such free port gives null. */
export function freePort(spec, node, media) {
  const n = spec.nodes.find(x => x.name === node), used = new Set(cabledPorts(spec, node));
  const own = nodeModelPorts(n);
  if (MODELS[n.model]) { const p = own.find(x => x.media !== "wireless" && !used.has(x.name) && (!media || mediaOf(n, x.name) === media || media === "fiber" && mediaOf(n, x.name) === "pon")); if (p) return p.name; if (media) return null; throw new Error(`${node} has no free port left`); }
  return autoPort(spec, node, media || "copper");
}
 
/** The ports a new cable between a and b should use: the first free ones, of a media both ends have (copper first), so S24 to R2 picks two copper ports.
 *  `media` fixes the media (a fiber or serial cable); without it a model device tries copper, then fiber, then serial. */
export function freePortPair(spec, a, b, media) {
  const na = spec.nodes.find(x => x.name === a), nb = spec.nodes.find(x => x.name === b);
  if (nodeModelPorts(na).length || nodeModelPorts(nb).length) {
    const lines = na.kind !== "router" && nb.kind !== "router" ? LINE_MEDIA : [];   // a modem meets the provider with its line port
    for (const m of media ? [media] : [...lines, "copper", "fiber", "serial"]) {
      const pick = (n, other) => {
        if (n.model === "S2960" && other.kind === "router" && m === "copper") {
          const used = cabledPorts(spec, n.name);
          const uplink = nodeModelPorts(n).find(p => p.role === "uplink" && !used.includes(p.name));
          if (uplink) return uplink.name;
        }
        return freePort(spec, n.name, m);
      };
      const pa = pick(na, nb), pb = pick(nb, na);
      if (pa && pb) return [pa, pb];
    }
    throw new Error(`${a} and ${b} have no free ${media || "matching"} ports left`);
  }
  return [autoPort(spec, a, media || "copper"), autoPort(spec, b, media || "copper")];
}

/** A new device; `model` (engine/src/models.js: "S24", "R2", "PC" ...) gives it that hardware's fixed ports, none gives the old dynamic ports. */
export function addNode(spec, kind, name, model, wireless = false) {
  name = name || freeName(spec, kind, model);
  if (model && (!MODELS[model] || MODELS[model].kind !== kind)) throw new Error(`${model} is not a ${kind} model`);
  const s = clone(spec), n = {name, kind, ...(model ? {model} : {})};
  const ports = nodeModelPorts(n).map(p => p.name);
  // Teaching model: factory router ports have no IP address and require explicit activation.
  if (kind === "router") {
    n.ifaces = Object.fromEntries(ports.map(port => [port, null]));
    if (ports.length) n.shutdown = ports;
  }
  if ((kind === "host" || kind === "server") && model !== "IP-PHONE" && model !== "AP") {   // an IP phone has no interfaces: its address comes from DHCP in the voice VLAN it learns
    n.ifaces = Object.fromEntries((model ? ports : ["eth0"]).map(port => [port, "dhcp"]));
  }
  if (model === "LAP") n.ifaces = {Ethernet0: "dhcp"};
  if (model === "AP") n.wlan = {ssid: name, channel: 6, security: "open"};   // a new access point broadcasts straight away; set a passphrase in its Wireless settings
  if (model === "WPC" || model === "WLAPTOP") n.wifi = {};
  if (wireless && MODELS[model]?.iot) { n.wifi = {}; n.ifaces = {Wlan0: "dhcp"}; }   // a small device that joins by Wi-Fi has a radio in place of its port
  if (POWERED[model]) n.powerAdapter = false;   // as bought: a phone or access point runs on power from the cable until it is given its own supply
  if (model === "IP-PHONE") n.mac = newPhoneMac(name, s.nodes, s.macsUsed);
  s.nodes.push(n); return s;
}

/**
 * Cable a:pa to b:pb (ports default to the next free copper ones). `opts` = {cable, dce, clockRate}: the cable type written on the link
 * (nothing for Auto), the DCE end of a serial cable ("R1:s0/0/0"), and an explicitly requested clock rate.
 * Generic devices can gain a port here. New interfaces have no address; new router ports start shut down.
 */
export function addLink(spec, a, b, pa, pb, opts = {}) {
  if (a === b) throw new Error("A cable needs two different devices");
  ({node: a, port: pa} = resolveHomePort(spec, a, pa)); ({node: b, port: pb} = resolveHomePort(spec, b, pb));   // a home router's Internet and LAN1..LAN4 are ports of its parts
  if (a === b) throw new Error("A cable needs two different devices");
  const s = clone(spec), cable = opts.cable && opts.cable !== "auto" ? opts.cable : null, media = cable ? cableInfo(cable).media : "copper";
  if (!pa && !pb) [pa, pb] = freePortPair(s, a, b, cable ? media : undefined); else { pa = pa || freePort(s, a, media); pb = pb || freePort(s, b, media); }
  // a line port (coaxial, telephone, fiber, cellular) on Auto: the engine says on the cable why two connectors do not fit
  const line = !cable && [[a, pa], [b, pb]].some(([node, port]) => LINE_MEDIA.includes(mediaOf(s.nodes.find(x => x.name === node), port)));
  for (const [node, port] of [[a, pa], [b, pb]]) {
    const n = s.nodes.find(x => x.name === node);
    if (cabledPorts(s, node).includes(port)) throw new Error(`${node}:${port} is already cabled`);
    if (cable === "serial" && n.kind !== "router") throw new Error("Serial cables connect routers");
    const fixed = nodeModelPorts(n).find(x => x.name === port), have = fixed ? fixed.media : n.media && n.media[port];
    const existing = fixed || [n.ifaces, n.ifaces6, n.ra].some(ifaces => Object.hasOwn(ifaces || {}, port)) || n.slaac?.includes(port);
    if (have && have !== media && !line && !(cable === "fiber" && have === "pon")) throw new Error(mediaProblem(cable, have, `${node}:${port}`));
    if (!have && media !== "copper") {
      if (existing) throw new Error(`${node}:${port} is a copper port; a ${cable} cable needs a ${media} port.`);
      n.media = {...n.media, [port]: media};
    }
    if (n.kind !== "switch" && !existing) {
      n.ifaces = {...n.ifaces, [port]: null};
      if (n.kind === "router") n.shutdown = [...(n.shutdown || []), port];
    }
  }
  const o = {};
  if (cable) o.cable = cable;
  if (cable === "serial") {
    const dce = opts.dce || `${a}:${pa}`; o.dce = dce;
    const [dn, dp] = [dce.slice(0, dce.indexOf(":")), dce.slice(dce.indexOf(":") + 1)], d = s.nodes.find(x => x.name === dn);
    if (opts.clockRate && d && !(d.clockRate && d.clockRate[dp])) d.clockRate = {...d.clockRate, [dp]: opts.clockRate};
  }
  s.links.push(Object.keys(o).length ? [`${a}:${pa}`, `${b}:${pb}`, 1, o] : [`${a}:${pa}`, `${b}:${pb}`]); return s;
}

/** Change the type written on link i (the ports stay). A fiber or serial cable needs ports of that media at both ends. */
export function setCable(spec, i, cable, opts = {}) {
  const s = clone(spec), l = s.links[i], ends = l.slice(0, 2).map(r => ({node: r.slice(0, r.indexOf(":")), port: r.slice(r.indexOf(":") + 1)}));
  for (const e of ends) {
    const n = s.nodes.find(x => x.name === e.node);
    // a device without a hardware model has whatever ports its cables need: coax makes a coax port, and leaving coax takes it back
    if (!MODELS[n.model]) {
      if (cable === "coax" && mediaOf(n, e.port) === "copper") n.media = {...n.media, [e.port]: "coax"};
      else if (cable !== "coax" && n.media?.[e.port] === "coax") { delete n.media[e.port]; if (!Object.keys(n.media).length) delete n.media; }
    }
    if (cable === "serial" && n.kind !== "router") throw new Error("Serial cables connect routers");
    const m = mediaProblem(cable, mediaOf(n, e.port), `${e.node}:${e.port}`); if (m && cable !== "auto") throw new Error(m);
  }
  const o = {...(l[3] || {})};
  delete o.cable; delete o.dce;
  if (cable !== "auto") o.cable = cable;
  // what was said about the old cable stays only where it can be true of the new one
  const media = cable === "auto" ? mediaOf(s.nodes.find(x => x.name === ends[0].node), ends[0].port) : cableInfo(cable).media;
  if (media !== "copper") { delete o.category; delete o.shielded; }
  if (media !== "fiber" || cable === "dac") { delete o.fiber; delete o.connector; delete o.transceivers; }
  if (media === "serial") { delete o.plenum; delete o.length; }
  if (cable === "serial") {
    o.dce = opts.dce || l[0];
    const dn = o.dce.slice(0, o.dce.indexOf(":")), dp = o.dce.slice(o.dce.indexOf(":") + 1), d = s.nodes.find(x => x.name === dn);
    if (opts.clockRate && d && !(d.clockRate && d.clockRate[dp])) d.clockRate = {...d.clockRate, [dp]: opts.clockRate};
  }
  s.links[i] = Object.keys(o).length ? [l[0], l[1], l[2] ?? 1, o] : l[2] === undefined ? [l[0], l[1]] : [l[0], l[1], l[2]];
  return s;
}

/** Set what link i says about its cable run (cable.js DETAIL_KEYS): `details` replaces all of them. */
export function setCableDetails(spec, i, details) {
  const s = clone(spec), l = s.links[i], o = {...(l[3] || {})};
  for (const k of DETAIL_KEYS) delete o[k];
  for (const k of DETAIL_KEYS) if (details[k] !== undefined) o[k] = details[k];
  const [a, b] = l.slice(0, 2).map(ref => ({ref, node: s.nodes.find(x => x.name === ref.slice(0, ref.indexOf(":")))}));
  const errors = analyzeCable(a, b, o).errors;
  if (errors.length) throw new Error(errors[0]);
  s.links[i] = Object.keys(o).length ? [l[0], l[1], l[2] ?? 1, o] : l[2] === undefined || l[2] === 1 ? [l[0], l[1]] : [l[0], l[1], l[2]];
  return s;
}

/** A console cable: host (PC, laptop, server) → router or switch. One console cable per host. */
export function addConsole(spec, a, b) {
  const kind = n => (spec.nodes.find(x => x.name === n) || {}).kind;
  if (a === b) throw new Error("A cable needs two different devices");
  let host = a, dev = b;
  if (["router", "switch"].includes(kind(a)) && ["host", "server"].includes(kind(b))) [host, dev] = [b, a];
  if (!["host", "server"].includes(kind(host)) || !["router", "switch"].includes(kind(dev))) throw new Error("A console cable runs from a PC or laptop to a router or switch");
  const old = (spec.consoles || []).find(c => c[0] === host);
  if (old) throw new Error(`${host} already has a console cable to ${old[1]}. Delete it first.`);
  const taken = (spec.consoles || []).find(c => c[1] === dev);
  if (taken) throw new Error(`${dev} already has a console cable from ${taken[0]}. A console port takes one cable: delete that one first.`);
  const s = clone(spec); s.consoles = [...(s.consoles || []), [host, dev]]; return s;
}
export function removeConsole(spec, i) { const s = clone(spec); s.consoles.splice(i, 1); if (!s.consoles.length) delete s.consoles; return s; }

/** A switch without a hardware model has only the ports its cables make, so a port whose cable goes takes its settings along (Undo brings both back). */
function dropPortSettings(s, refs) {
  for (const ref of refs) {
    const at = ref.indexOf(":"), n = s.nodes.find(x => x.name === ref.slice(0, at)), port = ref.slice(at + 1);
    if (!n || n.kind !== "switch" || MODELS[n.model] || s.links.some(l => l.slice(0, 2).includes(ref))) continue;
    for (const [owner, key] of [[n, "portOptions"], [n, "stormControl"], [n, "portSecurity"], ...["bpduGuard", "rootGuard", "loopGuard"].map(k => [n.stp, k])]) {
      if (!owner?.[key]) continue;
      delete owner[key][port];
      if (!Object.keys(owner[key]).length) delete owner[key];
    }
  }
}
export function removeLink(spec, i) { const s = clone(spec), [l] = s.links.splice(i, 1); dropPortSettings(s, l.slice(0, 2)); return s; }

/** Cable events name a port ("PC1:eth0") in these keys; every other key that points at a device holds just its name. */
const PORT_KEYS = ["end", "cable"];
/** Does the action name a port of one of the devices `gone` says are no longer there? */
export const namesPortOf = (action, gone) => PORT_KEYS.some(k => typeof action[k] === "string" && action[k].includes(":") && gone(action[k].split(":")[0]));
/** Remove a device, its cables, and the actions that mention it (returned as `actions`). */
export function removeNode(spec, name, actions = []) {
  const s = clone(spec), gone = isHomeRouter(spec, name) ? Object.values(homeRouterParts(name)) : [name];   // a home router takes its switch and radio with it
  s.nodes = s.nodes.filter(n => !gone.includes(n.name));
  const cut = s.links.filter(l => l.slice(0, 2).some(r => gone.some(g => r.startsWith(g + ":"))));
  s.links = s.links.filter(l => !cut.includes(l));
  dropPortSettings(s, cut.flatMap(l => l.slice(0, 2)));
  if (s.consoles) { s.consoles = s.consoles.filter(c => !c.includes(name)); if (!s.consoles.length) delete s.consoles; }
  return {spec: s, actions: actions.filter(a => !namesPortOf(a, x => gone.includes(x)) && !gone.some(g => Object.values(a).includes(g)))};
}

export function renameNode(spec, old, name, actions = []) {
  if (!name || name.includes(":")) throw new Error("A hostname is not empty and has no ':'");
  if (name !== old && spec.nodes.some(n => n.name === name)) throw new Error(`There is already a device named ${name}`);
  if (name !== old && isHomeRouter(spec, old)) {   // one box: its switch and radio are renamed with it
    const from = homeRouterParts(old), to = homeRouterParts(name);
    for (const part of ["lan", "ap"]) {
      ({spec, actions} = renameNode(spec, from[part], to[part], actions));
      const n = spec.nodes.find(x => x.name === to[part]);
      if (n.about.endsWith(` of ${old}.`)) n.about = `${n.about.slice(0, -old.length - 1)}${name}.`;
    }
  }
  const s = clone(spec);
  s.nodes.find(n => n.name === old).name = name;
  s.links = s.links.map(l => l.map((x, i) => i < 2 && x.startsWith(old + ":") ? name + x.slice(old.length) : i === 3 && x && x.dce && x.dce.startsWith(old + ":") ? {...x, dce: name + x.dce.slice(old.length)} : x));
  if (s.consoles) s.consoles = s.consoles.map(c => c.map(x => x === old ? name : x));
  if (Array.isArray(s.checks)) for (const c of s.checks) renamedInCheck(c, old, name);   // practice checks follow the device
  return {spec: s, actions: actions.map(a => Object.fromEntries(Object.entries(a).map(([k, v]) =>
    [k, v === old ? name : PORT_KEYS.includes(k) && String(v).startsWith(old + ":") ? name + v.slice(old.length) : v])))};
}

/** Set or clear an interface's address while keeping ports that still need a spec entry. */
export function setAddress(spec, node, iface, text) {
  const s = clone(spec), n = s.nodes.find(x => x.name === node);
  n.ifaces = n.ifaces || {};
  const address = text.trim();
  if (address || cabledPorts(s, node).includes(iface) || n.shutdown?.includes(iface) ||
      nodeModelPorts(n).some(p => p.name === iface)) n.ifaces[iface] = address || null;
  else delete n.ifaces[iface];
  return s;
}

export function setGateway(spec, node, text) {
  const s = clone(spec), n = s.nodes.find(x => x.name === node);
  if (text.trim()) n.gw = text.trim(); else delete n.gw;
  return s;
}

/** VLAN of a switch port: text "10" (access) or "trunk 10,20" / "trunk 10,20 native 1" / "trunk all"; "" returns it to access 1. */
export function setVlan(spec, node, port, text) {
  const s = clone(spec), n = s.nodes.find(x => x.name === node), t = text.trim().toLowerCase();
  let cfg;
  if (t === "") cfg = null;
  else if (/^\d+$/.test(t)) cfg = {access: +t};
  else { const m = /^trunk\s+(all|[\d,\s]+?)(?:\s+native\s+(\d+))?$/.exec(t);
    if (!m) throw new Error('VLAN is a number (access), "trunk 10,20" or "trunk all" (optionally "native 1")');
    cfg = {trunk: m[1] === "all" ? "all" : m[1].split(/[\s,]+/).filter(Boolean).map(Number)}; if (m[2]) cfg.native = +m[2]; }
  if (cfg === null) { if (n.vlans) { delete n.vlans[port]; if (!Object.keys(n.vlans).length) delete n.vlans; } }
  else {   // a port that negotiates (DTP) keeps its mode, nonegotiate and voice VLAN when its VLANs are edited
    n.vlans = n.vlans || {}; const old = n.vlans[port] || {};
    n.vlans[port] = old.mode ? {mode: old.mode, ...(old.nonegotiate ? {nonegotiate: true} : {}), ...cfg, ...(cfg.access !== undefined && old.voice !== undefined ? {voice: old.voice} : {})} : cfg;
  }
  return s;
}

/** Set the propagation delay (ms) of link i; the cable's other settings stay. */
export function setLinkDelay(spec, i, ms) {
  const s = clone(spec), l = s.links[i];
  if (!l) throw new Error("No such cable");
  if (!(Number.isFinite(ms) && ms >= 0 && ms <= 100000)) throw new Error("Delay is a number of milliseconds from 0 to 100000.");
  l[2] = ms;
  if (l.length === 3 && ms === 1) l.length = 2;   // 1 ms is the default: the short form
  return s;
}

/** The IPv4 address of interface `port` as [ip, prefix], or null (a static address; a "dhcp" or empty value has none). */
const ipOf = v => { const m = typeof v === "string" && /^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/.exec(v); return m ? [m[1], +m[2]] : null; };
const toInt = ip => ip.split(".").reduce((a, o) => a * 256 + +o, 0);
const inPrefix = (ip, cidr) => { const m = /^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/.exec(cidr); if (!m) return false; const len = +m[2], sh = 2 ** (32 - len); return Math.floor(toInt(ip) / sh) === Math.floor(toInt(m[1]) / sh); };

/**
 * Is a routing protocol (`proto` is "rip" or "ospf") running on interface `port`? A `network` statement names an interface or a prefix; a prefix
 * covers every interface whose address is inside it. Returns {on, how: "interface" | "prefix" | null, entry: the statement text, area} so the form can say which
 * statement does it (and remove that one).
 */
export function protocolOn(node, proto, port) {
  const cfg = node[proto]; if (!cfg || !Array.isArray(cfg.networks)) return {on: false, how: null, entry: null, area: null};
  const ip = ipOf(node.ifaces && node.ifaces[port]);
  for (const x of cfg.networks) {
    const entry = typeof x === "string" ? x : x.network, area = typeof x === "string" ? null : x.area || null;
    if (entry === port) return {on: true, how: "interface", entry, area};
    if (ip && /\//.test(entry) && inPrefix(ip[0], entry)) return {on: true, how: "prefix", entry, area};
  }
  return {on: false, how: null, entry: null, area: null};
}

/** Turn a routes6 row into the same command used at the console. */
export function route6Command([prefix, via, distance, out], remove = false) {
  return [remove && "no", "ipv6 route", prefix, out, via, distance].filter(Boolean).join(" ");
}

// Settings can name a port as a key (addresses), a value (routes), or a subinterface parent.
function usesPort(value, port) {
  if (typeof value === "string") return value === port || value.startsWith(port + ".");
  return !!value && typeof value === "object" && Object.entries(value).some(([key, v]) => usesPort(key, port) || usesPort(v, port));
}

export function fitModule(spec, name, slot, card) {
  const next = clone(spec), n = next.nodes.find(x => x.name === name);
  if (!moduleSlots(n.model).includes(slot)) throw new Error("Choose a slot on this router.");
  const before = nodeModelPorts(n);
  (n.modules ||= {})[slot] = card || "empty";
  if (n.modules[slot] === defaultModule(n.model, slot)) delete n.modules[slot];
  if (!Object.keys(n.modules).length) delete n.modules;
  const after = new Set(nodeModelPorts(n).map(p => p.name));
  for (const {name: port} of before) {
    if (after.has(port)) continue;
    // Hardware addresses are assigned automatically. A blank address is also a placeholder.
    if (n.macs) delete n.macs[port];
    // A newly placed router has every port shut down until it is configured.
    if (n.shutdown?.includes(port)) {
      n.shutdown = n.shutdown.filter(p => p !== port);
      if (!n.shutdown.length) delete n.shutdown;
    }
    if (n.ifaces?.[port] === null) delete n.ifaces[port];
    if (next.links.some(l => l.slice(0, 2).includes(name + ":" + port)))
      throw new Error(`Disconnect the cable from ${port} before removing its module.`);
    if (usesPort(n, port))
      throw new Error(`Clear the settings for ${port} before removing its module.`);
  }
  for (const port of after) {
    if (before.some(p => p.name === port)) continue;
    if (n.ifaces) n.ifaces[port] = null;
    (n.shutdown ||= []).push(port);
  }
  return next;
}
