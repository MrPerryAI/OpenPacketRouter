// A capture as a pcap file (https://datatracker.ietf.org/doc/draft-ietf-opsawg-pcap/), built from recorded frames: the plain copies a tap or
// the Studio keeps, never a live object. Every protocol the simulator models is written as its real packet; a field the simulator does not
// model is zero where the format allows it. Where the simulator holds no real bytes (the inside of ESP and of encrypted key exchange,
// call control, voice samples, the access point's messages) the headers are real and the rest is zeros or says it was not exported. Only the fields written below reach the file, so nothing a capture on a real cable could not
// show can get out through a field this module does not know. A frame of a kind not listed here is written as its two addresses and a label.
import {encodeSnmp} from "./snmp.js";
import {encodeFlows} from "./netflow.js";
import {espLength} from "./ipsec.js";
import {CAPTURE_EPOCH, textLength, rawLength, zerosLength, be, zeros, fit, chars, raw, mac, hex, v4, v6, checksum, put, pseudo4, pseudo6} from "./wire-bytes.js";
import * as routing from "./wire-routing.js";
import * as link from "./wire-link.js";
import {PPPOE_CODES, PPP_PROTOCOLS, tagBytes, pppBody} from "./wire-ppp.js";

const ETHERNET = 1, PPP = 9, HDLC = 104;
export {CAPTURE_EPOCH};
const label = words => chars(`${words} (contents not exported)`);

