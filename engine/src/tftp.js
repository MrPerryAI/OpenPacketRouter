// RFC 1350. UDP carries the wire bytes as a string with one code unit per octet.
import {sourceFor} from "./addr.js";
import {stackOf} from "./apps.js";
import {fileReader, receivedFile, validFile, validFileName, FLASH_CAPACITY} from "./files.js";

export const TFTP_PORT = 69;
const RRQ = 1, WRQ = 2, DATA = 3, ACK = 4, ERROR = 5;
const BLOCK_SIZE = 512, RETRIES = 4;
const ERRORS = {1: "File not found", 2: "Access denied", 3: "Storage full", 4: "Invalid TFTP request", 5: "Unknown transfer ID", 6: "File already exists"};
const word = n => String.fromCharCode((n >>> 8) & 255, n & 255);
const readWord = (s, i) => (s.charCodeAt(i) << 8) | s.charCodeAt(i + 1);
const request = (op, name) => word(op) + name + "\0octet\0";
const ack = block => word(ACK) + word(block);
const error = code => word(ERROR) + word(code) + ERRORS[code] + "\0";

export function decodeTftp(wire) {
  if (typeof wire !== "string" || wire.length < 2 || /[^\x00-\xff]/.test(wire)) return null;
  const op = readWord(wire, 0);
  if (op === RRQ || op === WRQ) {
    const [name, mode, ...tail] = wire.slice(2).split("\0");
    if (name && mode && tail.length === 1 && tail[0] === "") return {op, name, mode: mode.toLowerCase()};
  }
  if (op === DATA && wire.length >= 4 && wire.length <= 516) return {op, block: readWord(wire, 2), data: wire.slice(4)};
  if (op === ACK && wire.length === 4) return {op, block: readWord(wire, 2)};
  if (op === ERROR && wire.length >= 5 && /^[^\0]*\0$/.test(wire.slice(4))) return {op, code: readWord(wire, 2), message: wire.slice(4, -1)};
  return null;
}

export function describeTftp(wire) {
  const p = decodeTftp(wire);
  if (!p) return "Malformed TFTP packet";
  if (p.op <= WRQ) return `TFTP ${p.op === RRQ ? "RRQ" : "WRQ"} ${p.name} (${p.mode})`;
  if (p.op === DATA) return `TFTP DATA ${p.block} (${p.data.length} bytes)`;
  if (p.op === ACK) return `TFTP ACK ${p.block}`;
  return `TFTP ERROR ${p.code} (${p.message})`;
}

function nextTid(node) {
  for (let i = 0; i < 65535 - 33000 + 1; i++) {
    if (node.nextPort > 65535) node.nextPort = 33000;
    const port = node.nextPort;
    node.nextPort = port === 65535 ? 33000 : port + 1;
    if (!node.sockets.has(port) && !node.udpHandlers.has(port) && !node.udpService(port)) return port;
  }
  throw new Error("No UDP port available for TFTP");
}

function send(node, src, dst, sport, dport, wire) {
  return node.sendIp({src, dst, ttl: 64, proto: "udp", udp: {sport, dport, size: wire.length, payload: {tftp: wire}}});
}

