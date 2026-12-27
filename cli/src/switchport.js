// One switch port's VLAN settings, and keeping a port-channel and its member ports in step (engine/src/network.js checkBundles).
import * as M from "./model.js";
import {models, dtp} from "./engine-modules.js";

const clone = o => JSON.parse(JSON.stringify(o));

/** An allowed-VLAN list -> the spec's trunk value: no list, or every VLAN listed, is the compact "all". */
const trunkToSpec = list => !list || list.length === 4094 ? "all" : [...list];
/** One switch port's settings -> the spec's vlans entry, or null when it is only the device's default. A port is "mode-bearing" (it takes part in DTP, engine/src/dtp.js)
 *  on a hardware model's switch, with a dynamic mode, or with nonegotiate; every other port keeps the older static form ({access} / {trunk}), which sends no DTP. */
export function portToSpec(sv, defMode) {
  const names = {ACCESS: "access", TRUNK: "trunk", DYNAMIC_AUTO: "dynamic-auto", DYNAMIC_DESIRABLE: "dynamic-desirable"};
  const mode = names[sv["interface-mode"]] ?? defMode ?? "access", nn = sv["openpacketrouter:nonegotiate"], voice = sv["openpacketrouter:voice-vlan"];
  const bearing = defMode !== null || mode.startsWith("dynamic") || nn;
  if (!bearing) {
    if (!sv["interface-mode"]) return voice !== undefined ? {access: sv["access-vlan"] ?? 1, voice} : null;
    return mode === "trunk" ? {trunk: trunkToSpec(sv["trunk-vlans"]), ...(sv["native-vlan"] !== undefined ? {native: sv["native-vlan"]} : {})}
      : {access: sv["access-vlan"] ?? 1, ...(voice !== undefined ? {voice} : {})};
  }
  const e = {mode, ...(sv["access-vlan"] !== undefined ? {access: sv["access-vlan"]} : {}), ...(sv["trunk-vlans"] ? {trunk: trunkToSpec(sv["trunk-vlans"])} : {}),
    ...(sv["native-vlan"] !== undefined ? {native: sv["native-vlan"]} : {}), ...(nn ? {nonegotiate: true} : {}), ...(voice !== undefined ? {voice} : {})};
  return mode === defMode && Object.keys(e).length === 1 ? null : e;
}
/** The entry that says "nothing configured": for a member of a configured port-channel, which would otherwise follow the channel. */
export const defaultEntry = defMode => defMode ? {mode: defMode} : {access: 1};

const settings = ifc => ifc && M.switchedVlan(ifc, false);
const setSettings = (ifc, sv) => { if (sv) (ifc.ethernet ||= {})["switched-vlan"] = {config: clone(sv)}; else if (ifc.ethernet) delete ifc.ethernet["switched-vlan"]; };
export const membersOf = (model, id) => Object.keys(M.interfaces(model)).filter(p => M.lagOf(M.interfaces(model)[p]) === id);
function compatible(model, a, b) {
  const def = M.defaultPortMode(model), entry = ifc => { const sv = settings(ifc); return (sv && Object.keys(sv).length && portToSpec(sv, def)) || undefined; };
  return dtp.bundleCompatible(entry(a), entry(b), def);
}
const suspendedLine = (port, id) => `${models.shortName(port)} has different VLAN settings from ${id}: it is suspended until they match`;

// A bundled cable's frames are judged as the port-channel's (engine/src/network.js receive), so these settings would do nothing on a member.
const TRUST_KEYS = {"openpacketrouter:dhcp-snooping-trust": "ip dhcp snooping trust", "openpacketrouter:arp-inspection-trust": "ip arp inspection trust",
  "openpacketrouter:dhcp-snooping-limit": "ip dhcp snooping limit rate", "openpacketrouter:arp-inspection-limit": "ip arp inspection limit rate"};
