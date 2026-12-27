// FRRouting backend (renderer stub): the routing part of a model as frr.conf text, for `vtysh -f`.
// Today: interface addresses and static routes. RIP and OSPF are added with their commands (see docs/cli-design.md).
// Written from the model; no FRRouting code or text is used.

import {addr6} from "../engine-modules.js";
import {networkOf, ipToInt} from "../types.js";

/** A network statement as FRR wants it: address/length (the wildcard is the inverse mask; a bare address covers its classful network). */
const eigrpPrefix = n => { const a = ipToInt(n.network) >>> 24; return `${n.network}/${n.wildcard ? 32 - Math.log2(1 + ipToInt(n.wildcard)) : a < 128 ? 8 : a < 192 ? 16 : 24}`; };
import {exportInterfaces} from "./subinterfaces.js";
import * as M from "../model.js";

function ospfIfLines(oi) {
  if (!oi) return [];
  const c = oi.config, t = oi.timers.config, l = [];
  if (c["network-type"]) l.push(` ip ospf network ${c["network-type"] === "POINT_TO_POINT_NETWORK" ? "point-to-point" : "broadcast"}`);
  if (c.authentication) l.push(" ip ospf authentication"+({md5:" message-digest",simple:"",null:" null"})[c.authentication]);
  if (c.authenticationKey) l.push(" ip ospf authentication-key "+c.authenticationKey);
  for (const [id,key] of Object.entries(c.messageDigestKeys || {})) l.push(` ip ospf message-digest-key ${id} md5 ${key}`);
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
  ({model, ports} = exportInterfaces(model, ports, out, "!"));
  // zebra's `bandwidth` is in kbit/s and accepts at most 100000; ospfd with a 100 Mb/s reference costs every link at or above that rate 1, as the engine does
  const og = M.ospf(model), reference = og?.global.config["openpacketrouter:reference-bandwidth"];
  const ospfNets = (og?.["openpacketrouter:networks"] || []).map(e => typeof e === "string" ? {network: e} : e);
  const prefixCovers = (prefix, ip) => {
    const [network, len] = prefix.split("/");
    return len !== undefined && networkOf(network, +len) === networkOf(ip, +len);
  };
  const ospfAddresses = ports.flatMap(port => M.addressesOf(M.iface(model, port, false) || {}));
  // FRR network statements also check the interface mask. Use interface areas
  // when the classic match relies on a narrower prefix than the interface has.
  const ospfPerInterface = ospfAddresses.some(a => ospfNets.some(e =>
    prefixCovers(e.network, a.ip) && +e.network.split("/")[1] > a.prefixLength));
  const rip = M.services(model).rip, ripng = M.services(model).ripng, bgp = M.services(model).bgp, eigrp = M.services(model).eigrp;
  for (const p of ports) {
    const ifc = M.iface(model, p, false); if (!ifc) continue;
    const addrs = M.addressesOf(ifc), addrs6 = M.addressesOf6(ifc);
    const oi = M.ospfIf(model, p, false);
    if (!addrs.length && !addrs6.length && ifc.config.enabled !== false && !oi && !M.hasLinkLocal6(ifc) && !M.advertisement(model, p)) continue;
    const areas = ospfPerInterface ? addrs.flatMap(a => {
      const match = ospfNets.find(e => e.network === p || prefixCovers(e.network, a.ip));
      return match ? [" ip ospf area " + (match.area ?? 0) + " " + a.ip] : [];
    }) : [];
    const ra = M.advertisement(model, p);
    if (ra) areas.push(" no ipv6 nd suppress-ra", ` ipv6 nd ra-interval ${ra.interval}`, ` ipv6 nd ra-lifetime ${ra.routerLifetime}`,
      ...[ra.prefix, ra.extraPrefix].filter(Boolean).map(prefix => ` ipv6 nd prefix ${prefix} ${ra.validLifetime} ${ra.preferredLifetime}${!addr6.autonomousPrefix(ra, prefix) ? " no-autoconfig" : ""}`),
      ...(ra.managed ? [" ipv6 nd managed-config-flag"] : []), ...(ra.other ? [" ipv6 nd other-config-flag"] : []));
    out.push(`interface ${p}`, ...M.allAddressesOf(ifc).map(a => ` ip address ${a.ip}/${a.prefixLength}`), ...addrs6.map(a => ` ipv6 address ${a.ip}/${a.prefixLength}`), ...(M.linkLocal6(ifc) ? [` ipv6 address ${M.linkLocal6(ifc)}/64`] : []), ...(ifc.config.enabled === false ? [" shutdown"] : []), ...(og && reference !== 0 && oi?.config.metric === undefined && addrs.length ? [" bandwidth " + Math.min(100000, ifc["openpacketrouter:bandwidth"] ?? (ifc["openpacketrouter:ethernet"]?.speed ?? 1000) * 1000)] : []), ...ospfIfLines(oi), ...areas, ...(rip && rip.splitHorizon && RIP_SPLIT[rip.splitHorizon] ? [RIP_SPLIT[rip.splitHorizon]] : []), ...(ripng && addrs6.length && ripng.splitHorizon && RIPNG_SPLIT[ripng.splitHorizon] ? [RIPNG_SPLIT[ripng.splitHorizon]] : []), "exit", "!");
  }
  if ((og || rip || eigrp) && ports.some(p => M.secondariesOf(M.iface(model, p, false)).length))
    out.push("! Secondary addresses are written above. FRRouting may run a routing protocol from them too; this lab only advertises their networks.", "!");
  for (const r of M.staticList(model)) out.push(`ip route ${r.prefix} ${r.nextHop}${r.interface !== undefined ? " " + r.interface : ""}${r.distance !== undefined ? " " + r.distance : ""}`);
  for (const r of M.staticList6(model)) out.push(`ipv6 route ${r.prefix} ${[r.nextHop, r.interface].filter(Boolean).join(" ")}${r.distance ? " " + r.distance : ""}`);
  if (og && og["openpacketrouter:networks"].length) {
    out.push("router ospf");
    if (og.global.config.maximumPaths) out.push(" maximum-paths "+og.global.config.maximumPaths);
    for (const [a,c] of Object.entries(og.global.config.areas || {})) {
      if (c.type === "stub") out.push(" area "+a+" stub"+(c.noSummary ? " no-summary" : ""));
      if (c.authentication) out.push(" area "+a+" authentication"+(c.authentication === "md5" ? " message-digest" : ""));
    }

    if (og.global.config["router-id"]) out.push(` ospf router-id ${og.global.config["router-id"]}`);
    if (reference) out.push(" auto-cost reference-bandwidth " + reference);
    const def = og.global.config["openpacketrouter:default-originate"];
    if (def) out.push(" default-information originate" + (def === "always" ? " always" : ""));
    // passive ports first: ospfd starts a port when it reads the network line, and would send one Hello on a port not yet passive
    for (const [p, e] of Object.entries(og.areas.area["0"].interfaces.interface)) if (e.config.passive) out.push(` passive-interface ${p}`);
    for (const e of ospfPerInterface ? [] : og["openpacketrouter:networks"]) {
      const x = typeof e === "object" ? e.network : e, area = typeof e === "object" ? e.area ?? 0 : 0;
      if (/^\d+\./.test(x)) { out.push(` network ${x} area ${area}`); continue; }       // a prefix: its own network
      const ifc = M.iface(model, x, false);
      for (const a of ifc ? M.addressesOf(ifc) : []) out.push(` network ${networkOf(a.ip, a.prefixLength)}/${a.prefixLength} area ${area}`);
    }
    for (const r of og["openpacketrouter:ranges"] || []) out.push(` area ${r.area} range ${r.network}${r.notAdvertise ? " not-advertise" : ""}`);
    for (const r of og["openpacketrouter:redistribute"] || []) out.push(` redistribute ${r.source} metric ${r.metric ?? 20} metric-type ${r.metricType ?? 2}`);   // ospfd's own defaults, written out
    out.push("exit");
  }
  if (rip) {   // `triggered: false` is a teaching switch of the engine; ripd has no such setting, so it is not rendered
    out.push("router rip", " version " + (rip.version ?? 2));
    if (rip.timers) out.push(` timers basic ${rip.timers.update} ${rip.timers.timeout} ${rip.timers.garbage}`);
    for (const n of rip.networks) out.push(` network ${n}`);
    for (const i of rip.passive || []) out.push(` passive-interface ${i}`);
    out.push("exit");
  }
  if (ripng) {   // `triggered: false` is a teaching switch of the engine; ripngd has no such setting, so it is not rendered
    out.push("router ripng");
    if (ripng.timers) out.push(` timers basic ${ripng.timers.update} ${ripng.timers.timeout} ${ripng.timers.garbage}`);
    for (const n of ripng.networks) out.push(` network ${n}`);
    for (const i of ripng.passive || []) out.push(` passive-interface ${i}`);
    out.push("exit");
  }
  if (eigrp) {   // FRR's eigrpd: classic router eigrp with network PREFIX; it has no auto-summary, hello or hold settings per interface
    out.push(`router eigrp ${eigrp.asn}`);
    if (eigrp.routerId) out.push(` eigrp router-id ${eigrp.routerId}`);
    for (const n of eigrp.networks) out.push(` network ${eigrpPrefix(n)}`);
    for (const i of eigrp.passive || []) out.push(` passive-interface ${i}`);
    if (eigrp.k) out.push(` metric weights 0 ${eigrp.k.join(" ")}`);
    if (eigrp.variance !== undefined) out.push(` variance ${eigrp.variance}`);
    if (eigrp.maximumPaths !== undefined) out.push(` maximum-paths ${eigrp.maximumPaths}`);
    for (const r of eigrp.redistribute || []) { const m = r.metric || eigrp.defaultMetric; out.push(` redistribute ${r.source}${m ? ` metric ${m.join(" ")}` : ""}`); }
    out.push("exit");
  }
  if (bgp) {   // neighbor ... local-preference is a short form of an inbound route-map that sets it; neighbor ... med is an outbound route-map that sets the metric
    // route maps first: one defined after `router bgp` makes bgpd re-evaluate its sessions
    for (const v of [...new Set(bgp.neighbors.filter(x => x.localPref !== undefined).map(x => x.localPref))].sort((a, b) => a - b)) out.push(`route-map LP${v} permit 10`, ` set local-preference ${v}`, "exit");
    for (const v of [...new Set(bgp.neighbors.filter(x => x.med !== undefined).map(x => x.med))].sort((a, b) => a - b)) out.push(`route-map MED${v} permit 10`, ` set metric ${v}`, "exit");
    const t = bgp.timers || {};
    out.push(`router bgp ${bgp.asn}`);
    if (bgp.routerId) out.push(` bgp router-id ${bgp.routerId}`);
    out.push(" no bgp ebgp-requires-policy");
    if (t.keepalive !== undefined) out.push(` timers bgp ${t.keepalive} ${t.hold}`);
    for (const x of bgp.neighbors) {
      out.push(` neighbor ${x.ip} remote-as ${x.remoteAs}`);
      if (t.connect !== undefined) out.push(` neighbor ${x.ip} timers connect ${t.connect}`);
      if (x.ebgpMultihop) out.push(` neighbor ${x.ip} ebgp-multihop ${x.ebgpMultihop}`);
      if (x.updateSource) out.push(` neighbor ${x.ip} update-source ${x.updateSource}`);
      if (x.passive) out.push(` neighbor ${x.ip} passive`);
    }
    out.push(" address-family ipv4 unicast");
    for (const n of bgp.networks) out.push(`  network ${n}`);
    for (const x of bgp.neighbors) {
      if (x.nextHopSelf) out.push(`  neighbor ${x.ip} next-hop-self`);
      if (x.localPref !== undefined) out.push(`  neighbor ${x.ip} route-map LP${x.localPref} in`);
      if (x.med !== undefined) out.push(`  neighbor ${x.ip} route-map MED${x.med} out`);
    }
    out.push(" exit-address-family", "exit");
  }
  out.push("!", "end");
  return out.join("\n");
}

export function frrBackend(source) {
  return {name: "frr", render: device => frrConfig(source.getConfig(device), {ports: source.ports(device)})};
}