// Shared stop-and-wait exchange. A DATA sender ignores duplicate ACKs. A receiver
// acknowledges duplicate DATA again, including the final block while it lingers.
function exchange(node, {src, dst, tid, peer, read, save, first, interval, client, finish}) {
  const net = node.net;
  let last, attempts = 0, generation = 0, offset = 0, block = read && client ? 0 : 1;
  let complete = false;
  const chunks = [];
  const close = () => { generation++; node.udpHandlers.delete(tid); };
  const end = result => { close(); finish(result); };
  const emit = () => send(node, src, dst, tid, peer ?? TFTP_PORT, last);
  const later = (seconds, fn) => net._forDevice(node, () => net._after(seconds, fn, !client || complete));
  function retry(id) {
    later(interval, () => {
      if (generation !== id) return;
      if (attempts++ === RETRIES) return end({ok: false, error: "Transfer timed out"});
      emit();
      retry(id);
    });
  }
  function transmit(wire) {
    last = wire;
    attempts = 0;
    if (!emit()) return end({ok: false, error: "No route to server"});
    retry(++generation);
  }
  function nextData() {
    const data = read(offset);
    offset += data.length;
    transmit(word(DATA) + word(block) + data);
  }
  node.udpHandlers.set(tid, (_, ip) => {
    if (ip.dst !== src) return;
    const packet = decodeTftp(ip.udp.payload?.tftp);
    if (ip.src !== dst || (peer !== null && ip.udp.sport !== peer)) {
      if (packet && packet.op !== ERROR) send(node, src, ip.src, tid, ip.udp.sport, error(5));
      return;
    }
    if (!packet) {
      send(node, src, dst, tid, ip.udp.sport, error(4));
      if (!complete) end({ok: false, error: ERRORS[4]});
      return;
    }
    if (packet.op === ERROR) {
      if (!complete) end({ok: false, code: packet.code, error: packet.message || ERRORS[packet.code] || "TFTP error"});
      return;
    }
    if (read) {
      if (packet.op !== ACK || packet.block !== block) return;
      if (peer === null) peer = ip.udp.sport;
      if (last.length < BLOCK_SIZE + 4 && readWord(last, 0) === DATA) return end({ok: true, bytes: offset});
      block = (block + 1) & 65535;
      nextData();
      return;
    }
    if (packet.op !== DATA) return;
    if (peer !== null && packet.block === ((block - 1) & 65535)) { emit(); return; }
    if (complete || packet.block !== block) return;
    if (peer === null) peer = ip.udp.sport;
    offset += packet.data.length;
    if (offset > FLASH_CAPACITY) {
      send(node, src, dst, tid, peer, error(3));
      return end({ok: false, code: 3, error: ERRORS[3]});
    }
    chunks.push(packet.data);
    block = (block + 1) & 65535;
    if (packet.data.length === BLOCK_SIZE) { transmit(ack(packet.block)); return; }
    const file = receivedFile(chunks, offset);
    save?.(file);
    complete = true;
    generation++;
    last = ack(packet.block);
    emit();
    later(2 * (RETRIES + 1), close);
    finish({ok: true, bytes: offset, file});
  });
  if (first !== undefined) transmit(first);
  else nextData();
  return {repeat: emit, close};
}

export function tftpEnabled(config) { return !!config && config.enabled !== false; }

export function tftpServerRequest(node, ip) {
  const cfg = node.services.tftp;
  const packet = decodeTftp(ip.udp.payload?.tftp);
  if (packet?.op === ERROR) return;
  const tid = nextTid(node);
  const deny = code => send(node, ip.dst, ip.src, tid, ip.udp.sport, error(code));
  if (!packet || packet.op > WRQ || packet.mode !== "octet") { deny(4); return; }
  const {name, op} = packet;
  if (!validFileName(name)) { deny(2); return; }
  const pending = node.tftpTransfers;
  const key = JSON.stringify([ip.dst, ip.src, ip.udp.sport, op, name]);
  if (pending.has(key)) { pending.get(key).repeat(); return; }
  const files = cfg.files || {};
  const exists = Object.hasOwn(files, name);
  if (op === RRQ && !exists) { deny(1); return; }
  if (op === WRQ && node.tftpWrites.has(name)) { deny(6); return; }
  if (op === WRQ) node.tftpWrites.add(name);
  const transfer = exchange(node, {
    src: ip.dst, dst: ip.src, tid, peer: ip.udp.sport, interval: 2,
    ...(op === RRQ ? {read: fileReader(files[name])} : {first: ack(0), save(file) {
      const tftp = {...node.services.tftp, files: {...node.services.tftp.files, [name]: file}};
      node.services = {...node.services, tftp};
      if (node.net.spec) node.net.spec = {...node.net.spec, nodes: node.net.spec.nodes.map(n => n.name === node.name ? {...n, services: node.services} : n)};
    }}),
    finish() {
      pending.delete(key);
      if (op === WRQ) node.tftpWrites.delete(name);
    },
  });
  if (node.udpHandlers.has(tid)) pending.set(key, transfer);
}

// Start on the existing network. The caller may drive the clock or run to completion.
export function startTftpCopy(net, source, dst, name, {file, finish}) {
  function fail(error) { finish({ok: false, error}); return null; }
  if (!validFileName(name)) return fail("Invalid file name");
  if (file !== undefined && !validFile(file)) return fail("Invalid file");
  let node;
  try { node = stackOf(net, source); }
  catch { return fail("This device has no IP interface"); }
  const route = node.route(dst);
  if (!route) return fail("No route to server");
  const src = sourceFor(node.ifaces[route.iface], route.nextHop), tid = nextTid(node);
  const read = file === undefined ? null : fileReader(file);
  return exchange(node, {src, dst, tid, peer: null, read, first: request(read ? WRQ : RRQ, name), interval: 1, client: true, finish});
}

export function tftpCopy(net, source, dst, name, {file} = {}) {
  let result;
  const transfer = startTftpCopy(net, source, dst, name, {file, finish: r => { result = r; }});
  if (!result) {
    try { net.waitFor(Infinity, () => !!result); }
    finally { if (!result) transfer?.close(); }
  }
  return result || {ok: false, error: "Transfer timed out"};
}
