// PPPoE, PPP authentication and the speed test on the command line (engine/src/pppoe.js, speedtest.js): the commands, their
// configuration lines and `show pppoe session`. In the model the settings live on the interface they are typed on.
import * as M from "./model.js";
import {dropTunnelRoutes, isTunnelName, TUNNEL_HANDLERS} from "./tunnel.js";
import {revealPassword} from "../../engine/src/management.js";

export const DIALER = "openpacketrouter:dialer";                 // {pool?, ppp?, mtu?, chap?, pap?, callin?} on a dialer interface
export const PPPOE_CLIENT = "openpacketrouter:pppoe-client";     // the dialer pool of an Ethernet port (0: enabled, no pool yet)
export const PPPOE_SERVER = "openpacketrouter:pppoe-server";     // {address?, pool?, auth?, users?} on an Ethernet port
export const PPP_AUTH = "openpacketrouter:ppp";                  // {authentication?, chap?, pap?} on a serial port
export const isDialerName = name => /^Dialer\d+$/.test(name);

const need = (cond, msg) => { if (!cond) throw new Error(msg); };
const clone = x => JSON.parse(JSON.stringify(x));
const current = ctx => M.iface(ctx.model, ctx.s.iface);
const dialer = ctx => {
  need(ctx.s.iface && isDialerName(ctx.s.iface), "This setting belongs on a dialer interface: select one first, for example interface dialer 1");
  return current(ctx)[DIALER] ||= {};
};
const ethernet = ctx => {
  const name = ctx.s.iface;
  need(name && !isDialerName(name) && !/^(?:Tunnel|vlan)\d+$|\./.test(name), "This setting belongs on an Ethernet port");
  return current(ctx);
};
/** A dialer is going, or being cleared: drop what names it (static routes, the overload rule, its NAT side) and say what went. */
export function dropDialerUses(model, name) {
  const gone = [], statics = M.statics(model);
  if (Object.values(statics).some(r => r["next-hops"]["next-hop"][name])) { dropTunnelRoutes(model, name); gone.push("the static routes through it"); }
  const nat = M.services(model).nat;
  if (nat?.overload?.interface === name) { delete nat.overload; if (!Object.keys(nat).length) delete M.services(model).nat; gone.push("the NAT overload rule that used it"); }
  return gone.length ? `Removed with ${name}: ${gone.join(" and ")}.` : null;
}

/** CHAP and PAP are typed on a dialer (to prove who you are) or on a serial port. */
const serial = ctx => {
  const name = ctx.s.iface;
  need(name && (current(ctx)["openpacketrouter:media"] ?? M.services(ctx.model).hardware?.media?.[name]) === "serial", "PPP authentication is not supported on this port: it belongs on a serial port or a dialer");
  return current(ctx)[PPP_AUTH] ||= {};
};
const authHolder = ctx => ctx.s.iface && isDialerName(ctx.s.iface) ? dialer(ctx) : serial(ctx);
const server = ctx => ethernet(ctx)[PPPOE_SERVER] ||= {};
const drop = (holder, key) => { delete holder[key]; };
const tidy = (ifc, key) => { if (ifc[key] && !Object.keys(ifc[key]).length) delete ifc[key]; };

