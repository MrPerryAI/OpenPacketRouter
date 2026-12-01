// Pure spec edits for the Studio topology editor (no DOM; Node can import it).
// Every function returns a new spec and leaves its argument alone. Callers validate the result with validateSpec.

import {autoPort, mediaOf, mediaProblem} from "./cables.js";

const clone = x => JSON.parse(JSON.stringify(x));
const PREFIX = {switch: "SW", router: "R", host: "PC", server: "SRV"};

/** A node name not used yet: SW1, SW2, … */
export function freeName(spec, kind) {
  const used = new Set(spec.nodes.map(n => n.name));
  for (let i = 1; ; i++) if (!used.has(PREFIX[kind] + i)) return PREFIX[kind] + i;
}

/** Ports and interfaces already cabled on a node. */
export const cabledPorts = (spec, node) => spec.links.flatMap(l => l.slice(0, 2)).filter(r => r.startsWith(node + ":")).map(r => r.slice(node.length + 1));

/** The next unused copper port (Auto uses it): p1, p2… on a switch, the first uncabled interface (or a new ethN) elsewhere. Fiber and serial ports are skipped. */
export function freePort(spec, node) { return autoPort(spec, node, "copper"); }

export function addNode(spec, kind, name = freeName(spec, kind)) {
  const s = clone(spec), n = {name, kind};
  if (kind !== "switch") n.ifaces = {};
  s.nodes.push(n); return s;
}

/**
 * Cable a:pa to b:pb (ports default to the next free copper ones). `opts` = {cable, dce, clockRate}: the cable type written on the link
 * (nothing for Auto), the DCE end of a serial cable ("R1:s0/0/0"), and a clock rate to give that end if it has none.
 * A port that does not exist yet is made: a new interface on a host, router or server starts as "dhcp"; a fiber or serial one also gets its `media`.
 * Never touches another cable or port.
 */
