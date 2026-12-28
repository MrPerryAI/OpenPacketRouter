import {congestionInfo, flagsName} from "../../engine/src/tcp.js";
import {isPlainBox} from "../../engine/src/models.js";
import {isTls, tlsSummary} from "../../engine/src/tls.js";
import {describe} from "../../engine/src/network.js";
import {qosReport} from "../../engine/src/qos.js";
// Studio simulation layer: runs a spec + actions on the engine and records what the page plays back.
// No DOM here, so Node can import it too (tests/studio/sim.test.mjs).
//
// Each recorded step is one frame put on a cable, with the engine's plain-English decisions that led to it
// and a snapshot of every device's tables at that moment. The run follows engine/src/spec.js runActions
// exactly (caches flushed before each action, `settle` after), so frame counts match the CLI.

import {frameAddresses} from "./capture.js";
import {loadSpec, validateActions, SpecError, ACTIONS} from "../../engine/src/spec.js";
import {stormAnalysis} from "../../engine/src/storm.js";
import {isHalf, duplexOf} from "../../engine/src/duplex.js";
import {describeRadius} from "../../engine/src/radius.js";
import {describeEapol} from "../../engine/src/dot1x.js";
import {describeTacacs} from "../../engine/src/tacacs.js";
import {decodeApJoin, apJoinLabel} from "../../engine/src/ap-join.js";
import {describeTftp} from "../../engine/src/tftp.js";
import {spiText, ikeName, onWire, wireReplacer} from "../../engine/src/ipsec.js";
import {describeResult} from "../../engine/src/report.js";
import {dhcpWarmup, dhcpClientInfo, dhcpBindings} from "../../engine/src/dhcp.js";
import {addressList, intToIp, onLink} from "../../engine/src/addr.js";
import {stateOf} from "../../cli/src/backends/engine.js";

export const dhcp6MessageName = type => ({
  solicit: "Solicit", advertise: "Advertise", request: "Request", renew: "Renew", rebind: "Rebind",
  reply: "Reply", information: "Information-request",
})[type] || type;

export const MAX_STEPS = 4000;

const tcpName = t => ({S: "SYN", SA: "SYN+ACK", A: "ACK", PA: "PSH+ACK", FA: "FIN+ACK", R: "RST", RA: "RST+ACK"})[t.flags] || t.flags;
const icmpName = i => ({0: "echo reply", 8: "echo request", 11: "time exceeded", 3: ["net unreachable", "host unreachable", "protocol unreachable", "port unreachable", "fragmentation needed"][i.code] || "unreachable"})[i.type] || `icmp ${i.type}`;

/** True when a TCP segment's data is an HTTP request or response (its first line says so). */
export const isHttpPayload = d => typeof d === "string" && /^(GET|POST|HEAD|PUT|DELETE|OPTIONS) |^HTTP\/1\.\d /.test(d);
const connKey = p => { const a = `${p.src}:${p.tcp.sport}`, b = `${p.dst}:${p.tcp.dport}`; return a < b ? `${a}|${b}` : `${b}|${a}`; };

/** Short kind used for colors and filters: arp, icmp, tcp, udp, dhcp, dns, bpdu, lacp, rip, ospf, lldp. */
export function frameKind(f) {
  if (f.ip6 && f.ip6.udp?.payload?.dhcp6) return "dhcp6";
  if (f.ip6 && f.ip6.proto === "udp" && [f.ip6.udp.sport, f.ip6.udp.dport].includes(521)) return "ripng";
  if (f.ip6) return f.ip6.icmp && (f.ip6.icmp.type === 133 || f.ip6.icmp.type === 134) ? "ra" : f.ip6.icmp && (f.ip6.icmp.type === 135 || f.ip6.icmp.type === 136) ? "ndp" : f.ip6.proto === "icmp6" ? "icmp6" : f.ip6.proto;
  if (f.type === "bpdu") return "bpdu";
  if (f.type === "lacpdu") return "lacp";
  if (f.type === "pagp") return "pagp";
  if (f.type === "eapol") return "eapol";
  if (f.type === "pppoed" || f.type === "pppoes" && !f.ip) return "pppoe";   // a session frame with an IP packet inside is that packet
  if (f.type === "ppp" && f.ppp) return "ppp";   // a serial line's own message, with no packet inside
  if (f.type === "arp") return "arp";
  if (f.type === "lldp" || f.type === "802.11") return f.type;
  if (f.type === "cdp" || f.type === "dtp" || f.type === "vtp") return f.type;   // neighbour discovery, trunk negotiation and VLAN sharing (engine/src/cdp.js, dtp.js, vtp.js)
  const p = f.ip;
  if (p.proto === "ospf") return "ospf";
  if (p.proto === "eigrp") return "eigrp";
  if (p.proto === "igmp") return "igmp";
  if (p.proto === "gre") return "gre";
  if (p.proto === "esp") return "esp";
  if (p.proto === "udp" && p.udp.payload?.ike) return "ike";
  if (p.proto === "vrrp" || p.vrrp) return "vrrp";
  if (p.proto === "hsrp" || p.hsrp) return "hsrp";
  if (p.proto === "udp" && p.udp.payload?.rtp) return "rtp";   // a phone's voice
  if (p.proto === "tcp" && p.tcp.data?.sccp) return "call-control";
  if (p.proto === "udp" && typeof p.udp.payload?.apJoin === "string") return "ap-join";
  if (p.proto === "udp" && typeof p.udp.payload?.radius === "string") return "radius";
  if (p.proto === "udp" && typeof p.udp.payload?.tftp === "string") return "tftp";
  if (p.proto === "udp" && p.udp.payload?.snmp) return "snmp";
  if (p.proto === "udp" && p.udp.payload?.netflow) return "netflow";
  if (p.proto === "udp" && p.udp.payload?.traffic) return "traffic";
  if (p.proto === "udp") { const ports = [p.udp.sport, p.udp.dport]; if (ports.includes(520)) return "rip"; return ports.includes(67) || ports.includes(68) ? "dhcp" : ports.includes(53) ? "dns" : ports.includes(123) ? "ntp" : ports.includes(514) ? "syslog" : "udp"; }
  if (p.proto === "tcp" && p.tcp.data?.bgp?.type) return "bgp";
  if (p.proto === "tcp" && (p.tcp.sport === 49 || p.tcp.dport === 49) && describeTacacs(p.tcp.data)) return "tacacs";
  if (p.proto === "tcp" && isTls(p.tcp.data)) return "tls";   // HTTPS, by what the segment carries (engine/src/tls.js)
  if (p.proto === "tcp" && isHttpPayload(p.tcp.data)) return "http";   // by what the segment carries, not by port 80: a listener may sit on any port, and an echo service on 80 is not HTTP
  return p.proto;
}

