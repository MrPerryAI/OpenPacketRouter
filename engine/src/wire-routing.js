// Routing and gateway protocols as their real packets: OSPF version 2 (RFC 2328) and 3 (RFC 5340), EIGRP (RFC 7868), HSRP version 0
// (RFC 2281) and version 2, VRRP version 2 (RFC 3768), RIP (RFC 2453), RIPng (RFC 2080) and BGP-4 (RFC 4271).
import {be, zeros, fit, v4, v6, mac, checksum, put, tlv, pseudo6} from "./wire-bytes.js";

// ---------------------------------------------------------------- OSPF
/** The Fletcher checksum of an LSA without its age (RFC 2328 12.1.7, computed as RFC 905 annex B says). */
function fletcher(bytes, at) {
  let c0 = 0, c1 = 0;
  for (const b of bytes) { c0 = (c0 + b) % 255; c1 = (c1 + c0) % 255; }
  const x = (((bytes.length - at - 1) * c0 - c1) % 255 + 255) % 255 || 255, y = (510 - c0 - x) % 255 || 255;
  return x * 256 + y;
}
const LINK = {p2p: 1, transit: 2, stub: 3};
function body2(type, b = {}) {
  if (type === 1) return [(b.abr ? 1 : 0) | (b.asbr ? 2 : 0), 0, ...be((b.links || []).length, 2),
    ...(b.links || []).flatMap(l => [...v4(l.id), ...v4(l.data), LINK[l.type] ?? 3, 0, ...be(l.metric, 2)])];
  if (type === 2) return [...v4(b.mask), ...(b.attached || []).flatMap(v4)];
  if (type === 3 || type === 4) return [...v4(b.mask), 0, ...be(b.metric, 3)];
  return [...v4(b.mask), b.eType === 2 ? 0x80 : 0, ...be(b.metric, 3), ...v4(b.fwd), ...v4(b.tag)];
}
const prefix6 = p => v6(p.net).slice(0, 4 * Math.ceil((p.len || 0) / 32));
function body3(type, b = {}) {
  if (type === 0x2001) return [(b.abr ? 1 : 0) | (b.asbr ? 2 : 0), ...be(b.options, 3),
    ...(b.links || []).flatMap(l => [l.type ?? 2, 0, ...be(l.metric, 2), ...be(l.ifid, 4), ...be(l.nIfid, 4), ...v4(l.nRid)])];
  if (type === 0x2002) return [0, ...be(b.options, 3), ...(b.attached || []).flatMap(v4)];
  if (type === 0x0008) return [(b.priority ?? 1) & 255, ...be(b.options, 3), ...v6(b.ll), ...be((b.prefixes || []).length, 4),
    ...(b.prefixes || []).flatMap(p => [p.len, 0, 0, 0, ...prefix6(p)])];
  return [...be((b.prefixes || []).length, 2), ...be(b.ref?.type, 2), ...v4(b.ref?.id), ...v4(b.ref?.adv),
    ...(b.prefixes || []).flatMap(p => [p.len, 0, ...be(p.metric, 2), ...prefix6(p)])];
}
// Each *Length function is the length of what the encoder beside it writes, from what the packet holds: the interface counters need only that.
const prefix6Length = p => Math.min(16, 4 * Math.ceil((p.len || 0) / 32));
const sum = (list, of) => (list || []).reduce((n, x) => n + of(x), 0);
const count = list => (list || []).length;
function bodyLength(version, type, b = {}) {
  if (version === 2) return type === 1 ? 4 + 12 * count(b.links) : type === 2 ? 4 + 4 * count(b.attached) : type === 3 || type === 4 ? 8 : 16;
  if (type === 0x2001) return 4 + 16 * count(b.links);
  if (type === 0x2002) return 4 + 4 * count(b.attached);
  if (type === 0x0008) return 24 + sum(b.prefixes, p => 4 + prefix6Length(p));
  return 12 + sum(b.prefixes, p => 4 + prefix6Length(p));
}
const lsaLength = (version, l) => 20 + bodyLength(version, l.type, l.body);
/** A whole LSA: header and body, length and checksum filled in. */
function lsa(version, l) {
  const body = version === 2 ? body2(l.type, l.body) : body3(l.type, l.body);
  const bytes = [...be(l.age, 2), ...(version === 2 ? [l.options ?? 2, l.type] : be(l.type, 2)), ...v4(l.id), ...v4(l.adv), ...be(l.seq, 4), 0, 0, ...be(20 + body.length, 2), ...body];
  return put(bytes, 16, fletcher(bytes.slice(2), 14));
}
const summaries = new WeakMap();   // an LSA body is replaced, never changed, so one working-out per body and sequence number is enough
export function lsaChecksum(version, l) {
  const known = summaries.get(l.body);
  if (known && known.seq === l.seq && known.options === l.options) return known.checksum;
  const b = lsa(version, l), checksum = b[16] * 256 + b[17];
  summaries.set(l.body, {seq: l.seq, options: l.options, checksum});
  return checksum;
}
/** The header the protocol process sends alone (database descriptions, acknowledgements). It says the LSA's length and checksum, which
 *  the protocol rarely needs (newerChecksum): they are worked out only then, or when the header is written into a capture. */