/** Refuse a command on a port that is part of a port-channel; `why` is what to tell the user instead of pointing at the port-channel. */
export function notMember(ifc, why) {
  const id = M.lagOf(ifc);
  if (id) throw new Error(`${ifc.config.name} is part of ${id}: ${why ?? `set this on interface port-channel ${id.slice(2)}`}`);
}
/** A fixed MAC entry goes on a switch port or a port-channel: refuse to make a port that has one into something else. */
export function noFixedEntry(model, port) {
  const entries = (M.fdb(model)["openpacketrouter:static"] || []).filter(e => e.port === port);
  if (entries.length) throw new Error(`${port} has a fixed MAC entry: remove it first (${entries.map(e => `no mac address-table static ${e.mac} vlan ${e.vlan} interface ${port}`).join(", ")})`);
}
/** Refuse to bundle a port that has a setting its port-channel would hide. */
export function canJoin(ifc, id) {
  const name = ifc.config.name, po = `interface port-channel ${id.slice(2)}`;
  for (const [key, command] of Object.entries(TRUST_KEYS)) if (ifc[key] !== undefined) throw new Error(`${name} has ${command}: remove it first, then set it on ${po}`);
  if (ifc.portOptions?.protected || ifc.portOptions?.linkType) throw new Error("Remove protection and explicit spanning-tree link type before joining a bundle, then set them on " + po);
  if (ifc["openpacketrouter:ip-verify-source"]) throw new Error(`${name} has ip verify source, which does not work in a port-channel: remove it first (no ip verify source)`);
  if (ifc["openpacketrouter:port-security"]?.enabled) throw new Error(`${name} has port security, which does not work in ${id}: remove it first (no switchport port-security)`);
}

/** A port-channel that lost its last member goes, unless something names it (a fixed MAC entry, a spanning-tree setting, monitoring):
 *  then it stays, empty, as on a real switch, until `no interface port-channel N`. */
export function dropEmptyChannel(model, id) {
  const all = M.interfaces(model);
  if (membersOf(model, id).length) return;
  const named = (M.fdb(model)["openpacketrouter:static"] || []).some(e => e.port === id)
    || Object.keys(M.stpPort(model, id, false) || {}).some(k => k !== "name")
    || Object.values(M.monitor(model, false)).some(s => id in (s.sources || {}))
    || Object.values(M.vlanSettings(model)).some(e => e.cost?.[id] !== undefined || e["port-priority"]?.[id] !== undefined);
  if (named || Object.keys(all[id]?.portOptions || {}).length) return;
  delete all[id]; delete model.stp?.interfaces?.interface?.[id];
  if (model.lacp) delete model.lacp.interfaces.interface[id];
}

/** A port has just joined `id`. A new port-channel copies the settings of its first port; an existing one keeps its own, and a port that differs is suspended.
 *  Returns the line to tell the user, or nothing. */
export function joinBundle(model, port, id) {
  const all = M.interfaces(model), po = all[id], ifc = all[port];
  if (!settings(po) && membersOf(model, id).length === 1) setSettings(po, settings(ifc));
  if (po.config.enabled === false) ifc.config.enabled = false;
  return compatible(model, ifc, po) ? undefined : suspendedLine(port, id);
}

/** After a command ran on `ports` (one, or every port of a range): what is set on a port-channel goes to its members; VLAN settings given to all of a
 *  channel's members at once become the channel's. Returns the members the command left out of step. */
export function syncBundles(model, ports, handler) {
  const vlan = handler.startsWith("switchport."), power = handler === "interface.shutdown" || handler === "interface.no-shutdown", notes = [];
  if (!vlan && !power) return notes;
  const all = M.interfaces(model), channels = new Set();
  for (const port of ports) {
    if (!M.isLagName(port)) { const id = M.lagOf(all[port]); if (id && all[id] && vlan) channels.add(id); continue; }
    for (const m of membersOf(model, port)) {
      if (vlan) setSettings(all[m], settings(all[port]));
      else all[m].config.enabled = all[port].config.enabled;
    }
  }
  for (const id of channels) {
    if (ports.includes(id)) continue;
    const members = membersOf(model, id);
    if (members.every(m => ports.includes(m)) && members.every(m => compatible(model, all[m], all[members[0]]))) setSettings(all[id], settings(all[members[0]]));
    for (const m of members) if (ports.includes(m) && !compatible(model, all[m], all[id])) notes.push(suspendedLine(m, id));
  }
  return notes;
}