/* === map visuals === the PDU inspector decodes the frame itself: keep a plain copy (the engine reuses and edits frame objects as they travel) */
// IPv6 prefixes in OSPFv3 LSAs contain BigInts. Preserve all digits in recorded frames.
export const frameJsonValue = (_, value) => typeof value === "bigint" ? String(value) : value;
// The copy holds only what a capture could show: nothing from inside ESP or an encrypted IKE message (engine/src/ipsec.js).
export const cloneFrame = f => { try { return JSON.parse(JSON.stringify(f, (k, v) => wireReplacer(k, frameJsonValue(k, v)))); } catch { return null; } };

// Which frame a decision belongs to. The engine keeps one record per event (network.js _cause): what a device decides while it handles an
// arriving frame belongs to that frame, and to the frames it sends for it. A decision made with nothing arriving (a timer, an action) belongs
// only to what the same device sends then. So a frame never shows the work done for another one.
// One exception: a timer that changes a protocol's state (a port starts forwarding, a neighbor is lost) may send nothing. That is told with
// the next frame the device sends.
const STATE_EVENT = /^(stp|ospf6?|ospf6?-(nbr|spf|dr|dead)|eigrp|bgp|hsrp|vrrp|rip(ng)?-(timeout|garbage))$/;
export function attributor(net) {
  const waiting = new Map();        // device -> state changes no frame has told yet
  const arrivals = new WeakMap();   // the frame on a cable -> {"node:port": [the step that carried it there, the frame]}
  // A switching decision names the frame it was made for. A switch that answers what it has just flooded must not put the flood on its answer.
  const put = ([step, f], entry) => {
    if (["forward", "flood", "repeat"].includes(entry.event) && !entry.detail.startsWith(describe(f))) return;
    step.notes.push(...wireNotes(f, [entry]));
  };
  const arrived = cause => cause.frame && arrivals.get(cause.frame)?.[cause.at];
  return {
    /** A frame went onto a cable (or into the air) and `step` records it. A monitor copy is a copy: the decisions stay with the original. */
    sent(step, f) {
      const cause = net._cause(), copy = !!net.node(step.from).mirrorDest?.has(step.fromIf);
      const pair = [step, f];
      if (!copy) {
        for (const w of waiting.get(step.from) ?? []) if (w.cause !== cause) put(pair, w.entry);
        waiting.delete(step.from);
      }
      if (!copy) { for (const n of cause.notes) if (n.node === step.from) put(pair, n); cause.sent.push(pair); }
      let at = arrivals.get(f);
      if (!at) arrivals.set(f, at = {});
      at[`${step.to}:${step.toIf}`] = pair;
    },
    /** A device logged a decision. */
    noted(node, event, detail) {
      const cause = net._cause(), entry = {t: net.time, node, event, detail};
      cause.notes.push(entry);
      for (const pair of cause.sent) if (pair[0].from === node || (pair[0].to === node && event.startsWith("drop-"))) put(pair, entry);
      if (!cause.frame && STATE_EVENT.test(event) && !cause.sent.some(([step]) => step.from === node)) {
        const held = waiting.get(node) ?? [];
        waiting.set(node, [...held, {cause, entry}].slice(-500));
      }
      const pair = arrived(cause);
      if (pair && pair[0].to === node) put(pair, entry);
    }
  };
}

/** The notes recorded with a frame. With hidden contents, lines that name the addresses inside are left out. */
export function wireNotes(f, notes) {
  const esp = f.ip?.esp, ike = f.ip?.udp?.payload?.ike;
  if (esp) return [];   // Nearby events can identify protected routes and tunnel neighbors.
  return ike?.encrypted ? notes.filter(n => !/\d+\.\d+\.\d+\.\d+\/\d+/.test(n.detail)) : notes;
}

/** frameKind, plus: later data segments of a connection that has carried an HTTP or TLS message are the same (a long page spans segments). */
export function httpAware(f, conns) {
  const k = frameKind(f);
  if (f.type !== "ipv4" || !f.ip || f.ip.proto !== "tcp") return k;
  const key = connKey(f.ip);
  if (k === "http" || k === "tls") { conns.delete(`${key}|${k === "tls" ? "http" : "tls"}`); conns.add(`${key}|${k}`); return k; }
  if (!(f.ip.tcp.len > 0)) return k;
  return conns.has(`${key}|tls`) ? "tls" : conns.has(`${key}|http`) ? "http" : k;
}

const ospf6Types = {
  hello: ["Hello", "neighbors", "neighbors"],
  dd: ["Database Description", "headers", "headers"],
  lsr: ["Link State Request", "requests", "requests"],
  lsu: ["Link State Update", "lsas", "LSAs"],
  ack: ["Link State Acknowledgment", "headers", "headers"],
};

export function ospf6Name(packet) {
  return ospf6Types[packet.type]?.[0] || packet.type || "";
}

function bgpSummary(m) {
  const name = "BGP " + m.type.toUpperCase();
  if (m.type === "open") return name + ` AS ${m.as}, router ID ${m.routerId}, hold ${m.hold} s`;
  if (m.type === "notification") return name + ` code ${m.code}, subcode ${m.sub}`;
  if (m.type === "update") return name + (m.eor ? " End of RIB" : ` announced ${m.nlri.length}, withdrawn ${m.withdrawn.length}`);
  return name;
}

