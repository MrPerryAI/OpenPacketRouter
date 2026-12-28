// Decodes a recorded frame (the plain copy sim.js keeps in step.frame) into the layer cards of the PDU inspector.
// Every field shown comes from the frame object; the only derived things are labels (EtherType of the frame type, the name of an
// ICMP type or TCP flag set, broadcast/multicast of a destination MAC), each marked as such by being plain captions.
import {spiText, ikeName, onWire, espLength} from "../../engine/src/ipsec.js";
import {describeRadius} from "../../engine/src/radius.js";
import {describeTacacs} from "../../engine/src/tacacs.js";
import {decodeApJoin, apJoinLabel} from "../../engine/src/ap-join.js";
import {decodeTftp} from "../../engine/src/tftp.js";
import {describeMqtt, MQTT_PORT} from "../../engine/src/mqtt.js";
import {describeModbus, MODBUS_PORT} from "../../engine/src/modbus.js";
import {oidName} from "../../engine/src/snmp.js";
import {isTls, tlsRecords, tlsSummary} from "../../engine/src/tls.js";
import {dscpName, dhcp6MessageName, frameKind, frameJsonValue, ospf6Name} from "./sim.js";
import {kindName} from "./constants.js";

const TCP_FLAGS = {S: "SYN", SA: "SYN+ACK", A: "ACK", PA: "PSH+ACK", FA: "FIN+ACK", R: "RST", RA: "RST+ACK"};
const ICMP4 = {0: "echo reply", 3: "destination unreachable", 8: "echo request", 11: "time exceeded"};
const ICMP4_CODE3 = ["net unreachable", "host unreachable", "protocol unreachable", "port unreachable", "fragmentation needed"];
const ICMP6 = {1: "destination unreachable", 3: "time exceeded", 128: "echo request", 129: "echo reply", 133: "router solicitation", 134: "router advertisement", 135: "neighbor solicitation", 136: "neighbor advertisement"};
const ETHERTYPE = {vtp: "802.3 length, SNAP 0x2003 (VTP)", ipv4: "0x0800 (IPv4)", ipv6: "0x86DD (IPv6)", arp: "0x0806 (ARP)", eapol: "0x888E (EAPOL)", pppoed: "0x8863 (PPPoE discovery)", pppoes: "0x8864 (PPPoE session)", lacpdu: "0x8809 (slow protocols: LACP)", lldp: "0x88CC (LLDP)", pagp: "802.3 length + LLC/SNAP 0x0104 (PAgP)", cdp: "802.3 length + LLC/SNAP 0x2000 (CDP)", dtp: "802.3 length + LLC/SNAP 0x2004 (DTP)", bpdu: "802.3 length + LLC (STP BPDU)"};

const prim = v => v === null || ["string", "number", "boolean"].includes(typeof v);
const fmt = v => Array.isArray(v) ? (v.every(prim) ? v.join(" / ") : v.map(x => prim(x) ? String(x) : flatText(x)).join("; ")) : String(v);
const flatText = o => Object.entries(o).map(([k, v]) => `${k} ${prim(v) ? v : Array.isArray(v) && v.every(prim) ? v.join("/") : JSON.stringify(v, frameJsonValue)}`).join(", ");

/** [label, value] rows for every field of an object (nested objects get dotted names; arrays of objects one row per entry). */
export function rowsOf(o, skip = [], prefix = "") {
  const rows = [];
  for (const [k, v] of Object.entries(o || {})) {
    if (skip.includes(k) || v === undefined) continue;
    if (prim(v) || (Array.isArray(v) && v.every(prim))) rows.push([prefix + k, fmt(v)]);
    else if (Array.isArray(v)) v.forEach((x, i) => rows.push([`${prefix}${k}[${i}]`, prim(x) ? String(x) : flatText(x)]));
    else rows.push(...rowsOf(v, [], `${prefix}${k}.`));
  }
  return rows;
}

const macNote = m => typeof m !== "string" ? "" : m.toLowerCase() === "ff:ff:ff:ff:ff:ff" ? " (broadcast)" : parseInt(m.slice(0, 2), 16) & 1 ? " (multicast)" : "";