const BODY = Symbol("body");   // the LSA body a header stands for, so that copies of the same one need no checksum
export const copyHeader = h => Object.defineProperties({}, Object.getOwnPropertyDescriptors(h));   // a copy that still has not worked anything out
export function lsaHeader(version, l, age) {
  const {type, id, adv, seq, body} = l;
  if (!body) return {type, id, adv, seq, age, length: l.length, checksum: l.checksum};
  return Object.defineProperty({type, id, adv, seq, age, get length() { return lsaLength(version, {type, body}); }, get checksum() { return lsaChecksum(version, {type, id, adv, seq, age, body, options: this.options}); }}, BODY, {value: body});
}
/** Of two instances of an LSA with the same sequence number the one with the larger checksum is newer (RFC 2328 13.1): >0 if that is
 *  `a`, 0 if they say the same. A router that restarted can reach a sequence number it used before, with other contents. The options are
 *  left out: only a signed packet carries them here, and they say nothing the body does not. */
export function newerChecksum(version, a, b) {
  const x = a.body ?? a[BODY], y = b.body ?? b[BODY];
  if (x && x === y) return 0;
  const of = (l, body) => body ? lsaChecksum(version, {type: l.type, id: l.id, adv: l.adv, seq: l.seq, age: 0, body}) : l.checksum;
  const cx = of(a, x), cy = of(b, y);
  return cx === undefined || cy === undefined ? 0 : cx - cy;
}
const header = (version, h) => [...be(h.age, 2), ...(version === 2 ? [h.options ?? 2, h.type] : be(h.type, 2)), ...v4(h.id), ...v4(h.adv), ...be(h.seq, 4), ...be(h.checksum, 2), ...be(h.length, 2)];
const OSPF = {hello: 1, dd: 2, lsr: 3, lsu: 4, ack: 5};
const octets = text => (String(text || "").match(/../g) || []).map(x => parseInt(x, 16) & 255);   // ospf-auth.js keeps them as one run of hex digits
const ddFlags = f => (f?.i ? 4 : 0) | (f?.m ? 2 : 0) | (f?.ms ? 1 : 0);
export function ospf2(o) {
  const body = o.type === "hello" ? [...v4(o.mask), ...be(o.helloInterval, 2), o.options & 255, o.priority & 255, ...be(o.deadInterval, 4), ...v4(o.dr), ...v4(o.bdr), ...(o.neighbors || []).flatMap(v4)]
    : o.type === "dd" ? [...be(o.mtu, 2), o.options & 255, ddFlags(o.flags), ...be(o.seq, 4), ...(o.headers || []).flatMap(h => header(2, h))]
    : o.type === "lsr" ? (o.requests || []).flatMap(q => [...be(q.type, 4), ...v4(q.id), ...v4(q.adv)])
    : o.type === "lsu" ? [...be((o.lsas || []).length, 4), ...(o.lsas || []).flatMap(l => lsa(2, l))]
    : (o.headers || []).flatMap(h => header(2, h));
  // Authentication (RFC 2328 appendix D). A password travels in the header; with MD5 there is no checksum and the digest follows the packet.
  const a = o.auth, md5 = a?.type === "md5", password = a?.type === "simple";
  const field = md5 ? [0, 0, a.keyId & 255, 16, ...be(a.sequence, 4)] : password ? fit(octets(a.password), 8) : zeros(8);
  const bytes = [2, OSPF[o.type], ...be(24 + body.length, 2), ...v4(o.routerId), ...v4(o.area), 0, 0, 0, md5 ? 2 : password ? 1 : 0, ...field, ...body];
  if (md5) return [...bytes, ...fit(octets(a.digest), 16)];
  return put(bytes, 12, checksum([...bytes.slice(0, 16), ...bytes.slice(24)]));
}
export function ospf3(o, ip) {
  const options = be(o.options, 3);
  const body = o.type === "hello" ? [...be(o.ifid, 4), o.priority & 255, ...options, ...be(o.helloInterval, 2), ...be(o.deadInterval, 2), ...v4(o.dr), ...v4(o.bdr), ...(o.neighbors || []).flatMap(v4)]
    : o.type === "dd" ? [0, ...options, ...be(o.mtu, 2), 0, ddFlags(o.flags), ...be(o.seq, 4), ...(o.headers || []).flatMap(h => header(3, h))]
    : o.type === "lsr" ? (o.requests || []).flatMap(q => [0, 0, ...be(q.type, 2), ...v4(q.id), ...v4(q.adv)])
    : o.type === "lsu" ? [...be((o.lsas || []).length, 4), ...(o.lsas || []).flatMap(l => lsa(3, l))]
    : (o.headers || []).flatMap(h => header(3, h));
  const bytes = [3, OSPF[o.type], ...be(16 + body.length, 2), ...v4(o.routerId), ...v4(o.area), 0, 0, (o.instance ?? 0) & 255, 0, ...body];
  return put(bytes, 12, checksum([...pseudo6(ip, 89, bytes.length), ...bytes]));
}

