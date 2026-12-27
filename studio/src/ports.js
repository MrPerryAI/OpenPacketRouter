// The ports of a device, as the Studio shows them: one list for the front panel, the port details and (on another branch) the cable port picker.
// Pure functions of the spec, no DOM, so Node can import it (tests/studio/ports.test.mjs).
//
//   portsOf(node, spec, {cut, portState, errDisabled}) -> [{name, short, media, speed, role, linkedTo, linkedToShort, linkIndex, cable, status, led, reason, admin}]
//
// `status` is what `show interfaces status` says:
//   connected     a cable is plugged in and works
//   notconnect    nothing plugged in, a cut cable, or a cable that cannot work (`reason` says why; `fault` is true for the last)
//   disabled      shut down by the student (a switch port listed in `blocked`, or a router/host/server port with `shutdown`: pass those cable indexes as `shut`); `admin` is true
//                 (an unplugged cable is `cut` instead)
//   err-disabled  shut down by port security or storm control
//   blocked       connected, but spanning tree is not forwarding on it (blocking, listening or learning)
// `led` is the link light: "green" connected, "amber" blocked, "red" err-disabled or a wrong cable, "off" notconnect and disabled.
// A node with a hardware model (engine/src/models.js) lists all its ports, cabled or not, in the model's order. A node without one lists the ports a
// cable or an address has made, as before.

import {analyzeCable, mediaOf} from "../../engine/src/cable.js";
import {nodeModelPorts, shortName, linkSpeed, ratingOf} from "../../engine/src/models.js";

const isObj = x => x !== null && typeof x === "object" && !Array.isArray(x);

/** The devices that have no power, from the device tables of a running network. */
export const unpoweredNames = devices => new Set(Object.entries(devices || {}).filter(([, d]) => d.unpowered).map(([name]) => name));

/** The cable that ends at `ref` ("SW1:FastEthernet0/1"): {index, other, link} or null. */
export function linkAt(spec, ref) {
  const index = spec.links.findIndex(l => l[0] === ref || l[1] === ref);
  return index < 0 ? null : {index, other: spec.links[index][spec.links[index][0] === ref ? 1 : 0], link: spec.links[index]};
}

/** Why the cable cannot carry anything ("wrong cable: ...", "line protocol down: ..."), or null. */
export function cableFault(spec, link) {
  const find = r => spec.nodes.find(n => n.name === String(r).split(":")[0]);
  const [na, nb] = [find(link[0]), find(link[1])];
  if (!na || !nb) return null;
  try { return analyzeCable({ref: link[0], node: na}, {ref: link[1], node: nb}, isObj(link[3]) ? link[3] : {}).reason; } catch { return null; }
}

/** The port names a node has: the model's ports, then any other cabled or addressed interface (never SVIs or VLAN subinterfaces). */
function namesOf(node, spec) {
  const own = nodeModelPorts(node).map(p => p.name);
  const cabled = spec.links.flatMap(l => l.slice(0, 2)).filter(r => typeof r === "string" && r.startsWith(node.name + ":")).map(r => r.slice(node.name.length + 1));
  const addressed = node.kind === "switch" ? [] : Object.keys({...node.ifaces, ...node.ifaces6}).filter(n => !n.includes("."));
  return [...new Set([...own, ...cabled, ...addressed])];
}

/** A serial line's clock: {dce: true|false, bitrate} (bits/s, from the DCE end's clock rate), or {} for anything else. */
function serialOf(spec, ref, at) {
  const o = at && isObj(at.link[3]) ? at.link[3] : null;
  if (!o || o.cable !== "serial" || typeof o.dce !== "string") return {};
  const [dn, ...dp] = o.dce.split(":"), dce = spec.nodes.find(n => n.name === dn), rate = dce && isObj(dce.clockRate) ? dce.clockRate[dp.join(":")] : null;
  return {dce: o.dce === ref, bitrate: rate ?? null};
}

export function portsOf(node, spec, {cut = new Set(), shut = new Set(), portState = () => null, errDisabled = new Set(), unpowered = new Set()} = {}) {
  const model = new Map(nodeModelPorts(node).map(p => [p.name, p]));
  return namesOf(node, spec).map(name => {
    const ref = `${node.name}:${name}`, m = model.get(name), at = linkAt(spec, ref);
    const admin = node.kind === "switch" && Array.isArray(node.blocked) && node.blocked.includes(name);
    const channel = Object.keys(node.channels || {}).find(c => node.channels[c].ports.includes(name));
    const row = {...(channel ? {channel} : {}), name, short: shortName(name), media: mediaOf(node, name), speed: ratingOf(spec, ref), role: m?.role ?? null, fixed: !!m,
      linkedTo: at ? at.other : null, linkedToShort: at ? `${at.other.split(":")[0]} ${shortName(at.other.split(":").slice(1).join(":"))}` : null, linkIndex: at ? at.index : null,
      cable: at ? (isObj(at.link[3]) && at.link[3].cable) || "auto" : null, status: "notconnect", led: "off", reason: null, fault: false, cut: false, admin, ...serialOf(spec, ref, at)};
    if (errDisabled.has(name)) return {...row, status: "err-disabled", led: "red", reason: errDisabled.get?.(name) === "storm-control"
      ? "storm control shut the port down (too many broadcasts)" : "port security shut the port down (a second MAC address appeared)"};
    if (admin) return {...row, status: "disabled", reason: "shut down (administratively)"};
    const ends = [node.name, at?.other.split(":")[0]], off = ends.map(x => spec.nodes.find(d => d.name === x)).find(d => d?.powerOff || d?.bootMonitor);
    if (off && (at || row.media === "wireless")) return {...row, reason: off.powerOff ? `${off.name} is turned off` : `${off.name} is in the boot monitor`};
    const dead = ends.find(x => unpowered.has(x));
    if (dead && (at || row.media === "wireless")) return {...row, reason: `${dead} has no power`};
    if (row.media === "wireless") {
      const up = portState(name) === "up";
      if (node.shutdown?.includes(name)) return {...row, status: "disabled", admin: true, reason: "Radio off"};
      return {...row, status: up ? "connected" : "down", led: up ? "green" : "off", reason: up ? null : "Radio disconnected"};
    }
    if (!at) return {...row, reason: "nothing plugged in"};
    if (shut.has(at.index)) return {...row, admin: true, status: "disabled", reason: "shut down (administratively): a shutdown command is set on this port or on the port at the other end"};
    if (cut.has(at.index)) return {...row, cut: true, reason: "cable cut (unplugged in the Studio)"};
    const fault = cableFault(spec, at.link);
    if (fault) return {...row, fault: true, led: "red", reason: fault};
    const sp = linkSpeed(spec, ref, at.other);
    const stp = node.kind === "switch" ? portState(name) : null;
    const ok = !stp || ["forwarding", "up"].includes(stp);
    return {...row, speed: sp ?? row.speed, status: ok ? "connected" : "blocked", led: ok ? "green" : "amber", reason: ok ? null : `spanning tree: ${stp}`};
  });
}
/** Why a cable is down, for its card: without the cable's own name, and with a capital unless it starts with a device's name. */
export function reasonText(spec, reason) {
  const text = reason.replace(/^\S+–\S+: /, "");
  return spec.nodes.some(n => text === n.name || text.startsWith(n.name + " ") || text.startsWith(n.name + ":")) ? text : text.charAt(0).toUpperCase() + text.slice(1);
}
