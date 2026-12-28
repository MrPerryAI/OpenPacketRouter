// show running-config: the commands that rebuild the model when replayed in configuration mode.
// cli/test/roundtrip.test.js replays this for every device of every spec in the repository.

import {isVtpClient, vtpDomainLines, vtpLines} from "./vtp.js";
import {TUNNEL, tunnelLines} from "./tunnel.js";
import {wanLines} from "./wan.js";
import {CRYPTO_MAP, cryptoLines} from "./ipsec.js";
import {wirelessLines} from "./wireless.js";
import {numberedRuleText, iosRuleText, isStandardList} from "./classic.js";
import {acl as aclMod, models} from "./engine-modules.js";
import * as M from "./model.js";
import {formatVlanList, networkOf, prefixToMask, ipToInt, intToIp, maskToPrefix} from "./types.js";

import {portSecurityLines} from "./portsec.js";
import {managementLines, managementLineSections} from "./management.js";
import {flowInterfaceLines, monitoringServiceLines} from "./monitoring.js";
import {igmpSwitchLines, igmpHostLines} from "./igmp.js";
import {qosGlobalLines, qosIfaceLines} from "./qos.js";
import {tacacsServiceLines} from "./aaa.js";
import {pvstGlobalLines, pvstIfaceLines} from "./pvst.js";
import {l2secGlobalLines, l2secIfaceLines} from "./l2sec.js";
import {firewallLines} from "./firewall.js";
import {webLines} from "./webservices.js";
import {poeLines, adapterLines} from "./poe.js";
import {dot1xIfaceLines, dot1xLines} from "./dot1x.js";
import {telephonyLines} from "./telephony.js";
import {iotLines} from "./iot.js";
import {layer2Config} from "./layer2.js";

const STP_GLOBAL = [["bridge-priority", "priority"], ["hello-time", "hello-time"], ["max-age", "max-age"],
  ["forwarding-delay", "forward-time"], ["openpacketrouter:bridge-address", "bridge-address"]];

/** Lines of configuration (no "!" separators); `ports` lists every interface to print, in order. */
/** An OSPF area as the commands write it: a number is dotted (256 is 0.0.1.0), an address stays as it is. */
const areaText = a => /^\d+$/.test(String(a)) ? [24, 16, 8, 0].map(b => (+a >>> b) & 255).join(".") : String(a);

/** RIP and RIPng timers and split horizon, as commands that rebuild exactly what is set (the three basic timers together, the others one by one). */
function ripTimerLines(t, split) {
  const out = [];
  if (t) {
    if (["update", "timeout", "garbage"].every(k => t[k] !== undefined)) out.push(` timers basic ${t.update} ${t.timeout} ${t.garbage}`);
    else for (const k of ["update", "timeout", "garbage"]) if (t[k] !== undefined) out.push(` timers ${k} ${t[k]}`);
    if (t.holdoff !== undefined) out.push(` timers holdoff ${t.holdoff}`);
  }
  if (split === "off") out.push(" no split-horizon"); else if (split === "poisoned") out.push(" split-horizon poisoned-reverse");   // "simple" is the default: nothing to say
  return out;
}