export function ospf2Length(o) {
  return 24 + (o.auth?.type === "md5" ? 16 : 0) + (o.type === "hello" ? 20 + 4 * count(o.neighbors) : o.type === "dd" ? 8 + 20 * count(o.headers) : o.type === "lsr" ? 12 * count(o.requests)
    : o.type === "lsu" ? 4 + sum(o.lsas, l => lsaLength(2, l)) : 20 * count(o.headers));
}
export function ospf3Length(o) {
  return 16 + (o.type === "hello" ? 20 + 4 * count(o.neighbors) : o.type === "dd" ? 12 + 20 * count(o.headers) : o.type === "lsr" ? 12 * count(o.requests)
    : o.type === "lsu" ? 4 + sum(o.lsas, l => lsaLength(3, l)) : 20 * count(o.headers));
}

// ---------------------------------------------------------------- EIGRP
const EIGRP = {update: 1, query: 3, reply: 4, hello: 5, ack: 5};
const SOURCE = {static: 3, rip: 4, ospf: 6, bgp: 9, connected: 11};   // RFC 7868 external protocol IDs
const scaled = (bw, delay) => [...be(delay === null || delay === undefined ? 0xffffffff : delay * 256, 4), ...be(bw ? Math.floor(1e7 / bw) * 256 : 0xffffffff, 4)];
function route(e) {
  const metric = [...scaled(e.bw, e.delay), ...be(1500, 3), (e.hops ?? 0) & 255, 255, 1, 0, 0];
  const dest = [e.len, ...v4(e.net >>> 0).slice(0, Math.max(1, Math.ceil(e.len / 8)))];
  // next hop, originating router and AS, tag, external metric, reserved, protocol, flags
  return e.ext ? tlv(0x0103, [...zeros(4), ...zeros(4), ...zeros(4), ...zeros(4), ...zeros(4), 0, 0, SOURCE[e.ext] ?? 3, 0, ...metric, ...dest])
    : tlv(0x0102, [0, 0, 0, 0, ...metric, ...dest]);
}
export function eigrp(m) {
  const k = m.goodbye ? [255, 255, 255, 255, 255] : m.k || [1, 0, 1, 0, 0];
  const tlvs = m.op === "hello" ? [...tlv(0x0001, [...k, 0, ...be(m.hold ?? 15, 2)]), ...tlv(0x0004, [12, 0, 2, 0])]
    : (m.entries || []).flatMap(route);
  const flags = m.init ? 1 : 0;
  const bytes = [2, EIGRP[m.op] ?? 5, 0, 0, ...be(flags, 4), ...be(m.seq, 4), ...be(m.ack, 4), 0, 0, ...be(m.asn, 2), ...tlvs];
  return put(bytes, 2, checksum(bytes));
}

export const eigrpLength = m => 20 + (m.op === "hello" ? 20 : sum(m.entries, e => (e.ext ? 44 : 24) + 1 + Math.min(4, Math.max(1, Math.ceil(e.len / 8)))));

