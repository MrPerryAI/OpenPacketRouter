import * as M from "../model.js";
import {networkOf} from "../types.js";

// Filter before rendering so services cannot bring a tagless subinterface back.
// Keep the original settings for when the student assigns a VLAN again.
export function exportInterfaces(model, ports, out, comment = "#") {
  const omitted = Object.keys(M.interfaces(model)).filter(p => /\.\d+$/.test(p) && M.interfaces(model)[p]["openpacketrouter:vlan"] === 0);
  if (!omitted.length) return {model, ports};
  model = M.clone(model);
  const keep = p => !omitted.includes(p);
  const services = M.services(model), ospf = M.ospf(model);
  // A DHCP pool on the network of a left-out subinterface has nothing to serve it. A pool for a remote network stays.
  const on = (pool, p) => M.addressesOf(M.interfaces(model)[p]).some(a => networkOf(a.ip, a.prefixLength) === networkOf(pool.range[0], a.prefixLength));
  const pools = services["dhcp-server"]?.pools || {};
  for (const [name, pool] of Object.entries(pools)) {
    const host = pool.range && omitted.find(p => on(pool, p));
    if (!host || Object.keys(M.interfaces(model)).some(p => keep(p) && on(pool, p))) continue;
    out.push(`${comment} DHCP pool ${name} is for ${host}, so it is left out too.`);
    delete pools[name];
  }
  for (const p of omitted) {
    out.push(`${comment} ${p} has no VLAN tag and carries no traffic. It is left out.`);
    delete M.interfaces(model)[p];
    delete M.relayInterfaces(model)[p];
    if (ospf) delete ospf.areas.area["0"].interfaces.interface[p];
  }
  if (services.vrrp) services.vrrp = services.vrrp.filter(g => keep(g.iface));
  for (const protocol of [services.rip, services.ripng, services.eigrp]) {
    if (protocol?.passive) protocol.passive = protocol.passive.filter(keep);
  }
  for (const protocol of [services.rip, services.ripng]) if (protocol?.networks) protocol.networks = protocol.networks.filter(keep);
  for (const neighbor of services.bgp?.neighbors || []) if (!keep(neighbor.updateSource)) delete neighbor.updateSource;
  for (const route of Object.values(M.statics(model))) {
    const hops = route["next-hops"]["next-hop"];
    for (const [id, {config}] of Object.entries(hops)) {
      if (!keep(config.interface) || !keep(config["next-hop"])) delete hops[id];
    }
  }
  return {model, ports: ports.filter(keep)};
}