// ---------------------------------------------------------------- application data
function dnsName(name) { return [...String(name).split(".").filter(Boolean).flatMap(l => [chars(l).length & 63, ...chars(l).slice(0, 63)]), 0]; }
function dns(m) {
  const reply = "a" in m, six = String(m.a || "").includes(":"), found = reply && (six || /^(\d{1,3}\.){3}\d{1,3}$/.test(m.a || ""));
  const type = six || /AAAA|ip6/i.test(m.type || "") ? 28 : 1;
  return [0, 1, ...be(reply ? (found ? 0x8180 : 0x8183) : 0x0100, 2), 0, 1, 0, found ? 1 : 0, 0, 0, 0, 0, ...dnsName(m.q), 0, type, 0, 1,
    ...(found ? [0xc0, 12, 0, type, 0, 1, ...be(300, 4), 0, six ? 16 : 4, ...(six ? v6(m.a) : v4(m.a))] : [])];
}
const DHCP = {discover: 1, offer: 2, request: 3, decline: 4, ack: 5, nak: 6, release: 7, inform: 8};
const option = (code, value) => value.length ? [code, value.length, ...value] : [];
function dhcp(m) {
  const reply = ["offer", "ack", "nak"].includes(m.dhcp), info = m.relayInfo;
  return [reply ? 2 : 1, 1, 6, 0, ...be(m.xid, 4), 0, 0, 0, 0, ...v4(m.ciaddr), ...v4(m.yiaddr), 0, 0, 0, 0, ...v4(m.giaddr), ...fit(mac(m.chaddr), 16), ...zeros(192),
    99, 130, 83, 99, 53, 1, DHCP[m.dhcp] ?? 0, ...(m.requested ? option(50, v4(m.requested)) : []), ...(m.server ? option(54, v4(m.server)) : []), ...(m.lease ? option(51, be(m.lease, 4)) : []),
    ...(m.mask ? option(1, v4(m.mask)) : []), ...(m.router ? option(3, v4(m.router)) : []), ...(m.dns ? option(6, v4(m.dns)) : []),
    ...(info ? option(82, [...option(1, hex(info.circuitId)), ...option(2, hex(info.remoteId))]) : []), 255];
}
const DHCP6 = {solicit: 1, advertise: 2, request: 3, renew: 5, rebind: 6, reply: 7, release: 8, decline: 9, information: 11};
const option6 = (code, value) => [...be(code, 2), ...be(value.length, 2), ...value];
const duid = address => [0, 3, 0, 1, ...mac(address)];   // DUID made from the link-layer address
function dhcp6(m) {
  const address = m.address ? option6(5, [...v6(m.address), ...be(m.preferredLifetime ?? 0, 4), ...be(m.validLifetime ?? 0, 4)]) : [];
  return [DHCP6[m.type] ?? 1, ...be(m.xid, 3), ...(m.clientId ? option6(1, duid(m.clientId)) : []), ...(m.serverId ? option6(2, duid(m.serverId)) : []),
    ...(m.iaid !== undefined ? option6(3, [...be(m.iaid, 4), ...zeros(8), ...address]) : []), ...(m.dns ? option6(23, v6(m.dns)) : []),
    ...(m.dnsRequested ? option6(6, [0, 23]) : []), ...(m.status ? option6(13, [0, m.status === "NoAddrsAvail" ? 2 : m.status === "NoBinding" ? 3 : 1, ...chars(m.status)]) : [])];
}
const stamp = t => t ? [...be(Math.floor(t), 4), ...be(Math.floor((t % 1) * 2 ** 32), 4)] : zeros(8);
const ntp = n => [((n.li ?? 0) << 6) | ((n.vn ?? 4) << 3) | (n.mode ?? 3), n.stratum ?? 0, n.poll ?? 0, 0, ...zeros(12), ...stamp(n.ref), ...stamp(n.orig), ...stamp(n.rx), ...stamp(n.tx)];
// Key exchange (RFC 2408 and 2409, RFC 7296). The header is real; the simulator has no payload bytes, so what follows it is either
// hidden (encrypted messages), a notification it did decide on, or a vendor ID payload that says nothing was exported.
const EXCHANGE = {main: 2, quick: 32, "sa-init": 34, auth: 35, child: 36};
const NOTIFY = {NO_PROPOSAL_CHOSEN: 14, AUTHENTICATION_FAILED: 24};
function ike(m, size) {
  const two = m.version === 2, exchange = m.exchange === "info" ? (two ? 37 : 5) : EXCHANGE[m.exchange] ?? 0, n = size - 28;
  const filler = count => [0, 0, ...be(count, 2), ...fit(chars("contents not exported"), count - 4)];
  let first = 0, body = [];
  if (m.encrypted) {
    first = two ? 46 : m.exchange === "main" ? 5 : 8;
    body = two ? [0, 0, ...be(n, 2), ...zeros(n - 4)] : zeros(n);
  } else if (m.notify && NOTIFY[m.notify]) {
    const vendor = two ? 43 : 13;
    const notify = two ? [vendor, 0, 0, 8, 0, 0, ...be(NOTIFY[m.notify], 2)] : [vendor, 0, 0, 12, 0, 0, 0, 1, 1, 0, ...be(NOTIFY[m.notify], 2)];
    first = two ? 41 : 11;
    body = [...notify, ...filler(n - notify.length)];
  } else { first = two ? 43 : 13; body = filler(n); }
  const flags = two ? (m.reply ? 0x20 : 0x08) : m.encrypted ? 1 : 0;
  return [...be(m.ispi, 4), ...zeros(4), ...be(m.rspi, 4), ...zeros(4), first, two ? 0x20 : 0x10, exchange, flags, ...be(m.msgid ?? (two && m.exchange === "auth" ? 1 : 0), 4), ...be(28 + body.length, 4), ...body];
}
// Voice (RFC 3550): a real RTP header for G.711 mu-law; the phones have no sound, so the samples are mu-law silence.
const rtp = (m, size) => [0x80, 0, ...be(m.seq & 0xffff, 2), ...be(Math.round((m.sent || 0) * 8000) >>> 0, 4), ...be(m.call, 4), ...zeros(size - 12).map(() => 0xff)];
// The access point's messages: a CAPWAP DTLS header (RFC 5415 section 4.2) and one DTLS application data record, as an encrypted control channel looks.
const capwap = size => [1, 0, 0, 0, 23, 0xfe, 0xfd, 0, 1, ...zeros(6), ...be(size - 17, 2), ...zeros(size - 17)];
/** A UDP datagram's data when it is something this module writes, else null. */
function message(udp) {
  const m = udp.payload, ports = [udp.sport, udp.dport];
  if (typeof m === "string") return raw(m);
  if (m?.snmp) return [...encodeSnmp(m.snmp)];
  if (m?.netflow) return [...encodeFlows(m.netflow)];
  if (m?.ike) return ike(m.ike, Math.max(36, udpLength(udp)));
  if (m?.rtp) return rtp(m.rtp, Math.max(12, udpLength(udp)));
  if (typeof m?.apJoin === "string" && m.apJoin.length >= 17) return capwap(m.apJoin.length);
  for (const key of ["radius", "tftp", "apJoin"]) if (typeof m?.[key] === "string") return raw(m[key]);
  if (m?.rip) return routing.rip(m.rip);
  if (m?.ripng) return routing.ripng(m.ripng);
  if (m?.dhcp6) return dhcp6(m.dhcp6);
  if (ports.includes(53) && typeof m?.q === "string") return dns(m);
  if (typeof m?.dhcp === "string") return dhcp(m);
  if (m?.ntp) return ntp(m.ntp);
  return null;
}
const udpLength = u => { if (u.size !== undefined) return u.size; try { return JSON.stringify(u.payload ?? null).length; } catch { return 0; } };
const udpData = u => message(u) ?? zeros(udpLength(u));   // probes and test traffic carry nothing of their own