export const dscpName = d => d === 46 ? "DSCP EF (46)" : d === 24 ? "DSCP CS3 (24)" : `DSCP ${d ?? 0}`;

/** One line for a frame, in the engine's trace wording. */
export function describeFrame(f) {
  if (f.ip6 && (f.type === "hdlc" || f.type === "ppp")) return `${f.type.toUpperCase()} · ${describeFrame({...f, type: "ipv6"})}`;
  if (f.type === "802.11") return f.payload ? `Data · ${describeFrame(f.payload)}` : f.wifi.summary;
  const tag = f.vlan !== undefined ? ` [VLAN ${f.vlan}${f.pcp ? `, priority ${f.pcp}` : ""}]` : "";
  if (f.type === "pppoed") return `PPPoE discovery ${f.pppoe.code}${tag}`;
  if (f.type === "pppoes" && !f.ip) return `PPPoE session ${f.pppoe.session}: ${f.ppp.protocol.toUpperCase()} ${f.ppp.code}${tag}`;
  if (f.type === "ppp" && f.ppp) return `PPP LCP ${f.ppp.code} (serial line)`;
  if (f.type === "bpdu") return f.bpdu.tcn ? `STP topology change notice${tag}` : `STP BPDU: root ${f.bpdu.root[1]}, cost ${f.bpdu.cost}${f.bpdu.tc ? ", topology change" : ""}${f.bpdu.tca ? ", change acknowledged" : ""}${tag}`;
  if (f.type === "pagp") return `PAgP: ${f.pagp.deviceName} port ${f.pagp.portName}, ${f.pagp.flags & 2 ? "auto" : "desirable"}, ${f.pagp.partnerCount ? "neighbor heard" : "no neighbor heard yet"}${tag}`;
  if (f.type === "lacpdu") return `LACPDU: port ${f.lacpdu.actor.port} state 0x${f.lacpdu.actor.state.toString(16)}, partner state 0x${f.lacpdu.partner.state.toString(16)}${tag}`;
  if (f.type === "lldp") return `LLDP: ${f.lldp.sysName} port ${f.lldp.portDescr}, TTL ${f.lldp.ttl} s${tag}`;
  if (f.type === "cdp") return `CDP: ${f.cdp.deviceId} port ${f.cdp.portId}, holdtime ${f.cdp.holdtime} s${tag}`;
  if (f.type === "dtp") return `DTP: ${f.dtp.status}, ${f.dtp.type}${tag}`;
  if (f.type === "vtp") return `VTP ${{summary: "summary", subset: "VLAN list", request: "request"}[f.vtp.code]}: domain ${f.vtp.domain}${f.vtp.revision === undefined ? "" : `, revision ${f.vtp.revision}`}${f.vtp.vlans ? `, ${f.vtp.vlans.length} VLAN${f.vtp.vlans.length === 1 ? "" : "s"}` : ""}${tag}`;
  if (f.type === "eapol") return describeEapol(f) + (f.eapol.eap?.identity !== undefined ? ` as ${f.eapol.eap.identity}` : "") + tag;
  if (f.type === "arp") return (f.arp.op === "request" ? `ARP: who has ${f.arp.tpa}? tell ${f.arp.spa}` : `ARP: ${f.arp.spa} is at ${f.arp.sha}`) + tag;
  if (f.ip6) {
    const p = f.ip6, i = p.icmp || {};
    if (frameKind(f) === "ripng") { const r = (p.udp.payload || {}).ripng || {}; return `RIPng ${r.command || "message"}${r.entries ? `, ${r.entries.length} route(s)` : ""}: ${p.src} → ${p.dst}, hop limit ${p.hl}${tag}`; }
    const dhcp6 = p.udp?.payload?.dhcp6;
    if (dhcp6) return `DHCPv6 ${dhcp6MessageName(dhcp6.type)} · ${p.src} → ${p.dst}${tag}`;
    if (p.proto === "udp") return `IPv6 ${p.src} → ${p.dst} UDP ${p.udp.sport}→${p.udp.dport}, hop limit ${p.hl}${tag}`;
    if (p.ospf6) {
      const o = p.ospf6, [, field, label] = ospf6Types[o.type] || [];
      const count = o[field] ? `, ${label} ${o[field].length}` : "";
      return `OSPFv3 ${ospf6Name(o)} from ${o.routerId}, area ${o.area}${count}: ${p.src} → ${p.dst}, hop limit ${p.hl}${tag}`;
    }
    if (p.proto !== "icmp6" || i.type == null) return `IPv6 ${p.src} → ${p.dst} ${(p.proto || "unknown").toUpperCase()}${tag}`;
    const what = i.type === 133 ? "router solicitation: is there a router here?" : i.type === 134 ? `router advertisement: prefix ${[i.prefix, i.extraPrefix].filter(Boolean).map(x => x.cidr).join(" and ") || "none"}${i.routerLifetime > 0 ? `, default router for ${i.routerLifetime} s` : ", not a default router"}`
      : i.type === 135 ? `neighbor solicitation: who has ${i.target || "?"}?` : i.type === 136 ? `neighbor advertisement: ${i.target || "?"} is at ${i.tlla || "its MAC"}`
      : i.type === 128 ? "echo request" : i.type === 129 ? "echo reply" : i.type === 1 ? "destination unreachable" : i.type === 3 ? "time exceeded" : `type ${i.type}`;
    return `IPv6 ${p.src} → ${p.dst} ICMPv6 ${what}, hop limit ${p.hl}${tag}`;
  }
  const p = f.ip;
  if (p.proto === "gre") {
    const inner = p.gre.inner && p.gre.protocol === 0x0800 ? describeFrame({type: "ipv4", ip: p.gre.inner}).replace(/^IPv4 /, "").replace(/, TTL \d+$/, "").replace(/^(\S+ → \S+) (.*)$/, "$2 $1") : null;
    return `GRE ${p.src} → ${p.dst} ${inner ? `carrying ${inner}` : "keepalive"}, TTL ${p.ttl}${tag}`;
  }
  if (p.proto === "esp") return `ESP ${p.src} → ${p.dst}, SPI ${spiText(p.esp.spi)}, sequence ${p.esp.seq}, encrypted, TTL ${p.ttl}${tag}`;
  if (p.proto === "udp" && p.udp.payload?.ike) return `${ikeName(onWire(p.udp.payload.ike))}: ${p.src} → ${p.dst}, TTL ${p.ttl}${tag}`;
  if (p.proto === "igmp" && p.igmp.type === "leave" && p.igmp.group === "0.0.0.0") return `IGMP request: a switch asks the querier to ask who is listening: ${p.src} → ${p.dst}`;
  if (p.proto === "igmp") { const m = p.igmp, what = m.type === "query" ? m.group === "0.0.0.0" ? "query: who is in any group?" : `query: who is still in ${m.group}?` : m.type === "report" ? `report: member of ${m.group}` : `leave: ${m.group}`;
    return `IGMP ${what}: ${p.src} → ${p.dst}${tag}`; }
  if (p.proto === "eigrp") return `EIGRP ${p.eigrp.op}${p.eigrp.entries ? `, ${p.eigrp.entries.length} route(s)` : ""}: ${p.src} → ${p.dst}${tag}`;
  if (p.proto === "ospf") return `OSPF ${p.ospf.type} from ${p.ospf.routerId}: ${p.src} → ${p.dst}${p.ospf.neighbors ? `, ${p.ospf.neighbors.length} neighbor(s) listed` : ""}${tag}`;
  if (frameKind(f) === "snmp") { const m = p.udp.payload.snmp, what = {"get-request": "get", "get-next-request": "get next", "get-bulk-request": "get bulk", response: "answer", trap: "trap"}[m.pdu] ?? m.pdu;
    return `SNMP ${what}, community ${m.community}: ${p.src} → ${p.dst}${tag}`; }
  if (frameKind(f) === "netflow") return `NetFlow 9, ${p.udp.payload.netflow.records?.length ?? 0} flow record(s): ${p.src} → ${p.dst}${tag}`;
  if (frameKind(f) === "traffic") return `Test traffic, ${p.udp.size} bytes: ${p.src} → ${p.dst}${tag}`;
  if (frameKind(f) === "hsrp") return `HSRP v${p.hsrp.version} ${p.hsrp.op} (${p.hsrp.state}) group ${p.hsrp.group} priority ${p.hsrp.priority}: ${p.src} → ${p.dst}${tag}`;
  if (frameKind(f) === "vrrp") return `VRRP advert vrid ${p.vrrp ? p.vrrp.vrid : "?"} priority ${p.vrrp ? p.vrrp.priority : "?"}: ${p.src} → ${p.dst}${tag}`;
  if (frameKind(f) === "rip") { const r = p.udp.rip || p.udp.payload || {}; return `RIP ${r.command || "message"}${r.entries ? `, ${r.entries.length} route(s)` : ""}: ${p.src} → ${p.dst}${tag}`; }
  if (frameKind(f) === "ap-join") {
    const message = decodeApJoin(p.udp.payload.apJoin);
    const summary = message ? `AP ${apJoinLabel(message.type).toLowerCase()}` : "Malformed AP join message";
    return `IPv4 ${p.src} → ${p.dst} UDP ${p.udp.sport}→${p.udp.dport} ${summary}, TTL ${p.ttl}${tag}`;
  }
  if (frameKind(f) === "rtp") return `IPv4 ${p.src} → ${p.dst} voice (RTP) UDP ${p.udp.sport}→${p.udp.dport}, packet ${p.udp.payload.rtp.seq}, ${dscpName(p.dscp)}${tag}`;
  if (frameKind(f) === "call-control") return `IPv4 ${p.src} → ${p.dst} call control: ${p.tcp.data.sccp.type}, TCP ${p.tcp.sport}→${p.tcp.dport}, ${dscpName(p.dscp)}${tag}`;
  if (frameKind(f) === "radius") return `IPv4 ${p.src} → ${p.dst} RADIUS ${describeRadius(p.udp.payload.radius)?.message ?? "malformed packet"}${tag}`;
  if (frameKind(f) === "tftp") return `IPv4 ${p.src} → ${p.dst} UDP ${p.udp.sport}→${p.udp.dport} ${describeTftp(p.udp.payload.tftp)}, TTL ${p.ttl}${tag}`;
  if (frameKind(f) === "tacacs") { const t = describeTacacs(p.tcp.data); return `IPv4 ${p.src} → ${p.dst} TACACS+ ${t.type} ${t.sequence} (body encrypted), TTL ${p.ttl}${tag}`; }
  const http = p.proto === "tcp" && typeof p.tcp.data === "string" && /^(GET |HTTP\/1\.)/.test(p.tcp.data) ? ` (${p.tcp.data.split("\r\n")[0]})` : "";
  const tls = p.proto === "tcp" && isTls(p.tcp.data) ? ` (TLS ${tlsSummary(p.tcp.data)})` : "";
  const l4 = p.proto === "icmp" ? `ICMP ${icmpName(p.icmp)}` : p.proto === "tcp" ? `TCP ${p.tcp.sport}→${p.tcp.dport} ${tcpName(p.tcp)}${p.tcp.len ? ` ${p.tcp.len} B` : ""}${p.tcp.win !== undefined ? `, window ${p.tcp.win} B${p.tcp.win === 0 ? " (full: the sender must wait)" : ""}` : ""}${http}${tls}${frameKind(f) === "bgp" ? " " + bgpSummary(p.tcp.data.bgp) : ""}`
    : `UDP ${p.udp.sport}→${p.udp.dport}${frameKind(f) === "dhcp" ? " (DHCP)" : frameKind(f) === "dns" ? " (DNS)" : frameKind(f) === "ntp" ? " (NTP)" : frameKind(f) === "syslog" ? " (syslog)" : ""}`;
  return `IPv4 ${p.src} → ${p.dst} ${l4}, TTL ${p.ttl}${tag}`;
}

