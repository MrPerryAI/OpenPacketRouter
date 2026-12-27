// Writes the MAC address of every port into a spec that does not hold it yet (macs.js). Studio and the CLI do this whenever they take a
// spec in, so that the addresses are in the file from the next save.
import {Network} from "./network.js";
import {PHONE_MODEL} from "./phone.js";
import {nodeModelPorts} from "./models.js";
import {compressMacs, expandMacs, newPhoneMac, storedMacs, usedMacs} from "./macs.js";

const stores = n => n.kind !== "hub" && n.model !== PHONE_MODEL;

/** [where, address] for every address a built device holds that the project keeps (macs.js). */
function held(device, node) {
  const out = [];
  for (const i of Object.values(device.ifaces)) {
    const mac = i.ownMac ?? i.mac;   // (a port in a port-channel lends it the first member's address: its own is kept)
    if (mac && !i.parent && !i.channel) out.push([i.media === "wireless" && node.model === "LAP" ? `radio:${i.name}` : i.name, mac]);
  }
  if (device.stp && !node.stp?.mac) out.push([":stp", device.ownStpMac]);
  if (device.l3) {
    out.push([":bridge", device.l3mac]);
    for (const i of Object.values(device.l3.ifaces)) if (i.routedOf) out.push([`routed:${i.name}`, i.mac]);
  }
  return out;
}

/** `previous` without the addresses of ports whose module `spec` takes out: the router gets the same ones when it is fitted again. */
function withoutRemovedPorts(previous, spec) {
  const now = new Map(spec.nodes.map(n => [n.name, n]));
  return {...previous, nodes: (previous.nodes ?? []).map(old => {
    const n = now.get(old.name);
    if (!old.macs || !n || JSON.stringify(n.modules) === JSON.stringify(old.modules)) return old;
    const left = new Set(nodeModelPorts(n).map(p => p.name)), gone = nodeModelPorts(old).map(p => p.name).filter(p => !left.has(p));
    const table = new Map(expandMacs(old.macs));
    for (const port of gone) table.delete(port);
    return {...old, macs: compressMacs(table)};
  })};
}

/**
 * The same spec object when every address is stored, else a copy that holds them. Without `previous` (a project being opened) a device
 * without addresses gets the ones a freshly built network gives it, which is what earlier versions used. With `previous` (an edit) it keeps
 * the ones it had, and new devices and ports get their own. The spec must be valid.
 */
export function pinMacs(spec, previous) {
  if (!spec?.nodes) return spec;
  let nodes = spec.nodes, used = spec.macsUsed;
  if (previous) {
    previous = withoutRemovedPorts(previous, spec);
    used = usedMacs(previous, spec);
    const before = new Map((previous.nodes ?? []).map(n => [n.name, n]));
    const kept = [...spec.nodes], taken = storedMacs(spec.nodes);
    kept.forEach((n, i) => {
      const old = before.get(n.name);
      if (stores(n) && n.macs === undefined) kept[i] = {...n, macs: old?.macs ?? {}};
      else if (stores(n) && old?.macs && old.macs !== n.macs) {   // the edit was made on an older copy: what the device has had since stays
        const table = new Map(expandMacs(n.macs)), size = table.size;
        for (const [where, mac] of expandMacs(old.macs)) if (!table.has(where) && !taken.has(mac)) table.set(where, mac);
        if (table.size > size) kept[i] = {...n, macs: compressMacs(table)};
      }
      else if (n.model === PHONE_MODEL && n.mac === undefined) kept[i] = {...n, mac: old?.mac ?? newPhoneMac(n.name, kept, used)};
    });
    if (kept.some((n, i) => n !== spec.nodes[i])) nodes = kept;
  }
  const same = JSON.stringify(used) === JSON.stringify(spec.macsUsed);
  const next = nodes === spec.nodes && same ? spec : {...spec, nodes, macsUsed: used};
  if (next.macsUsed === undefined && next !== spec) delete next.macsUsed;
  const built = Network.fromSpec(next);
  const out = nodes.map(n => {
    const device = built.node(n.name);
    if (n.model === PHONE_MODEL) return n.mac === undefined ? {...n, mac: device.ifaces[device.uplink].mac} : n;
    if (!stores(n)) return n;
    const table = new Map(expandMacs(n.macs)), size = table.size;
    for (const [where, mac] of held(device, n)) if (!table.has(where)) table.set(where, mac);
    return n.macs !== undefined && table.size === size ? n : {...n, macs: compressMacs(table)};
  });
  return out.every((n, i) => n === spec.nodes[i]) ? next : {...next, nodes: out};
}