export function configLines(model, {kind, ports, forChecks = false}) {
  const out = [`hostname ${M.hostname(model)}`, "!", ...managementLines(model, forChecks), ...wirelessLines(model), ...adapterLines(model), ...dot1xLines(model)];
  const sw = kind === "switch";

  if (sw && M.fdb(model)["mac-aging-time"] !== undefined) out.push(`mac address-table aging-time ${M.fdb(model)["mac-aging-time"]}`, "!");
  if (sw && M.services(model).forwardLldp) out.push("lldp forward", "!");
  {   // a hardware model (engine/src/models.js) is fixed: a comment names it; its own autoMdix default is not a setting, a different choice is
    const hw = M.services(model).hardware, mdix = !!M.services(model).autoMdix;
    if (hw) out.splice(1, 0, `! hardware model ${hw.model} (fixed ports; not a command)`);
    if (hw ? mdix !== hw.autoMdix : mdix) out.push(mdix ? "mdix auto" : "no mdix auto", "!");
  }
  if (M.services(model).dad) out.push("ipv6 dad", "!");
  if (sw && M.services(model).ipRouting !== undefined) out.push(M.services(model).ipRouting ? "ip routing" : "no ip routing", "!");
  const snooping = sw ? [...(M.services(model).dhcpSnooping ? ["ip dhcp snooping"] : []), ...l2secGlobalLines(model)] : [];
  if (snooping.length) out.push(...snooping, "!");
  if (sw) out.push(...igmpSwitchLines(M.services(model).igmp));
  if (sw && M.services(model).errdisable) {
    const e = M.services(model).errdisable;
    for (const c of e.recovery || []) out.push(`errdisable recovery cause ${c}`);
    if (e.interval !== undefined) out.push(`errdisable recovery interval ${e.interval}`);
    out.push("!");
  }
  // A hardware switch boots with spanning tree on (engine/src/management.js factoryNode): only turning it off is printed. A generic switch has it off.
  if (sw && M.services(model).hardware && !M.stpEnabled(model)) out.push("no spanning-tree", "!");
  if (sw && M.stpEnabled(model)) {
    const stpStart = out.length;
    if (!M.services(model).hardware) out.push("spanning-tree");
    const g = M.stpGlobal(model);
    if (g["enabled-protocol"][0] === "RSTP") out.push("spanning-tree mode rstp");
    if (g["enabled-protocol"][0] === "PVST" && (forChecks || !M.services(model).hardware)) out.push("spanning-tree mode pvst");   // (a hardware switch boots in pvst: its default is not printed)
    if (g["enabled-protocol"][0] === "STP" && M.services(model).hardware) out.push("spanning-tree mode stp");
    if (g["enabled-protocol"][0] === "RAPID_PVST") out.push("spanning-tree mode rapid-pvst");
    for (const [leaf, word] of STP_GLOBAL) if (g[leaf] !== undefined) out.push(`spanning-tree ${word} ${g[leaf]}`);
    if (g["openpacketrouter:auto-edge"] === false) out.push("no spanning-tree auto-edge");
    out.push(...pvstGlobalLines(model));
    if (out.length > stpStart) out.push("!");
  }

  if (sw) {
    out.push(...vtpLines(model));
    const vl = M.vlans(model), ids = Object.keys(vl).sort((a, b) => a - b);
    // a VTP client's VLANs come from the server and cannot be typed there
    if (isVtpClient(model)) ids.length = 0;
    if (M.vlanDbExplicit(model) && !M.services(model).hardware && !isVtpClient(model)) out.push("vlan 1", "!");   // marks an explicit database (see vlans.js): a replay of the text makes it explicit too
    for (const id of ids) out.push(`vlan ${id}`, ...(vl[id].config?.name ? [` name ${vl[id].config.name}`] : []), ...(vl[id].config?.status === "SUSPENDED" ? [" state suspend"] : []), ...(vl[id].config?.["openpacketrouter:shutdown"] ? [" shutdown"] : []), "!");
    out.push(...vtpDomainLines(model));
  }

  const og = M.ospf(model);


  const nat = M.services(model).nat;
  if (nat) {
    for (const [k,v] of Object.entries(nat.timeouts || {})) out.push(`ip nat translation ${k === "timeout" ? k : k+"-timeout"} ${v}`);
    for (const [pn, pl] of Object.entries(nat.pools || {})) out.push(`ip nat pool ${pn} ${pl.start} ${pl.end} netmask ${prefixToMask(pl.prefix)}`);
    if (nat.overload && !nat.overload.acl) out.push(`ip nat inside source overload${nat.overload.src ? " " + nat.overload.src : ""}`);
    for (const s of nat.static || []) out.push(`ip nat inside source static ${s.proto ? `${s.proto} ${s.inside} ${s.insidePort !== undefined ? `${s.insidePort} ` : ""}${s.outside}${s.outsidePort !== undefined ? ` ${s.outsidePort}` : ""}` : `${s.inside} ${s.outside}`}`);
    out.push("!");
  }

  if (model.ipv6UnicastRouting !== undefined) out.push((model.ipv6UnicastRouting ? "" : "no ") + "ipv6 unicast-routing", "!");
  const o6 = M.services(model).ospf6;   // before the interfaces: their ospf6 lines need the process
  if (model.dhcpDisabled) out.push("no service dhcp", "!");
  if (model.lacpPriority) out.push("lacp system-priority " + model.lacpPriority, "!");
  if (model.channelBalance) out.push(`port-channel load-balance ${model.channelBalance}`, "!");
  if (o6) out.push(`ipv6 router ospf ${o6.processId ?? 1}`, ...(o6.routerId ? [` router-id ${o6.routerId}`] : []), ...(o6.defaultOriginate ? [" default-information originate" + (o6.defaultOriginate === "always" ? " always" : "")] : []), ...(o6.passive || []).map(p => ` passive-interface ${p}`), "!");
  out.push(...cryptoLines(model));   // before the interfaces that name a crypto map or profile
  if (kind === "router") out.push(...qosGlobalLines(model));   // before the interfaces that name a policy map
  // a switch's port-channels come first, as on real gear: reading the text back, each member then joins a channel that already has its settings
  const all = [...new Set([...ports, ...Object.keys(M.interfaces(model))])].filter(n => kind !== "switch" || !M.isLagName(n) || M.interfaces(model)[n]);
  const names = kind === "switch" ? [...all.filter(M.isLagName).sort((a, b) => a.slice(2) - b.slice(2)), ...all.filter(n => !M.isLagName(n))] : all;
  const hw = M.services(model).hardware;
  for (const name of names) {
    const ifc = M.iface(model, name, false);
    const start = out.length;
    out.push(`interface ${name.replace(/^Po(?=\d+$)/, "Port-channel")}`);
    if (ifc) {
      if (kind !== "switch" && /^.+\.\d+$/.test(name)) out.push(ifc["openpacketrouter:vlan"] === 0 ? " no encapsulation dot1q" : ` encapsulation dot1q ${ifc["openpacketrouter:vlan"] ?? name.split(".").pop()}${ifc.native ? " native" : ""}`);   // by default the VLAN is the number in the name; the line is what a student trained on IOS looks for
      if (ifc["openpacketrouter:routed"] && !/^Loopback/.test(name)) out.push(" no switchport");
      for (const a of M.secondariesOf(ifc)) out.push(` ip address ${a.ip} ${prefixToMask(a.prefixLength)} secondary`);   // further ones first, as devices list them
      for (const a of M.addressesOf(ifc)) out.push(` ip address ${a.ip} ${prefixToMask(a.prefixLength)}`);   // address and mask, as students type it
      if (M.dhcpClientOf(ifc)) out.push(" ip address dhcp");
      out.push(...tunnelLines(ifc), ...wanLines(ifc));
      if (ifc[CRYPTO_MAP]) out.push(` crypto map ${ifc[CRYPTO_MAP]}`);
      for (const a of M.addressesOf6(ifc)) out.push(` ipv6 address ${a.ip}/${a.prefixLength}`);
      if (M.ipv6Enabled(ifc)) out.push(" ipv6 enable");
      const linkLocal = M.linkLocal6(ifc);
      if (linkLocal) out.push(` ipv6 address ${linkLocal} link-local`);
      if (M.autoconfig6(ifc)) out.push(" ipv6 address autoconfig");
      const ra = M.raOf(ifc);
      if (ra) {
        if (ra.suppress) out.push(" ipv6 nd ra suppress");
        else if (ra.suppress === false) out.push(" no ipv6 nd ra suppress");
        if (ra.prefix) out.push(` ipv6 nd prefix ${ra.prefix}${ra.noAutoconfig ? " no-autoconfig" : ""}`);
        for (const [key, word] of [["managed", "managed-config-flag"], ["other", "other-config-flag"], ["autonomous", "autonomous"]])
          if (ra[key] !== undefined) out.push(` ${ra[key] ? "" : "no "}ipv6 nd ${word}`);
        for (const [cmd, key] of [["interval", "interval"], ["router-lifetime", "routerLifetime"], ["valid-lifetime", "validLifetime"], ["preferred-lifetime", "preferredLifetime"]]) if (ra[key] !== undefined) out.push(` ipv6 nd ${cmd} ${ra[key]}`);
      }
      const dhcp6 = ifc["openpacketrouter:dhcp6"];
      if (dhcp6?.mode === "client") out.push(" ipv6 dhcp client");
      if (dhcp6?.mode === "pool") out.push(` ipv6 dhcp server ${dhcp6.pool}`);
      if (dhcp6?.mode === "relay") out.push(` ipv6 dhcp relay destination ${dhcp6.destination}${dhcp6.out ? ` ${dhcp6.out}` : ""}`);
      if (dhcp6?.mode === "information") out.push(` ipv6 dhcp server information dns-server ${dhcp6.dns}`);
      if (dhcp6?.mode === "address") out.push(` ipv6 dhcp server address ${dhcp6.start} ${dhcp6.end} dns-server ${dhcp6.dns}`);
      // media comes after the address (a serial port needs its address before the spec can name it), then its serial settings
      if (ifc["openpacketrouter:media"]) out.push(` media ${ifc["openpacketrouter:media"]}`);
      if (ifc["openpacketrouter:clock-rate"] !== undefined) out.push(` clock rate ${ifc["openpacketrouter:clock-rate"]}`);
      if (ifc["openpacketrouter:bandwidth"] !== undefined) out.push(` bandwidth ${ifc["openpacketrouter:bandwidth"]}`);
      if (ifc["openpacketrouter:arp-timeout"] !== undefined) out.push(` arp timeout ${ifc["openpacketrouter:arp-timeout"]}`);
      if (ifc["openpacketrouter:encapsulation"]) out.push(` encapsulation ${ifc["openpacketrouter:encapsulation"]}`);
      for (const [key, value] of Object.entries(ifc["openpacketrouter:ethernet"] || {})) out.push(` ${key} ${value}`);
      for (const h of M.relayHelpers(model, name, false)) out.push(` ip helper-address ${h}`);
      if (ifc["openpacketrouter:dhcp-relay-trusted"]) out.push(" ip dhcp relay information trusted");
      if (M.lacpInterval(model, name, false)?.interval === "FAST") out.push(" lacp rate fast");
      if (ifc["openpacketrouter:dhcp-snooping-trust"]) out.push(" ip dhcp snooping trust");
      out.push(...l2secIfaceLines(ifc));
      const sv = M.switchedVlan(ifc, false), hwDefault = M.defaultPortMode(model) !== null;
      if (sv) {
        const mode = sv["interface-mode"];
        const dyn = mode === "DYNAMIC_AUTO" ? "dynamic auto" : mode === "DYNAMIC_DESIRABLE" ? "dynamic desirable" : null, bearing = hwDefault || dyn || sv["openpacketrouter:nonegotiate"];
        if (mode === "ACCESS") out.push(" switchport mode access"); else if (mode === "TRUNK") out.push(" switchport mode trunk"); else if (dyn) out.push(` switchport mode ${dyn}`);
        if (sv["access-vlan"] !== undefined && sv["access-vlan"] !== 1 && (mode !== "TRUNK" || bearing)) out.push(` switchport access vlan ${sv["access-vlan"]}`);
        if (sv["openpacketrouter:voice-vlan"] !== undefined) out.push(` switchport voice vlan ${sv["openpacketrouter:voice-vlan"]}`);
        const allowed = sv["trunk-vlans"];
        if (allowed && allowed.length < 4094 && (mode === "TRUNK" || bearing))   // the default (every VLAN) is not shown, as on real gear
          out.push(" switchport trunk allowed vlan " + (formatVlanList(allowed) || "none"));
        if (sv["native-vlan"] !== undefined && (mode === "TRUNK" || bearing)) out.push(` switchport trunk native vlan ${sv["native-vlan"]}`);
        if (sv["openpacketrouter:nonegotiate"]) out.push(" switchport nonegotiate");
      }
      if (ifc["openpacketrouter:channel-protocol"]) out.push(` channel-protocol ${ifc["openpacketrouter:channel-protocol"]}`);
      if (M.lagOf(ifc)) out.push(` channel-group ${M.lagOf(ifc).slice(2)} mode ${ifc["openpacketrouter:channel-mode"] ?? "active"}${ifc["openpacketrouter:channel-non-silent"] ? " non-silent" : ""}`);   // after the VLAN settings, so a matching port joins as itself
      for (const d of ["transmit","receive"]) if (ifc["lldp-"+d]) out.push(" no lldp "+d);
      if (ifc["openpacketrouter:cdp-disabled"] && (kind === "router" || kind === "switch")) out.push(" no cdp enable");
      const ps = ifc["openpacketrouter:port-security"];
      if (ps) out.push(...portSecurityLines(ps));
      out.push(...poeLines(ifc));
      out.push(...dot1xIfaceLines(ifc));
      const sc = ifc["openpacketrouter:storm-control"]?.broadcast;
      const opts = ifc.portOptions;
      if (opts?.protected) out.push(" switchport protected");
      if (opts?.linkType) out.push(" spanning-tree link-type " + opts.linkType);
      if (opts?.portPriority) out.push(" lacp port-priority " + opts.portPriority);
      if (opts?.action) out.push(" storm-control action " + opts.action);
      if (sc?.pps) out.push(" storm-control broadcast level pps " + sc.pps);
      else if (sc?.percent !== undefined) out.push(" storm-control broadcast level " + sc.percent);
      else if (sc) out.push(` storm-control broadcast rate ${sc.rate} burst ${sc.burst}`);
      const sp = M.stpPort(model, name, false);
      if (sp && sp.cost !== undefined) out.push(` spanning-tree cost ${sp.cost}`);
      if (sp && sp["port-priority"] !== undefined) out.push(` spanning-tree port-priority ${sp["port-priority"]}`);
      if (sp && sp["edge-port"] === "EDGE_ENABLE") out.push(" spanning-tree portfast");
      if (sp && sp["edge-port"] === "EDGE_DISABLE") out.push(" spanning-tree portfast disable");
      out.push(...pvstIfaceLines(model, name));
      if (sp && sp["openpacketrouter:bpdu-guard"]) out.push(" spanning-tree bpduguard enable");
      if (sp && sp["openpacketrouter:root-guard"]) out.push(" spanning-tree guard root");
      if (sp && sp["openpacketrouter:loop-guard"]) out.push(" spanning-tree guard loop");
      if (sp && sp["openpacketrouter:loop-guard"] === false) out.push(" spanning-tree guard none");
      if (ifc["openpacketrouter:nat"]) out.push(` ip nat ${ifc["openpacketrouter:nat"]}`);
      if (ifc["openpacketrouter:zone"]) out.push(` zone ${ifc["openpacketrouter:zone"]}`);
      out.push(...flowInterfaceLines(model, name));
      for (const d of ["in", "out"]) if (ifc["openpacketrouter:acl6"]?.[d]) out.push(` ipv6 traffic-filter ${ifc["openpacketrouter:acl6"][d]} ${d}`);
      for (const d of ["in", "out"]) if (ifc["openpacketrouter:acl"]?.[d]) out.push(` ip access-group ${ifc["openpacketrouter:acl"][d]} ${d}`);
      out.push(...qosIfaceLines(ifc));
      const eo = ifc["openpacketrouter:eigrp"];
      if (eo?.hello !== undefined && M.services(model).eigrp?.mode !== "named") out.push(` ip hello-interval eigrp ${eo.asn} ${eo.hello}`);   // in named mode they sit under af-interface
      if (eo?.hold !== undefined && M.services(model).eigrp?.mode !== "named") out.push(` ip hold-time eigrp ${eo.asn} ${eo.hold}`);
      { const sv = M.services(model); if (sv.hsrpVersion?.[name] === 2) out.push(" standby version 2");
        for (const g of (sv.hsrp || []).filter(x => x.iface === name)) {
          if (g.ip) out.push(` standby ${g.group} ip ${g.ip}`);
          if (g.priority !== undefined) out.push(` standby ${g.group} priority ${g.priority}`);
          if (g.preempt) out.push(g.preemptDelay ? ` standby ${g.group} preempt delay minimum ${g.preemptDelay}` : ` standby ${g.group} preempt`);
          if (g.hello !== undefined) out.push(` standby ${g.group} timers ${g.hello} ${g.hold ?? 10}`);
          for (const t of g.track || []) out.push(` standby ${g.group} track ${t.iface}${t.decrement !== undefined ? ` decrement ${t.decrement}` : ""}`);
          if (g.name) out.push(` standby ${g.group} name ${g.name}`);
        } }
      for (const g of (M.services(model).vrrp || []).filter(x => x.iface === name)) {
        if (g.ip) out.push(` vrrp ${g.vrid} address ${g.ip}`);
        if (g.priority !== undefined) out.push(` vrrp ${g.vrid} priority ${g.priority}`);
        if (g.interval !== undefined) out.push(` vrrp ${g.vrid} interval ${g.interval}`);
        if (g.preempt === false) out.push(` no vrrp ${g.vrid} preempt`);
        if (g.virtualMac) out.push(` vrrp ${g.vrid} virtual-mac`);
      }
      const oi = M.ospfInterfaces(model)[name];
      if (oi) {
        const c = oi.config, t = oi.timers.config;
        if (c["network-type"]) out.push(` ip ospf network ${c["network-type"] === "POINT_TO_POINT_NETWORK" ? "point-to-point" : "broadcast"}`);
        if (c.authentication) out.push(" ip ospf authentication"+({md5:" message-digest",simple:"",null:" null"})[c.authentication]);
        if (c.authenticationKey) out.push(" ip ospf authentication-key "+c.authenticationKey);
        const youngest = String(c.messageDigestYoungest);   // the newest key is listed last, so that pasting the lines gives the same order
        for (const [id,key] of Object.entries(c.messageDigestKeys || {}).sort(([a], [b]) => (a === youngest) - (b === youngest))) out.push(` ip ospf message-digest-key ${id} md5 ${key}`);
        if (c.metric !== undefined) out.push(` ip ospf cost ${c.metric}`);
        if (c.priority !== undefined) out.push(` ip ospf priority ${c.priority}`);
        if (t["hello-interval"] !== undefined) out.push(` ip ospf hello-interval ${t["hello-interval"]}`);
        if (t["dead-interval"] !== undefined) out.push(` ip ospf dead-interval ${t["dead-interval"]}`);
        if (t["retransmission-interval"] !== undefined) out.push(` ip ospf retransmit-interval ${t["retransmission-interval"]}`);
      }
      const o6i = M.services(model).ospf6?.interfaces?.[name];
      if (o6i) {
        out.push(` ipv6 ospf ${M.services(model).ospf6.processId ?? 1} area 0`);
        for (const [leaf, kw] of [["cost", "cost"], ["priority", "priority"], ["hello", "hello-interval"], ["dead", "dead-interval"], ["retransmit", "retransmit-interval"]]) if (o6i[leaf] !== undefined) out.push(` ipv6 ospf ${kw} ${o6i[leaf]}`);
      }
      const sh = ifc["openpacketrouter:shaper"];
      if (sh) out.push(` shape rate ${sh.rate} burst ${sh.burst} limit ${sh.limit}`);
      if (ifc["openpacketrouter:delay"] !== undefined) out.push(` delay ${ifc["openpacketrouter:delay"]}`);
      const ls = ifc["openpacketrouter:loss"];
      if (ls) out.push(` loss pattern ${ls.toBad} ${ls.toGood} ${ls.inBad} ${ls.inGood}`);
      if (ifc.config.description) out.push(` description ${ifc.config.description}`);   // after the settings that create a logical interface (an SVI, a port-channel), so replaying finds it
      if (ifc.config.enabled === false) out.push(" shutdown");
      else if (sw && name === "vlan1" && ports.includes(name) && !M.addressesOf(ifc).length && !M.dhcpClientOf(ifc)) out.push(" no shutdown");   // VLAN 1 starts shut down
      else if (hw && kind === "router" && !sw && !/^.+\.\d+$/.test(name) && ports.includes(name) && !ifc[TUNNEL]) out.push(" no shutdown");   // a router's own ports boot shut: an enabled one says so
    }
    if (sw && name === "vlan1" && !ports.includes(name) && out.length === start + 1) { out.pop(); continue; }
    // A fixed port nobody configured still prints, as bare `interface NAME` (a router's boots with `shutdown`), as on real gear.
    out.push("!");
  }

  // after the interfaces: an entry may name a port-channel they create
  const fixed = sw && M.fdb(model)["openpacketrouter:static"];
  if (fixed?.length) out.push(...fixed.map(e => `mac address-table static ${e.mac} vlan ${e.vlan} interface ${e.port}`), "!");
  if (og) {
    out.push(`router ospf${og.global.config["openpacketrouter:process-id"] !== undefined ? " " + og.global.config["openpacketrouter:process-id"] : ""}`);
    if (og.global.config["router-id"]) out.push(` router-id ${og.global.config["router-id"]}`);
    const def = og.global.config["openpacketrouter:default-originate"];
    if (og.global.config.maximumPaths) out.push(" maximum-paths "+og.global.config.maximumPaths);
    for (const [a,c] of Object.entries(og.global.config.areas || {})) {
      if (c.type === "stub") out.push(" area "+a+" stub"+(c.noSummary ? " no-summary" : ""));
      if (c.authentication) out.push(" area "+a+" authentication"+(c.authentication === "md5" ? " message-digest" : ""));
    }
    const ref = og.global.config["openpacketrouter:reference-bandwidth"];
    if (def) out.push(" default-information originate" + (def === "always" ? " always" : ""));
    if (ref !== undefined) out.push(" auto-cost reference-bandwidth " + ref);
    for (const item of og["openpacketrouter:networks"]) {
      const {network, area = 0} = typeof item === "string" ? {network: item} : item;
      const [address, bits] = network.split("/");
      const suffix = String(String(area).includes(".") ? ipToInt(area) : area);   // one number, however it was typed
      if (/^\d+\.\d+\.\d+\.\d+$/.test(address) && bits !== undefined) {
        const wildcard = prefixToMask(+bits).split(".").map(n => 255 - n).join(".");
        out.push(` network ${address} ${wildcard} area ${suffix}`);
      } else out.push(` network interface ${network}${suffix === "0" ? "" : " area " + suffix}`);
    }
    for (const [p, e] of Object.entries(og.areas.area["0"].interfaces.interface)) if (e.config.passive) out.push(` passive-interface ${p}`);
    for (const r of og["openpacketrouter:ranges"] || []) out.push(` area ${areaText(r.area)} range ${r.network}${r.notAdvertise ? " not-advertise" : ""}`);
    for (const r of og["openpacketrouter:redistribute"] || []) out.push(` redistribute ${r.source}${r.metric !== undefined ? ` metric ${r.metric}` : ""}${r.metricType !== undefined ? ` metric-type ${r.metricType}` : ""}`);
    out.push("!");
  }

  // Access lists come after the interfaces, routing and routes, as on real gear. An interface may name a list that does not exist yet
  // (it then permits everything until the list is created), so replaying this text in order works.
  const acls = M.services(model).acl;
  if (acls) for (const [name, rules] of Object.entries(acls.lists)) {
    // A list whose numbers are not the plain 10, 20, 30, ... (after `NN permit`, `no NN` or a resequence) is written as a block with its numbers,
    // which replays to the same list; a numbered list in that state uses the block form too.
    const seqs = aclMod.effectiveSeqs(rules) || [], plain = !rules.some(r => r.seq !== undefined) || seqs.every((n, i) => n === (i + 1) * 10);
    if (/^\d+$/.test(name) && plain) out.push(...(rules.length ? rules.map(r => `access-list ${name} ${numberedRuleText(name, r)}`) : [`access-list ${name}`]), "!");
    else {
      const standard = isStandardList(acls, name);
      out.push(`ip access-list ${standard ? "standard" : "extended"} ${name}`, ...rules.map((r, i) => ` ${plain ? "" : seqs[i] + " "}${r.remark !== undefined ? "remark " + r.remark : iosRuleText(r, standard)}`), "!");
    }
  }

  for (const [name, rules] of Object.entries(M.services(model).acl6?.lists || {})) {
    out.push(`ipv6 access-list ${name}`, ...rules.map(rule => ` ${rule.seq === undefined ? "" : rule.seq + " "}${ruleText6(rule)}`), "!");
  }
  for (const d of nat?.dynamic || []) out.push(`ip nat inside source list ${d.acl} pool ${d.pool}${d.overload ? " overload" : ""}`, "!");
  if (nat?.overload?.acl) out.push(`ip nat inside source list ${nat.overload.acl} interface ${nat.overload.interface} overload`, "!");
  out.push(...firewallLines(model));
  out.push(...webLines(model), ...iotLines(model));
  const routes = M.staticList(model);
  const l2 = models.isLayer2({kind, model: M.services(model).hardware?.model});   // it refuses `ip route`, so its gateway is written the way it is typed
  for (const r of routes) out.push(l2 && r.prefix === "0.0.0.0/0" ? `ip default-gateway ${r.nextHop}` : `ip route ${r.prefix.split("/")[0]} ${prefixToMask(+r.prefix.split("/")[1])} ${r.interface !== undefined ? r.interface + " " : ""}${r.nextHop}${r.distance !== undefined ? " " + r.distance : ""}${r.label ? " name " + r.label : ""}`);
  if (routes.length) out.push("!");
  const routes6 = M.staticList6(model);
  for (const r of routes6) out.push(`ipv6 route ${r.prefix} ${[r.interface, r.nextHop].filter(Boolean).join(" ")}${r.distance ? " " + r.distance : ""}`);
  if (routes6.length) out.push("!");

  const s = M.services(model);
  if (s.nameServer) out.push(`ip name-server ${s.nameServer}`, "!");
  if (s.dns) {
    if (s.dns.enabled) out.push("ip dns server");
    for (const [name, ip] of Object.entries(s.dns.hosts)) out.push(`ip host ${name} ${ip}`);
    for (const r of s.dns.records || []) out.push(`ip dns record ${r.name} ${r.type.toLowerCase()} ${r.priority !== undefined ? `${r.priority} ` : ""}${r.value}`);
    out.push("!");
  }
  for (const [low, high] of s.dhcpExcluded || []) out.push("ip dhcp excluded-address " + low + (low === high ? "" : " " + high));
  if (s.dhcpPing !== undefined) out.push("ip dhcp ping packets " + s.dhcpPing);
  if (s.dhcpRelayTrustAll) out.push("ip dhcp relay information trust-all");
  for (const [name, p] of Object.entries(s.dhcp6Pools || {})) {
    out.push(`ipv6 dhcp pool ${name}`);
    if (p.prefix) out.push(` address prefix ${p.prefix}`);
    if (p.dns) out.push(` dns-server ${p.dns}`);
    if (p.domain) out.push(` domain-name ${p.domain}`);
    out.push(" exit", "!");
  }
  if (s["dhcp-server"]) for (const [name, p] of Object.entries(s["dhcp-server"].pools)) {
    out.push(`ip dhcp pool ${name}`);
    // a pool for a network no interface is on (relayed, or typed before the address) gives its mask first, so the range can be typed back
    const away = p.netmask && p.range && !Object.values(M.interfaces(model)).flatMap(M.allAddressesOf)
      .some(a => networkOf(a.ip, a.prefixLength) === networkOf(p.range[0], a.prefixLength));
    const local = p.range && Object.values(M.interfaces(model)).flatMap(M.allAddressesOf)
      .find(a => networkOf(a.ip, a.prefixLength) === networkOf(p.range[0], a.prefixLength));
    const bits = p.netmask ? maskToPrefix(p.netmask) : local?.prefixLength;
    const start = p.range && bits != null ? ipToInt(networkOf(p.range[0], bits)) : null;
    const whole = start !== null && bits <= 30 && ipToInt(p.range[0]) === start + 1 && ipToInt(p.range[1]) === start + 2 ** (32 - bits) - 2;
    // Typing `network` gives a second or later pool its own mask, so one without a mask keeps the range form and pastes back unchanged.
    const first = name === Object.keys(s["dhcp-server"].pools)[0];
    if (whole && (p.netmask || first)) {
      out.push(` network ${intToIp(start)} ${prefixToMask(bits)}`);
      if (forChecks) out.push(` range ${p.range.join(" ")}`, ` netmask ${prefixToMask(bits)}`);
    } else {
      if (away) out.push(` netmask ${p.netmask}`);
      if (p.range) out.push(` range ${p.range[0]} ${p.range[1]}`);
      if (p.netmask && !away) out.push(` netmask ${p.netmask}`);
      if (forChecks && whole) out.push(` network ${intToIp(start)} ${prefixToMask(bits)}`);
    }
    if (p["default-router"]) out.push(` default-router ${p["default-router"]}`);
    if (p["dns-server"]) out.push(` dns-server ${p["dns-server"]}`);
    if (p.lease !== undefined) out.push(` lease ${p.lease}`);
    if (p.option150) out.push(` option 150 ip ${p.option150}`);
    if (p.domain) out.push(` domain-name ${p.domain}`);
    out.push("!");
  }
  out.push(...telephonyLines(model));
  if (s.ripng) {
    out.push("router ripng");
    for (const n of s.ripng.networks) out.push(` network ${n}`);
    for (const i of s.ripng.passive || []) out.push(` passive-interface ${i}`);
    out.push(...ripTimerLines(s.ripng.timers, s.ripng.splitHorizon));
    if (s.ripng.triggered === false) out.push(" no triggered-updates");
    out.push("!");
  }
  if (s.rip) {
    out.push("router rip", " version " + (s.rip.version ?? 2));
    for (const n of s.rip.networks) out.push(` network ${n}`);
    for (const i of s.rip.passive || []) out.push(` passive-interface ${i}`);
    out.push(...ripTimerLines(s.rip.timers, s.rip.splitHorizon));
    if (s.rip.triggered === false) out.push(" no triggered-updates");
    out.push("!");
  }
  if (s.eigrp && s.eigrp.mode === "named") {
    const e = s.eigrp, ifs = M.interfaces(model);
    const ospfId = M.ospf(model)?.global.config["openpacketrouter:process-id"] ?? 1, bgpAs = M.services(model).bgp?.asn ?? 1;
    const redistLines = pad => [...(e.defaultMetric ? [`${pad}default-metric ${e.defaultMetric.join(" ")}`] : []),
      ...(e.redistribute || []).map(r => `${pad}redistribute ${r.source}${r.source === "ospf" ? " " + ospfId : r.source === "bgp" ? " " + bgpAs : ""}${r.metric ? " metric " + r.metric.join(" ") : ""}`)];
    out.push(`router eigrp ${e.name}`);
    if (e.asn !== undefined) {
      out.push(` address-family ipv4 unicast autonomous-system ${e.asn}`);
      if (e.routerId) out.push(`  eigrp router-id ${e.routerId}`);
      for (const n of e.networks) out.push(n.wildcard ? `  network ${n.network} ${n.wildcard}` : `  network ${n.network}`);
      if (e.autoSummary) out.push("  auto-summary");
      if (e.passiveDefault) out.push("  af-interface default", "   passive-interface", "  exit-af-interface");
      const names = [...new Set([...(e.passive || []), ...(e.noPassive || []), ...Object.keys(ifs).filter(n => ifs[n]["openpacketrouter:eigrp"]?.asn === e.asn)])].sort();
      for (const i of names) {
        const o = ifs[i]?.["openpacketrouter:eigrp"]?.asn === e.asn ? ifs[i]["openpacketrouter:eigrp"] : {};
        out.push(`  af-interface ${i}`);
        if ((e.passive || []).includes(i)) out.push("   passive-interface");
        if ((e.noPassive || []).includes(i)) out.push("   no passive-interface");
        if (o.hello !== undefined) out.push(`   hello-interval ${o.hello}`);
        if (o.hold !== undefined) out.push(`   hold-time ${o.hold}`);
        out.push("  exit-af-interface");
      }
      if (e.variance !== undefined || e.maximumPaths !== undefined || e.k || e.redistribute || e.defaultMetric) {
        out.push("  topology base");
        out.push(...redistLines("   "));
        if (e.k) out.push(`   metric weights 0 ${e.k.join(" ")}`);
        if (e.variance !== undefined) out.push(`   variance ${e.variance}`);
        if (e.maximumPaths !== undefined) out.push(`   maximum-paths ${e.maximumPaths}`);
        out.push("  exit-af-topology");
      }
      out.push(" exit-address-family");
    }
    out.push("!");
  } else if (s.eigrp) {
    const e = s.eigrp;
    const ospfId = M.ospf(model)?.global.config["openpacketrouter:process-id"] ?? 1, bgpAs = M.services(model).bgp?.asn ?? 1;
    const redistLines = pad => [...(e.defaultMetric ? [`${pad}default-metric ${e.defaultMetric.join(" ")}`] : []),
      ...(e.redistribute || []).map(r => `${pad}redistribute ${r.source}${r.source === "ospf" ? " " + ospfId : r.source === "bgp" ? " " + bgpAs : ""}${r.metric ? " metric " + r.metric.join(" ") : ""}`)];
    out.push(`router eigrp ${e.asn}`);
    if (e.routerId) out.push(` eigrp router-id ${e.routerId}`);
    for (const n of e.networks) out.push(n.wildcard ? ` network ${n.network} ${n.wildcard}` : ` network ${n.network}`);
    if (e.passiveDefault) out.push(" passive-interface default");
    for (const i of e.passive || []) out.push(` passive-interface ${i}`);
    for (const i of e.noPassive || []) out.push(` no passive-interface ${i}`);
    if (e.autoSummary) out.push(" auto-summary");
    out.push(...redistLines(" "));
    if (e.k) out.push(` metric weights 0 ${e.k.join(" ")}`);
    if (e.variance !== undefined) out.push(` variance ${e.variance}`);
    if (e.maximumPaths !== undefined) out.push(` maximum-paths ${e.maximumPaths}`);
    out.push("!");
  }
  if (s.bgp) {
    const b = s.bgp, t = b.timers || {};
    out.push(`router bgp ${b.asn}`);
    if (b.routerId) out.push(` bgp router-id ${b.routerId}`);
    for (const x of b.neighbors) {
      out.push(` neighbor ${x.ip} remote-as ${x.remoteAs}`);
      if (x.ebgpMultihop) out.push(` neighbor ${x.ip} ebgp-multihop ${x.ebgpMultihop}`);
      if (x.updateSource) out.push(` neighbor ${x.ip} update-source ${x.updateSource}`);
      if (x.nextHopSelf) out.push(` neighbor ${x.ip} next-hop-self`);
      if (x.passive) out.push(` neighbor ${x.ip} passive`);
      if (x.localPref !== undefined) out.push(` neighbor ${x.ip} local-preference ${x.localPref}`);
      if (x.med !== undefined) out.push(` neighbor ${x.ip} med ${x.med}`);
    }
    for (const n of b.networks) {
      const [address, bits] = n.split("/");
      out.push(` network ${address} mask ${prefixToMask(+bits)}`);
    }
    if (t.keepalive !== undefined) out.push(` timers bgp ${t.keepalive} ${t.hold}`);
    if (t.connect !== undefined) out.push(` timers connect ${t.connect}`);
    out.push("!");
  }
  if (kind === "router" || kind === "switch") {   // CDP (cdp.js): a hardware-model device runs it unless told otherwise; any other only after `cdp run`
    const c = s.cdp, hw = !!s.hardware;
    if (hw && !c) out.push("no cdp run", "!");
    else if (!hw && c) out.push("cdp run", ...(c.timer !== undefined ? [`cdp timer ${c.timer}`] : []), ...(c.holdtime !== undefined ? [`cdp holdtime ${c.holdtime}`] : []), "!");
    else if (hw && c && (c.timer !== undefined || c.holdtime !== undefined)) out.push(...(c.timer !== undefined ? [`cdp timer ${c.timer}`] : []), ...(c.holdtime !== undefined ? [`cdp holdtime ${c.holdtime}`] : []), "!");
  }
  if (s.lldp) {
    out.push("lldp run");
    if (s.lldp.txInterval !== undefined) out.push(`lldp timer ${s.lldp.txInterval}`);
    if (s.lldp.holdMultiplier !== undefined) out.push(`lldp hold-multiplier ${s.lldp.holdMultiplier}`);
    if (typeof s.lldp.description === "string" && /^[^\s\r\n](?:[^\r\n]*[^\s\r\n])?$/.test(s.lldp.description)) out.push(`lldp description ${s.lldp.description}`);
    out.push("!");
  }
  if (s.tcp) { for (const [port, app] of Object.entries(s.tcp)) if (["echo", "discard", "quickack", "http", "https", "slow", "dialog"].includes(app)) out.push(`service tcp-${app} ${port}`); for (const [path, text] of Object.entries(s.http || {})) out.push(`http page ${path} ${encodeURIComponent(text)}`); out.push("!"); }
  if (s.certificate) out.push(`https certificate ${s.certificate}`, "!");
  for (const service of ["ftp", "mail"]) {
    const config = s[service];
    if (!config) continue;
    out.push(`service ${service}`);
    for (const [user, password] of Object.entries(config.users)) out.push(`${service} user ${user} ${password}`);
    for (const [user, list] of Object.entries(config.rights || {})) out.push(`ftp rights ${user} ${list.join(",") || "none"}`);
    for (const [name, file] of Object.entries(config.files || {})) out.push(`${service} file ${name} ${encodeURIComponent(JSON.stringify(file))}`);
  }
  if (s.tftp) {
    if (s.tftp.enabled !== false) out.push("service tftp");
    for (const [name, file] of Object.entries(s.tftp.files || {})) out.push(`tftp file ${name} ${encodeURIComponent(JSON.stringify(file))}`);
    if (s.tftp.enabled === false) out.push("no service tftp");
    out.push("!");
  }
  if (s.ntp) out.push(`ntp master ${s.ntp}`, "!");
  if (s.syslog) out.push("service syslog", "!");
  out.push(...monitoringServiceLines(s));
  out.push(...igmpHostLines(s));
  out.push(...tacacsServiceLines(s));
  // after the interfaces: a session may name a port-channel, which has to exist first
  if (sw) for (const [n, s] of Object.entries(M.monitor(model, false))) {
    if (s.destination) out.push(`monitor session ${n} destination interface ${s.destination}`);
    for (const [p, d] of Object.entries(s.sources)) out.push(`monitor session ${n} source interface ${p} ${d}`);
    out.push("!");
  }
  out.push(...managementLineSections(model), "end");
  return sw && models.isLayer2({kind: "switch", model: M.services(model).hardware?.model}) ? layer2Config(out) : out;
}