/** What a TCP frame carries, short enough for a narrow frame row: the data's size, or which bare segment it is. "" for other frames. */
export function tcpBrief(st) {
  const t = (st.wire?.ip ?? st.wire?.ip6)?.tcp;
  return !t ? "" : t.len > 0 ? `${t.len} B` : flagsName(t.flags);
}

/** The project's own uploads are over and none of them worked? Then its settings came too late for them. Pings do not count (one that
 *  fails is often what an example shows), nor does what a student types at a console or sends as a test. */
export const failedRun = (records, waiting = 0) => {
  const own = records.filter(r => r.scripted && r.action.do === "tcp");
  return !waiting && own.length > 0 && own.every(r => r.result?.ok === false);
};

/**
 * Loss recovery, read off the frames: a data segment (or FIN) whose sequence number is behind the highest one this
 * direction already sent is a retransmission; an empty ACK repeating the previous ACK number is a duplicate ACK (the
 * third one asks the sender to resend at once). `st` is one Map per run and `where` names the cable end (the tap fires on every hop, so state is kept per cable direction); returns a note or "".
 */
export function tcpRecovery(st, f, where = "") {
  if (f.type !== "ipv4" && !f.ip) return "";
  const p = f.ip; if (!p || p.proto !== "tcp") return "";
  const t = p.tcp, key = `${where}|${p.src}:${t.sport}>${p.dst}:${t.dport}`;
  // A SYN opens a new connection, which may reuse the ports and sequence numbers of an earlier one.
  const s = (!(t.flags || "").includes("S") && st.get(key)) || {end: -1, ack: -1, dups: 0, win: undefined};
  let note = "";
  const carries = t.len > 0 || (t.flags || "").includes("F");
  const end = t.seq + (t.len || 0) + ((t.flags || "").includes("F") ? 1 : 0);
  if (carries) { if (t.seq < s.end) note = " — retransmission: this sequence number was already sent (lost or not acknowledged in time)"; s.end = Math.max(s.end, end); s.dups = 0; }
  else if (t.flags === "A" && t.ack === s.ack && t.win === s.win && t.win !== 0 && t.seq >= (s.seq ?? 0)) {
    s.dups++; note = ` — duplicate ACK #${s.dups}: the receiver is still waiting for byte ${t.ack}${s.dups === 3 ? "; three in a row make the sender fast-retransmit" : ""}`;
  } else if (t.flags === "A") s.dups = 0;
  if (!carries && t.flags === "A") { s.ack = t.ack; s.win = t.win; s.seq = t.seq; }
  st.set(key, s); return note;
}

