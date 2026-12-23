// GRE tunnel interfaces of a router (engine/src/gre.js): the commands, their configuration lines, and `show interfaces tunnelN`.
// In the model the settings live on the interface as "openpacketrouter:tunnel": {source, destination, key, mtu, keepalive: {seconds, retries}}.
import * as M from "./model.js";
import {maskToPrefix, networkOf} from "./types.js";

export const TUNNEL = "openpacketrouter:tunnel";
export const isTunnelName = name => /^Tunnel\d+$/.test(name);

const need = (cond, msg) => { if (!cond) throw new Error(msg); };
const current = ctx => {
  const name = ctx.s.iface;
  need(name && isTunnelName(name), "This setting belongs on a tunnel interface: select one first, for example interface tunnel 0");
  return M.iface(ctx.model, name)[TUNNEL] ||= {};
};
const set = (key, value) => ctx => { current(ctx)[key] = value; };
const unset = key => ctx => { delete current(ctx)[key]; };

export const TUNNEL_HANDLERS = {
  "tunnel.source": (ctx, [source]) => {
    need(!isTunnelName(source), "A tunnel's own source cannot be a tunnel: use the interface or address that faces the far router");
    set("source", source)(ctx);
  },
  "tunnel.no-source": unset("source"),
  "tunnel.destination": (ctx, [address]) => set("destination", address)(ctx),
  "tunnel.no-destination": unset("destination"),
  "tunnel.mode": ctx => { current(ctx); },   // GRE over IPv4 is the only mode, and the default
  "tunnel.key": (ctx, [key]) => set("key", +key)(ctx),
  "tunnel.no-key": unset("key"),
  "tunnel.keepalive": (ctx, [seconds = 10, retries = 3]) => set("keepalive", {seconds: +seconds, retries: +retries})(ctx),
  "tunnel.no-keepalive": unset("keepalive"),
  "tunnel.mtu": (ctx, [bytes]) => set("mtu", +bytes)(ctx),
  "tunnel.no-mtu": unset("mtu"),
  "tunnel.protection": (ctx, [name]) => {
    need(M.services(ctx.model).crypto?.profiles?.[name], `There is no IPsec profile named ${name}: create it first (crypto ipsec profile ${name})`);
    set("protection", name)(ctx);
  },
  "tunnel.no-protection": unset("protection"),
  "tunnel.route": (ctx, args) => {   // ip route ... tunnelN: the route goes into the tunnel, with no next hop address
    const name = args.at(-1), prefix = args.length === 3 ? `${networkOf(args[0], maskToPrefix(args[1]))}/${maskToPrefix(args[1])}` : (([ip, p]) => `${networkOf(ip, +p)}/${p}`)(args[0].split("/"));
    need(M.interfaces(ctx.model)[name]?.[TUNNEL] || M.interfaces(ctx.model)[name]?.["openpacketrouter:dialer"], `${name} does not exist: create it first (interface ${name.toLowerCase()})`);
    const route = M.statics(ctx.model)[prefix] ||= {prefix, config: {prefix}, "next-hops": {"next-hop": {}}};
    route["next-hops"]["next-hop"][name] = {index: name, config: {index: name, "next-hop": name}};
  },
};

/** Forget the static routes that go into a tunnel which is being deleted. */
export function dropTunnelRoutes(model, name) {
  const all = M.statics(model);
  for (const [prefix, r] of Object.entries(all)) {
    delete r["next-hops"]["next-hop"][name];
    if (!Object.keys(r["next-hops"]["next-hop"]).length) delete all[prefix];
  }
}

/** The lines of a tunnel interface's block in the configuration, after its address. */
export function tunnelLines(ifc) {
  const t = ifc[TUNNEL];
  if (!t) return [];
  return [
    ...(t.mtu !== undefined ? [` ip mtu ${t.mtu}`] : []),
    ...(t.keepalive ? [` keepalive ${t.keepalive.seconds} ${t.keepalive.retries}`] : []),
    ...(t.source !== undefined ? [` tunnel source ${t.source}`] : []),
    ...(t.destination !== undefined ? [` tunnel destination ${t.destination}`] : []),
    ...(t.key !== undefined ? [` tunnel key ${t.key}`] : []),
    ...(t.protection !== undefined ? [` tunnel protection ipsec profile ${t.protection}`] : []),
  ];
}

/** The `show interfaces` text of one tunnel (`r`: the row, `r.tunnel`: the engine's state of it). */
export function tunnelText(r) {
  const t = r.tunnel;
  return [
    `${r.name} is ${r.admin === "down" ? "administratively down" : "up"}, line protocol is ${t.protocol}${r.description ? `, ${r.description}` : ""}`,
    ...(t.reason && r.admin !== "down" ? [`  Down because ${t.reason}`] : []),
    ...r.addresses.map(a => `  Internet address is ${a}`),
    `  Tunnel source ${t.address && t.address !== t.source ? `${t.address} (${t.source})` : t.source ?? "not set"}, destination ${t.destination ?? "not set"}`,
    `  Tunnel protocol is GRE over IPv4, ${t.key !== undefined ? `key ${t.key}` : "no key"}, outer TTL 255, MTU ${t.mtu} bytes`,
    `  ${t.keepalive ? `Keepalive every ${t.keepalive.seconds} s, down after ${t.keepalive.retries} unanswered` : "Keepalive is not set"}`,
    ...(t.protection ? [`  Protected by IPsec profile ${t.protection}`] : []),
  ].join("\n");
}
