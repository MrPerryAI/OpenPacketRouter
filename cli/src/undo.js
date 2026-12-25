// Undo and "default" forms: `no ...` handlers that need more than deleting one key, `no interface`, `default interface`.
// Each undo returns the setting to what a device without that command has, and refuses (with the reason) when
// there is nothing to undo, as real gear complains about some of these.
import * as M from "./model.js";
import {management} from "./management.js";
import {aclEndpoint} from "./types.js";
import {removeAt, typedRule} from "./aclseq.js";
import {TUNNEL, dropTunnelRoutes} from "./tunnel.js";
import {isDialerName, dropDialerUses} from "./wan.js";

const need = (cond, msg) => { if (!cond) throw new Error(msg); };
const mgmt = model => model["openpacketrouter:management"];

/** The rule a firewall zone-policy line makes (SRC and DST as any, address or prefix, with :PORT). */
export function aclRule(src, dst, type, leaf) {
  const [action, shape] = leaf.split("/"), proto = shape.split("-")[0];
  const s = aclEndpoint(src), d = aclEndpoint(dst);
  need(proto === "tcp" || proto === "udp" || (s.port === undefined && d.port === undefined), "Ports (:PORT) only work with tcp and udp");
  return {action, ...(proto !== "ip" ? {proto} : {}), ...(s.addr ? {src: s.addr} : {}), ...(d.addr ? {dst: d.addr} : {}),
    ...(s.port !== undefined ? {sport: s.port} : {}), ...(d.port !== undefined ? {dport: d.port} : {}),
    ...(shape === "icmp-type" ? {icmpType: +type} : {}), ...(shape === "tcp-est" ? {established: true} : {})};
}
const logical = name => /^(vlan\d+|Po\d+|lo\d*|loopback\d*|Tunnel\d+|Dialer\d+|.+\.\d+)$/i.test(name);

/** Forget everything configured on one interface except what the hardware gives it (its media), and every table keyed by its name. */
function resetInterface(model, name) {
  const all = M.interfaces(model), ifc = all[name];
  if (!ifc) return;
  const lag = M.lagOf(ifc), media = ifc["openpacketrouter:media"];
  all[name] = {config: {name, enabled: true}, ...(media ? {"openpacketrouter:media": media} : {}), ...(ifc[TUNNEL] ? {[TUNNEL]: {}} : {})};
  if (lag && !Object.values(all).some(i => M.lagOf(i) === lag)) { delete all[lag]; if (model.lacp) delete model.lacp.interfaces.interface[lag]; }
  delete model.stp?.interfaces?.interface?.[name];
  delete model["relay-agent"]?.dhcp?.interfaces?.interface?.[name];
  if (model.lacp) delete model.lacp.interfaces.interface[name];
  M.forgetOspfInterface(model, name);
  const ospf = M.ospf(model);   // `ip ospf N area A` on this interface
  if (ospf) ospf["openpacketrouter:networks"] = ospf["openpacketrouter:networks"].filter(n => (n.network ?? n) !== name);
  const s = M.services(model);
  if (s.hsrp) { s.hsrp = s.hsrp.filter(g => g.iface !== name); if (!s.hsrp.length) delete s.hsrp; }
  if (s.hsrpVersion) { delete s.hsrpVersion[name]; if (!Object.keys(s.hsrpVersion).length) delete s.hsrpVersion; }
  if (s.vrrp) { s.vrrp = s.vrrp.filter(g => g.iface !== name); if (!s.vrrp.length) delete s.vrrp; }
  for (const key of ["rip", "ripng"]) if (s[key]?.passive) { s[key].passive = s[key].passive.filter(x => x !== name); if (!s[key].passive.length) delete s[key].passive; }
}