/** Title and rows for application data held as bytes: the port says which protocol it is. */
function bytesCard(data, {sport, dport}) {
  const on = port => sport === port || dport === port;
  const card = (name, text) => ({title: `Application · ${name}`, rows: text ? [["Message", text]] : []});
  if (on(MQTT_PORT)) return card("MQTT", describeMqtt(data));
  if (on(MODBUS_PORT)) return card("Modbus TCP", describeModbus(data, dport === MODBUS_PORT));
  return card(on(22) ? "SSH teaching payload" : "data");
}

const BPDU_FIELDS = {root: "Root bridge (priority / MAC)", cost: "Path cost to root", bridge: "Sending bridge (priority / MAC)", port: "Sending port ID", age: "Message age", maxAge: "Max age", hello: "Hello time", fwd: "Forward delay"};
const BPDU_ROLE = ["unknown role", "alternate or backup port", "root port", "designated port"];

/** The bits of the rapid spanning tree flags byte, in words. */
const bpduFlags = f => [f & 0x01 && "topology change", f & 0x02 && "proposal", BPDU_ROLE[(f >> 2) & 3], f & 0x10 && "learning", f & 0x20 && "forwarding", f & 0x40 && "agreement", f & 0x80 && "change acknowledged"].filter(Boolean).join(", ");

function bpduRows(bpdu) {
  const value = (k, v) => k === "version" ? `${v}${v === 2 ? " (rapid spanning tree)" : ""}`
    : k === "flags" ? `0x${v.toString(16).padStart(2, "0")}: ${bpduFlags(v)}`
    : typeof bpdu[k] === "boolean" ? (bpdu[k] ? "yes" : "no")
    : ["age", "maxAge", "hello", "fwd"].includes(k) ? `${v} s` : v;
  const names = {...BPDU_FIELDS, version: "Version", flags: "Flags", tcn: "Topology change notice", tc: "Topology change", tca: "Topology change acknowledged"};
  return rowsOf(bpdu).map(([k, v]) => [names[k] || k, value(k, k === "version" || k === "flags" ? bpdu[k] : v)]);
}

function vtpRows(m) {
  const kind = {summary: "Summary", subset: "VLAN list", request: "Request for the VLANs"}[m.code];
  const rows = [["Message", kind], ["Domain", m.domain || "(none yet)"], ["Version", String(m.version)]];
  if (m.revision !== undefined) rows.push(["Revision", String(m.revision)]);
  if (m.updater !== undefined) rows.push(["Last change made by", m.updater], ["Digest", m.digest], ["VLAN list follows", m.followers ? "yes" : "no"]);
  for (const v of m.vlans ?? []) rows.push([`VLAN ${v.id}`, v.state === "suspend" ? `${v.name} (suspended)` : v.name]);
  return rows;
}