/** Seconds the network needs to settle at rest: spanning tree (0 without STP), then OSPF, RIP and LLDP: blocking → listening → learning → forwarding, plus max age. */
export function convergeTime(spec) {
  let t = (spec.nodes || []).some(n => n.wifi?.ssid) ? 3.5 : 0;
  for (const n of spec.nodes || []) if (n.kind === "switch" && n.stp) t = Math.max(t, 2 * (n.stp.forwardDelay ?? 15) + (n.stp.maxAge ?? 20) + 1);
  for (const n of spec.nodes || []) if (n.kind === "switch" && n.channels) t = Math.max(t, 6);   // a port-channel bundles its cables a few seconds after the switches start
  if ((spec.nodes || []).some(n => n.iot?.broker || n.iot?.plc)) t = Math.max(t, 12);   // the small devices get an address, then reach their broker or PLC
  if ((spec.nodes || []).some(n => n.telephony)) t = Math.max(t, 10);   // phones get an address, then register with the call manager
  for (const n of spec.nodes || []) { if (n.ospf || n.ospf6) t = Math.max(t, 60); if (n.eigrp) t = Math.max(t, 20); if (n.bgp) t = Math.max(t, 30); if (n.rip || n.ripng) t = Math.max(t, 40); if (n.lldp) t = Math.max(t, 3); if (n.cdp || n.model) t = Math.max(t, n.model === "IP-PHONE" ? 7 : 3); if (n.kind === "switch" && (n.model || Object.values(n.vlans || {}).some(c => c.mode && !c.nonegotiate))) t = Math.max(t, 6); }   // adjacencies, first RIP updates, first LLDPDUs
  // a layer 3 switch's VLAN interfaces come up only once spanning tree forwards, so its protocols start after that
  const stp = (spec.nodes || []).filter(n => n.kind === "switch" && n.stp);
  if (stp.length && (spec.nodes || []).some(n => n.kind === "switch" && (n.ospf || n.rip || n.eigrp))) t += 2 * Math.max(...stp.map(n => n.stp.forwardDelay ?? 15));
  return t;
}

/**
 * ACL hit counts: the engine's Acl has no counters, so wrap each router's `check` (this instance only) and count
 * which rule decided each packet. Counts: node.aclHits = {"LIST:0": n, "LIST:deny": n}.
 */
export function countAclHits(net) {
  for (const node of net.nodes.values()) {
    const n = node.l3 || node;   // a layer 3 switch filters on its routing side
    if (!n.acl || n.acl._counted) continue;
    const check = n.acl.check.bind(n.acl); n.aclHits = {}; n.acl._counted = true;
    n.acl.check = (dir, ifname, p) => { const r = check(dir, ifname, p);
      if (r.list && r.rule !== null) { const k = `${r.list}:${r.rule === -1 ? "deny" : r.rule}`; n.aclHits[k] = (n.aclHits[k] || 0) + 1; }
      return r; };
  }
}

