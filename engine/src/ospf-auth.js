// OSPF authentication is a teaching model: follows the published standard / documented behaviour, not compared frame-for-frame with real equipment.
// RFC 2328 App. A and D. Serialize the modeled packet to authenticate its wire fields, including its payload.
import {ipToInt} from "./addr.js";
import {md5} from "./wireless-crypto.js";
import {lsaChecksum} from "./wire-routing.js";

const TYPES = {hello: 1, dd: 2, lsr: 3, lsu: 4, ack: 5};
const LINK_TYPES = {p2p: 1, transit: 2, stub: 3};
const keyBytes = (secret, length) => {
  const bytes = new Uint8Array(length);
  bytes.set(new TextEncoder().encode(secret));
  return bytes;
};
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");

function packetBytes(o, auth) {
  const bytes = new Uint8Array(o.size - (auth.type === "md5" ? 16 : 0));
  const view = new DataView(bytes.buffer);
  let pos = 0;
  const u8 = n => { view.setUint8(pos, n); pos++; };
  const u16 = n => { view.setUint16(pos, n); pos += 2; };
  const u32 = n => { view.setUint32(pos, n); pos += 4; };
  const ip = a => u32(ipToInt(a));
  const header = l => {
    u16(l.age); u8(l.options ?? 2); u8(l.type); ip(l.id); ip(l.adv); u32(l.seq);
    u16(l.checksum ?? (l.body ? lsaChecksum(2, l) : 0)); u16(l.length ?? (l.body ? lsaLength(l) : 0));
  };
  const lsa = l => {
    header(l);
    const b = l.body;
    if (l.type === 1) {
      u8((b.asbr ? 2 : 0) | (b.abr ? 1 : 0)); u8(0); u16(b.links.length);
      for (const link of b.links) { ip(link.id); ip(link.data); u8(LINK_TYPES[link.type]); u8(0); u16(link.metric); }
    } else {
      ip(b.mask);
      if (l.type === 2) for (const router of b.attached) ip(router);
      else {
        u32(b.metric | (b.eType === 2 ? 0x80000000 : 0));
        if (l.type === 5 || l.type === 7) { ip(b.fwd); u32(b.tag); }
      }
    }
  };

  u8(o.version); u8(TYPES[o.type]); u16(bytes.length); ip(o.routerId); ip(o.area);
  u16(0); u16(auth.type === "md5" ? 2 : 1);
  if (auth.type === "md5") { u16(0); u8(auth.keyId); u8(16); u32(auth.sequence); }
  else { pos += 8; }   // the password field is excluded from the OSPF packet checksum

  switch (o.type) {
    case "hello":
      ip(o.mask); u16(o.helloInterval); u8(o.options); u8(o.priority); u32(o.deadInterval);
      ip(o.dr); ip(o.bdr); for (const neighbor of o.neighbors) ip(neighbor);
      break;
    case "dd":
      u16(o.mtu); u8(o.options); u8((o.flags.i ? 4 : 0) | (o.flags.m ? 2 : 0) | (o.flags.ms ? 1 : 0)); u32(o.seq);
      for (const h of o.headers) header(h);
      break;
    case "lsr":
      for (const r of o.requests) { u32(r.type); ip(r.id); ip(r.adv); }
      break;
    case "lsu":
      u32(o.lsas.length); for (const l of o.lsas) lsa(l);
      break;
    case "ack":
      for (const h of o.headers) header(h);
      break;
    default: throw new Error("Unknown OSPF packet type");
  }
  if (pos !== bytes.length) throw new Error("Incorrect OSPF packet size");
  return bytes;
}

export function lsaLength(l) {
  const b = l.body;
  return 20 + (l.type === 1 ? 4 + 12 * b.links.length : l.type === 2 ? 4 + 4 * b.attached.length : l.type === 3 || l.type === 4 ? 8 : 16);
}

function checksum(bytes) {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 2) {
    sum += (bytes[i] << 8) | (bytes[i + 1] ?? 0);
    sum = (sum & 0xffff) + (sum >>> 16);
  }
  return (~sum) & 0xffff;
}
function digest(o, auth, secret) {
  const packet = packetBytes(o, auth), input = new Uint8Array(packet.length + 16);
  input.set(packet);
  input.set(keyBytes(secret, 16), packet.length);
  return hex(md5(input));
}
function equal(a, b) {
  if (typeof b !== "string" || a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

/** Add the authentication of interface settings `i` to packet `o`; MD5 signs with `keyId` (the newest key unless said otherwise). */
export function signOspf(o, i, time, keyId = i.txKeyId) {
  if (i.authType === "null") return;
  if (i.authType === "simple") {
    if (!i.authKey) return "no OSPF authentication key configured";
    o.auth = {type: "simple", password: hex(keyBytes(i.authKey, 8))};
    o.auth.checksum = checksum(packetBytes(o, o.auth));
    return;
  }
  if (keyId === undefined) return "no OSPF MD5 key configured";
  o.size += 16;  // IP length includes the trailer, OSPF length excludes it
  o.auth = {type: "md5", keyId, sequence: Math.floor(time) >>> 0};
  o.auth.digest = digest(o, o.auth, i.md5Keys[keyId]);
}

export function verifyOspf(o, i, priorSequence = 0) {
  const auth = o.auth, type = auth?.type ?? "null";
  if (type !== i.authType) return `authentication type mismatch (received ${type}, expected ${i.authType})`;
  try {
    if (type === "simple") {
      if (!i.authKey || !equal(hex(keyBytes(i.authKey, 8)), auth.password)) return "OSPF password mismatch";
      if (auth.checksum !== checksum(packetBytes(o, auth))) return "OSPF packet checksum mismatch";
    } else if (type === "md5") {
      const key = i.md5Keys[auth.keyId];
      if (!Number.isInteger(auth.keyId) || !key) return "OSPF MD5 key ID is not configured";
      if (!Number.isInteger(auth.sequence) || auth.sequence < 0 || auth.sequence > 0xffffffff) return "invalid OSPF MD5 sequence";
      if (auth.sequence < priorSequence) return "stale OSPF MD5 sequence";
      if (!equal(digest(o, auth, key), auth.digest)) return "OSPF MD5 digest mismatch";
    }
  } catch {
    return "malformed OSPF authentication packet";
  }
}
