// TACACS+ (RFC 8907) over TCP port 49: ASCII login, exec authorization and accounting. The whole body is hidden with the shared key;
// only the 12-octet header is readable on the wire.
import {md5, nonce} from "./wireless-crypto.js";
import {bytes, textBytes} from "./wireless-frames.js";
import {connectStream, streamEvents} from "./stream.js";

export const TACACS_PORT = 49;
const VERSION = 0xc0, AUTHEN = 1, AUTHOR = 2, ACCT = 3;
const PASS = 1, FAIL = 2, GETPASS = 5, ERROR = 7;
const AUTHOR_PASS = 1, AUTHOR_FAIL = 0x10, ACCT_SUCCESS = 1, ACCT_ERROR = 2;
const toWire = data => String.fromCharCode(...data);
const fromWire = text => Uint8Array.from(text, c => c.charCodeAt(0));
const decoder = new TextDecoder();
const two = n => [n >>> 8, n & 255];

/** XOR with MD5(session, key, version, sequence, previous block) blocks (RFC 8907 4.5); the same call hides and reveals. */
function obfuscate(body, header, key) {
  const seed = bytes(header.subarray(4, 8), textBytes(key), [header[0], header[2]]);
  const out = new Uint8Array(body.length);
  let block = new Uint8Array(0);
  for (let i = 0; i < body.length; i++) {
    if (i % 16 === 0) block = md5(bytes(seed, block));
    out[i] = body[i] ^ block[i % 16];
  }
  return out;
}
function packet(type, seq, session, body, key) {
  const header = bytes([VERSION, type, seq, 0], session, [0, 0], two(body.length));
  return toWire(bytes(header, obfuscate(body, header, key)));
}
/** Whole packets at the front of `buffer`: {packets, rest}. A length that cannot be right empties the buffer. */
function split(buffer) {
  const packets = [];
  while (buffer.length >= 12) {
    const data = fromWire(buffer.slice(0, 12));
    const length = (data[8] * 256 + data[9]) * 65536 + data[10] * 256 + data[11];
    if (data[0] >>> 4 !== 0xc || length > 4096) return {packets, rest: ""};
    if (buffer.length < 12 + length) break;
    packets.push(fromWire(buffer.slice(0, 12 + length)));
    buffer = buffer.slice(12 + length);
  }
  return {packets, rest: buffer};
}
const open = (data, key) => ({type: data[1], seq: data[2], session: data.subarray(4, 8), body: obfuscate(data.subarray(12), data.subarray(0, 12), key)});

/** Readable header of a packet for the inspector; the body stays hidden. */
export function describeTacacs(wire) {
  if (typeof wire !== "string" || wire.length < 12 || wire.charCodeAt(0) >>> 4 !== 0xc) return null;
  const data = fromWire(wire.slice(0, 12)), type = {1: "Authentication", 2: "Authorization", 3: "Accounting"}[data[1]];
  return type ? {type, sequence: data[2], session: Array.from(data.subarray(4, 8), b => b.toString(16).padStart(2, "0")).join(""), bodyBytes: wire.length - 12} : null;
}

// Cut `body` from `at` into the given lengths; null unless they use it up exactly (a wrong key shows up here).
function cut(body, at, lengths) {
  if (at + lengths.reduce((a, b) => a + b, 0) !== body.length) return null;
  return lengths.map(n => decoder.decode(body.subarray(at, (at += n))));
}
const request = (values, fixed) => {
  const data = values.map(textBytes);
  return bytes(fixed, data.map(d => d.length), ...data);
};

/** One conversation with one server. `done(result)` gets {status: "pass" | "fail" | "error", privilege}; no answer at all gives undefined. */
function converse(node, {address, port = TACACS_PORT, key, source, timeout}, type, first, onReply, done) {
  const session = nonce(4);
  let stream = null, buffer = "", seq = 1, over = false;
  const finish = result => {
    if (over) return;
    over = true;
    if (stream) { if (result) stream.close(); else stream.abort(); }
    done(result);
  };
  const send = body => stream.write(packet(type, seq++, session, body, key));
  stream = connectStream(node, address, port, {
    open(s) { stream = s; send(first); },
    data(s, text) {
      const found = split(buffer + text);
      buffer = found.rest;
      for (const data of found.packets) {
        const reply = open(data, key);
        if (reply.type !== type || reply.seq !== seq || data.subarray(4, 8).join() !== session.join()) return finish({status: "error"});
        seq++;
        const result = onReply(reply.body, send);
        if (result) return finish(result);
      }
    },
    eof() { finish(undefined); },
    fail() { finish(undefined); },
  }, source ? {address: source} : {});
  if (!over && stream) node.net._after(timeout, () => finish(undefined), true);
  else if (!stream) finish(undefined);
}

