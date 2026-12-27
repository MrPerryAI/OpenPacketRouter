// The link protocols as their real frames' contents: LACP (IEEE 802.1AX), LLDP (IEEE 802.1AB), CDP and DTP (in an 802.3 frame with
// LLC and SNAP) and EAPOL (IEEE 802.1X) with its EAP packet (RFC 3748).
import {be, zeros, textLength, chars, mac, v4, hex, put, checksum, tlv} from "./wire-bytes.js";
import {encodeEap} from "./eap.js";

const lacpInfo = a => [...be(a?.sysPrio, 2), ...mac(a?.sys), ...be(a?.key, 2), ...be(a?.portPrio, 2), ...be(a?.port, 2), (a?.state ?? 0) & 255, 0, 0, 0];
export const lacp = m => [1, 1, 1, 20, ...lacpInfo(m.actor), 2, 20, ...lacpInfo(m.partner), 3, 16, ...zeros(14), 0, 0, ...zeros(50)];

const lldpTlv = (type, value) => [...be((type << 9) | (value.length & 511), 2), ...value];
export function lldp(m) {
  const caps = (m.caps || []).reduce((v, c) => v | ({repeater: 2, switch: 4, bridge: 4, router: 16, station: 128}[c] || 0), 0);
  return [...lldpTlv(1, [4, ...mac(m.chassisId)]), ...lldpTlv(2, [3, ...mac(m.portId)]), ...lldpTlv(3, be(m.ttl, 2)), ...lldpTlv(4, chars(m.portDescr).slice(0, 255)),
    ...lldpTlv(5, chars(m.sysName).slice(0, 255)), ...lldpTlv(6, chars(m.sysDescr).slice(0, 255)), ...lldpTlv(7, [...be(caps, 2), ...be(caps, 2)]), 0, 0];
}

const snap = pid => [0xaa, 0xaa, 3, 0, 0, 0x0c, ...be(pid, 2)];
export function cdp(m) {
  const caps = (m.caps || []).reduce((v, c) => v | ({router: 1, switch: 8, host: 16}[c] || 0), 0);
  const body = [2, (m.holdtime ?? 180) & 255, 0, 0, ...tlv(1, chars(m.deviceId)),
    ...(m.address ? tlv(2, [...be(1, 4), 1, 1, 0xcc, 0, 4, ...v4(String(m.address).split("/")[0])]) : []),
    ...tlv(3, chars(m.portId)), ...tlv(4, be(caps, 4)), ...tlv(5, chars(m.version)), ...tlv(6, chars(m.platform)),
    ...(m.nativeVlan !== undefined ? tlv(10, be(m.nativeVlan, 2)) : []), ...(m.duplex ? tlv(11, [m.duplex === "full" ? 1 : 0]) : []), ...(m.voiceVlan !== undefined ? tlv(14, [1, ...be(m.voiceVlan, 2)]) : [])];
  // the checksum of CDP treats a last odd byte as the low half of a word
  return [...snap(0x2000), ...put(body, 2, checksum(body.length % 2 ? [...body.slice(0, -1), 0, body.at(-1)] : body))];
}
const DTP_STATUS = {on: 0x81, desirable: 0x03, auto: 0x04, off: 0x02, access: 0x02, trunk: 0x81};
export const dtp = m => [...snap(0x2004), 1, ...tlv(1, [...chars(m.domain), 0]), ...tlv(2, [DTP_STATUS[m.status] ?? 0x04]), ...tlv(3, [0xa5]), ...tlv(4, mac(m.sender))];

// VTP: version, code, then the summary, subset or request fields of the public descriptions; the domain fills 32 bytes. The digest is
// the teaching model's (vtp.js).
const VTP_CODES = {summary: 1, subset: 2, request: 3};
const padded = (text, size) => [...chars(text).slice(0, size), ...zeros(size - Math.min(size, textLength(text)))];
const four = n => (n + 3) & ~3;
export function vtp(m) {
  const domain = m.domain || "", head = [...snap(0x2003), m.version ?? 1, VTP_CODES[m.code], (m.code === "summary" ? m.followers : m.code === "subset" ? 1 : 0) ?? 0,
    Math.min(32, textLength(domain)), ...padded(domain, 32)];
  if (m.code === "request") return [...head, ...zeros(4)];
  if (m.code === "summary") return [...head, ...be(m.revision, 4), ...v4(m.updater), ...zeros(12), ...String(m.digest).match(/../g).map(x => parseInt(x, 16))];
  return [...head, ...be(m.revision, 4), ...m.vlans.flatMap(v => {
    const length = textLength(v.name);
    return [12 + four(length), v.state === "suspend" ? 1 : 0, 1, length, ...be(v.id, 2), ...be(1500, 2), ...be(100000 + v.id, 4), ...padded(v.name, four(length))];
  })];
}

// PAgP: an Info packet with the sender's and the partner's view of the cable, then the device name and port name
export const pagp = m => [...snap(0x0104), 1, m.flags & 255, ...mac(m.deviceId), m.learn, m.priority, ...be(m.port, 4), ...be(m.groupCap, 4), ...be(m.groupIndex, 4),
  ...mac(m.partnerId), m.partnerLearn, m.partnerPriority, ...be(m.partnerPort, 4), ...be(m.partnerGroupCap, 4), ...be(m.partnerGroupIndex, 4),
  ...be(m.partnerCount, 2), 0, 2, ...tlv(1, chars(m.deviceName)), ...tlv(2, chars(m.portName))];

const EAPOL = {EAP: 0, Start: 1, Logoff: 2};
export function eapol(m) {
  const data = m.eap ? [...encodeEap(m.eap)] : [];
  return [m.version ?? 2, EAPOL[m.type] ?? 0, ...be(data.length, 2), ...data];
}

// The length of what each function above writes, from what the frame holds.
export const lacpLength = () => 110;
export const pagpLength = m => 8 + 46 + 8 + textLength(m.deviceName) + textLength(m.portName);
export const lldpLength = m => 36 + Math.min(255, textLength(m.portDescr)) + Math.min(255, textLength(m.sysName)) + Math.min(255, textLength(m.sysDescr));
export const cdpLength = m => 8 + 4 + 8 + 4 * 4 + textLength(m.deviceId) + textLength(m.portId) + textLength(m.version) + textLength(m.platform) +
  (m.address ? 17 : 0) + (m.nativeVlan !== undefined ? 6 : 0) + (m.duplex ? 5 : 0) + (m.voiceVlan !== undefined ? 7 : 0);
export const dtpLength = m => 34 + textLength(m.domain);
export const vtpLength = m => 8 + 36 + (m.code === "request" ? 4 : m.code === "summary" ? 36 : 4 + m.vlans.reduce((n, v) => n + 12 + four(textLength(v.name)), 0));
export function eapolLength({eap}) {
  if (!eap) return 4;
  if (!eap.method) return 8;
  return 4 + (eap.method === "Identity" ? 5 + textLength(eap.identity) : 6 + Math.floor((eap.challenge ?? eap.response).length / 2));
}
