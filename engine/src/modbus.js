// Modbus TCP (MODBUS Application Protocol 1.1b3 and the TCP implementation guide), on the simulator's own TCP, port 502.
// Built: read coils (1), read discrete inputs (2), read holding registers (3), write one coil (5), write one register (6),
// write several registers (16), and the exception answers 1 (function not offered), 2 (no such address) and 3 (bad value).
// Modbus has no login and no encryption: whoever can reach port 502 can read and write. That is the reason to keep it on a
// network of its own, behind an access list or a firewall. Compared with a real Modbus server in validate/modbus/.

import {tcpListen, tcpConnect, tcpWrite, tcpClose, tcpAbort} from "./tcp.js";

export const MODBUS_PORT = 502;
const TIMEOUT = 3;
export const FUNCTIONS = {1: "read coils", 2: "read discrete inputs", 3: "read holding registers", 5: "write one coil", 6: "write one register", 16: "write registers"};
export const EXCEPTIONS = {1: "the device does not offer that function", 2: "the device has no such address", 3: "the value or count is not allowed"};

const word = v => [(v >> 8) & 255, v & 255];
const at = (b, i) => (b[i] << 8) | b[i + 1];
/** MBAP header and PDU: transaction, protocol 0, length (unit and PDU), unit. */
export const adu = (tid, unit, pdu) => [...word(tid), 0, 0, ...word(pdu.length + 1), unit, ...pdu];
/** -> {tid, unit, pdu} or null. */
export function parseAdu(bytes) {
  if (!Array.isArray(bytes) || bytes.length < 8 || at(bytes, 2) !== 0 || at(bytes, 4) !== bytes.length - 6) return null;
  return {tid: at(bytes, 0), unit: bytes[6], pdu: bytes.slice(7)};
}

/** The request PDU for one of the functions. */
export function requestPdu({fc, address, count, values}) {
  if (fc === 5) return [5, ...word(address), values[0] ? 0xff : 0, 0];
  if (fc === 6) return [6, ...word(address), ...word(values[0])];
  if (fc === 16) return [16, ...word(address), ...word(values.length), values.length * 2, ...values.flatMap(word)];
  return [fc, ...word(address), ...word(count)];
}

/** The device's answer to a request PDU. `tables`: {coils: [bool], inputs: [bool], registers: [number]}. */
export function respondPdu(tables, pdu) {
  const fc = pdu[0], exception = code => [fc | 0x80, code];
  if (!FUNCTIONS[fc]) return exception(1);
  if (pdu.length < 5) return exception(3);
  const address = at(pdu, 1), second = at(pdu, 3);
  const beyond = (table, n) => address + n > table.length;
  if (fc === 1 || fc === 2) {
    const table = fc === 1 ? tables.coils : tables.inputs;
    if (second < 1 || second > 2000) return exception(3);
    if (beyond(table, second)) return exception(2);
    const bytes = new Array(Math.ceil(second / 8)).fill(0);
    for (let i = 0; i < second; i++) if (table[address + i]) bytes[i >> 3] |= 1 << (i % 8);
    return [fc, bytes.length, ...bytes];
  }
  if (fc === 3) {
    if (second < 1 || second > 125) return exception(3);
    if (beyond(tables.registers, second)) return exception(2);
    return [3, second * 2, ...tables.registers.slice(address, address + second).flatMap(word)];
  }
  if (fc === 5) {
    if (second !== 0 && second !== 0xff00) return exception(3);
    if (beyond(tables.coils, 1)) return exception(2);
    tables.coils[address] = second === 0xff00;
    return pdu.slice(0, 5);
  }
  if (fc === 6) {
    if (beyond(tables.registers, 1)) return exception(2);
    tables.registers[address] = second;
    return pdu.slice(0, 5);
  }
  if (second < 1 || second > 123 || pdu[5] !== second * 2 || pdu.length !== 6 + second * 2) return exception(3);
  if (beyond(tables.registers, second)) return exception(2);
  for (let i = 0; i < second; i++) tables.registers[address + i] = at(pdu, 6 + i * 2);
  return pdu.slice(0, 5);
}

/** What an answer PDU says, for the request that asked. */
export function readAnswer(request, pdu) {
  if (pdu[0] & 0x80) return {ok: false, exception: pdu[1], error: `exception ${pdu[1]}: ${EXCEPTIONS[pdu[1]] ?? "the device refused"}`};
  if (pdu[0] === 1 || pdu[0] === 2) return {ok: true, values: Array.from({length: request.count}, (_, i) => (pdu[2 + (i >> 3)] >> (i % 8)) & 1)};
  if (pdu[0] === 3) return {ok: true, values: Array.from({length: pdu[1] / 2}, (_, i) => at(pdu, 2 + i * 2))};
  return {ok: true};
}