// ---------------------------------------------------------------- HSRP and VRRP
const HSRP_OP = {hello: 0, coup: 1, resign: 2};
const HSRP_STATE = {initial: 0, learn: 1, listen: 2, speak: 4, standby: 8, active: 16};
const HSRP2_STATE = {initial: 1, learn: 2, listen: 3, speak: 4, standby: 5, active: 6};
export function hsrp(h, sender) {
  if (h.version !== 2) return [0, HSRP_OP[h.op] ?? 0, HSRP_STATE[h.state] ?? 0, h.hello & 255, h.hold & 255, h.priority & 255, h.group & 255, 0, 99, 105, 115, 99, 111, 0, 0, 0, ...v4(h.ip)];
  return [1, 40, 2, HSRP_OP[h.op] ?? 0, HSRP2_STATE[h.state] ?? 1, 4, ...be(h.group, 2), ...mac(sender), ...be(h.priority, 4), ...be(h.hello * 1000, 4), ...be(h.hold * 1000, 4), ...v4(h.ip), ...zeros(12)];
}
export function vrrp(v) {
  const bytes = [0x21, v.vrid & 255, v.priority & 255, (v.ips || []).length, 0, v.interval & 255, 0, 0, ...(v.ips || []).flatMap(v4), ...zeros(8)];
  return put(bytes, 6, checksum(bytes));
}

export const hsrpLength = h => h.version !== 2 ? 20 : 42;
export const vrrpLength = v => 16 + 4 * count(v.ips);

// ---------------------------------------------------------------- RIP and RIPng
const RIP = {request: 1, response: 2};
export const rip = m => [RIP[m.command] ?? 2, m.version ?? 2, 0, 0, ...(m.entries || []).flatMap(e => [...be(e.family ?? 2, 2), ...be(e.tag, 2), ...v4(e.net), ...v4(m.version === 1 ? 0 : e.mask), ...v4(m.version === 1 ? 0 : e.nextHop), ...be(e.metric, 4)])];
export const ripng = m => [RIP[m.command] ?? 2, 1, 0, 0, ...(m.entries || []).flatMap(e => [...v6(e.nextHop ?? e.prefix), ...be(e.tag, 2), (e.len ?? 0) & 255, (e.nextHop !== undefined ? 255 : e.metric) & 255])];

export const ripLength = m => 4 + 20 * count(m.entries);   // RIPng entries are 20 bytes too

// ---------------------------------------------------------------- BGP
const prefixes = list => (list || []).flatMap(cidr => { const [net, len = 32] = String(cidr).split("/"); return [+len, ...v4(net).slice(0, Math.ceil(len / 8))]; });
const attribute = (flags, type, value) => [flags, type, value.length, ...value];
const ORIGIN = {igp: 0, egp: 1, incomplete: 2};
const BGP = {open: 1, update: 2, notification: 3, keepalive: 4};
export function bgp(m) {
  const asn = a => (a > 0xffff ? 23456 : a);
  let body = [];
  if (m.type === "open") {
    const capabilities = [1, 4, 0, 1, 0, 1, 2, 0, 65, 4, ...be(m.as, 4)];   // IPv4 unicast, route refresh, four-byte AS numbers
    body = [4, ...be(asn(m.as), 2), ...be(m.hold, 2), ...v4(m.routerId), capabilities.length + 6, ...[capabilities.slice(0, 6), capabilities.slice(6, 8), capabilities.slice(8)].flatMap(c => [2, c.length, ...c])];
  } else if (m.type === "notification") body = [m.code & 255, m.sub & 255];
  else if (m.type === "update") {
    const gone = prefixes(m.withdrawn), a = m.attrs;
    const attrs = !a ? [] : [...attribute(0x40, 1, [ORIGIN[a.origin] ?? 0]), ...attribute(0x40, 2, a.asPath?.length ? [2, a.asPath.length, ...a.asPath.flatMap(x => be(x, 4))] : []),
      ...attribute(0x40, 3, v4(a.nextHop)), ...(a.med !== undefined ? attribute(0x80, 4, be(a.med, 4)) : []), ...(a.localPref !== undefined ? attribute(0x40, 5, be(a.localPref, 4)) : [])];
    body = [...be(gone.length, 2), ...gone, ...be(attrs.length, 2), ...attrs, ...prefixes(m.nlri)];
  }
  return [...new Array(16).fill(255), ...be(19 + body.length, 2), BGP[m.type] ?? 4, ...body];
}
const prefixesLength = list => sum(list, cidr => { const [, len = 32] = String(cidr).split("/"); return 1 + Math.min(4, Math.ceil(len / 8)); });
export function bgpLength(m) {
  if (m.type === "open") return 49;
  if (m.type === "notification") return 21;
  if (m.type !== "update") return 19;
  const a = m.attrs, path = a?.asPath?.length;
  const attrs = !a ? 0 : 4 + 3 + (path ? 2 + 4 * path : 0) + 7 + (a.med !== undefined ? 7 : 0) + (a.localPref !== undefined ? 7 : 0);
  return 23 + prefixesLength(m.withdrawn) + attrs + prefixesLength(m.nlri);
}