/** TCP data: text and byte arrays are what travels, a BGP message is encoded; anything else is the engine's own structure, so only its length is kept. */
function tcpData(t) {
  if (t.data?.bgp) return routing.bgp(t.data.bgp);
  const n = t.len || 0;
  if (!n) return [];
  if (typeof t.data === "string") return fit(raw(t.data), n);
  if (Array.isArray(t.data) && t.data.every(x => Number.isInteger(x))) return fit(t.data.map(x => x & 255), n);
  return zeros(n);
}

// ---------------------------------------------------------------- transport and network
function udp(u, pseudo) {
  const data = udpData(u || {}), bytes = [...be(u?.sport, 2), ...be(u?.dport, 2), ...be(8 + data.length, 2), 0, 0, ...data];
  return put(bytes, 6, checksum([...pseudo(17, bytes.length), ...bytes]) || 0xffff);
}
const FLAGS = {F: 1, S: 2, R: 4, P: 8, A: 16};
// Linux's options, with zero timestamps: the simulator keeps no TCP clock.
const tcpHeaderLength = flags => flags === "S" || flags === "SA" ? 40 : String(flags || "")[0] === "R" ? 20 : 32;
const STAMPS = [8, 10, 0, 0, 0, 0, 0, 0, 0, 0];
const TCP_OPTIONS = {20: [], 32: [1, 1, ...STAMPS], 40: [2, 4, 5, 180, 4, 2, ...STAMPS, 0, 0, 0, 0]};   // SYN: MSS 1460, SACK permitted, timestamps
function tcp(t = {}, pseudo) {
  const flags = [...String(t.flags || "")].reduce((v, c) => v | (FLAGS[c] || 0), 0);
  const header = tcpHeaderLength(t.flags);
  const bytes = [...be(t.sport, 2), ...be(t.dport, 2), ...be(t.seq, 4), ...be(t.ack, 4), header << 2, flags, ...be(t.win ?? 64240, 2), 0, 0, 0, 0, ...TCP_OPTIONS[header], ...tcpData(t)];
  return put(bytes, 16, checksum([...pseudo(6, bytes.length), ...bytes]));
}
const PROTO = {icmp: 1, tcp: 6, udp: 17, gre: 47, esp: 50, eigrp: 88, ospf: 89, vrrp: 112, hsrp: 17, igmp: 2};
// IGMPv2 (RFC 2236): type, longest answer time in tenths of a second, checksum, group. The IPv4 header around it carries router alert.
const IGMP_TYPE = {query: 0x11, report: 0x16, leave: 0x17}, ROUTER_ALERT = [0x94, 4, 0, 0];
function igmp(m = {}) {
  const bytes = [IGMP_TYPE[m.type] ?? 0x11, (m.maxResp ?? 0) & 255, 0, 0, ...v4(m.group)];
  return put(bytes, 2, checksum(bytes));
}
function icmp(i = {}) {
  const echo = i.type === 0 || i.type === 8, o = i.orig || {};
  const body = echo ? [...be(i.id, 2), ...be(i.seq, 2), ...zeros(i.size ?? 16)]
    : [0, 0, 0, 0, ...ipv4({src: o.src, dst: o.dst, ttl: 1}, PROTO[o.proto] ?? 253, 8), ...(o.proto === "icmp" ? [8, 0, 0, 0, ...be(o.id, 2), ...be(o.seq, 2)] : [...be(o.sport, 2), ...be(o.dport, 2), 0, 8, 0, 0])];
  const bytes = [i.type & 255, (i.code ?? 0) & 255, 0, 0, ...body];
  return put(bytes, 2, checksum(bytes));
}
function ipv4(ip, proto, length, control = false, options = []) {
  const f = ip.frag, fragment = f ? (f.more ? 0x2000 : 0) | (f.offset >> 3) : ip.df ? 0x4000 : 0;
  const h = [0x45 + options.length / 4, ip.dscp !== undefined ? (ip.dscp & 63) << 2 : control ? 0xc0 : 0, ...be(20 + options.length + length, 2), ...be(f ? f.id & 0xffff : 0, 2), ...be(fragment, 2), (ip.ttl ?? 64) & 255, proto, 0, 0, ...v4(ip.src), ...v4(ip.dst), ...options];
  return put(h, 10, checksum(h));
}
// What ESP hides: a live packet still holds what was wrapped, a recorded one only how many bytes it took (ipsec.js wireReplacer).
const hiddenLength = (esp = {}) => esp.inner ? espLength(esp) - 8 : (esp.encryptedBytes ?? 0) + (esp.integrityBytes ?? 0);
// GRE (RFC 2784, the key of RFC 2890), then the packet it carries. The reply to a keepalive carries none.
const gre = (g, sender) => [g.key !== undefined ? 0x20 : 0, 0, ...be(g.protocol, 2), ...(g.key !== undefined ? be(g.key, 4) : []), ...(g.inner ? packet4(g.inner, sender) : [])];
function packet4(ip = {}, sender) {
  const pseudo = (proto, n) => pseudo4(ip, proto, n);
  let proto = PROTO[ip.proto] ?? 253, body;
  if (ip.proto === "icmp") body = icmp(ip.icmp);
  else if (ip.proto === "udp") body = udp(ip.udp, pseudo);
  else if (ip.proto === "tcp") body = tcp(ip.tcp, pseudo);
  else if (ip.proto === "ospf" && ip.ospf) body = routing.ospf2(ip.ospf);
  else if (ip.proto === "eigrp" && ip.eigrp) body = routing.eigrp(ip.eigrp);
  else if (ip.proto === "igmp" && ip.igmp) body = igmp(ip.igmp);
  else if (ip.proto === "vrrp" && ip.vrrp) body = routing.vrrp(ip.vrrp);
  else if (ip.proto === "hsrp" && ip.hsrp) {
    const data = routing.hsrp(ip.hsrp, sender);
    body = [...be(ip.sport ?? 1985, 2), ...be(ip.dport ?? 1985, 2), ...be(8 + data.length, 2), 0, 0, ...data];
    put(body, 6, checksum([...pseudo(17, body.length), ...body]) || 0xffff);
  } else if (ip.proto === "esp") body = [...be(ip.esp?.spi, 4), ...be(ip.esp?.seq, 4), ...zeros(hiddenLength(ip.esp))];   // only the two numbers in front of the encrypted part can be read
  else if (ip.proto === "gre" && ip.gre) body = gre(ip.gre, sender);
  else { proto = 253; body = label(/^[a-z0-9]{1,8}$/.test(ip.proto) ? ip.proto.toUpperCase() : "IP protocol"); }
  if (ip.frag) body = fit(body.slice(ip.frag.offset, ip.frag.offset + ip.frag.bytes), ip.frag.bytes);   // this piece of the whole datagram
  return [...ipv4(ip, proto, body.length, ["ospf", "eigrp", "vrrp", "hsrp", "igmp"].includes(ip.proto), ip.proto === "igmp" ? ROUTER_ALERT : []), ...body];
}
const linkOption = (type, address) => address ? [type, 1, ...mac(address)] : [];
function neighbours(i) {   // the bodies of router and neighbor discovery (RFC 4861)
  const t = i.type, f = i.flags || {}, p = i.prefix;
  if (t === 133) return [0, 0, 0, 0, ...linkOption(1, i.slla)];
  if (t === 134) return [(i.curHopLimit ?? 64) & 255, (i.managed ? 0x80 : 0) | (i.other ? 0x40 : 0), ...be(i.routerLifetime, 2), ...zeros(8), ...linkOption(1, i.slla),
    ...[p, i.extraPrefix].filter(Boolean).flatMap(p => [3, 4, +String(p.cidr).split("/")[1] || 64, (p.onLink ? 0x80 : 0) | (p.autonomous ? 0x40 : 0), ...be(p.validLifetime ?? 0, 4), ...be(p.preferredLifetime ?? 0, 4), 0, 0, 0, 0, ...v6(p.cidr)])];
  if (t === 135) return [0, 0, 0, 0, ...v6(i.target), ...linkOption(1, i.slla)];
  return [(f.R ? 0x80 : 0) | (f.S ? 0x40 : 0) | (f.O ? 0x20 : 0), 0, 0, 0, ...v6(i.target), ...linkOption(2, i.tlla)];
}
function packet6(ip = {}) {
  const pseudo = (proto, n) => pseudo6(ip, proto, n);
  let next = 253, body;
  if (ip.proto === "icmp6") {
    const i = ip.icmp || {}, t = i.type, o = i.orig || {};
    const inner = o.proto === "udp" ? [...zeros(4), 0, 8, 0, 0] : [128, 0, 0, 0, ...be(o.id, 2), ...be(o.seq, 2)];
    const rest = t === 128 || t === 129 ? [...be(i.id, 2), ...be(i.seq, 2), ...zeros(i.size ?? 16)]
      : t >= 133 && t <= 136 ? neighbours(i) : [0, 0, 0, 0, 0x60, 0, 0, 0, ...be(inner.length, 2), o.proto === "udp" ? 17 : 58, 1, ...v6(o.src), ...v6(o.dst), ...inner];
    next = 58; body = [t & 255, (i.code ?? 0) & 255, 0, 0, ...rest];
    put(body, 2, checksum([...pseudo(58, body.length), ...body]));
  } else if (ip.proto === "udp") { next = 17; body = udp(ip.udp, pseudo); }
  else if (ip.proto === "tcp") { next = 6; body = tcp(ip.tcp, pseudo); }
  else if (ip.proto === "ospf6" && ip.ospf6) { next = 89; body = routing.ospf3(ip.ospf6, ip); }
  else body = label("IPv6 payload");
  return [0x60, 0, 0, 0, ...be(body.length, 2), next, (ip.hl ?? 64) & 255, ...v6(ip.src), ...v6(ip.dst), ...body];
}

