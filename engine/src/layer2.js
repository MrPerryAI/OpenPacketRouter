// A layer 2 switch in a project made before the S8 and S24 stopped routing: what it holds but no longer does.
import {isLayer2} from "./models.js";

export const isDefaultRoute = route => ["0.0.0.0/0", "::/0"].includes(route?.[0]);

/** Every address the devices of the network send to as a gateway or next hop. */
const gateways = spec => (spec?.nodes || []).flatMap(n => [n?.gw, n?.gw6, ...[n?.routes, n?.routes6].flatMap(r => (Array.isArray(r) ? r.map(x => x?.[1]) : [])),
  n?.services?.dhcp?.router, ...(Array.isArray(n?.services?.dhcp?.pools) ? n.services.dhcp.pools.map(p => p?.router) : [])]);

/** The plain warning for a layer 2 switch that the network relies on to route, or null. Two addressed VLAN interfaces alone are fine
 *  (a real switch answers on both); they count once something uses one of them as its gateway, and so does a single one with a default
 *  route behind it, which used to forward. */
export function layer2Warning(n, spec) {
  if (!isLayer2(n)) return null;
  const names = [n.ifaces, n.ifaces6].flatMap(m => Object.entries(m || {}).filter(([, a]) => a).map(([name]) => name));
  const svis = new Set(names.filter(x => /^vlan\d+$/.test(x)));
  const routes = [...(n.routes || []), ...(n.routes6 || [])];
  const used = gateways(spec), own = [n.ifaces, n.ifaces6].flatMap(m => Object.entries(m || {}).filter(([name]) => svis.has(name)).map(([, a]) => String(a).split("/")[0]));
  const forwards = own.some(a => used.includes(a)) && (svis.size > 1 || routes.length > 0 || !!n.gw || !!n.gw6);
  if (!forwards && names.every(x => /^vlan\d+$/.test(x)) && routes.every(isDefaultRoute)) return null;
  return `${n.name}: an ${n.model} works at layer 2 only and does not route between VLANs or ports. Use an L3-24 switch or a router.`;
}
