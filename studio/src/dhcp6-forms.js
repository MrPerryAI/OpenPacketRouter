// The IPv6 half of a router's DHCP page: what its forms send as CLI commands, or the one sentence that says what to type.
import {ip6ToInt, isCidr6, isIp6, isLinkLocal6, parseCidr6} from "../../engine/src/addr6.js";

const trimmed = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.trim()]));
const LINES = [["prefix", "address prefix"], ["dns", "dns-server"], ["domain", "domain-name"]];

const inUse = ip => { const top = ip6ToInt(ip) >> 125n; return top === 1n || ip6ToInt(ip) >> 121n === 0x7en; };   // 2000::/3 or fc00::/7

/** `was` is the pool the form was loaded from with Edit: a field emptied since then is removed, and a new name goes to the `ports` that serve it. */
export function pool6Commands(draft, pools, was, ports = []) {
  const d = trimmed(draft);
  if (!/^[\w.-]+$/.test(d.name) || /^(address|information)$/i.test(d.name)) return {problem: "Type a pool name of letters, digits, dots or dashes, like LAN (not address or information)."};
  if (d.prefix) {
    if (!d.prefix.includes("/") || !isCidr6(d.prefix)) return {problem: "Type the address prefix with its length, like 2001:db8:1::/64."};
    if (!inUse(d.prefix.split("/")[0])) return {problem: "Type a prefix that computers can have addresses from, like 2001:db8:1::/64."};
    if (parseCidr6(d.prefix).prefix > 112) return {problem: "Type a prefix of /112 or shorter, like 2001:db8:1::/64."};
  }
  if (d.dns && (!isIp6(d.dns) || !(inUse(d.dns) || isLinkLocal6(d.dns)))) return {problem: "Type the DNS server as an IPv6 address, like 2001:db8::53."};
  if (d.domain && !/^[A-Za-z0-9][\w.-]*$/.test(d.domain)) return {problem: "Type the domain name like school.lan."};
  const exists = pools.some(p => p.name === d.name), old = was?.name === d.name ? was : null;
  const renamed = was && !old && pools.some(p => p.name === was.name) ? was.name : null;
  if (renamed && exists) return {problem: `There is already a pool named ${d.name}. Type another name.`};
  if (!exists && !LINES.some(([key]) => d[key])) return {problem: "Type an address prefix like 2001:db8:1::/64, or a DNS server for a pool that gives settings only."};
  return {commands: [`ipv6 dhcp pool ${d.name}`, ...LINES.flatMap(([key, line]) => d[key] ? [`${line} ${d[key]}`] : old?.[key] ? [`no ${line}`] : []),
    ...(renamed ? [...ports.filter(p => p.serves?.pool === renamed).flatMap(p => [`interface ${p.name}`, `ipv6 dhcp server ${d.name}`]), `no ipv6 dhcp pool ${renamed}`] : [])]};
}

/** `pool`: a pool name, "" for no server on this port, or null to leave the port's server as it is. */
export function serveCommands({iface, pool, managed, other}, port) {
  const now = port.serves, commands = [`interface ${iface}`];
  if (pool) { if (now?.pool !== pool) commands.push(`ipv6 dhcp server ${pool}`); }
  else if (pool === "" && now && now.mode !== "relay") commands.push(now.mode === "pool" ? `no ipv6 dhcp server ${now.pool}` : "no ipv6 dhcp server");
  for (const [on, was, flag] of [[managed, port.managed, "managed-config-flag"], [other, port.other, "other-config-flag"]])
    if (on !== was) commands.push(`${on ? "" : "no "}ipv6 nd ${flag}`);
  return commands;
}

/** What an interface's form shows: what was `changed` in it, unless that pool has been renamed or deleted since, else what it has `now`. */
export const keptChoice = (changed, now, pools) => !changed ? now
  : !changed.pool || pools.some(p => p.name === changed.pool) ? changed : {...changed, pool: now.pool};

export function relay6Commands(draft) {
  const {iface, server, out} = trimmed(draft);
  if (!isIp6(server)) return {problem: "Type the DHCPv6 server as an IPv6 address, like 2001:db8:12::1."};
  if (isLinkLocal6(server) && !out) return {problem: "Choose the interface that reaches this fe80 address."};
  return {commands: [`interface ${iface}`, `ipv6 dhcp relay destination ${server}${out ? " " + out : ""}`]};
}
