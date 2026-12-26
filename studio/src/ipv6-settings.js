// The IPv6 settings of one interface of a PC or server, as its IP Configuration form shows them, and the CLI commands that set them.
import {inSubnet6, isCidr6, isIp6, isLinkLocal6, parseCidr6} from "../../engine/src/addr6.js";

const onPrefix = (ip, cidr) => { if (!cidr || !isCidr6(cidr)) return false; const p = parseCidr6(cidr); return inSubnet6(ip, p.net, p.mask); };
/** Every static route as [prefix, next hop, distance, interface]; `gw6` is the plain default route. */
const routes = n => [...(n.gw6 ? [["::/0", n.gw6]] : []), ...(n.routes6 || [])];
const ipv6Ports = n => new Set([...Object.keys(n.ifaces6 || {}), ...(n.slaac || [])]);
/** Whether a route leaves through this port: it names it, or its next hop is in the port's network (a link-local next hop
 *  with no name can only be the one IPv6 port's). */
const through = (n, iface, [, via, , out]) => out !== undefined && out !== null ? out === iface
  : isLinkLocal6(via) ? ipv6Ports(n).size === 1 && ipv6Ports(n).has(iface) : onPrefix(via, n.ifaces6?.[iface]);
const gatewayOf = (n, iface) => routes(n).find(r => r[0] === "::/0" && through(n, iface, r))?.[1] ?? "";

export function ipv6Settings(n, iface) {
  const address = n.ifaces6?.[iface] ?? "", mode = (n.slaac || []).includes(iface) ? "auto" : address ? "static" : "off";
  return {mode, address: mode === "static" ? address : "", gateway: mode === "static" ? gatewayOf(n, iface) : ""};
}

/** What is wrong with what was typed, in plain words; "" when it can be applied. */
export function ipv6Problem(n, iface, {mode, address, gateway}) {
  if (mode !== "static") return "";
  if (!address.includes("/") || !isCidr6(address)) return "Enter the IPv6 address with its prefix length, like 2001:db8:1::10/64.";
  if (!gateway) return "";
  if (!isIp6(gateway)) return "Enter the gateway as an IPv6 address, like 2001:db8:1::1, or leave it empty.";
  return isLinkLocal6(gateway) || onPrefix(gateway, address) ? "" : "The gateway must be in the same network as the address, or start with fe80.";
}

/** A link-local gateway is only meaningful on one interface, so its route names it. */
const route = (gateway, iface) => `ipv6 route ::/0 ${isLinkLocal6(gateway) ? iface + " " : ""}${gateway}`;

export function ipv6Commands(n, iface, {mode, address, gateway}) {
  const old = ipv6Settings(n, iface);
  // This port's default route is set anew. Its other routes stay only while their next hop can still be reached.
  const stale = routes(n).filter(r => through(n, iface, r) && (r[0] === "::/0" || mode === "off" || (!isLinkLocal6(r[1]) && !(mode === "static" && onPrefix(r[1], address)))));
  const commands = stale.map(([prefix, via, distance, out]) => `no ipv6 route ${prefix} ${out ? out + " " : ""}${via}${!out && distance ? " " + distance : ""}`);
  commands.push(`interface ${iface}`);
  // A cabled port always keeps one way of getting an address until the last step: autoconfiguration can only be removed
  // while there is a typed address, so Off from Automatic types one in for that moment.
  if (mode === "static") commands.push(`ipv6 address ${address}`);
  if (mode === "auto" && old.mode !== "auto") commands.push("ipv6 address autoconfig");
  if (old.mode === "auto" && mode !== "auto") {
    if (mode === "off" && !n.ifaces6?.[iface]) commands.push("ipv6 address 2001:db8::1/64");
    commands.push("no ipv6 address autoconfig");
  }
  if (mode === "off" && (n.ifaces6?.[iface] || old.mode === "auto")) commands.push("no ipv6 address");
  if (mode === "auto" && n.ifaces6?.[iface]) commands.push(`no ipv6 address ${n.ifaces6[iface]}`);   // by value: without one, autoconfiguration would go too
  commands.push("exit");
  if (mode === "static" && gateway) commands.push(route(gateway, iface));
  return commands;
}
