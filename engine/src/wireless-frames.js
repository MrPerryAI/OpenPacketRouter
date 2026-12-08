import {sha1Hmac, wrapKey} from "./wireless-crypto.js";

export const CHANNELS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 36, 40, 44, 48];
export const BEACON_INTERVAL = 100 * 1024 / 1e6;
export const RADIO = "Wlan0";
export const textBytes = text => new TextEncoder().encode(text);
export const macBytes = mac => Uint8Array.from(mac.split(":"), part => parseInt(part, 16));
export const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
export function bytes(...parts) {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}
const le16 = n => [n & 255, n >>> 8];
const ie = (id, value) => bytes([id, value.length], value);
const rates = channel => channel <= 11
  ? ie(1, [0x82, 0x84, 0x8b, 0x96, 12, 18, 24, 36])
  : ie(1, [0x8c, 18, 0x98, 36, 0xb0, 72, 96, 108]);
const extraRates = channel => channel <= 11 ? ie(50, [48, 72, 96, 108]) : [];
// RSN version 1, CCMP for group and pairwise traffic, one AKM (PSK), capabilities 0.
export const RSN = ie(48, [1, 0, 0, 15, 172, 4, 1, 0, 0, 15, 172, 4, 1, 0, 0, 15, 172, 2, 0, 0]);
const enterpriseRsn = RSN.slice();
enterpriseRsn[19] = 1; // 802.1X AKM selector
const rsn = security => security === "open" ? [] : security === "enterprise" ? enterpriseRsn : RSN;
const capabilities = secured => le16(1 | (secured ? 16 : 0));
const subtypes = {
  "Association Request": 0, "Association Response": 1, "Probe Request": 4, "Probe Response": 5,
  Beacon: 8, Disassociation: 10, Authentication: 11, Deauthentication: 12,
};

export function advertisement(wlan, time, beacon) {
  const fixed = new Uint8Array(12);
  const fields = new DataView(fixed.buffer);
  fields.setBigUint64(0, BigInt(Math.round(time * 1e6)), true);
  fields.setUint16(8, 100, true);
  fixed.set(capabilities(wlan.security !== "open"), 10);
  const channel = wlan.channel;
  return bytes(fixed, ie(0, textBytes(wlan.hidden && beacon ? "" : wlan.ssid)), rates(channel),
    channel <= 11 ? ie(3, [channel]) : [], beacon ? ie(5, [0, 1, 0, 0]) : [],
    extraRates(channel), rsn(wlan.security));
}
export const probeBody = (ssid, channel) => bytes(ie(0, textBytes(ssid)), rates(channel), extraRates(channel));
export const authBody = (transaction, status = 0) => bytes([0, 0], le16(transaction), le16(status));
export const assocRequest = wlan => bytes(capabilities(wlan.security !== "open"), le16(10),
  probeBody(wlan.ssid, wlan.channel), rsn(wlan.security));
export const assocResponse = (wlan, aid, status = 0) => bytes(capabilities(wlan.security !== "open"),
  le16(status), le16(status ? 0 : (aid | 0xc000)), rates(wlan.channel), extraRates(wlan.channel));
export const reasonBody = le16;

export function macFrame({subtype, addr1, addr2, addr3, seq, body, ds = 0, retry = false}) {
  const control = ds ? 0x08 : subtypes[subtype] << 4;
  return bytes([control, ds | (retry ? 8 : 0), 0, 0], macBytes(addr1), macBytes(addr2), macBytes(addr3), le16(seq << 4), body);
}
export const snap = etherType => [0xaa, 0xaa, 3, 0, 0, 0, etherType >>> 8, etherType & 255];

export function prfSha1(key, label, context, length) {
  const prefix = bytes(textBytes(label), [0], context);
  const chunks = [];
  for (let i = 0; i < Math.ceil(length / 20); i++) chunks.push(sha1Hmac(key, bytes(prefix, [i])));
  return bytes(...chunks).subarray(0, length);
}
const ordered = (a, b) => hex(a) < hex(b) ? bytes(a, b) : bytes(b, a);
export const derivePtk = (key, bssid, station, anonce, snonce) =>
  prfSha1(key, "Pairwise key expansion", bytes(ordered(macBytes(bssid), macBytes(station)), ordered(anonce, snonce)), 48);

const MIC_OFFSET = 81;
export function keyMic(kck, eapol) {
  const input = new Uint8Array(eapol);
  input.fill(0, MIC_OFFSET, MIC_OFFSET + 16);
  return sha1Hmac(kck, input).subarray(0, 16);
}
export const readMic = eapol => eapol.subarray(MIC_OFFSET, MIC_OFFSET + 16);

export function eapolKey(message, replay, nonce, ptk, gtk, security) {
  const networkRsn = rsn(security);
  let data = message === 2 ? networkRsn : [];
  if (message === 3) {
    const kde = ie(221, bytes([0, 15, 172, 1, 1, 0], gtk));
    const plain = bytes(networkRsn, kde);
    const pad = new Uint8Array((8 - plain.length % 8) % 8);
    if (pad.length) pad[0] = 221;
    data = wrapKey(ptk.subarray(16, 32), bytes(plain, pad));
  }
  const frame = new Uint8Array(99 + data.length);
  const fields = new DataView(frame.buffer);
  frame.set([2, 3], 0);                          // EAPOL version 2, Key
  fields.setUint16(2, frame.length - 4);
  frame[4] = 2;                                  // RSN Key descriptor
  fields.setUint16(5, [0x008a, 0x010a, 0x13ca, 0x030a][message - 1]);
  fields.setUint16(7, message % 2 ? 16 : 0);     // CCMP temporal key length
  fields.setBigUint64(9, replay);
  if (nonce) frame.set(nonce, 17);
  fields.setUint16(97, data.length);
  frame.set(data, 99);
  if (ptk) frame.set(keyMic(ptk.subarray(0, 16), frame), MIC_OFFSET);
  return frame;
}

// EAP packet inside an EAPOL data frame. Codes 1 and 2 carry EAP Identity (type 1).
export function eapIdentity(code, id, identity = "") {
  const data = code <= 2 ? bytes([1], textBytes(identity)) : [];
  const length = data.length + 4;
  return bytes([2, 0, length >>> 8, length & 255, code, id, length >>> 8, length & 255], data);
}