// ---------------------------------------------------------------- link layer
const bridge = b => [...be(b?.[0] ?? 32768, 2), ...mac(b?.[1])];
function bpdu(b = {}) {
  const tcn = !!b.tcn, rapid = b.version === 2;
  return [0x42, 0x42, 3, 0, 0, rapid ? 2 : 0, tcn ? 0x80 : rapid ? 2 : 0, ...(tcn ? [] : [(b.tc ? 1 : 0) | (b.tca ? 0x80 : 0), ...bridge(b.root), ...be(b.cost, 4), ...bridge(b.bridge ?? b.sender ?? b.root),
    ...be(typeof b.port === "number" ? b.port : 0x8001, 2), ...be((b.age ?? 0) * 256, 2), ...be((b.maxAge ?? 20) * 256, 2), ...be((b.hello ?? 2) * 256, 2), ...be((b.fwd ?? 15) * 256, 2), ...(rapid ? [0] : [])])];
}
const LINK = {lacpdu: [0x8809], lldp: [0x88cc], eapol: [0x888e], cdp: [], dtp: [], vtp: [], pagp: []};   // an EtherType, or none: an 802.3 length
const ENCODE = {lacpdu: f => link.lacp(f.lacpdu), lldp: f => link.lldp(f.lldp), eapol: f => link.eapol(f.eapol), cdp: f => link.cdp(f.cdp), dtp: f => link.dtp(f.dtp), vtp: f => link.vtp(f.vtp), pagp: f => link.pagp(f.pagp)};
function ethernet(f) {
  const head = [...mac(f.dst), ...mac(f.src), ...(f.vlan !== undefined ? [0x81, 0, ...be(((f.pcp ?? 0) << 13) | f.vlan, 2)] : [])];
  if (f.type === "ipv4") return [...head, 8, 0, ...packet4(f.ip, f.src)];
  if (f.type === "ipv6") return [...head, 0x86, 0xdd, ...packet6(f.ip6)];
  if (f.type === "arp") {
    const a = f.arp || {};
    return [...head, 8, 6, 0, 1, 8, 0, 6, 4, 0, a.op === "reply" ? 2 : 1, ...mac(a.sha), ...v4(a.spa), ...mac(a.tha), ...v4(a.tpa)];
  }
  if (f.type === "bpdu") { const body = bpdu(f.bpdu); return [...head, ...be(body.length, 2), ...body]; }
  if (f.type === "pppoed") { const tags = tagBytes(f.pppoe); return [...head, 0x88, 0x63, 0x11, PPPOE_CODES[f.pppoe.code] ?? 0, ...be(f.pppoe.session, 2), ...be(tags.length, 2), ...tags]; }
  if (f.type === "pppoes") {
    const protocol = f.ppp ? PPP_PROTOCOLS[f.ppp.protocol] : PPP_PROTOCOLS.ipv4, body = f.ppp ? pppBody(f.ppp) : packet4(f.ip, f.src);
    return [...head, 0x88, 0x64, 0x11, 0, ...be(f.pppoe.session, 2), ...be(body.length + 2, 2), ...be(protocol, 2), ...body];
  }
  if (Object.hasOwn(ENCODE, f.type)) {
    const body = ENCODE[f.type](f), type = LINK[f.type][0];
    return [...head, ...be(type ?? body.length, 2), ...body];
  }
  return [...head, 0x88, 0xb5, ...label("Frame of another kind")];   // 0x88B5: IEEE local experimental EtherType
}
const serial = f => {
  if (f.ppp) return [0xff, 3, ...be(PPP_PROTOCOLS[f.ppp.protocol], 2), ...pppBody(f.ppp)];
  const packet = f.ip6 ? packet6(f.ip6) : packet4(f.ip);
  const protocol = f.ip6 ? [0, f.type === "ppp" ? 0x57 : 0] : [0, f.type === "ppp" ? 0x21 : 0];
  return f.type === "ppp" ? [0xff, 3, ...protocol, ...packet] : [f.header?.address === "0x8f" ? 0x8f : 0x0f, 0, ...(f.ip6 ? [0x86, 0xdd] : [8, 0]), ...packet];
};
const isSerial = f => f.type === "ppp" || f.type === "hdlc";