/** The tables of an IP device (or of a layer 3 switch's routing side). */
function ipTables(n) {
  const d = {
    arp: n.arpEntries().map(([ip, e]) => ({ip, mac: e.mac, iface: e.iface})),
    leases: n.dhcpLeases ? [...n.dhcpLeases].map(([mac, ip]) => ({mac, ip})) : [],
    ...(n.tunnels?.list().length ? {tunnels: n.tunnels.list().map(i => ({name: i.name, source: i.tunnel.cfg.source ?? "", destination: i.tunnel.cfg.destination ?? "", state: i.tunnel.up ? "up" : `down: ${i.tunnel.reason}`}))} : {}),
    ...(n.ipsec?.enabled ? {ipsec: n.ipsec.ipsecSas().map(f => ({iface: f.iface, peer: f.peer, traffic: `${f.localIdent} to ${f.remoteIdent}${f.proto === "ip" ? "" : ` (${f.proto})`}`, state: f.sas.length ? "up" : "no security association", encaps: f.encaps, decaps: f.decaps})),
      ike: [...n.ipsec.isakmpSas().map(x => ({peer: x.dst === x.src ? x.dst : n.owns(x.dst) ? x.src : x.dst, version: "IKEv1", state: x.state})), ...n.ipsec.ikev2Sas().map(x => ({peer: x.remote, version: "IKEv2", state: x.state}))]} : {}),
    ifaces: Object.values(n.ifaces).map(i => ({name: i.name, native:i.native, ip: i.ip ? addressList(i).map(a => `${a.ip}/${a.prefix}`).join(", ") : i.dhcp ? "dhcp (none yet)" : "", mac: i.mac ?? "", ...(i.dhcp ? {dhcp: dhcpClientInfo(n).find(c => c.iface === i.name) ?? null} : {})})),
    // the DHCP lease each client holds, the resolvers it uses (configured or learned) and the leases a server has handed out, as stateOf reports them
    nameServers: n.nameServers ? n.nameServers().map(address => ({address, source: address === n.nameServer ? "configured" : "dhcp"})) : [],
    dhcpConflicts: [...(n.dhcpConflicts?.values() || [])], dhcpBindings: dhcpBindings(n),
  };
  if (n.ripng && n.ripng.started) d.ripng = n.ripng.describe();
  if (n.rip && n.rip.started) d.rip = n.rip.describe();
  if (n.eigrp && n.eigrp.started) d.eigrp = {asn: n.eigrp.asn, neighbors: n.eigrp.neighbors(), topology: n.eigrp.topology(), interfaces: n.eigrp.interfaces()};
  if (n.bgp && n.bgp.started) d.bgp = {asn: n.bgp.asn, neighbors: n.bgp.neighbors(), routes: n.bgp.describe()};
  if (n.ospf && n.ospf.started) d.ospf = {neighbors: n.ospf.neighbors(), interfaces: n.ospf.interfaces(), routes: n.ospf.describe(), areas: n.ospf.areas(), abr: n.ospf.isAbr(), asbr: n.ospf.redist ? n.ospf.redist.length > 0 : false, lsdb: n.ospf.database()};
  if (n.ospf6?.started) d.ospf6 = {neighbors: n.ospf6.neighbors(), interfaces: n.ospf6.interfaces(), routes: n.ospf6.describe()};
  const sv = n.services || {};
  if (sv.syslog || sv.ntp) d.services = {...(sv.syslog ? {syslog: [...(n.syslogLog || [])]} : {}), ...(sv.ntp ? {ntp: {stratum: sv.ntp, queries: (n.ntpLog || []).length}} : {})};
  if (n.vrrp) d.vrrp = n.vrrp.describe();
  if (n.hsrp) d.hsrp = n.hsrp.describe();
  if (n.unpowered) d.unpowered = true;
  if (n.thing) d.iot = n.thing.status();
  if (n.broker) d.mqtt = n.broker.status();
  if (n.isPhone) d.phone = n.phoneStatus();   // an IP phone: voice VLAN, address, state (engine/src/phone.js)
  if (n.tcpConns && n.tcpConns.size) d.tcp = [...n.tcpConns.values()].map(c => ({local: `${c.laddr}:${c.lport}`, remote: `${c.raddr}:${c.rport}`, state: c.state, unacked: (c.unacked || []).length, pending: c.pend || 0, peerWindow: c.pwnd === undefined ? "" : c.pwnd, retransmits: c.retransmits || 0, fastRetransmits: c.fastRetransmits || 0, ...congestionInfo(c)}));
  if (n.nat) d.nat = n.nat.translations();
  if (n.firewall) d.firewall = {...n.firewall.describe(), sessions: n.firewall.sessions(), ids: n.firewall.alertState()};
  if (n.aclHits) d.aclHits = {...n.aclHits};
  if (n.qos) d.qos = qosReport(n.net, n.name);
  return d;
}

/** Collision and frame error counts of the ports of one device that share a half-duplex cable: {port: {...}}, or nothing. */
function portCounters(n) {
  const rows = [];
  for (const name in n.ifaces) {   // every device of every recorded frame: no arrays unless there is something to say
    const i = n.ifaces[name];
    if (i.link?.a && (i.errors || isHalf(i.link))) rows.push([i.name, {duplex: duplexOf(i.link, i), collisions: 0, lateCollisions: 0, excessiveCollisions: 0, crc: 0, runts: 0, ...i.errors}]);
  }
  return rows.length ? {counters: Object.fromEntries(rows)} : {};
}

/** A frame that collides before it arrives is marked lost on its step. */
export const markCollided = (net, step, tx) => tx.onLost.push(() => { if (net.time < step.arrive) { step.lost = true; step.collided = true; } });

/** Plain copy of every device's tables (what the side panels show). `again` = {prev, names}: only the named devices (and the wireless
 *  ones) can have changed since `prev` was taken, so the others are not copied anew. */