export function addLink(spec, a, b, pa, pb, opts = {}) {
  if (a === b) throw new Error("A cable needs two different devices");
  const s = clone(spec), cable = opts.cable && opts.cable !== "auto" ? opts.cable : null, media = cable === "fiber" ? "fiber" : cable === "serial" ? "serial" : "copper";
  pa = pa || autoPort(s, a, media); pb = pb || autoPort(s, b, media);
  for (const [node, port] of [[a, pa], [b, pb]]) {
    const n = s.nodes.find(x => x.name === node);
    if (cabledPorts(s, node).includes(port)) throw new Error(`${node}:${port} is already cabled`);
    if (cable === "serial" && n.kind !== "router") throw new Error("Serial cables connect routers");
    const have = n.media && n.media[port];
    if (have && have !== media) throw new Error(mediaProblem(cable, have, `${node}:${port}`));
    if (!have && media !== "copper") {
      if (n.kind !== "switch" && n.ifaces && port in n.ifaces) throw new Error(`${node}:${port} is a copper port; a ${cable} cable needs a ${media} port.`);
      n.media = {...n.media, [port]: media};
    }
    if (n.kind !== "switch") { n.ifaces = n.ifaces || {}; if (!(port in n.ifaces)) n.ifaces[port] = media === "serial" ? "" : "dhcp"; }
  }
  if (cable === "serial") {   // a serial line has no DHCP: a new serial interface starts on a free 10.255.k.0/30 (edit it in Config)
    const taken = new Set(s.nodes.flatMap(n => Object.values(n.ifaces || {})).filter(v => typeof v === "string").map(v => v.split(".").slice(0, 3).join(".")));
    let k = 0; while (taken.has(`10.255.${k}`)) k++;
    [[a, pa, 1], [b, pb, 2]].forEach(([node, port, host]) => { const n = s.nodes.find(x => x.name === node); if (n.ifaces[port] === "") n.ifaces[port] = `10.255.${k}.${host}/30`; });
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
    if (cable === "serial" && n.kind !== "router") throw new Error("Serial cables connect routers");
    const m = mediaProblem(cable, mediaOf(n, e.port), `${e.node}:${e.port}`); if (m && cable !== "auto") throw new Error(m);
  }
  const o = {...(l[3] || {})};
  delete o.cable; delete o.dce;
  if (cable !== "auto") o.cable = cable;
  if (cable === "serial") {
    o.dce = opts.dce || l[0];
    const dn = o.dce.slice(0, o.dce.indexOf(":")), dp = o.dce.slice(o.dce.indexOf(":") + 1), d = s.nodes.find(x => x.name === dn);
    if (opts.clockRate && d && !(d.clockRate && d.clockRate[dp])) d.clockRate = {...d.clockRate, [dp]: opts.clockRate};
  }
  s.links[i] = Object.keys(o).length ? [l[0], l[1], l[2] ?? 1, o] : l[2] === undefined ? [l[0], l[1]] : [l[0], l[1], l[2]];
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

export function removeLink(spec, i) { const s = clone(spec); s.links.splice(i, 1); return s; }

/** Remove a device, its cables, and the actions that mention it (returned as `actions`). */
export function removeNode(spec, name, actions = []) {
  const s = clone(spec);
  s.nodes = s.nodes.filter(n => n.name !== name);
  s.links = s.links.filter(l => !l.slice(0, 2).some(r => r.startsWith(name + ":")));
  if (s.consoles) { s.consoles = s.consoles.filter(c => !c.includes(name)); if (!s.consoles.length) delete s.consoles; }
  return {spec: s, actions: actions.filter(a => !Object.values(a).includes(name))};
}

export function renameNode(spec, old, name, actions = []) {
  if (!name || name.includes(":")) throw new Error("A hostname is not empty and has no ':'");
  if (name !== old && spec.nodes.some(n => n.name === name)) throw new Error(`There is already a device named ${name}`);
  const s = clone(spec);
  s.nodes.find(n => n.name === old).name = name;
  s.links = s.links.map(l => l.map((x, i) => i < 2 && x.startsWith(old + ":") ? name + x.slice(old.length) : i === 3 && x && x.dce && x.dce.startsWith(old + ":") ? {...x, dce: name + x.dce.slice(old.length)} : x));
  if (s.consoles) s.consoles = s.consoles.map(c => c.map(x => x === old ? name : x));
  return {spec: s, actions: actions.map(a => Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v === old ? name : v])))};
}

/** Set an interface address ("10.0.0.1/24", "dhcp"); empty text removes an uncabled interface. */
export function setAddress(spec, node, iface, text) {
  const s = clone(spec), n = s.nodes.find(x => x.name === node);
  n.ifaces = n.ifaces || {};
  if (text.trim() === "") delete n.ifaces[iface]; else n.ifaces[iface] = text.trim();
  return s;
}

export function setGateway(spec, node, text) {
  const s = clone(spec), n = s.nodes.find(x => x.name === node);
  if (text.trim()) n.gw = text.trim(); else delete n.gw;
  return s;
}

/** VLAN of a switch port: text "10" (access) or "trunk 10,20" / "trunk 10,20 native 1"; "" returns it to access 1. */
export function setVlan(spec, node, port, text) {
  const s = clone(spec), n = s.nodes.find(x => x.name === node), t = text.trim().toLowerCase();
  let cfg;
  if (t === "") cfg = null;
  else if (/^\d+$/.test(t)) cfg = {access: +t};
  else { const m = /^trunk\s+([\d,\s]+?)(?:\s+native\s+(\d+))?$/.exec(t);
    if (!m) throw new Error('VLAN is a number (access) or "trunk 10,20" (optionally "native 1")');
    cfg = {trunk: m[1].split(/[\s,]+/).filter(Boolean).map(Number)}; if (m[2]) cfg.native = +m[2]; }
  if (cfg === null) { if (n.vlans) { delete n.vlans[port]; if (!Object.keys(n.vlans).length) delete n.vlans; } }
  else { n.vlans = n.vlans || {}; n.vlans[port] = cfg; }
  return s;
}
