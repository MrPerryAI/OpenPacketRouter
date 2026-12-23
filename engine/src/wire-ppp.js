// The bytes of PPPoE (RFC 2516) and of the PPP packets it carries: LCP (RFC 1661), PAP (RFC 1334), CHAP (RFC 1994), IPCP (RFC 1332).
// link.js and pcap.js both use these, so the sizes on a shaped line and in a capture file agree.
import {be, chars, v4, hex} from "./wire-bytes.js";

export const PPPOE_CODES = {PADI: 0x09, PADO: 0x07, PADR: 0x19, PADS: 0x65, PADT: 0xa7};
export const PPP_PROTOCOLS = {lcp: 0xc021, pap: 0xc023, chap: 0xc223, ipcp: 0x8021, ipv4: 0x0021};
const tag = (type, value) => [...be(type, 2), ...be(value.length, 2), ...value];
/** The tags of a discovery frame: Service-Name, AC-Name, Host-Uniq (RFC 2516 appendix A). */
export function tagBytes(m) {
  return [...(m.code === "PADT" ? [] : tag(0x0101, chars(m.service || ""))), ...(m.acName ? tag(0x0102, chars(m.acName)) : []), ...(m.hostUniq ? tag(0x0103, chars(m.hostUniq)) : [])];
}
export const pppoeTags = m => tagBytes(m).length;

const CODES = {"Configure-Request": 1, "Configure-Ack": 2, "Configure-Nak": 3, "Terminate-Request": 5, "Terminate-Ack": 6, "Echo-Request": 9, "Echo-Reply": 10};
const withLength = (code, id, data) => [code, id & 255, ...be(data.length + 4, 2), ...data];
const counted = s => [chars(s).length & 255, ...chars(s)];
/** One PPP packet, without its protocol number. */
export function pppBody(p) {
  if (p.protocol === "pap") return p.code === "Authenticate-Request" ? withLength(1, p.id, [...counted(p.name), ...counted(p.password)])
    : withLength(p.code === "Authenticate-Ack" ? 2 : 3, p.id, [0]);
  if (p.protocol === "chap") {
    if (p.code === "Success" || p.code === "Failure") return withLength(p.code === "Success" ? 3 : 4, p.id, []);
    const value = hex(String(p.value).replace(/(..)(?=.)/g, "$1:"));
    return withLength(p.code === "Challenge" ? 1 : 2, p.id, [value.length, ...value, ...chars(p.name || "")]);
  }
  // an echo carries a magic number, which is zero until one has been agreed (RFC 1661 clause 5.8)
  if (p.code === "Echo-Request" || p.code === "Echo-Reply") return withLength(CODES[p.code], p.id, [0, 0, 0, 0]);
  const options = p.protocol === "ipcp" ? (p.address !== undefined ? [3, 6, ...v4(p.address)] : [])
    : [...(p.mru !== undefined ? [1, 4, ...be(p.mru, 2)] : []), ...(p.auth === "pap" ? [3, 4, 0xc0, 0x23] : p.auth === "chap" ? [3, 5, 0xc2, 0x23, 5] : [])];
  return withLength(CODES[p.code] ?? 1, p.id, options);
}