export function describeModbus(bytes, toServer) {
  const m = parseAdu(bytes);
  if (!m) return null;
  const [code] = m.pdu, fc = code & 0x7f, name = FUNCTIONS[fc] ?? `function ${fc}`;
  if (!toServer) return code & 0x80 ? `Modbus reply ${m.tid}: ${name} refused, exception ${m.pdu[1]} (${EXCEPTIONS[m.pdu[1]] ?? "unknown"}).`
    : `Modbus reply ${m.tid}: ${name}${fc <= 3 ? `, ${m.pdu[1]} data bytes` : " done"}.`;
  const address = m.pdu.length >= 3 ? at(m.pdu, 1) : 0, second = m.pdu.length >= 5 ? at(m.pdu, 3) : 0;
  const detail = fc === 5 ? `${second ? "on" : "off"} at address ${address}` : fc === 6 ? `value ${second} at address ${address}` : `${second} from address ${address}`;
  return `Modbus request ${m.tid} to unit ${m.unit}: ${name}, ${detail}. No password is asked for.`;
}

/** Answer Modbus on the node's port 502 from `tables()`; `changed()` after a write. */
export function serveModbus(node, tables, changed) {
  tcpListen(node, MODBUS_PORT, conn => {
    conn.onEvent = (event, count, data) => {
      if (event !== "data" || node.retired) return;
      const m = parseAdu(data);
      if (!m) return tcpClose(conn);
      const pdu = respondPdu(tables(), m.pdu), reply = adu(m.tid, m.unit, pdu);
      node.log("modbus", `${conn.raddr}: ${FUNCTIONS[m.pdu[0]] ?? `function ${m.pdu[0]}`}${pdu[0] & 0x80 ? `, exception ${pdu[1]}` : ""}`);
      tcpWrite(conn, reply.length, reply);
      if (!(pdu[0] & 0x80) && [5, 6, 16].includes(pdu[0])) changed?.();
    };
    return true;
  });
}

/** A connection that sends requests one at a time. */
export class ModbusClient {
  constructor(node, host, unit = 1) { Object.assign(this, {node, host, unit, tid: 0, queue: [], pending: null, conn: null}); }
  /** `done({ok, values?, error?})` once. */
  request(req, done) {
    this.queue.push({req, done});
    if (!this.pending) this.next();
  }
  next() {
    if (this.pending || !this.queue.length) return;
    const job = this.pending = this.queue.shift();
    const net = this.node.net;
    net._after(TIMEOUT, () => { if (this.pending === job && !this.node.retired) this.fail("no answer from the device"); }, true);
    if (this.conn && !this.conn.dead && this.conn.state === "ESTABLISHED") return this.write();
    this.conn = tcpConnect(this.node, this.host, MODBUS_PORT, (event, count, data) => {
      if (this.node.retired) return;
      if (event === "connected") this.write();
      else if (event === "data") {
        const m = parseAdu(data), current = this.pending;
        if (!m || !current || m.tid !== this.tid) return;
        this.pending = null;
        current.done(readAnswer(current.req, m.pdu));
        this.next();
      } else if (event === "refused") this.fail("the connection was refused");
      else if (event === "icmp") this.fail("the device cannot be reached");
      else if (this.pending) this.fail("the connection closed");
    });
    if (!this.conn) this.fail("there is no route to the device");
  }
  write() {
    if (!this.pending) return;
    this.tid = this.tid % 65535 + 1;
    const bytes = adu(this.tid, this.unit, requestPdu(this.pending.req));
    tcpWrite(this.conn, bytes.length, bytes);
  }
  fail(error) {
    const job = this.pending; this.pending = null;
    if (this.conn && !this.conn.dead) tcpAbort(this.conn);
    this.conn = null;
    job?.done({ok: false, error});
    const rest = this.queue.splice(0);
    for (const other of rest) other.done({ok: false, error});
  }
  close() { if (this.conn && !this.conn.dead) tcpClose(this.conn); this.conn = null; }
}

const TABLES = {coils: {read: 1}, inputs: {read: 2}, registers: {read: 3}};
/** {do: "modbus", src, dst, op: "read" | "write", table: "coils" | "inputs" | "registers", address, count?, values?, unit?} */
export function modbusAction(net, a) {
  const n = net.node(a.src), node = n.l3 || n;
  const whole = v => Number.isInteger(v) && v >= 0 && v <= 0xffff;
  if (!TABLES[a.table] || !whole(a.address)) return {ok: false, error: "give coils, inputs or registers and an address from 0"};
  let req;
  if (a.op === "write") {
    if (a.table === "inputs") return {ok: false, error: "inputs can only be read: they come from the wiring"};
    if (!a.values?.length || !a.values.every(whole) || (a.table === "coils" && a.values.length !== 1)) return {ok: false, error: "give the value to write"};
    req = {fc: a.table === "coils" ? 5 : a.values.length === 1 ? 6 : 16, address: a.address, values: a.values};
  } else req = {fc: TABLES[a.table].read, address: a.address, count: a.count ?? 1};
  if (req.count !== undefined && !(whole(req.count) && req.count >= 1 && req.count <= (req.fc === 3 ? 125 : 2000))) return {ok: false, error: "that is more than one request can ask for"};
  const client = new ModbusClient(node, a.dst, a.unit ?? 1);
  let result = null;
  client.request(req, r => { result = r; });
  if (!result) net.waitFor(net.time + TIMEOUT + 1, () => result);
  client.close();
  return result ?? {ok: false, error: "no answer from the device"};
}
