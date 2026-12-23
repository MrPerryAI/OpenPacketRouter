// Writes each IP phone's MAC address into a spec that does not hold it yet (phonemac.js). Studio and the CLI do this whenever they take a
// spec in, so that the address is in the file from the next save.
import {Network} from "./network.js";
import {PHONE_MODEL} from "./phone.js";
import {newPhoneMac} from "./phonemac.js";

/**
 * The same spec object when every phone has a `mac`, else a copy that does. Without `previous` (a project being opened) a phone gets the
 * address a freshly built network gives it, which is what earlier versions used. With `previous` (an edit) it keeps the address it had,
 * and a new phone gets one of its own. The spec must be valid.
 */
export function pinPhoneMacs(spec, previous) {
  const lacks = n => n.model === PHONE_MODEL && n.mac === undefined;
  if (!spec?.nodes?.some(lacks)) return spec;
  const built = previous ? null : Network.fromSpec(spec);
  const before = new Map((previous?.nodes ?? []).filter(n => n.model === PHONE_MODEL && n.mac).map(n => [n.name, n.mac]));
  const nodes = [...spec.nodes];
  nodes.forEach((n, i) => {
    if (!lacks(n)) return;
    const device = built?.node(n.name);
    nodes[i] = {...n, mac: device ? device.ifaces[device.uplink].mac : before.get(n.name) ?? newPhoneMac(n.name, nodes)};
  });
  return {...spec, nodes};
}
