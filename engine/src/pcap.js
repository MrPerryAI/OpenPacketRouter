// A capture as a pcap file (https://datatracker.ietf.org/doc/draft-ietf-opsawg-pcap/), built from recorded frames: the plain copies a tap or
// the Studio keeps, never a live object. Only the fields written below reach the file; anything else is zero filler of the same length, so
// nothing a capture on a real cable could not show can get out through a field this module does not know.
// What Wireshark decodes: Ethernet, 802.1Q, ARP, IPv4, IPv6, ICMP, ICMPv6, TCP, UDP, SNMP, NetFlow 9, DNS, DHCP, NTP, syslog, RADIUS and
// spanning tree. Other protocols are written with a short text in place of their contents.
import {encodeSnmp} from "./snmp.js";
import {encodeFlows} from "./netflow.js";

const ETHERNET = 1, PPP = 9, HDLC = 104;
const START = Date.UTC(2026, 0, 1) / 1000;   // the simulation's clock counts from here in the file
const text = new TextEncoder();
const be = (value, n) => Array.from({length: n}, (_, i) => Math.floor((Number(value) || 0) / 256 ** (n - 1 - i)) % 256);
const zeros = n => new Array(Math.max(0, Math.min(65535, Math.trunc(n) || 0))).fill(0);
const fit = (bytes, n) => n === undefined ? bytes : bytes.length >= n ? bytes.slice(0, n) : bytes.concat(zeros(n - bytes.length));
const mac = s => fit(String(s || "").split(":").map(x => parseInt(x, 16) || 0), 6);
const v4 = s => fit(String(s || "").split(".").map(x => +x & 255), 4);
function v6(s) {
  const [head, tail] = String(s || "::").split("::").map(x => x ? x.split(":") : []);
  const groups = tail === undefined ? head : [...head, ...zeros(8 - head.length - tail.length), ...tail];
  return fit(groups.flatMap(g => be(parseInt(g || "0", 16) || 0, 2)), 16);
}
function checksum(bytes) {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 2) sum += (bytes[i] << 8) | (bytes[i + 1] ?? 0);
  while (sum > 0xffff) sum = (sum & 0xffff) + (sum >>> 16);
  return ~sum & 0xffff;
}
const put = (bytes, at, value) => { bytes[at] = value >> 8; bytes[at + 1] = value & 255; return bytes; };
const label = words => [...text.encode(`${words} (contents not exported)`)];

// ---------------------------------------------------------------- application data
function dnsName(name) { return [...String(name).split(".").filter(Boolean).flatMap(l => [l.length & 63, ...text.encode(l).slice(0, 63)]), 0]; }
function dns(m) {
  const reply = "a" in m, found = reply && /^(\d{1,3}\.){3}\d{1,3}$/.test(m.a || "");
  return [0, 1, ...be(reply ? (found ? 0x8180 : 0x8183) : 0x0100, 2), 0, 1, 0, found ? 1 : 0, 0, 0, 0, 0, ...dnsName(m.q), 0, 1, 0, 1,
    ...(found ? [0xc0, 12, 0, 1, 0, 1, ...be(300, 4), 0, 4, ...v4(m.a)] : [])];
}
const DHCP = {discover: 1, offer: 2, request: 3, decline: 4, ack: 5, nak: 6, release: 7, inform: 8};
function dhcp(m) {
  const reply = ["offer", "ack", "nak"].includes(m.dhcp);
  return [reply ? 2 : 1, 1, 6, 0, ...be(m.xid, 4), 0, 0, 0, 0, ...v4(m.ciaddr), ...v4(m.yiaddr), 0, 0, 0, 0, ...v4(m.giaddr), ...fit(mac(m.chaddr), 16), ...zeros(192),
    99, 130, 83, 99, 53, 1, DHCP[m.dhcp] ?? 0, ...(m.requested ? [50, 4, ...v4(m.requested)] : []), ...(m.mask ? [1, 4, ...v4(m.mask)] : []), ...(m.router ? [3, 4, ...v4(m.router)] : []), ...(m.dns ? [6, 4, ...v4(m.dns)] : []), 255];
}
function udpData(udp) {
  const m = udp.payload, ports = [udp.sport, udp.dport];
  if (m?.snmp) return [...encodeSnmp(m.snmp)];
  if (m?.netflow) return [...encodeFlows(m.netflow)];
  if (ports.includes(514) && typeof m === "string") return [...text.encode(m)];
  if (typeof m?.radius === "string") return [...m.radius].map(c => c.charCodeAt(0) & 255);
  if (ports.includes(53) && typeof m?.q === "string") return dns(m);
  if (typeof m?.dhcp === "string") return dhcp(m);
  if (m?.ntp) return fit([((m.ntp.li ?? 0) << 6) | ((m.ntp.vn ?? 4) << 3) | (m.ntp.mode ?? 3), m.ntp.stratum ?? 0, m.ntp.poll ?? 0], 48);
  let length = udp.size;
  if (length === undefined) try { length = JSON.stringify(m ?? null).length; } catch { length = 0; }
  return zeros(length);
}
/** TCP data: text and byte arrays are what travels; anything else is the engine's own structure, so only its length is kept. */
function tcpData(t) {
  const n = t.len || 0;
  if (!n) return [];
  if (typeof t.data === "string") return fit([...text.encode(t.data)], n);
  if (Array.isArray(t.data) && t.data.every(x => Number.isInteger(x))) return fit(t.data.map(x => x & 255), n);
  return zeros(n);
}