/** The bytes of one recorded frame, without padding or the frame check sequence. Never throws. */
export function encodeFrame(f) {
  try { return Uint8Array.from(isSerial(f) ? serial(f) : ethernet(f)); }
  catch { return Uint8Array.from([...zeros(12), 0x88, 0xb5, ...label("Unreadable frame")]); }
}

// ---------------------------------------------------------------- lengths
// The counters need only how long a frame is, and every frame on every cable is counted, so nothing here builds a packet. Each line follows
// the encoder of the same name above; engine/test/monitor-length.test.js holds the two together.
const nameLength = name => String(name).split(".").reduce((n, l) => l ? n + 1 + Math.min(63, textLength(l)) : n, 1);
const dnsLength = m => {
  const six = String(m.a || "").includes(":"), found = "a" in m && (six || /^(\d{1,3}\.){3}\d{1,3}$/.test(m.a || ""));
  return 16 + nameLength(m.q) + (found ? 12 + (six ? 16 : 4) : 0);
};
function dhcpLength(m) {
  const hexes = s => String(s || "").split(":").filter(Boolean).length, info = m.relayInfo;
  const inner = info ? [info.circuitId, info.remoteId].reduce((n, x) => n + (hexes(x) ? 2 + hexes(x) : 0), 0) : 0;
  return 244 + 6 * [m.requested, m.server, m.lease, m.mask, m.router, m.dns].filter(Boolean).length + (inner ? 2 + inner : 0);
}
const dhcp6Length = m => 4 + (m.clientId ? 14 : 0) + (m.serverId ? 14 : 0) + (m.iaid !== undefined ? 16 + (m.address ? 28 : 0) : 0) + (m.dns ? 20 : 0) +
  (m.dnsRequested ? 6 : 0) + (m.status ? 6 + textLength(m.status) : 0);