export const WAN_HANDLERS = {
  "pppoe.enable": ctx => { ethernet(ctx)[PPPOE_CLIENT] ??= 0; },
  "pppoe.disable": ctx => { delete ethernet(ctx)[PPPOE_CLIENT]; },
  "pppoe.pool": (ctx, [n]) => { ethernet(ctx)[PPPOE_CLIENT] = +n; },
  "pppoe.no-pool": ctx => { const i = ethernet(ctx); if (i[PPPOE_CLIENT] !== undefined) i[PPPOE_CLIENT] = 0; },
  "dialer.pool": (ctx, [n]) => { dialer(ctx).pool = +n; },
  "dialer.no-pool": ctx => drop(dialer(ctx), "pool"),
  "dialer.negotiated": ctx => { dialer(ctx); M.ipv4(current(ctx)).addresses.address = {}; current(ctx)["openpacketrouter:negotiated"] = true; },
  "dialer.mtu": (ctx, [n]) => { dialer(ctx).mtu = +n; },
  "dialer.no-mtu": ctx => drop(dialer(ctx), "mtu"),
  "ppp.chap-name": (ctx, [name]) => { const h = authHolder(ctx); h.chap = {...h.chap, hostname: name}; },
  "ppp.no-chap-name": ctx => { const h = authHolder(ctx); if (h.chap) { drop(h.chap, "hostname"); tidy(h, "chap"); } },
  "ppp.chap-password": (ctx, [password]) => { const h = authHolder(ctx); h.chap = {...h.chap, password}; },
  "ppp.no-chap-password": ctx => { const h = authHolder(ctx); if (h.chap) { drop(h.chap, "password"); tidy(h, "chap"); } },
  "ppp.pap": (ctx, [username, password]) => { authHolder(ctx).pap = {username, password}; },
  "ppp.no-pap": ctx => drop(authHolder(ctx), "pap"),
  // `callin`: authenticate only a caller. A dialer never takes calls here, so it only keeps the line in the configuration.
  "ppp.authentication": (ctx, args, method) => {
    need(!isDialerName(ctx.s.iface || ""), "The provider chooses the method here: give the dialer its CHAP or PAP name and password, or add callin");
    serial(ctx).authentication = method;
  },
  "ppp.callin": (ctx, args, method) => {
    need(isDialerName(ctx.s.iface || ""), "callin is for a dialled link: on a serial line both ends are treated alike, so leave callin out");
    dialer(ctx).callin = method;
  },
  "ppp.no-authentication": ctx => {
    if (isDialerName(ctx.s.iface || "")) return drop(dialer(ctx), "callin");
    const i = current(ctx);
    if (i[PPP_AUTH]) { drop(i[PPP_AUTH], "authentication"); tidy(i, PPP_AUTH); }
  },
  "ppp.chap-password-hidden": (ctx, [value]) => WAN_HANDLERS["ppp.chap-password"](ctx, [revealPassword(value)]),
  "ppp.pap-hidden": (ctx, [username, value]) => WAN_HANDLERS["ppp.pap"](ctx, [username, revealPassword(value)]),
  // `ip mtu`: the same setting as `mtu` on a dialer; a tunnel has its own limit.
  "ip.mtu": (ctx, [bytes]) => {
    const name = ctx.s.iface || "";
    need(isDialerName(name) || isTunnelName(name), "ip mtu belongs on a dialer or a tunnel interface: select one first, for example interface dialer 1");
    if (isDialerName(name)) { need(+bytes >= 576, "A dialer's MTU is 576 to 1500"); dialer(ctx).mtu = +bytes; return; }
    need(+bytes <= 1476, "A tunnel's MTU is 1476 at most");
    TUNNEL_HANDLERS["tunnel.mtu"](ctx, [bytes]);
  },
  "ip.no-mtu": ctx => isDialerName(ctx.s.iface || "") ? drop(dialer(ctx), "mtu") : TUNNEL_HANDLERS["tunnel.no-mtu"](ctx),
  "dialer.adjust-mss": () => need(false, "ip tcp adjust-mss is not supported: the simulator does not change the segment size a TCP connection agrees on. Large packets are fragmented at the dialer instead"),
  "pppoe-server.address": (ctx, [address, first, last]) => Object.assign(server(ctx), {address, pool: [first, last]}),
  "pppoe-server.auth": (ctx, args, method) => { server(ctx).auth = method; },
  "pppoe-server.no-auth": ctx => drop(server(ctx), "auth"),
  "pppoe-server.user": (ctx, [name, password]) => { const s = server(ctx); s.users = {...s.users, [name]: password}; },
  "pppoe-server.no-user": (ctx, [name]) => { const s = server(ctx); if (s.users) { delete s.users[name]; tidy(s, "users"); } },
  "pppoe-server.remove": ctx => { delete ethernet(ctx)[PPPOE_SERVER]; },
};