/** ASCII login (or enable, with `enable`): the user name first, the password when the server asks for it. */
export function tacacsLogin(node, server, {username, password, enable}, done) {
  const user = textBytes(username);
  const start = bytes([1, enable ? 15 : 1, 1, enable ? 2 : 1, user.length, 0, 0, 0], user);
  converse(node, server, AUTHEN, start, (body, send) => {
    const length = body.length >= 6 ? body[2] * 256 + body[3] : 0, data = body.length >= 6 ? body[4] * 256 + body[5] : 0;
    if (body.length !== 6 + length + data) return {status: "error"};
    if (body[0] === GETPASS) {
      const word = textBytes(password);
      return void send(bytes(two(word.length), [0, 0, 0], word));
    }
    return {status: body[0] === PASS ? "pass" : body[0] === FAIL ? "fail" : "error"};
  }, done);
}

export function tacacsAuthorize(node, server, {username}, done) {
  const user = textBytes(username), args = ["service=shell", "cmd="].map(textBytes);
  const body = bytes([6, 1, 1, 1, user.length, 0, 0, args.length], args.map(a => a.length), user, ...args);
  converse(node, server, AUTHOR, body, reply => {
    const count = reply[1], lengths = [reply[2] * 256 + reply[3], reply[4] * 256 + reply[5], ...reply.subarray(6, 6 + count)];
    const parts = reply.length >= 6 + count ? cut(reply, 6 + count, lengths) : null;
    if (!parts) return {status: "error"};
    const level = parts.slice(2).map(a => /^priv-lvl=(\d+)$/.exec(a)?.[1]).find(Boolean);
    return {status: reply[0] === AUTHOR_PASS ? "pass" : reply[0] === AUTHOR_FAIL ? "fail" : "error", privilege: level === undefined ? undefined : +level};
  }, done);
}

export function tacacsAccount(node, server, {username, status, session}, done) {
  const user = textBytes(username), args = [`task_id=${session}`, "service=shell"].map(textBytes);
  const body = bytes([status === "start" ? 2 : 4, 6, 1, 1, 1, user.length, 0, 0, args.length], args.map(a => a.length), user, ...args);
  converse(node, server, ACCT, body, reply => ({status: reply.length >= 5 && reply[4] === ACCT_SUCCESS ? "pass" : "error"}), done);
}

// ---- the service on a server device: services.tacacs = {clients: {address: key}, users: {name: password}, privilege?: {name: 15}}
function serve(state, config, key, type, body, record) {
  const reply = (...parts) => bytes(...parts);
  const users = config.users || {};
  const has = name => Object.hasOwn(users, name);
  if (type === AUTHEN) {
    if (!state.login) {
      const [, , , service, userLength, portLength, addressLength, dataLength] = body;
      const parts = body.length >= 8 ? cut(body, 8, [userLength, portLength, addressLength, dataLength]) : null;
      if (!parts) return reply([ERROR, 0, 0, 0, 0, 0]);
      state.login = {username: parts[0], enable: service === 2};
      return reply([GETPASS, 1, 0, 0, 0, 0]);
    }
    const parts = body.length >= 5 ? cut(body, 5, [body[0] * 256 + body[1], body[2] * 256 + body[3]]) : null;
    if (!parts) return reply([ERROR, 0, 0, 0, 0, 0]);
    const name = state.login.enable && !state.login.username ? "$enab15$" : state.login.username;
    const ok = has(name) && users[name] === parts[0] && (!state.login.enable || name === "$enab15$" || config.privilege?.[name] === 15);
    return reply([ok ? PASS : FAIL, 0, 0, 0, 0, 0]);
  }
  const head = type === AUTHOR ? 8 : 9, count = body.length >= head ? body[head - 1] : 0;
  const lengths = [...body.subarray(head - 4, head - 1), ...body.subarray(head, head + count)];
  const parts = body.length >= head + count ? cut(body, head + count, lengths) : null;
  if (type === AUTHOR) {
    if (!parts) return reply([ERROR, 0, 0, 0, 0, 0]);
    if (!has(parts[0])) return reply([AUTHOR_FAIL, 0, 0, 0, 0, 0]);
    const level = config.privilege?.[parts[0]];
    const args = level === undefined ? [] : [textBytes(`priv-lvl=${level}`)];
    return reply([AUTHOR_PASS, args.length, 0, 0, 0, 0], args.map(a => a.length), ...args);
  }
  if (!parts) return reply([0, 0, 0, 0, ACCT_ERROR]);
  record({user: parts[0], action: body[0] & 2 ? "start" : "stop"});
  return reply([0, 0, 0, 0, ACCT_SUCCESS]);
}

/** The accept function for the TACACS+ service of `node` (see tcpInput). A client the server does not know is turned away. */
export function tacacsListener(node) {
  return conn => {
    const config = node.services.tacacs;
    if (!Object.hasOwn(config.clients || {}, conn.raddr)) return false;
    const key = config.clients[conn.raddr], state = {};
    let buffer = "";
    conn.onEvent = streamEvents(conn, {
      data(s, text) {
        const found = split(buffer + text);
        buffer = found.rest;
        for (const data of found.packets) {
          const got = open(data, key);
          const body = serve(state, config, key, got.type, got.body, entry =>
            node.recordAccounting({...entry, client: conn.raddr, protocol: "TACACS+"}));
          s.write(packet(got.type, got.seq + 1, got.session, body, key));
        }
      },
    });
    return true;
  };
}