/** One access-list rule as a command: "permit tcp 10.1.0.0/24 10.2.0.10:80 established". */
export function ruleText(r) {
  const end = (a, p) => `${a ?? "any"}${p !== undefined ? ":" + p : ""}`;
  return [r.action, r.proto || "ip", end(r.src, r.sport), end(r.dst, r.dport), ...(r.icmpType !== undefined ? ["type", r.icmpType] : []), ...(r.established ? ["established"] : [])].join(" ");
}

export const runningConfig = (model, opts) => configLines(model, opts).join("\n");

/** The lines of a printed configuration that are about `port` or its subinterfaces, for a message that has to name them:
 *  [{line, under, own}]. `own`: it is in the port's own section. `under`: the other section a line sits in. A section's
 *  `shutdown` is not listed: every port that was never set has it. */
export function linesNaming(config, port) {
  const named = new RegExp(`(?<![\\w-])${port.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\d/])`);
  const out = [];
  let section = null, own = false;
  for (const raw of config.split("\n")) {
    const line = raw.trim();
    if (!/^\s/.test(raw)) {
      section = line;
      own = line.startsWith("interface ") && named.test(line);
      if (own && line !== `interface ${port}`) out.push({line, own});   // a subinterface has to go as well
      else if (!own && named.test(line) && !/^(!|banner |hostname )/.test(line)) out.push({line, own});
    } else if (own) {
      if (line !== "shutdown" && line !== "no shutdown") out.push({line, own});
    } else if (named.test(line) && !line.startsWith("description ")) out.push({line, under: section, own});
  }
  return out;
}

export function ruleText6(rule) {
  const label = rule.proto === "icmp6" ? "icmp" : rule.proto && rule.proto !== "ip" ? rule.proto : "ipv6";
  return [rule.action, label, rule.src ?? "any", rule.dst ?? "any",
    ...(rule.icmpType === undefined ? [] : ["type", rule.icmpType]),
    ...(rule.sport === undefined ? [] : ["sport", rule.sport]),
    ...(rule.dport === undefined ? [] : ["dport", rule.dport]),
    ...(rule.established ? ["established"] : [])].join(" ");
}