/** Spec keys onto the model. */
export function wanFromSpec(m, n) {
  for (const [p, pool] of Object.entries(n.pppoeClient || {})) M.iface(m, p)[PPPOE_CLIENT] = pool;
  for (const [p, d] of Object.entries(n.dialers || {})) M.iface(m, p)[DIALER] = clone(d);
  for (const [p, s] of Object.entries(n.pppoeServer || {})) M.iface(m, p)[PPPOE_SERVER] = clone(s);
  for (const [p, c] of Object.entries(n.ppp || {})) M.iface(m, p)[PPP_AUTH] = clone(c);
}

/** The model's settings back into the spec node. `ifaces` is the address map being built. */
export function wanToSpec(ifs, n) {
  for (const [p, ifc] of Object.entries(ifs)) {
    if (ifc[PPPOE_CLIENT] !== undefined) (n.pppoeClient ||= {})[p] = ifc[PPPOE_CLIENT];
    if (ifc[DIALER]) {
      (n.dialers ||= {})[p] = clone(ifc[DIALER]);
      if (ifc["openpacketrouter:negotiated"]) (n.ifaces ||= {})[p] = "negotiated";
    }
    if (ifc[PPPOE_SERVER]) (n.pppoeServer ||= {})[p] = clone(ifc[PPPOE_SERVER]);
    if (ifc[PPP_AUTH] && Object.keys(ifc[PPP_AUTH]).length) (n.ppp ||= {})[p] = clone(ifc[PPP_AUTH]);
  }
}

const authLines = h => [
  ...(h.chap?.hostname ? [` ppp chap hostname ${h.chap.hostname}`] : []),
  ...(h.chap?.password ? [` ppp chap password ${h.chap.password}`] : []),
  ...(h.pap ? [` ppp pap sent-username ${h.pap.username} password ${h.pap.password}`] : []),
];

/** The lines these settings add to an interface's block in the configuration. */
export function wanLines(ifc) {
  const d = ifc[DIALER], s = ifc[PPPOE_SERVER], a = ifc[PPP_AUTH], pool = ifc[PPPOE_CLIENT], out = [];
  if (pool !== undefined) out.push(" pppoe enable", ...(pool ? [` pppoe-client dial-pool-number ${pool}`] : []));
  if (d) out.push(...(ifc["openpacketrouter:negotiated"] ? [" ip address negotiated"] : []), ...(d.mtu !== undefined ? [` mtu ${d.mtu}`] : []),
    ...(d.ppp ? [" encapsulation ppp"] : []), ...(d.callin ? [` ppp authentication ${d.callin} callin`] : []), ...(d.pool !== undefined ? [` dialer pool ${d.pool}`] : []), ...authLines(d));
  if (a) out.push(...(a.authentication ? [` ppp authentication ${a.authentication}`] : []), ...authLines(a));
  if (s) out.push(...(s.address ? [` pppoe-server address ${s.address} pool ${s.pool[0]} ${s.pool[1]}`] : []), ...(s.auth ? [` pppoe-server authentication ${s.auth}`] : []),
    ...Object.entries(s.users || {}).map(([u, p]) => ` pppoe-server user ${u} password ${p}`));
  return out;
}

export const WAN_SHOWS = {
  "show.pppoe": ctx => {
    const rows = ctx.state().pppoe || [];
    if (!rows.length) return {json: rows, text: "No PPPoE sessions on this device."};
    const text = rows.map(r => [`${r.interface} over ${r.over ?? "no port"}: ${r.state === "up" ? "up" : r.state === "down" ? "down" : "connecting"}`,
      ...(r.session !== null ? [`  Session ${r.session}`] : []),
      ...(r.address ? [`  Address ${r.address}${r.peer ? `, the other end ${r.peer}` : ""}`] : []),
      ...(r.user ? [`  Signed in as ${r.user}`] : []),
      ...(r.mtu ? [`  MTU ${r.mtu} bytes`] : []),
      ...(r.reason ? [`  Why: ${r.reason}`] : [])].join("\n")).join("\n");
    return {json: rows, text};
  },
};
