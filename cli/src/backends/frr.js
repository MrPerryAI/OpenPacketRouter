// FRRouting backend (renderer stub): the routing part of a model as frr.conf text, for `vtysh -f`.
// Today: interface addresses and static routes. RIP and OSPF are added with their commands (see docs/cli-design.md).
// Written from the model; no FRRouting code or text is used.

import * as M from "../model.js";

const netOf = (ip, len) => { const n = ip.split(".").reduce((a, o) => a * 256 + +o, 0), size = 2 ** (32 - len), b = Math.floor(n / size) * size;
  return [24, 16, 8, 0].map(s => Math.floor(b / 2 ** s) % 256).join("."); };
/** One interface of the spec's ospf6 block as ospf6d lines. The engine's cost default is 10, so the cost is always written (ospf6d would derive one from the bandwidth). */
function ospf6IfLines(c) {
  if (!c) return [];
  const l = [" ipv6 ospf6 area 0.0.0.0", ` ipv6 ospf6 cost ${c.cost ?? 10}`];
  if (c.priority !== undefined) l.push(` ipv6 ospf6 priority ${c.priority}`);
  if (c.hello !== undefined) l.push(` ipv6 ospf6 hello-interval ${c.hello}`);
  if (c.dead !== undefined) l.push(` ipv6 ospf6 dead-interval ${c.dead}`);
  if (c.retransmit !== undefined) l.push(` ipv6 ospf6 retransmit-interval ${c.retransmit}`);
  if (c.passive) l.push(" ipv6 ospf6 passive");
  return l;
}
function ospfIfLines(oi) {
  if (!oi) return [];
  const c = oi.config, t = oi.timers.config, l = [];
  if (c["network-type"]) l.push(` ip ospf network ${c["network-type"] === "POINT_TO_POINT_NETWORK" ? "point-to-point" : "broadcast"}`);
  if (c.metric !== undefined) l.push(` ip ospf cost ${c.metric}`);
  if (c.priority !== undefined) l.push(` ip ospf priority ${c.priority}`);
  if (t["hello-interval"] !== undefined) l.push(` ip ospf hello-interval ${t["hello-interval"]}`);
  if (t["dead-interval"] !== undefined) l.push(` ip ospf dead-interval ${t["dead-interval"]}`);
  if (t["retransmission-interval"] !== undefined) l.push(` ip ospf retransmit-interval ${t["retransmission-interval"]}`);
  return l;
}

const RIPNG_SPLIT = {simple: " ipv6 ripng split-horizon", poisoned: " ipv6 ripng split-horizon poisoned-reverse", off: " no ipv6 ripng split-horizon"};
const RIP_SPLIT = {simple: " ip rip split-horizon", poisoned: " ip rip split-horizon poisoned-reverse", off: " no ip rip split-horizon"};

export function frrConfig(model, {ports = Object.keys(M.interfaces(model))} = {}) {
  const out = [`hostname ${M.hostname(model)}`, "!"];
  const rip = M.services(model).rip, ripng = M.services(model).ripng, o6 = M.services(model).ospf6;
  for (const p of ports) {
    const ifc = M.iface(model, p, false); if (!ifc) continue;
    const addrs = M.addressesOf(ifc), addrs6 = M.addressesOf6(ifc);
    const oi = M.ospfIf(model, p, false);
    if (!addrs.length && !addrs6.length && ifc.config.enabled !== false && !oi) continue;
    out.push(`interface ${p}`, ...addrs.map(a => ` ip address ${a.ip}/${a.prefixLength}`), ...addrs6.map(a => ` ipv6 address ${a.ip}/${a.prefixLength}`), ...(ifc.config.enabled === false ? [" shutdown"] : []), ...ospfIfLines(oi), ...ospf6IfLines(o6?.interfaces?.[p]), ...(rip && rip.splitHorizon && RIP_SPLIT[rip.splitHorizon] ? [RIP_SPLIT[rip.splitHorizon]] : []), ...(ripng && addrs6.length && ripng.splitHorizon && RIPNG_SPLIT[ripng.splitHorizon] ? [RIPNG_SPLIT[ripng.splitHorizon]] : []), "exit", "!");
  }
  for (const r of M.staticList(model)) out.push(`ip route ${r.prefix} ${r.nextHop}`);
  for (const r of M.staticList6(model)) out.push(`ipv6 route ${r.prefix} ${r.nextHop}`);
  const og = M.ospf(model);
  if (og && og["openpacketrouter:networks"].length) {
    out.push("router ospf");
    if (og.global.config["router-id"]) out.push(` ospf router-id ${og.global.config["router-id"]}`);
    for (const e of og["openpacketrouter:networks"]) {
      const x = typeof e === "object" ? e.network : e, area = typeof e === "object" ? e.area : "0";
      if (x.includes("/")) { out.push(` network ${x} area ${area}`); continue; }       // an interface name: its own network
      const ifc = M.iface(model, x, false);
      for (const a of ifc ? M.addressesOf(ifc) : []) out.push(` network ${netOf(a.ip, a.prefixLength)}/${a.prefixLength} area ${area}`);
    }
    for (const [p, e] of Object.entries(og.areas.area["0"].interfaces.interface)) if (e.config.passive) out.push(` passive-interface ${p}`);
    for (const r of og["openpacketrouter:ranges"] || []) out.push(` area ${r.area} range ${r.network}${r.notAdvertise ? " not-advertise" : ""}`);
    for (const r of og["openpacketrouter:redistribute"] || []) out.push(` redistribute ${r.source} metric ${r.metric ?? 20} metric-type ${r.metricType ?? 2}`);   // ospfd's own defaults, written out
    out.push("exit");
  }
  if (rip) {   // `triggered: false` is a teaching switch of the engine; ripd has no such setting, so it is not rendered
    out.push("router rip", " version 2");
    if (rip.timers) out.push(` timers basic ${rip.timers.update} ${rip.timers.timeout} ${rip.timers.garbage}`);
    for (const n of rip.networks) out.push(` network ${n}`);
    for (const i of rip.passive || []) out.push(` passive-interface ${i}`);
    out.push("exit");
  }
  if (o6) {
    out.push("router ospf6");
    if (o6.routerId) out.push(` ospf6 router-id ${o6.routerId}`);
    out.push("exit");
  }
  if (ripng) {   // `triggered: false` is a teaching switch of the engine; ripngd has no such setting, so it is not rendered
    out.push("router ripng");
    if (ripng.timers) out.push(` timers basic ${ripng.timers.update} ${ripng.timers.timeout} ${ripng.timers.garbage}`);
    for (const n of ripng.networks) out.push(` network ${n}`);
    for (const i of ripng.passive || []) out.push(` passive-interface ${i}`);
    out.push("exit");
  }
  out.push("!", "end");
  return out.join("\n");
}

export function frrBackend(source) {
  return {name: "frr", render: device => frrConfig(source.getConfig(device), {ports: source.ports(device)})};
}