/** message(udp).length, or null where message() is. SNMP and NetFlow datagrams say their own size (they were encoded to be sent). */
function messageLength(udp) {
  const m = udp.payload;
  if (typeof m === "string") return rawLength(m);
  if (m?.snmp || m?.netflow) return udp.size ?? message(udp).length;
  if (m?.ike) return zerosLength(Math.max(36, udpLength(udp)));
  if (m?.rtp) return zerosLength(Math.max(12, udpLength(udp)));
  for (const key of ["radius", "tftp", "apJoin"]) if (typeof m?.[key] === "string") return rawLength(m[key]);
  if (m?.rip) return routing.ripLength(m.rip);
  if (m?.ripng) return routing.ripLength(m.ripng);
  if (m?.dhcp6) return dhcp6Length(m.dhcp6);
  if ((udp.sport === 53 || udp.dport === 53) && typeof m?.q === "string") return dnsLength(m);
  if (typeof m?.dhcp === "string") return dhcpLength(m);
  if (m?.ntp) return 48;
  return null;
}
const udpBytes = u => 8 + (messageLength(u) ?? zerosLength(udpLength(u)));
function tcpBytes(t = {}) {
  const header = tcpHeaderLength(t.flags);
  if (t.data?.bgp) return header + routing.bgpLength(t.data.bgp);
  const n = t.len || 0;
  return header + (!n ? 0 : typeof t.data === "string" || (Array.isArray(t.data) && t.data.every(x => Number.isInteger(x))) ? n : zerosLength(n));
}
const labelLength = words => words.length + " (contents not exported)".length;   // as label() writes it
function packet4Length(ip = {}) {
  if (ip.frag) return 20 + zerosLength(ip.frag.bytes);
  if (ip.proto === "esp") return 28 + zerosLength(hiddenLength(ip.esp));
  if (ip.proto === "gre" && ip.gre) return 24 + (ip.gre.key !== undefined ? 4 : 0) + (ip.gre.inner ? packet4Length(ip.gre.inner) : 0);
  if (ip.proto === "udp") return 20 + udpBytes(ip.udp || {});
  if (ip.proto === "tcp") return 20 + tcpBytes(ip.tcp);
  if (ip.proto === "icmp") { const i = ip.icmp || {}; return 20 + (i.type === 0 || i.type === 8 ? 8 + zerosLength(i.size ?? 16) : 36); }
  if (ip.proto === "ospf" && ip.ospf) return 20 + routing.ospf2Length(ip.ospf);
  if (ip.proto === "eigrp" && ip.eigrp) return 20 + routing.eigrpLength(ip.eigrp);
  if (ip.proto === "igmp" && ip.igmp) return 32;
  if (ip.proto === "vrrp" && ip.vrrp) return 20 + routing.vrrpLength(ip.vrrp);
  if (ip.proto === "hsrp" && ip.hsrp) return 28 + routing.hsrpLength(ip.hsrp);
  return 20 + labelLength(/^[a-z0-9]{1,8}$/.test(ip.proto) ? ip.proto : "IP protocol");
}
function icmp6Length(i = {}) {
  const t = i.type, option = address => address ? 8 : 0;
  if (t === 128 || t === 129) return 8 + zerosLength(i.size ?? 16);
  if (t === 133) return 8 + option(i.slla);
  if (t === 134) return 16 + option(i.slla) + (i.prefix ? 32 : 0) + (i.extraPrefix ? 32 : 0);
  if (t === 135) return 24 + option(i.slla);
  if (t === 136) return 24 + option(i.tlla);
  return 56;
}
function packet6Length(ip = {}) {
  return 40 + (ip.proto === "icmp6" ? icmp6Length(ip.icmp) : ip.proto === "udp" ? udpBytes(ip.udp || {}) : ip.proto === "tcp" ? tcpBytes(ip.tcp)
    : ip.proto === "ospf6" && ip.ospf6 ? routing.ospf3Length(ip.ospf6) : labelLength("IPv6 payload"));
}
const LENGTHS = {lacpdu: f => link.lacpLength(f.lacpdu), lldp: f => link.lldpLength(f.lldp), eapol: f => link.eapolLength(f.eapol), cdp: f => link.cdpLength(f.cdp), dtp: f => link.dtpLength(f.dtp), vtp: f => link.vtpLength(f.vtp), pagp: f => link.pagpLength(f.pagp)};

