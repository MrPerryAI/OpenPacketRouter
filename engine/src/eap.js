// EAP packets (RFC 3748) as RADIUS carries them (RFC 3579): Identity, MD5-Challenge, Success and Failure.
import {md5} from "./wireless-crypto.js";
import {bytes, textBytes} from "./wireless-frames.js";

const CODES = ["", "Request", "Response", "Success", "Failure"];
const METHODS = {1: "Identity", 4: "MD5-Challenge"};
const TYPES = {Identity: 1, "MD5-Challenge": 4};
const fromHex = text => Uint8Array.from(text.match(/../g) || [], b => parseInt(b, 16));
const toHex = data => Array.from(data, b => b.toString(16).padStart(2, "0")).join("");

/** RFC 3748 5.4: MD5 over the identifier, the password and the challenge. The password itself never travels. */
export const md5Response = (id, password, challenge) => toHex(md5(bytes([id], textBytes(password), fromHex(challenge))));

/** {code, id, method?, identity?, challenge?, response?} -> the octets. */
export function encodeEap({code, id, method, identity, challenge, response}) {
  const value = challenge ?? response;
  const data = !method ? [] : method === "Identity" ? bytes([1], textBytes(identity ?? "")) : bytes([TYPES[method], value.length / 2], fromHex(value));
  const length = 4 + data.length;
  return bytes([CODES.indexOf(code), id, length >>> 8, length & 255], data);
}

export function decodeEap(data) {
  if (!data || data.length < 4) return null;
  const code = CODES[data[0]], id = data[1], length = data[2] * 256 + data[3];
  if (!code || length < 4 || length > data.length) return null;
  if (length === 4) return {code, id};
  const method = METHODS[data[4]];
  if (!method) return null;
  if (method === "Identity") return {code, id, method, identity: new TextDecoder().decode(data.subarray(5, length))};
  const value = toHex(data.subarray(6, 6 + data[5]));
  return {code, id, method, ...(code === "Request" ? {challenge: value} : {response: value})};
}
