// The IPv6 settings of one interface of a PC or server, as its IP Configuration form shows them, and the CLI commands that set them.

const defaultRoute = (n, iface) => (n.routes6 || []).find(r => r[0] === "::/0" && (r[3] === undefined || r[3] === iface));

export function ipv6Settings(n, iface) {
  const address = n.ifaces6?.[iface] ?? "", mode = (n.slaac || []).includes(iface) ? "auto" : address ? "static" : "off";
  return {mode, address: mode === "static" ? address : "", gateway: mode === "static" ? n.gw6 ?? defaultRoute(n, iface)?.[1] ?? "" : ""};
}

/** A link-local gateway is only meaningful on one interface, so its route names it. */
const route = (gateway, iface) => `ipv6 route ::/0 ${/^fe[89ab]/i.test(gateway) ? iface + " " : ""}${gateway}`;

export function ipv6Commands(n, iface, {mode, address, gateway}) {
  const old = ipv6Settings(n, iface), oldGateway = n.gw6 ?? defaultRoute(n, iface)?.[1];
  const named = !n.gw6 && defaultRoute(n, iface)?.[3] !== undefined;
  const commands = oldGateway ? [`no ipv6 route ::/0 ${named ? iface + " " : ""}${oldGateway}`] : [];
  commands.push(`interface ${iface}`);
  if (old.mode === "auto" && mode !== "auto") commands.push("no ipv6 address autoconfig");
  if (n.ifaces6?.[iface] && mode !== "static") commands.push("no ipv6 address");
  if (mode === "auto" && old.mode !== "auto") commands.push("ipv6 address autoconfig");
  if (mode === "static") commands.push(`ipv6 address ${address}`);
  commands.push("exit");
  if (mode === "static" && gateway) commands.push(route(gateway, iface));
  return commands;
}
