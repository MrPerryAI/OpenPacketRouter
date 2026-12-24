// HTTPS as a teaching model of TLS 1.2 (RFC 5246): the records and handshake messages a capture shows, in the order they are sent,
// with the server name and the certificate's name readable and the request and page unreadable.
// THIS IS NOT ENCRYPTION. The "key" is made from the two random numbers that travel in the clear, the data is mixed with a simple
// stream, nothing is authenticated and the certificate is not checked. It only keeps page text out of a capture.
// Bytes are held in strings, one character for each byte, as TCP data is elsewhere in the engine (pcap.js writes them out as they are).

const TYPES = {20: "Change Cipher Spec", 21: "Alert", 22: "handshake", 23: "Application Data"};
const MESSAGES = {1: "Client Hello", 2: "Server Hello", 11: "Certificate", 14: "Server Hello Done", 16: "Client Key Exchange", 20: "Finished"};
const RECORD_LIMIT = 16384, SEAL = 24;   // AES-GCM adds 8 bytes of nonce and a 16 byte tag
const encoder = new TextEncoder(), decoder = new TextDecoder();

const chr = (...bytes) => String.fromCharCode(...bytes);
const u16 = n => chr((n >> 8) & 255, n & 255);
const u24 = n => chr((n >> 16) & 255) + u16(n);
const at16 = (s, i) => (s.charCodeAt(i) << 8) | s.charCodeAt(i + 1);
const at24 = (s, i) => (s.charCodeAt(i) << 16) | at16(s, i + 1);
const record = (type, body) => chr(type, 3, 3) + u16(body.length) + body;
const message = (type, body) => chr(type) + u24(body.length) + body;

/** A repeatable stream of bytes from a text seed (the simulator must give the same frames each run). */
function stream(seed) {
  let state = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) state = Math.imul(state ^ seed.charCodeAt(i), 0x01000193) >>> 0;
  return n => {
    let out = "";
    for (let i = 0; i < n; i++) {
      state ^= state << 13; state ^= state >>> 17; state ^= state << 5; state >>>= 0;
      out += chr(state & 255);
    }
    return out;
  };
}
const mix = (text, keys) => { const k = keys(text.length); let out = ""; for (let i = 0; i < text.length; i++) out += chr(text.charCodeAt(i) ^ k.charCodeAt(i)); return out; };

// ---------------------------------------------------------------- the certificate: just enough X.509 (DER) for a capture tool to read the name
const tlv = (tag, body) => chr(tag) + (body.length < 128 ? chr(body.length) : body.length < 256 ? chr(0x81, body.length) : chr(0x82) + u16(body.length)) + body;
const seq = (...parts) => tlv(0x30, parts.join(""));
// A piece at a time: a long page is too many arguments for one String.fromCharCode call.
const bytes = text => { const b = encoder.encode(text); let out = ""; for (let i = 0; i < b.length; i += 8192) out += String.fromCharCode(...b.subarray(i, i + 8192)); return out; };
const text = binary => decoder.decode(Uint8Array.from(binary, c => c.charCodeAt(0)));
const algorithm = last => seq(tlv(6, chr(0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, last)), tlv(5, ""));
const NAME_OID = chr(0x55, 4, 3);   // commonName
function certificate(name) {
  const dn = seq(tlv(0x31, seq(tlv(6, NAME_OID), tlv(0x0c, bytes(name)))));
  const fill = stream("key " + name);
  const tbs = seq(tlv(0xa0, tlv(2, chr(2))), tlv(2, chr(1)), algorithm(11), dn,
    seq(tlv(0x17, "260101000000Z"), tlv(0x17, "360101000000Z")), dn,
    seq(algorithm(1), tlv(3, chr(0) + seq(tlv(2, chr(0, 0x80) + fill(127)), tlv(2, chr(1, 0, 1))))));
  return seq(tbs, algorithm(11), tlv(3, chr(0) + fill(128)));
}
function certificateName(der) {
  const i = der.lastIndexOf(tlv(6, NAME_OID));   // the subject's name comes after the issuer's
  if (i < 0) return null;
  const at = i + NAME_OID.length + 2;
  return text(der.slice(at + 2, at + 2 + der.charCodeAt(at + 1)));
}

// ---------------------------------------------------------------- reading
/** True when TCP data begins with a TLS record. */
export const isTls = data => typeof data === "string" && data.length >= 5 && Object.hasOwn(TYPES, data.charCodeAt(0)) && data.charCodeAt(1) === 3 && data.charCodeAt(2) <= 4;

/** The records at the start of `data`: [{type, length, messages?: [{message, serverName?, certificate?}]}]. A record cut off by the end of a segment is listed with what is there. */
export function tlsRecords(data) {
  const out = [];
  let sealed = false;   // after Change Cipher Spec a handshake record is encrypted
  for (let i = 0; isTls(typeof data === "string" ? data.slice(i, i + 5) : data);) {
    const code = data.charCodeAt(i), length = at16(data, i + 3), body = data.slice(i + 5, i + 5 + length);
    i += 5 + length;
    if (code === 20) sealed = true;
    if (code !== 22) { out.push({type: TYPES[code], length}); continue; }
    const messages = [];
    if (sealed || body.charCodeAt(0) === 0) messages.push({message: "Finished"});   // an encrypted handshake message
    else for (let at = 0; at + 4 <= body.length;) {
      const type = body.charCodeAt(at), size = at24(body, at + 1), m = body.slice(at + 4, at + 4 + size);
      const entry = {message: MESSAGES[type] ?? `handshake message ${type}`};
      if (type === 1) { const name = helloName(m); if (name) entry.serverName = name; }
      if (type === 11 && m.length >= 6) entry.certificate = certificateName(m.slice(6, 6 + at24(m, 3)));
      messages.push(entry);
      at += 4 + size;
    }
    out.push({type: "handshake", length, messages});
  }
  return out;
}
/** A segment's TLS records in one line: "Server Hello, Certificate (www.school.lan), Server Hello Done". */
export const tlsSummary = data => tlsRecords(data).flatMap(r => r.type === "handshake"
  ? r.messages.map(m => m.serverName ? `${m.message} (server name ${m.serverName})` : m.certificate ? `${m.message} (${m.certificate})` : m.message)
  : [r.type === "Application Data" ? "Application Data, encrypted" : r.type]).join(", ");

