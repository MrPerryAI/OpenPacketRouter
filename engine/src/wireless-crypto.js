import {createCipheriv, createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual} from "node:crypto";

export const pmk = (passphrase, ssid) => pbkdf2Sync(passphrase, ssid, 4096, 32, "sha1");
export const sha1Hmac = (key, bytes) => createHmac("sha1", key).update(bytes).digest();
export const nonce = size => randomBytes(size);
export const equal = (a, b) => a.length === b.length && timingSafeEqual(a, b);
export function wrapKey(key, bytes) {
  const cipher = createCipheriv("id-aes128-wrap", key, new Uint8Array(8).fill(0xa6));
  return new Uint8Array([...cipher.update(bytes), ...cipher.final()]);
}

export const md5 = bytes => createHash("md5").update(bytes).digest();
export const md5Hmac = (key, bytes) => createHmac("md5", key).update(bytes).digest();