/** encodeFrame(f).length, worked out without encoding. Never throws. */
export function wireLength(f) {
  try {
    if (isSerial(f)) return 4 + (f.ppp ? pppBody(f.ppp).length : f.ip6 ? packet6Length(f.ip6) : packet4Length(f.ip));
    const head = f.vlan !== undefined ? 18 : 14;
    if (f.type === "ipv4") return head + packet4Length(f.ip);
    if (f.type === "ipv6") return head + packet6Length(f.ip6);
    if (f.type === "arp") return head + 28;
    if (f.type === "pppoed") return head + 6 + tagBytes(f.pppoe).length;
    if (f.type === "pppoes") return head + 8 + (f.ppp ? pppBody(f.ppp).length : packet4Length(f.ip));
    if (f.type === "bpdu") return head + (f.bpdu?.tcn ? 7 : f.bpdu?.version === 2 ? 39 : 38);
    if (Object.hasOwn(LENGTHS, f.type)) return head + LENGTHS[f.type](f);
    return head + labelLength("Frame of another kind");
  } catch { return 14 + labelLength("Unreadable frame"); }
}

/** [{t, frame}] in time order -> {bytes, written, skipped, wireless, serial}. One file holds one kind of link: wireless frames are left out, and serial frames
 *  are written only when the capture holds nothing but serial frames of one kind. */