// ---------------------------------------------------------------- transport and network
const pseudo4 = (ip, proto, length) => [...v4(ip.src), ...v4(ip.dst), 0, proto, ...be(length, 2)];
const pseudo6 = (ip, proto, length) => [...v6(ip.src), ...v6(ip.dst), ...be(length, 4), 0, 0, 0, proto];
function udp(u, pseudo) {
  const data = udpData(u || {}), bytes = [...be(u?.sport, 2), ...be(u?.dport, 2), ...be(8 + data.length, 2), 0, 0, ...data];
  return put(bytes, 6, checksum([...pseudo(17, bytes.length), ...bytes]) || 0xffff);
}
const FLAGS = {F: 1, S: 2, R: 4, P: 8, A: 16};
function tcp(t = {}, pseudo) {
  const flags = [...String(t.flags || "")].reduce((v, c) => v | (FLAGS[c] || 0), 0);
  const bytes = [...be(t.sport, 2), ...be(t.dport, 2), ...be(t.seq, 4), ...be(t.ack, 4), 0x50, flags, ...be(t.win ?? 64240, 2), 0, 0, 0, 0, ...tcpData(t)];
  return put(bytes, 16, checksum([...pseudo(6, bytes.length), ...bytes]));
}
const PROTO = {icmp: 1, tcp: 6, udp: 17, gre: 47, esp: 50};
function icmp(i = {}) {
  const echo = i.type === 0 || i.type === 8, o = i.orig || {};
  const body = echo ? [...be(i.id, 2), ...be(i.seq, 2), ...zeros(i.size ?? 16)]
    : [0, 0, 0, 0, ...ipv4({src: o.src, dst: o.dst, ttl: 1}, PROTO[o.proto] ?? 253, 8), ...(o.proto === "icmp" ? [8, 0, 0, 0, ...be(o.id, 2), ...be(o.seq, 2)] : [...be(o.sport, 2), ...be(o.dport, 2), 0, 8, 0, 0])];
  const bytes = [i.type & 255, (i.code ?? 0) & 255, 0, 0, ...body];
  return put(bytes, 2, checksum(bytes));
}
function ipv4(ip, proto, length) {
  const h = [0x45, 0, ...be(20 + length, 2), 0, 0, 0x40, 0, (ip.ttl ?? 64) & 255, proto, 0, 0, ...v4(ip.src), ...v4(ip.dst)];
  return put(h, 10, checksum(h));
}
function packet4(ip = {}) {
  const pseudo = (proto, n) => pseudo4(ip, proto, n);
  let proto = PROTO[ip.proto] ?? 253, body;
  if (ip.proto === "icmp") body = icmp(ip.icmp);
  else if (ip.proto === "udp") body = udp(ip.udp, pseudo);
  else if (ip.proto === "tcp") body = tcp(ip.tcp, pseudo);
  else if (ip.proto === "esp") body = [...be(ip.esp?.spi, 4), ...be(ip.esp?.seq, 4), ...zeros((ip.size ?? 40) - 8)];   // only the two numbers in front of the encrypted part can be read
  else { proto = 253; body = label(/^[a-z0-9]{1,8}$/.test(ip.proto) ? ip.proto.toUpperCase() : "IP protocol"); }
  return [...ipv4(ip, proto, body.length), ...body];
}
function packet6(ip = {}) {
  const pseudo = (proto, n) => pseudo6(ip, proto, n);
  let next = 253, body;
  if (ip.proto === "icmp6") {
    const i = ip.icmp || {}, t = i.type;
    const rest = t === 128 || t === 129 ? [...be(i.id, 2), ...be(i.seq, 2), ...zeros(i.size ?? 16)]
      : t === 135 || t === 136 ? [0, 0, 0, 0, ...v6(i.target)] : zeros(t === 133 ? 4 : t === 134 ? 12 : 4);
    next = 58; body = [t & 255, (i.code ?? 0) & 255, 0, 0, ...rest];
    put(body, 2, checksum([...pseudo(58, body.length), ...body]));
  } else if (ip.proto === "udp") { next = 17; body = udp(ip.udp, pseudo); }
  else if (ip.proto === "tcp") { next = 6; body = tcp(ip.tcp, pseudo); }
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
const NAMES = {lacpdu: "LACP", lldp: "LLDP", cdp: "CDP", dtp: "DTP", eapol: "802.1X"};
function ethernet(f) {
  const head = [...mac(f.dst), ...mac(f.src), ...(f.vlan !== undefined ? [0x81, 0, ...be(f.vlan, 2)] : [])];
  if (f.type === "ipv4") return [...head, 8, 0, ...packet4(f.ip)];
  if (f.type === "ipv6") return [...head, 0x86, 0xdd, ...packet6(f.ip6)];
  if (f.type === "arp") {
    const a = f.arp || {};
    return [...head, 8, 6, 0, 1, 8, 0, 6, 4, 0, a.op === "reply" ? 2 : 1, ...mac(a.sha), ...v4(a.spa), ...mac(a.tha), ...v4(a.tpa)];
  }
  if (f.type === "bpdu") { const body = bpdu(f.bpdu); return [...head, ...be(body.length, 2), ...body]; }
  return [...head, 0x88, 0xb5, ...label(Object.hasOwn(NAMES, f.type) ? NAMES[f.type] : "Frame of another kind")];   // 0x88B5: IEEE local experimental EtherType
}
const serial = f => f.type === "ppp" ? [0xff, 3, 0, 0x21, ...packet4(f.ip)] : [f.header?.address === "0x8f" ? 0x8f : 0x0f, 0, 8, 0, ...packet4(f.ip)];

/** The bytes of one recorded frame (without the frame check sequence). Never throws. */
export function encodeFrame(f) {
  try { return Uint8Array.from(f.type === "ppp" || f.type === "hdlc" ? serial(f) : ethernet(f)); }
  catch { return Uint8Array.from([...zeros(12), 0x88, 0xb5, ...label("Unreadable frame")]); }
}

/** [{t, frame}] in time order -> {bytes, written, skipped}. One file holds one kind of link: wireless frames are left out, and serial frames
 *  are written only when the capture holds nothing but serial frames of one kind. */
export function pcapFile(records) {
  const usable = records.filter(r => r.frame && r.frame.type !== "802.11");
  const kind = ["ppp", "hdlc"].find(k => usable.length && usable.every(r => r.frame.type === k));
  const kept = kind ? usable : usable.filter(r => r.frame.type !== "ppp" && r.frame.type !== "hdlc");
  const encoded = kept.map(r => ({t: START + r.t, data: encodeFrame(r.frame)}));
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
  return {bytes: out, written: encoded.length, skipped: records.length - encoded.length};
}