/** The layer cards of a step: [{layer: 1..7, id, title, rows, text?}] — only the layers the frame has. */
export function decodeStep(st, spec) {
  const f = st.frame, out = [], link = spec && spec.links[st.link];
  if (f?.type === "802.11") {
    const {summary, channel, addr1, addr2, addr3, seq, status, reason, transaction, ssid} = f.wifi;
    const rows = [["Subtype", summary], ["Receiver", addr1], ["Transmitter", addr2], ["Address 3", addr3], ["Sequence", seq],
      ["SSID", ssid], ["Authentication transaction", transaction], ["Status code", status], ["Reason code", reason]];
    return [
      {layer: 1, id: "l1", title: "Layer 1 · Radio", rows: [["Channel", channel], ["Sent on", `${st.from}:${st.fromIf}`]]},
      {layer: 2, id: "l2", title: "Layer 2 · 802.11", rows: rows.filter(([, value]) => value !== undefined)},
      ...(f.payload ? decodeStep({...st, frame: f.payload}, spec).filter(layer => layer.layer > 2) : []),
    ];
  }
  const l1 = [["Sent on", `${st.from}:${st.fromIf}`], st.collided ? ["Damaged by a collision", `${st.to}:${st.toIf} gets no usable frame`] : st.lost ? ["Lost on arrival at", `${st.to}:${st.toIf} (the frame never reached it)`] : ["Received on", `${st.to}:${st.toIf}`], ["Cable", link ? `${link[0]} — ${link[1]}` : `cable ${st.link}`],
    ["Propagation delay", link ? `${link[2] ?? 1} ms` : `${((st.arrive - st.t) * 1000).toFixed(1)} ms`]];
  if (link && link[3]) l1.push(["Link shaping", flatText(link[3])]);
  out.push({layer: 1, id: "l1", title: "Layer 1 · Cable and port", rows: l1});
  if (!f) return out;
  const serial = f.type === "hdlc" || f.type === "ppp";   // a serial line: point-to-point framing, no MAC and no ARP
  const eth = [["Source MAC", f.src], ["Destination MAC", `${f.dst}${macNote(f.dst)}`], ["VLAN tag", f.vlan !== undefined ? `802.1Q, VLAN ${f.vlan}${f.pcp !== undefined ? `, priority ${f.pcp}` : ""}` : "untagged"], ["EtherType", ETHERTYPE[f.type] || String(f.type)]];
  if (serial) out.push({layer: 2, id: "l2", title: `Layer 2 · ${f.type === "ppp" ? "PPP" : "HDLC"} frame (serial line)`, rows: [["Addressing", "none: a point-to-point line has no MAC"], ...rowsOf(f.header || {}), ...(f.ppp ? rowsOf(f.ppp) : [["Carries", f.ip6 ? "IPv6" : f.proto === "ipv4" ? "IPv4" : String(f.proto)]])]});
  else if (f.type === "pppoed") out.push({layer: 2, id: "l2", title: "Layer 2 · Ethernet, PPPoE discovery", rows: [...eth, ...rowsOf(f.pppoe)]});
  else if (f.type === "pppoes") out.push({layer: 2, id: "l2", title: "Layer 2 · Ethernet, PPPoE session", rows: [...eth, ["Session", String(f.pppoe.session)], ...(f.ip ? [["Carries", "IPv4"]] : rowsOf(f.ppp || {}))]});
  else if (f.type === "bpdu") out.push({layer: 2, id: "l2", title: "Layer 2 · Ethernet, spanning tree BPDU", rows: [...eth, ...bpduRows(f.bpdu)]});
  else if (f.type === "lacpdu") out.push({layer: 2, id: "l2", title: "Layer 2 · Ethernet, LACPDU", rows: [...eth, ...rowsOf(f.lacpdu).map(([k, v]) => [k, /state$/.test(k) && /^\d+$/.test(v) ? `${v} (0x${(+v).toString(16)})` : v])]});
  else if (f.type === "pagp") out.push({layer: 2, id: "l2", title: "Layer 2 · Ethernet, PAgP (teaching model)", rows: [...eth, ...rowsOf(f.pagp)]});
  else if (f.type === "eapol") out.push({layer: 2, id: "l2", title: "Layer 2 · Ethernet, 802.1X (EAPOL)", rows: [...eth, ["Version", String(f.eapol.version)], ["Type", f.eapol.type === "EAP" ? "EAP packet" : `EAPOL-${f.eapol.type}`], ...rowsOf(f.eapol.eap || {}).map(([k, v]) => [{code: "EAP code", id: "Identifier", method: "EAP method", identity: "Identity"}[k] || k, v])]});
  else if (f.type === "lldp") out.push({layer: 2, id: "l2", title: "Layer 2 · Ethernet, LLDPDU", rows: [...eth, ...rowsOf(f.lldp)]});
  else if (f.type === "cdp") out.push({layer: 2, id: "l2", title: "Layer 2 · Ethernet, CDP advertisement (teaching model)", rows: [...eth, ...rowsOf(f.cdp)]});
  else if (f.type === "dtp") out.push({layer: 2, id: "l2", title: "Layer 2 · Ethernet, DTP frame (teaching model)", rows: [...eth, ...rowsOf(f.dtp)]});
  else if (f.type === "vtp") out.push({layer: 2, id: "l2", title: "Layer 2 · Ethernet, VTP (teaching model)", rows: [...eth, ...vtpRows(f.vtp)]});
  else out.push({layer: 2, id: "l2", title: "Layer 2 · Ethernet II", rows: eth});

  if (f.type === "arp") { const a = f.arp, names = {op: "Operation", sha: "Sender MAC", spa: "Sender IP", tha: "Target MAC", tpa: "Target IP"};
    out.push({layer: 3, id: "l3", title: "Layer 3 · ARP", rows: Object.entries(a).filter(([, v]) => v !== undefined).map(([k, v]) => [names[k] || k, fmt(v)])}); }
  const v6 = !!f.ip6, ip = v6 ? f.ip6 : f.type === "ipv4" || f.type === "pppoes" || serial ? f.ip : null;
  const ike = !v6 && ip?.udp?.payload?.ike;
  if (ip?.proto === "esp" && !v6) {
    // what an observer can read: the outer header and the two numbers in front of the encrypted part
    out.push({layer: 3, id: "l3", title: "Layer 3 · IPv4 (outer)", rows: [["Source IP", ip.src], ["Destination IP", ip.dst], ["TTL", String(ip.ttl)], ["Protocol", "50 (ESP)"]]});
    out.push({layer: 3, id: "esp", title: "ESP", rows: [["SPI", spiText(ip.esp.spi)], ["Sequence number", String(ip.esp.seq)], ["Encrypted part", `${ip.esp.encryptedBytes ?? espLength(ip.esp) - 8 - ip.esp.icv} bytes, including the IV`], ["Integrity value", `${ip.esp.integrityBytes ?? ip.esp.icv} bytes`]]});
  } else if (ike) {
    out.push({layer: 3, id: "l3", title: "Layer 3 · IPv4", rows: [["Source IP", ip.src], ["Destination IP", ip.dst], ["TTL", String(ip.ttl)], ["Protocol", "17 (UDP)"]]});
    out.push({layer: 4, id: "l4", title: "Layer 4 · UDP", rows: rowsOf(ip.udp, ["payload"])});
    const offer = p => [p.priority !== undefined ? `policy ${p.priority}:` : "", [p.encryption, p.hash ?? p.integrity, p.authentication, p.group !== undefined ? `group ${p.group}` : ""].filter(Boolean).join(", ")].filter(Boolean).join(" ");
    const clear = [...(ike.proposals || []).map((x, i) => [`Proposal ${i + 1}`, offer(x)]), ...(ike.chosen ? [["Chosen", offer(ike.chosen)]] : []), ...(ike.notify ? [["Notification", ike.notify]] : [])];
    out.push({layer: 7, id: "l7", title: ikeName(onWire(ike)), rows: ike.encrypted ? [["Contents", "encrypted"]] : clear.length ? clear : [["Contents", "key exchange values"]]});
  } else if (ip?.proto === "gre" && !v6) {
    // the outer header, the GRE header, then the packet inside decoded like any other
    const g = ip.gre, {gre, proto, ...outer} = ip;
    out.push({layer: 3, id: "l3", title: "Layer 3 · IPv4 (outer)", rows: [["Source IP", ip.src], ["Destination IP", ip.dst], ["TTL", String(ip.ttl)], ["Protocol", "47 (GRE)"], ...rowsOf(outer, ["src", "dst", "ttl"])]});
    out.push({layer: 3, id: "gre", title: "GRE header", rows: [["Carries", g.protocol === 0x0800 ? "0x0800 (IPv4)" : "0 (keepalive)"], ...(g.key !== undefined ? [["Key", String(g.key)]] : []), ["Length", `${4 + (g.key !== undefined ? 4 : 0)} bytes`]]});
    if (g.inner?.proto === "gre") out.push({layer: 3, id: "gre-inner", title: "Layer 3 · IPv4 (keepalive reply)", rows: [["Source IP", g.inner.src], ["Destination IP", g.inner.dst], ["TTL", String(g.inner.ttl)], ["Protocol", "47 (GRE), nothing inside"]]});
    else if (g.inner) out.push(...decodeStep({...st, frame: {...f, ip: g.inner}}, spec).filter(c => c.layer > 2).map(c => ({...c, id: `inner-${c.id}`, title: c.id === "l3" ? "Layer 3 · IPv4 (inside the tunnel)" : c.title})));
  } else if (ip) {
    const names = v6 ? {src: "Source IPv6", dst: "Destination IPv6", hl: "Hop limit", proto: "Next header"} : {src: "Source IP", dst: "Destination IP", ttl: "TTL", proto: "Protocol", dscp: "Priority marking"};
    const sub = ["tcp", "udp", "icmp", "ospf", "eigrp", "vrrp", "hsrp"];
    const order = (v6 ? ["src", "dst", "hl", "proto"] : ["src", "dst", "ttl", "proto"]).filter(k => ip[k] !== undefined);
    const rest = Object.keys(ip).filter(k => !order.includes(k) && !sub.includes(k) && prim(ip[k]));
    out.push({layer: 3, id: "l3", title: v6 ? "Layer 3 · IPv6" : "Layer 3 · IPv4", rows: [...order, ...rest].map(k => [names[k] || k, k === "dscp" ? dscpName(ip[k]) : fmt(ip[k])])});
    if (ip.tcp) { const t = ip.tcp, rows = rowsOf(t, ["data", "flags"]);
      rows.unshift(["flags", t.flags === undefined ? "" : `${t.flags}${TCP_FLAGS[t.flags] ? ` (${TCP_FLAGS[t.flags]})` : ""}`]); const rank = k => { const i = ["sport", "dport", "flags", "seq", "ack"].indexOf(k); return i < 0 ? 9 : i; }; rows.sort((a, b) => rank(a[0]) - rank(b[0]));
      out.push({layer: 4, id: "l4", title: "Layer 4 · TCP", rows: rows.filter(r => r[1] !== "")}); }
    else if (ip.udp) out.push({layer: 4, id: "l4", title: "Layer 4 · UDP", rows: rowsOf(ip.udp, ["payload"])});
    else if (ip.icmp) { const i = ip.icmp, nm = v6 ? ICMP6[i.type] : i.type === 3 && ICMP4_CODE3[i.code] ? `${ICMP4[3]}: ${ICMP4_CODE3[i.code]}` : ICMP4[i.type];
      out.push({layer: 3, id: "icmp", title: v6 ? "Layer 3 · ICMPv6, carried in an IPv6 packet" : "Layer 3 · ICMP, carried in an IP packet", rows: rowsOf(i).map(([k, v]) => k === "type" && nm ? [k, `${v} (${nm})`] : [k, v])}); }
    // application layer
    const kind = frameKind(f), name = kindName(kind);
    // OSPF and VRRP are not applications on TCP/UDP: they ride directly in the IP payload (IP protocol 89 and 112), so the card is layer 3.
    if (ip.eigrp) out.push({layer: 3, id: "ippay", title: `Layer 3 · EIGRP ${ip.eigrp.op || ""}, carried directly in IP`.replace(/ ,/, ","), rows: [["Carried in", "IP protocol 88 (no TCP or UDP)"], ...rowsOf(ip.eigrp, ["entries"])]});
    if (ip.ospf6) out.push({layer: 3, id: "ippay", title: `Layer 3 · OSPFv3 ${ospf6Name(ip.ospf6)}`, rows: [["Carried in", "IPv6 next header 89"], ...rowsOf(ip.ospf6)]});
    else if (ip.ospf) out.push({layer: 3, id: "ippay", title: `Layer 3 · OSPF ${ip.ospf.type || ""}, carried directly in IP`.replace(/ ,/, ","), rows: [["Carried in", "IP protocol 89 (no TCP or UDP)"], ...rowsOf(ip.ospf)]});
    else if (ip.hsrp) out.push({layer: 3, id: "ippay", title: `Layer 3 · HSRP ${ip.hsrp.op}, UDP port 1985`, rows: [["Carried in", `UDP 1985 to ${ip.dst}, TTL ${ip.ttl}`], ...rowsOf(ip.hsrp)]});
    else if (ip.igmp) out.push({layer: 3, id: "ippay", title: `Layer 3 · IGMPv2 ${ip.igmp.type}, carried directly in IP`, rows: [["Carried in", "IP protocol 2 (no TCP or UDP)"], ["Group", ip.igmp.group === "0.0.0.0" ? "every group" : ip.igmp.group], ...(ip.igmp.maxResp !== undefined ? [["Answer within", `${ip.igmp.maxResp / 10} s`]] : [])]});
    else if (ip.vrrp) out.push({layer: 3, id: "ippay", title: "Layer 3 · VRRP advertisement, carried directly in IP", rows: [["Carried in", "IP protocol 112 (no TCP or UDP)"], ...rowsOf(ip.vrrp)]});
    else if (ip.udp && ip.udp.payload !== undefined) { const pl = ip.udp.payload;
      if (kind === "ap-join") {
        const packet = decodeApJoin(pl.apJoin);
        const rows = packet ? rowsOf({"Message": apJoinLabel(packet.type), "Access point": packet.name,
          "AP MAC address": packet.mac, "Controller": packet.controller, "Sequence": packet.sequence}) : [["Message", "Malformed"]];
        out.push({layer: 7, id: "l7", title: "Application · AP join", rows});
      } else if (kind === "radius") {
        const packet = describeRadius(pl.radius);
        const rows = packet ? rowsOf({"Message": packet.message, "Identifier": packet.id, "Username": packet.username, "Session": packet.status,
          ...(packet.message === "Access-Request" ? {"Password": "hidden with the shared secret"} : {})}) : [["Message", "Malformed"]];
        out.push({layer: 7, id: "l7", title: "Application · RADIUS", rows});
      } else if (kind === "tftp") {
        const packet = decodeTftp(pl.tftp);
        const labels = ["", "Read request (RRQ)", "Write request (WRQ)", "Data", "Acknowledgement", "Error"];
        const rows = packet ? [["Operation", labels[packet.op]], ...rowsOf({
          "File name": packet.name, "Mode": packet.mode, "Block": packet.block, "Data bytes": packet.data?.length,
          "Error code": packet.code, "Message": packet.message,
        })] : [["Packet", "Malformed"]];
        out.push({layer: 7, id: "l7", title: "Application · TFTP", rows});
      } else if (kind === "rtp") {
        const v = pl.rtp;
        out.push({layer: 7, id: "l7", title: "Application · Voice (RTP)", rows: rowsOf({"Call": v.call, "Packet number": v.seq, "Sent at (s)": +v.sent.toFixed(3), "Bytes": ip.udp.size})});
      } else if (kind === "snmp") {
        const m = pl.snmp;
        out.push({layer: 7, id: "l7", title: "Application · SNMP version 2c", rows: [["Community (plain text)", m.community], ["Message", m.pdu], ["Request ID", String(m.requestId)],
          ...(m.errorStatus ? [["Error status", String(m.errorStatus)]] : []),
          ...(m.bindings || []).map(b => [oidName(b.oid), b.value === undefined ? b.type && b.type !== "null" ? b.type : "(asked)" : String(b.value)])]});
      } else if (kind === "netflow") {
        const m = pl.netflow;
        out.push({layer: 7, id: "l7", title: "Application · NetFlow version 9", rows: [["Sequence", String(m.sequence)],
          ...(m.records || []).map((r, i) => [`Flow ${i + 1}`, `${r.src}:${r.sport} → ${r.dst}:${r.dport}, protocol ${r.proto}, ${r.packets} packets, ${r.bytes} bytes`])]});
      } else if (kind === "traffic") {
        out.push({layer: 7, id: "l7", title: "Application · test traffic", rows: [["Data bytes", String(ip.udp.size)]]});
      } else if (kind === "dhcp6") {
        const d = pl.dhcp6;
        out.push({layer: 7, id: "l7", title: "Application · DHCPv6", rows: [
          ["Message type", dhcp6MessageName(d.type)],
          ...rowsOf({"Transaction ID": d.xid, "Client ID": d.clientId, "Server ID": d.serverId,
            "Identity association": d.iaid, "Address": d.address, "DNS server": d.dns,
            "Preferred lifetime (s)": d.preferredLifetime, "Valid lifetime (s)": d.validLifetime, "Status": d.status}),
        ]});
      } else if (typeof pl === "string") out.push({layer: 7, id: "l7", title: `Application · ${name}`, rows: [], text: pl});
      else if (kind === "dns" && pl.message) out.push({layer: 7, id: "l7", title: `Application · DNS ${pl.message}`, rows: [
        ["Transaction ID", String(pl.id)], ["Question", `${pl.q}, type ${pl.type}`],
        ...(pl.message === "response" ? [["Result", pl.rcode === "NOERROR" ? (pl.answers.length ? "found" : "the name has no record of this type") : "no such name"], ...pl.answers.map((line, i) => [`Answer ${i + 1}`, line])] : []),
      ]});
      else if (pl && pl.dhcp !== undefined) out.push({layer: 7, id: "l7", title: "Application · DHCP", rows: [["Message type", String(pl.dhcp)], ...rowsOf(pl, ["dhcp"])]});
      else out.push({layer: 7, id: "l7", title: `Application · ${name}`, rows: rowsOf(pl)}); }
    else if (ip.tcp && ip.tcp.data !== undefined) { const d = ip.tcp.data;
      if (kind === "tacacs") {
        const t = describeTacacs(d);
        out.push({layer: 7, id: "l7", title: "Application · TACACS+", rows: rowsOf({"Packet": t.type, "Sequence": t.sequence, "Session ID": t.session,
          "Body": `${t.bodyBytes} bytes, encrypted with the shared key`})});
      } else if (d.sccp) out.push({layer: 7, id: "l7", title: "Application · Call control", rows: rowsOf({"Message": d.sccp.type, ...d.sccp, type: undefined})});
      else if (kind === "bgp") out.push({layer: 7, id: "l7", title: `Application · BGP ${d.bgp.type.toUpperCase()}`, rows: rowsOf(d.bgp)});
      else if (st.kind === "tls" || isTls(d)) {
        const records = tlsRecords(d), messages = records.flatMap(x => x.messages ?? []);
        const name = messages.find(m => m.serverName)?.serverName, cert = messages.find(m => m.certificate)?.certificate;
        const sealed = !records.length || records.some(x => x.type === "Application Data" || x.messages?.some(m => m.message === "Finished"));
        out.push({layer: 7, id: "l7", title: "Application · TLS (HTTPS)", rows: rowsOf({"Messages": records.length ? tlsSummary(d) : "More of an encrypted record",
          "Server name asked for": name, "Name on the certificate": cert, "Data bytes": ip.tcp.len}),
          ...(sealed ? {text: "Encrypted: the request and the page cannot be read from this frame."} : {})});
      }
      else if (typeof d === "string") { const lines = d.split("\r\n"), http = /^(GET |POST |HEAD |HTTP\/1\.)/.test(d);
        out.push({layer: 7, id: "l7", title: http ? "Application · HTTP" : "Application · data", rows: http ? [[/^HTTP/.test(d) ? "Status line" : "Request line", lines[0]]] : [], text: http ? lines.slice(1).join("\n").trim() : d}); }
      else if (Array.isArray(d)) out.push({layer: 7, id: "l7", ...bytesCard(d, ip.tcp),
        text: d.map(byte => byte.toString(16).padStart(2, "0")).join(" ")});
      else out.push({layer: 7, id: "l7", title: "Application · data", rows: rowsOf(d)}); }
  }
  return out;
}

/** The engine's decisions for this step, as the playback text shows them: [{node, detail}]. */
export function decisions(sim, i) {
  const st = sim.steps[i];
  if (st.frame?.ip?.esp || st.kind === "ESP") return [];
  return st.notes;
}

/** The mark on a frame that did not arrive whole. */
export const lostText = st => st.collided ? "Lost in a collision" : "Lost on arrival";

export function sendingFallback(st) {
  if (st.frame?.ip?.esp || st.kind === "ESP") return "The contents are encrypted, so the simulator does not show what is inside.";
  return "No sending decision was recorded for this frame.";
}