export function pcapFile(records) {
  const usable = records.filter(r => r.frame && r.frame.type !== "802.11");
  const kind = ["ppp", "hdlc"].find(k => usable.length && usable.every(r => r.frame.type === k));
  const kept = kind ? usable : usable.filter(r => r.frame.type !== "ppp" && r.frame.type !== "hdlc");
  // an Ethernet frame is never shorter than 60 bytes before its frame check sequence
  const padded = f => { const data = encodeFrame(f); if (kind || data.length >= 60) return data; const out = new Uint8Array(60); out.set(data); return out; };
  const encoded = kept.map(r => ({t: CAPTURE_EPOCH + r.t, data: padded(r.frame)}));
  const out = new Uint8Array(24 + encoded.reduce((n, p) => n + 16 + p.data.length, 0)), view = new DataView(out.buffer);
  view.setUint32(0, 0xa1b2c3d4, true); view.setUint16(4, 2, true); view.setUint16(6, 4, true);
  view.setUint32(16, 262144, true); view.setUint32(20, kind === "ppp" ? PPP : kind === "hdlc" ? HDLC : ETHERNET, true);
  let at = 24;
  for (const p of encoded) {
    const micro = Math.round(p.t * 1e6);
    view.setUint32(at, Math.floor(micro / 1e6), true); view.setUint32(at + 4, micro % 1e6, true);
    view.setUint32(at + 8, p.data.length, true); view.setUint32(at + 12, p.data.length, true);
    out.set(p.data, at + 16); at += 16 + p.data.length;
  }
  const wireless = records.filter(r => r.frame?.type === "802.11").length;
  return {bytes: out, written: encoded.length, skipped: records.length - encoded.length, wireless, serial: usable.length - kept.length};
}

/** What a saved capture left out and what to do about it, for a person; "" when nothing was left out. `how` says how to save one cable. */
export function leftOut({skipped, wireless, serial}, how) {
  const older = skipped - wireless - serial, count = (n, words) => `${n} ${words}${n === 1 ? "" : "s"}`;
  return [
    ...(serial ? [`${count(serial, "frame")} on serial lines ${serial === 1 ? "is" : "are"} not in it, because one file holds either Ethernet or one kind of serial line. ${how}`] : []),
    ...(wireless ? [`${count(wireless, "wireless frame")} ${wireless === 1 ? "is" : "are"} not in it.`] : []),
    ...(older > 0 ? [`${count(older, "older frame")} ${older === 1 ? "is" : "are"} no longer kept.`] : []),
  ].join(" ");
}
