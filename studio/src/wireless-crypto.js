// Synchronous browser equivalents for the engine's simulated clock. SHA-1
// follows FIPS 180-4, HMAC RFC 2104, PBKDF2 RFC 8018, and key wrap RFC 3394.
const utf8 = text => new TextEncoder().encode(text);
const join = (a, b) => { const out = new Uint8Array(a.length + b.length); out.set(a); out.set(b, a.length); return out; };
const rot = (x, n) => (x << n) | (x >>> (32 - n));

function sha1(input) {
  const size = Math.ceil((input.length + 9) / 64) * 64;
  const padded = new Uint8Array(size);
  const view = new DataView(padded.buffer);
  padded.set(input);
  padded[input.length] = 0x80;
  view.setBigUint64(size - 8, BigInt(input.length) * 8n);
  const state = new Int32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0]);
  const words = new Int32Array(80);
  for (let offset = 0; offset < size; offset += 64) {
    for (let i = 0; i < 16; i++) words[i] = view.getInt32(offset + i * 4);
    for (let i = 16; i < 80; i++) words[i] = rot(words[i - 3] ^ words[i - 8] ^ words[i - 14] ^ words[i - 16], 1);
    let [a, b, c, d, e] = state;
    for (let i = 0; i < 80; i++) {
      let f, k;
      if (i < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
      else if (i < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
      else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
      else { f = b ^ c ^ d; k = 0xca62c1d6; }
      const next = (rot(a, 5) + f + e + k + words[i]) | 0;
      e = d; d = c; c = rot(b, 30); b = a; a = next;
    }
    [a, b, c, d, e].forEach((value, i) => { state[i] += value; });
  }
  const out = new Uint8Array(20);
  const digest = new DataView(out.buffer);
  state.forEach((value, i) => digest.setInt32(i * 4, value));
  return out;
}

function hmac(key, digest = sha1) {
  const block = new Uint8Array(64);
  block.set(key.length > 64 ? digest(key) : key);
  const inner = block.map(b => b ^ 0x36), outer = block.map(b => b ^ 0x5c);
  return data => digest(join(outer, digest(join(inner, data))));
}
export const sha1Hmac = (key, data) => hmac(key)(data);
export function pmk(passphrase, ssid) {
  const hash = hmac(utf8(passphrase));
  const out = new Uint8Array(40);
  for (let block = 1; block <= 2; block++) {
    let u = hash(join(utf8(ssid), [0, 0, 0, block]));
    const t = u.slice();
    for (let iteration = 1; iteration < 4096; iteration++) {
      u = hash(u);
      for (let i = 0; i < 20; i++) t[i] ^= u[i];
    }
    out.set(t, (block - 1) * 20);
  }
  return out.subarray(0, 32);
}
export const nonce = size => globalThis.crypto.getRandomValues(new Uint8Array(size));
export function equal(a, b) {
  if (a.length !== b.length) return false;
  let differences = 0;
  for (let i = 0; i < a.length; i++) differences |= a[i] ^ b[i];
  return differences === 0;
}

// AES-128 (FIPS 197). Only the encryption primitive is needed for key wrap.
const double = byte => ((byte << 1) ^ (byte & 0x80 ? 0x11b : 0));
function multiply(a, b) {
  let product = 0;
  while (b) {
    if (b & 1) product ^= a;
    a = double(a);
    b >>>= 1;
  }
  return product;
}
const sbox = Uint8Array.from({length: 256}, (_, x) => {
  let inverse = x ? 1 : 0;
  for (let power = 254; power; power >>>= 1) {
    if (power & 1) inverse = multiply(inverse, x);
    x = multiply(x, x);
  }
  const rotateByte = n => (inverse << n) | (inverse >>> (8 - n));
  return inverse ^ rotateByte(1) ^ rotateByte(2) ^ rotateByte(3) ^ rotateByte(4) ^ 0x63;
});
function aes128(key) {
  const keys = new Uint8Array(176);
  keys.set(key);
  let rcon = 1;
  for (let i = 16; i < keys.length; i += 4) {
    let word = keys.slice(i - 4, i);
    if (i % 16 === 0) {
      const [a, b, c, d] = word;
      word = [sbox[b] ^ rcon, sbox[c], sbox[d], sbox[a]];
      rcon = double(rcon);
    }
    for (let j = 0; j < 4; j++) keys[i + j] = keys[i + j - 16] ^ word[j];
  }
  return input => {
    let state = input.map((value, i) => value ^ keys[i]);
    for (let round = 1; round <= 10; round++) {
      state = state.map((_, i) => sbox[state[(i + (i % 4) * 4) % 16]]);
      if (round < 10) for (let i = 0; i < 16; i += 4) {
        const column = state.slice(i, i + 4);
        const sum = column[0] ^ column[1] ^ column[2] ^ column[3];
        for (let j = 0; j < 4; j++) state[i + j] ^= sum ^ double(column[j] ^ column[(j + 1) % 4]);
      }
      state = state.map((value, i) => value ^ keys[16 * round + i]);
    }
    return state;
  };
}
export function wrapKey(key, data) {
  const encrypt = aes128(key);
  let a = new Uint8Array(8).fill(0xa6);
  const blocks = Array.from({length: data.length / 8}, (_, i) => data.slice(i * 8, (i + 1) * 8));
  for (let round = 0; round < 6; round++) for (let i = 0; i < blocks.length; i++) {
    const b = encrypt(join(a, blocks[i]));
    a = b.slice(0, 8);
    const prefix = new DataView(a.buffer);
    prefix.setBigUint64(0, prefix.getBigUint64(0) ^ BigInt(round * blocks.length + i + 1));
    blocks[i] = b.slice(8);
  }
  return blocks.reduce(join, a);
}

// MD5 is required by classic RADIUS (RFC 1321).
const md5Shifts = [[7, 12, 17, 22], [5, 9, 14, 20], [4, 11, 16, 23], [6, 10, 15, 21]];
const md5Constants = Int32Array.from({length: 64}, (_, i) => Math.floor(2 ** 32 * Math.abs(Math.sin(i + 1))));
export function md5(input) {
  const size = Math.ceil((input.length + 9) / 64) * 64;
  const padded = new Uint8Array(size);
  padded.set(input);
  padded[input.length] = 128;
  const view = new DataView(padded.buffer);
  view.setBigUint64(size - 8, BigInt(input.length) * 8n, true);
  const state = new Int32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476]);
  for (let offset = 0; offset < size; offset += 64) {
    let [a, b, c, d] = state;
    for (let i = 0; i < 64; i++) {
      const round = i >>> 4;
      let f, word;
      if (round === 0) { f = (b & c) | (~b & d); word = i; }
      else if (round === 1) { f = (d & b) | (~d & c); word = (5 * i + 1) % 16; }
      else if (round === 2) { f = b ^ c ^ d; word = (3 * i + 5) % 16; }
      else { f = c ^ (b | ~d); word = (7 * i) % 16; }
      const next = b + rot(a + f + md5Constants[i] + view.getInt32(offset + word * 4, true), md5Shifts[round][i % 4]);
      a = d; d = c; c = b; b = next | 0;
    }
    [a, b, c, d].forEach((value, i) => { state[i] += value; });
  }
  const out = new Uint8Array(16);
  const digest = new DataView(out.buffer);
  state.forEach((value, i) => digest.setInt32(i * 4, value, true));
  return out;
}
export const md5Hmac = (key, data) => hmac(key, md5)(data);