export const UNDO_HANDLERS = {
  // The factory label of a kind: a router is "Router", a switch is "Switch"; a host or server has no factory label, it shows its device name.
  "undo.hostname": ctx => { ctx.model.system.config.hostname = ctx.kind === "router" ? "Router" : ctx.kind === "switch" ? "Switch" : ctx.device; },
  "undo.enable": ({model}, args, kind) => {
    const e = mgmt(model)?.enable; need(e?.[kind], `There is no enable ${kind} to remove`);
    delete e[kind]; if (!Object.keys(e).length) delete mgmt(model).enable;
  },
  "undo.user": ({model}, [name]) => {
    const u = mgmt(model)?.users; need(u && Object.hasOwn(u, name), `There is no local user ${name}`);
    delete u[name]; if (!Object.keys(u).length) delete mgmt(model).users;
    const levels = mgmt(model).privileges;
    if (levels) { delete levels[name]; if (!Object.keys(levels).length) delete mgmt(model).privileges; }
  },
  // Removing the domain name also drops the SSH key that was bound to it: a key made for host.domain is no longer valid without it.
  "undo.domain": ({model}, [name]) => { const m = management(model); need(!name || name.toLowerCase() === m.domainName, "That domain name is not set"); need(m.domainName, "No domain name is set"); delete m.domainName; delete m.rsa; },
  "undo.zeroize": ({model}) => { const m = management(model); need(m.rsa, "There is no RSA key to remove"); delete mgmt(model).rsa; },
  "undo.ssh-version": ({model}) => { need(management(model).sshVersion, "No SSH version is set"); delete mgmt(model).sshVersion; },
  "undo.dhcp-network": (ctx) => {
    const p = ctx.s.pool && M.services(ctx.model)["dhcp-server"]?.pools[ctx.s.pool]; need(p, "No DHCP pool selected");
    need(p.range, "This pool has no network"); delete p.range; delete p.netmask;
  },
  "undo.passive-default": (ctx, args, proto) => {
    if (proto === "ospf") {
      const o = M.ospf(ctx.model); need(o, "OSPF is not running");
      for (const ifc of Object.values(o.areas.area["0"].interfaces.interface)) delete ifc.config.passive;
      return;
    }
    const r = M.services(ctx.model)[proto]; need(r, "Not in routing configuration");
    delete r.passive;
  },
  "undo.acl-ios": (ctx, [match], leaf) => {
    const list = M.services(ctx.model).acl?.lists[ctx.s.acl] || [];
    // a rule written by its text matches whatever number it has, with or without log
    const text = ({seq, log, ...r}) => JSON.stringify(r);
    const rule = text(typedRule(ctx, match, leaf)), at = list.findIndex(r => text(r) === rule);
    need(at >= 0, "No rule like that in this list");
    removeAt(list, at);
  },
  "interface.delete": (ctx, [name]) => {
    need(logical(name), `${name} is a physical port and cannot be deleted. "default interface ${name}" clears its settings instead.`);
    const all = M.interfaces(ctx.model); need(all[name], `${name} is not configured`);
    if (/^Loopback\d+$/.test(name)) {
      const svc = M.services(ctx.model);
      for (const peer of svc.bgp?.neighbors || []) if (peer.updateSource === name) delete peer.updateSource;
      for (const iface of Object.values(all)) if (iface[TUNNEL]?.source === name) delete iface[TUNNEL].source;
      delete svc.ospf6?.interfaces?.[name];
      for (const [p, k] of [[svc.eigrp, "passive"], [svc.eigrp, "noPassive"], [svc.ospf6, "passive"]]) if (Array.isArray(p?.[k])) {
        p[k] = p[k].filter(x => x !== name);
        if (!p[k].length) delete p[k];
      }
      dropDialerUses(ctx.model, name);
    }
    if (all[name][TUNNEL]) dropTunnelRoutes(ctx.model, name);
    const used = isDialerName(name) ? dropDialerUses(ctx.model, name) : null;
    for (const ifc of Object.values(all)) if (M.lagOf(ifc) === name) M.clearLag(ifc);
    if (M.isLagName(name)) {   // fixed MAC entries on a port-channel go with it
      const fdb = M.fdb(ctx.model), rest = (fdb["openpacketrouter:static"] || []).filter(e => e.port !== name);
      if (rest.length) fdb["openpacketrouter:static"] = rest; else delete fdb["openpacketrouter:static"];
    }
    resetInterface(ctx.model, name); delete all[name];
    if (ctx.s.iface === name) ctx.s.iface = null;
    // a mirroring session that reads this interface would name something that is gone
    const read = Object.entries(M.monitor(ctx.model, false)).filter(([, s]) => name in s.sources);
    for (const [, s] of read) delete s.sources[name];
    const notes = [used, read.length ? `${name} is no longer a source of monitor session ${read.map(([n]) => n).join(", ")}` : null].filter(Boolean);
    if (notes.length) return {out: notes.join("\n")};
  },
  "interface.default": (ctx, [name]) => {
    M.iface(ctx.model, name);
    const used = isDialerName(name) ? dropDialerUses(ctx.model, name) : null;
    resetInterface(ctx.model, name);
    if (used) return {out: used};
  },
};