/** The server_name extension of a Client Hello. */
function helloName(m) {
  let at = 34;
  at += 1 + m.charCodeAt(at);                 // session id
  at += 2 + at16(m, at);                      // cipher suites
  at += 1 + m.charCodeAt(at);                 // compression
  for (at += 2; at + 4 <= m.length; at += 4 + at16(m, at + 2)) if (at16(m, at) === 0) return text(m.slice(at + 9, at + 9 + at16(m, at + 7)));
  return null;
}

/** Collects whole records from a TCP stream. Returns null when what arrives is not TLS. */
function reader() {
  let buffer = "";
  return data => {
    buffer += data;
    const out = [];
    while (buffer.length >= 5) {
      if (!isTls(buffer)) return null;
      const length = at16(buffer, 3);
      if (buffer.length < 5 + length) break;
      out.push({code: buffer.charCodeAt(0), body: buffer.slice(5, 5 + length)});
      buffer = buffer.slice(5 + length);
    }
    return out;
  };
}

// ---------------------------------------------------------------- the two ends
const finished = fill => record(22, chr(0) + fill(39));
function sealer(keys) {
  return plain => {
    let out = "";
    for (let i = 0; i === 0 || i < plain.length; i += RECORD_LIMIT - SEAL) out += record(23, chr(0, 0, 0, 0, 0, 0, 0, 1) + mix(plain.slice(i, i + RECORD_LIMIT - SEAL), keys) + keys(16));
    return out;
  };
}
const opener = keys => body => { const out = mix(body.slice(8, -16), keys); keys(16); return out; };
const sessionKeys = (clientRandom, serverRandom) => ({fromClient: clientRandom + serverRandom + "c", fromServer: clientRandom + serverRandom + "s"});

/** The client's end. `send(bytes)` writes to the connection; `seed` makes its random number. */
export function tlsClient({serverName, seed, send}) {
  const fill = stream("client " + seed), random = fill(32), read = reader();
  let serverRandom = "", sealRequest, openReply, ready, certName = null, reply = "";
  const sni = serverName ? bytes(serverName) : "";
  const extension = sni ? u16(0) + u16(sni.length + 5) + u16(sni.length + 3) + chr(0) + u16(sni.length) + sni : "";
  return {
    start() { send(record(22, message(1, chr(3, 3) + random + chr(0) + u16(2) + u16(0x009c) + chr(1, 0) + u16(extension.length) + extension))); },
    /** Returns {error} when the other end is not speaking TLS. `whenReady` sends the request once the handshake is done. */
    receive(data, whenReady) {
      const records = read(data);
      if (!records) return {error: true};
      for (const {code, body} of records) {
        if (code === 23) { if (!openReply) return {error: true}; reply += openReply(body); continue; }
        if (code === 20) { ready = "changing"; continue; }
        if (ready === "changing") {   // the server's Finished
          ready = true;
          const keys = sessionKeys(random, serverRandom);
          const up = stream(keys.fromClient);
          sealRequest = sealer(up);
          openReply = opener(stream(keys.fromServer));
          send(sealRequest(bytes(whenReady)));
          continue;
        }
        let done = false;
        for (let at = 0; at + 4 <= body.length; at += 4 + at24(body, at + 1)) {
          const type = body.charCodeAt(at), m = body.slice(at + 4, at + 4 + at24(body, at + 1));
          if (type === 2) serverRandom = m.slice(2, 34);
          else if (type === 11) certName = certificateName(m.slice(6, 6 + at24(m, 3)));
          else if (type === 14) done = true;
          else return {error: true};
        }
        if (done) send(record(22, message(16, u16(256) + fill(256))) + record(20, chr(1)) + finished(fill));
      }
      return {};
    },
    get certificate() { return certName; },
    /** The page's bytes so far, as text. */
    get reply() { return text(reply); },
  };
}

/** The server's end. `request(text)` is called with what the client asked once it is complete; it returns the reply text. */
export function tlsServer({name, seed, send, request}) {
  const fill = stream("server " + seed), random = fill(32), read = reader();
  let clientRandom = "", seal, open, asked = "", answered = false, changed = false;
  return data => {
    const records = read(data);
    if (!records) return false;
    for (const {code, body} of records) {
      if (code === 20) { changed = true; continue; }
      if (code === 23) {
        if (!open) return false;
        asked += open(body);
        if (!answered && asked.includes("\r\n\r\n")) { answered = true; send(seal(bytes(request(text(asked)))), true); }
        continue;
      }
      if (changed) {   // the client's Finished
        const keys = sessionKeys(clientRandom, random);
        open = opener(stream(keys.fromClient));
        seal = sealer(stream(keys.fromServer));
        send(record(20, chr(1)) + finished(fill));
      } else if (body.charCodeAt(0) === 1) {
        clientRandom = body.slice(6, 38);
        const cert = certificate(name);
        send(record(22, message(2, chr(3, 3) + random + chr(0) + u16(0x009c) + chr(0)) + message(11, u24(cert.length + 3) + u24(cert.length) + cert) + message(14, "")));
      } else if (body.charCodeAt(0) !== 16) return false;
    }
    return true;
  };
}
