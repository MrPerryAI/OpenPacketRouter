// Capture filters for Simulation: which recorded frames are listed and drawn. Protocols, one device and one address apply together.
// A project keeps them as {hide: [protocol], device, address}.
import {isIp6, ip6ToInt, intToIp6, maskOf6} from "../../engine/src/addr6.js";

const isIp = s => /^(\d{1,3}\.){3}\d{1,3}$/.test(s) && s.split(".").every(o => +o <= 255);
const isMac = s => /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(s);
const number = ip => ip.split(".").reduce((n, o) => n * 256 + +o, 0);
// One spelling per address. Only IPv6 needs rewriting; this runs for every frame, so MAC and IPv4 addresses must not go near the IPv6 parser.
const plain = a => a.includes(":") && !isMac(a) && isIp6(a) ? intToIp6(ip6ToInt(a)) : a.toLowerCase();

export const NO_CAPTURE = {device: "", address: "", hide: []};

/** Only what the filters understand, with everything else left out. */
export function cleanCapture(value) {
  const c = value && typeof value === "object" ? value : {};
  return {
    hide: Array.isArray(c.hide) ? c.hide.filter(k => typeof k === "string" && k.length <= 40).slice(0, 60) : [],
    device: typeof c.device === "string" ? c.device.slice(0, 60) : "",
    address: typeof c.address === "string" ? c.address.trim().slice(0, 60) : "",
  };
}
export const hasCapture = c => !!(c.hide.length || c.device || c.address);

/** The addresses a frame carries in the clear: MAC, ARP, IPv4 and IPv6, and those of a packet inside a GRE tunnel. */
export function frameAddresses(frame) {
  const out = new Set();
  const add = a => { if (typeof a === "string" && a) out.add(plain(a)); };
  const packet = ip => { if (!ip) return; add(ip.src); add(ip.dst); packet(ip.gre?.inner); };
  for (let f = frame; f; f = f.wifi ? f.payload : null) {
    add(f.src); add(f.dst);
    for (const k of ["addr1", "addr2", "addr3"]) add(f.wifi?.[k]);
    for (const k of ["sha", "spa", "tha", "tpa"]) add(f.arp?.[k]);
    packet(f.ip); packet(f.ip6);
  }
  return [...out];
}

/** Why the address box filters nothing, in plain words; empty when it is fine. */
export function addressProblem(text) {
  const t = String(text ?? "").trim(), [ip, bits, extra] = t.split("/");
  if (!t || isMac(t) || isIp(t) || (t.includes(":") && isIp6(t))) return "";
  if (extra === undefined && /^\d{1,3}$/.test(bits ?? "") && (isIp(ip) && +bits <= 32 || ip.includes(":") && isIp6(ip) && +bits <= 128)) return "";
  return "Type an IPv4, IPv6 or MAC address, or a network like 10.0.0.0/24.";
}

export function matchesCapture(capture, step) {
  if (!capture) return true;
  if (capture.hide?.includes(step.kind)) return false;
  if (capture.device && step.from !== capture.device && step.to !== capture.device) return false;
  const want = capture.address;
  if (!want || addressProblem(want)) return true;
  const addrs = step.addrs ?? [];
  const [ip, bits] = want.split("/");
  if (bits === undefined) return addrs.includes(plain(want));
  if (!isIp(ip)) { const mask = maskOf6(+bits), net = ip6ToInt(ip) & mask; return addrs.some(a => a.includes(":") && !isMac(a) && (ip6ToInt(a) & mask) === net); }
  const size = 2 ** (32 - +bits), base = Math.floor(number(ip) / size);
  return addrs.some(a => isIp(a) && Math.floor(number(a) / size) === base);
}
