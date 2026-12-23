// Small helpers for writing packets byte by byte (capture files).
const text = new TextEncoder();
export const CAPTURE_EPOCH = Date.UTC(2026, 0, 1) / 1000;   // the simulation's clock counts from here in a capture file and in NetFlow's clock
export const be = (value, n) => Array.from({length: n}, (_, i) => Math.floor((Number(value) || 0) / 256 ** (n - 1 - i)) % 256);
export const zeros = n => new Array(zerosLength(n)).fill(0);
export const fit = (bytes, n) => n === undefined ? bytes : bytes.length >= n ? bytes.slice(0, n) : bytes.concat(zeros(n - bytes.length));
export const chars = s => [...text.encode(String(s ?? ""))];
/** chars(s).length, without making the bytes. */
export function textLength(s) {
  const t = String(s ?? ""); let n = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i);
    if (c < 0x80) n += 1; else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c < 0xdc00 && (t.charCodeAt(i + 1) & 0xfc00) === 0xdc00) { n += 4; i++; } else n += 3;
  }
  return n;
}
/** raw(s).length, without making the bytes. */
export function rawLength(s) { for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 255) return textLength(s); return s.length; }
export const zerosLength = n => Math.max(0, Math.min(65535, Math.trunc(n) || 0));   // zeros(n).length
/** A wire image kept as one character per byte; text with anything wider than a byte is UTF-8. */
export const raw = s => { const out = []; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c > 255) return chars(s); out.push(c); } return out; };
export const mac = s => fit(String(s || "").split(":").map(x => parseInt(x, 16) || 0), 6);
export const hex = s => String(s || "").split(":").filter(Boolean).map(x => parseInt(x, 16) & 255);
export const v4 = s => fit(typeof s === "number" ? be(s, 4) : String(s || "").split(".").map(x => +x & 255), 4);
export function v6(s) {
  if (typeof s === "bigint" || /^\d+$/.test(String(s))) { let n = BigInt(s); const out = zeros(16); for (let i = 15; i >= 0; i--, n >>= 8n) out[i] = Number(n & 255n); return out; }
  const [head, tail] = String(s || "::").split("/")[0].split("::").map(x => x ? x.split(":") : []);
  const groups = tail === undefined ? head : [...head, ...zeros(8 - head.length - tail.length), ...tail];
  return fit(groups.flatMap(g => be(parseInt(g || "0", 16) || 0, 2)), 16);
}
export function checksum(bytes) {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 2) sum += (bytes[i] << 8) | (bytes[i + 1] ?? 0);
  while (sum > 0xffff) sum = (sum & 0xffff) + (sum >>> 16);
  return ~sum & 0xffff;
}
export const put = (bytes, at, value) => { bytes[at] = value >> 8; bytes[at + 1] = value & 255; return bytes; };
export const tlv = (type, value) => [...be(type, 2), ...be(value.length + 4, 2), ...value];   // the length counts the four bytes in front
export const pseudo4 = (ip, proto, length) => [...v4(ip.src), ...v4(ip.dst), 0, proto, ...be(length, 2)];
export const pseudo6 = (ip, proto, length) => [...v6(ip.src), ...v6(ip.dst), ...be(length, 4), 0, 0, 0, proto];