export function snapshotDevices(net, again) {
  const out = {}, stations = net.wireless.stations(), lightweight = net.wireless.lightweightAps(), aps = net.wireless.aps(), controllers = net.wireless.controllers();
  const changed = again && new Set([...again.names, ...[...stations, ...lightweight, ...aps, ...controllers].map(x => x.node)]);
  for (const n of net.nodes.values()) {
    if (again?.prev[n.name] && !changed.has(n.name)) { out[n.name] = again.prev[n.name]; continue; }
    if (isPlainBox(n.kind)) { out[n.name] = {}; continue; }   // a hub keeps no tables
    if (n.kind === "switch") {
      const mac = n.macTable().map(({vlan, mac: m, port, age, stale}) => ({vlan, mac: m, port, age, stale}));
      out[n.name] = {mac, stp: n.stp && n.stp.started ? n.stp.describe() : null, aging: {time: n.agingTime, hold: n.holdTime()},
        channels: [...n.channels.values()].map(c => c.describe()), snooping: n.dhcpSnoopingState ? n.dhcpSnoopingState() : null,
        ...(net.power.describe(n.name) ? {poe: net.power.describe(n.name)} : {}),
        ...(n.portSec.size ? {secure: n.portSecurity()} : {}),
        ...(n.errdisabled.size ? {errdisabled: n.errdisabledPorts()} : {})};   // port security: which ports it shut down (the front panel's err-disabled light)
    }
    const ip = n.kind === "switch" ? n.l3 : n;   // a layer 3 switch also has a routing side, with the same tables as a router
    out[n.name] = {...portCounters(n), ...out[n.name], ...(ip ? ipTables(ip) : {})};
    const v6 = (n.l3 || n).v6;
    if (v6) out[n.name].v6 = {
      addrs: v6.addrs.map(a => ({iface: a.iface, ip: `${a.ip}/${a.prefix}`, slaac: !!a.slaac, dhcp6: !!a.dhcp6})),
      routes: v6.routes.map(r => ({dst: r.cidr, via: r.via, iface: r.iface, distance: r.distance, learned: !!r.learned})),
      ra: Object.entries(v6.ra).map(([iface, r]) => ({iface, up: ip.linkUp(ip.ifaces[iface]), prefix: [r.prefix, r.extraPrefix].filter(Boolean).join(", ") || "none", interval: r.interval, routerLifetime: r.routerLifetime})),
      neighbors: [...v6.cache.values()].map(e => ({...e})),
      dhcp: v6.dhcp?.status(),
    };
  }
  for (const station of stations) out[station.node].wifi = station;
  for (const ap of lightweight) out[ap.node].controller = ap;
  for (const ap of aps) if (!out[ap.node].controller) out[ap.node].wlan = ap;
  for (const controller of controllers) out[controller.node].wlc = controller;
  for (const n of net.nodes.values()) if (n.lldp && out[n.name] && out[n.name] !== again?.prev[n.name]) out[n.name].lldp = n.lldp.neighbors();
  return out;
}

const sameData = (a, b) => {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return Object.is(a, b);
  const keys = Object.keys(a), other = Object.keys(b);
  return keys.length === other.length && keys.every((k, i) => k === other[i] && sameData(a[k], b[k]));
};

/** A snapshot mostly says what the one before it said. Keep one copy of each table that did not change, and of each device that
 *  did not change at all, so that the recorded frames do not each hold a whole network. `next` is changed and returned. */
export function shareTables(prev, next) {
  if (!prev) return next;
  for (const name in next) {
    const was = prev[name], now = next[name];
    if (!was || was === now) continue;
    const keys = Object.keys(now), old = Object.keys(was);
    let same = keys.length === old.length;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (sameData(was[k], now[k])) now[k] = was[k]; else same = false;
      if (old[i] !== k) same = false;
    }
    if (same) next[name] = was;
  }
  return next;
}

/**
 * The full operational state of every device, in the shape the CLI's `show` commands read (cli/src/backends/engine.js stateOf:
 * routes with protocol and distance, OSPF, RIP, NAT, LLDP, LACP, snooping, IPv6, SVI routes, ARP, NTP and syslog). The Studio console
 * reads this for the frame it is showing, so `show` agrees with the device panel. A plain copy: the engine keeps editing its tables.
 */
export function cliSnapshot(net, spec) {
  const out = {};
  for (const n of net.nodes.values()) { try { out[n.name] = JSON.parse(JSON.stringify(stateOf(net, n.name, spec))); } catch { out[n.name] = {}; } }
  return out;
}

/** Routing table of an IP node: connected subnets, then static routes (the default route last). */
export function routingTable(node) {
  if (isPlainBox(node.kind)) return [];
  if (node.kind === "switch") { if (!node.l3) return []; node = node.l3; }
  const rows = [];
  for (const i of Object.values(node.ifaces)) if (i.ip && (!i.tunnel || i.tunnel.up)) for (const a of addressList(i)) rows.push({dst: `${intToIp(a.net)}/${a.prefix}`, via: "connected", iface: i.name});
  for (const r of node.routes) {
    // a route with only an exit interface (`exit`) has no next hop address; one into a tunnel that is down is not in the table
    const out = r.exit ? node.ifaces[r.exit] : Object.values(node.ifaces).find(i => i.ip && (!i.tunnel || i.tunnel.up) && onLink(i, r.via));
    if (out?.tunnel && !out.tunnel.up) continue;
    rows.push({dst: r.cidr, via: r.exit ? "directly attached" : r.via, iface: out ? out.name : "?"});
  }
  return rows;
}

/** Port forwarding state of a switch: "blocked" (spec), STP state, or "forwarding". */
export function portStates(net) {
  const out = {};
  for (const n of net.nodes.values()) if (n.kind === "switch") {
    const tree = n.stp?.ports;   // per-VLAN spanning tree builds this map anew on each read: read it once
    for (const p of Object.keys(n.ifaces)) out[`${n.name}:${p}`] = n.blocked.has(p) ? "blocked" : tree?.get(p) ? tree.get(p).state : "forwarding";
  }
  for (const station of net.wireless.stations()) out[`${station.node}:${station.iface}`] = station.state === "associated" ? "up" : "disabled";
  for (const ap of net.wireless.aps()) out[`${ap.node}:Wlan0`] = ap.state === "up" ? "up" : "disabled";
  return out;
}

function cutLinks(net, cut) {
  net.syncAdmin(new Set(cut));   // before start: STP sees the carrier down, and a powered device on a cut cable has no power
}

/**
 * The network at rest (spanning tree converged, no traffic): port states and storm math.
 * cut: link indexes (order of spec.links) that are unplugged.
 */
export function analyse(spec, {cut = [], actions = []} = {}) {
  // the network at rest agrees with the run: scripted `dhcp` actions are the client (no automatic start), otherwise clients get their leases by themselves
  const net = loadSpec(spec, {autoDhcp: !actions.some(a => a && a.do === "dhcp")}); cutLinks(net, cut); countAclHits(net);
  const t = convergeTime(spec); net._start(); if (t) net.run(t);
  dhcpWarmup(net, {max: t ? 70 : 10});   // interfaces in DHCP mode get their leases by themselves (engine/src/dhcp.js)
  return {ports: portStates(net), links: net.linkStatus(), storm: stormAnalysis(net), converged: t, devices: snapshotDevices(net), cli: cliSnapshot(net, spec)};
}

/**
 * Run the actions and record each frame. Returns
 * {actions: [{action, summary, result, first, last, frames}], steps: [...], truncated, routes, ports}.
 * A step: {i, action, t, arrive, link, from, fromIf, to, toIf, desc, kind, notes: [{t, node, event, detail}], state}.
 */
export function simulate(spec, actions, {cut = [], maxSteps = MAX_STEPS} = {}) {
  // Scripted `dhcp` actions are the client (as in runActions); with none, interfaces in DHCP mode get their leases first, before the first action.
  const net = loadSpec(spec, {autoDhcp: !actions.some(a => a && a.do === "dhcp")}); cutLinks(net, cut); countAclHits(net);
  const va = validateActions(actions, spec);
  if (!va.ok) throw new SpecError("actions", va.errors);
  if (net.wireless.stations().some(s => s.ssid)) net.run(3.5);
  dhcpWarmup(net);
  const steps = [], tcpState = new Map(), httpConns = new Set(); let current = 0, truncated = false;
  const cause = attributor(net);
  net.taps = new Set([(node, ifname, f, air, tx) => {
    if (steps.length >= maxSteps) { truncated = true; return; }
    const i = node.ifaces[ifname], peer = air ? air.peer : i.peer;
    steps.push({i: steps.length, action: current, t: net.time, arrive: net.time + (air?.delay ?? i.link.delay), link: i.link?.id,
      from: node.name, fromIf: ifname, to: peer?.node.name ?? `Channel ${f.wifi.channel}`, toIf: peer?.name ?? "", desc: (node.mirrorDest?.has(ifname) ? "Monitor copy · " : "") + describeFrame(f) + tcpRecovery(tcpState, f, `${node.name}/${ifname}`), kind: httpAware(f, httpConns),
      vlan: f.vlan, addrs: frameAddresses(f), notes: [], state: snapshotDevices(net), cli: cliSnapshot(net, spec),
      /* === map visuals === */ frame: cloneFrame(f)});   // tables as they are when the frame leaves
    cause.sent(steps.at(-1), f);
    if (tx) markCollided(net, steps.at(-1), tx);
  }]);
  const origLog = net.log.bind(net);   // the frame a `dropOnce` loses was just recorded: mark it
  net.log = (node, event, detail) => { if (event === "drop-once" && steps.length) steps[steps.length - 1].lost = true; origLog(node, event, detail); cause.noted(node, event, detail); };
  const out = [];
  for (let k = 0; k < actions.length; k++) {
    current = k; const a = actions[k];
    net.flushCaches();
    const first = steps.length, before = net.snapshot(), traceFrom = net.trace.length;
    const result = ACTIONS[a.do].run(net, a);
    net.settle(a.settle ?? 1);
    const lost = net.trace.slice(traceFrom).filter(e => e.event === "netem-loss").length;   // frames a lossy cable dropped (they never reach the wire, so no step)
    out.push({action: a, result, summary: describeResult(a, result), end: net.time, first, last: steps.length - 1, frames: net.diff(before), lost});
  }
  const routes = {}; for (const n of net.nodes.values()) routes[n.name] = routingTable(n);
  return {actions: out, steps, truncated, routes, final: snapshotDevices(net)};
}

/** One line for an action of the script. */
export const actionLabel = a => a.do === "aaa" ? `sign-in check on ${a.src}` : a.do === "wait" ? `wait ${a.seconds} s` : a.do === "link" ? `cable ${a.end} ${a.up ? "up" : "down"}`
  : a.do === "igmpJoin" ? `${a.src} joins ${a.group}` : a.do === "igmpLeave" ? `${a.src} leaves ${a.group}` : a.do === "multicast" ? `${a.src} sends ${a.count ?? 1} to ${a.group}`
  : a.do === "igmpSnooping" ? `IGMP snooping table of ${a.switch}` : `${a.do}${a.src ? " " + a.src : ""}${a.dst ? " → " + a.dst : ""}${a.port ? ":" + a.port : ""}`;

// Completed summaries already describe the outcome. Give in-flight actions the same wording in both lists.
export function actionSummary(a) {
  if (a.pending) return `${actionLabel(a.action)} · In progress`;
  if ((a.action.do === "ping" || a.action.do === "tcp") && a.result?.error === "timeout") {
    return `${actionLabel(a.action)} · Timed out`;
  }
  if (a.action.do === "ping" && a.result?.ok && a.result.from && a.result.rtt_ms !== undefined) {
    return `${actionLabel(a.action)} · Reply from ${a.result.from} in ${a.result.rtt_ms} ms`;
  }
  return a.summary;
}
