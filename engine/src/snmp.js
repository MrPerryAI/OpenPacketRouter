// SNMP version 2c (RFC 3416, BER encoding per RFC 1157 / X.690): the agent on a router or switch, the manager behind snmpget and snmpwalk,
// and the traps. Real datagrams: UDP 161 for requests, UDP 162 for traps. The community name travels as plain text, as it does in version 2c.
// Object identifiers are the standard ones: SNMPv2-MIB (RFC 3418) and IF-MIB (RFC 2863). Only reading is simulated: there is no set request.
import {sourceAddress} from "./management.js";
import {portStats} from "./counters.js";
import {Acl} from "./acl.js";

export const SNMP_PORT = 161, TRAP_PORT = 162;
const PDU = {"get-request": 0xa0, "get-next-request": 0xa1, "response": 0xa2, "get-bulk-request": 0xa5, "trap": 0xa7};
const TYPE = {integer: 0x02, string: 0x04, null: 0x05, oid: 0x06, counter: 0x41, gauge: 0x42, timeticks: 0x43, noSuchObject: 0x80, endOfMibView: 0x82};
const nameOf = (table, code) => Object.keys(table).find(k => table[k] === code);

export const OID = {
  sysDescr: "1.3.6.1.2.1.1.1", sysUpTime: "1.3.6.1.2.1.1.3", sysContact: "1.3.6.1.2.1.1.4", sysName: "1.3.6.1.2.1.1.5", sysLocation: "1.3.6.1.2.1.1.6",
  ifNumber: "1.3.6.1.2.1.2.1", ifIndex: "1.3.6.1.2.1.2.2.1.1", ifDescr: "1.3.6.1.2.1.2.2.1.2", ifSpeed: "1.3.6.1.2.1.2.2.1.5",
  ifAdminStatus: "1.3.6.1.2.1.2.2.1.7", ifOperStatus: "1.3.6.1.2.1.2.2.1.8", ifInOctets: "1.3.6.1.2.1.2.2.1.10", ifInDiscards: "1.3.6.1.2.1.2.2.1.13",
  ifInErrors: "1.3.6.1.2.1.2.2.1.14", ifOutOctets: "1.3.6.1.2.1.2.2.1.16", ifOutDiscards: "1.3.6.1.2.1.2.2.1.19",
};
/** Names of whole groups a walk may start at. */
export const GROUPS = {system: "1.3.6.1.2.1.1", interfaces: "1.3.6.1.2.1.2"};
const TRAP_OID = "1.3.6.1.6.3.1.1.4.1.0";   // snmpTrapOID.0
const TRAPS = {linkDown: "1.3.6.1.6.3.1.1.5.3", linkUp: "1.3.6.1.6.3.1.1.5.4", configChange: "1.3.6.1.2.1.47.2.0.1"};   // entConfigChange (RFC 4133)

export const validOid = text => typeof text === "string" && /^1\.3(\.\d{1,9}){0,30}$/.test(text);
/** A name (ifDescr, ifInOctets.2, system) or a numeric identifier -> the numeric one, or null. */
export function toOid(word) {
  if (validOid(word)) return word;
  const m = /^([A-Za-z]+)((?:\.\d+)*)$/.exec(String(word));
  const base = m && (OID[m[1]] ?? GROUPS[m[1]]);
  return base ? base + m[2] : null;
}
export function oidName(oid) {
  for (const [name, base] of Object.entries(OID)) if (oid === base || oid.startsWith(base + ".")) return name + oid.slice(base.length);
  return oid;
}
const parts = oid => oid.split(".").map(Number);
export const compareOid = (a, b) => {
  const x = parts(a), y = parts(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i];
  return x.length - y.length;
};

// ---------------------------------------------------------------- BER
const text = new TextEncoder();
const tlv = (tag, body) => {
  const n = body.length, len = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
  return [tag, ...len, ...body];
};
const int = (value, tag = 0x02) => {
  let v = BigInt(Math.trunc(value)); const out = [];
  do { out.unshift(Number(v & 255n)); v >>= 8n; } while (!((v === 0n && !(out[0] & 128)) || (v === -1n && out[0] & 128)));
  return tlv(tag, out);
};
const base128 = n => { const out = [n % 128]; for (n = Math.floor(n / 128); n; n = Math.floor(n / 128)) out.unshift(128 | n % 128); return out; };
const oidBytes = oid => { const [a, b, ...rest] = parts(oid); return tlv(0x06, [a * 40 + b, ...rest.flatMap(base128)]); };
function valueBytes({type = "null", value}) {
  if (type === "string") return tlv(TYPE.string, [...text.encode(String(value))]);
  if (type === "oid") return oidBytes(value);
  if (type === "integer" || type === "counter" || type === "gauge" || type === "timeticks") return int(value, TYPE[type]);
  return tlv(TYPE[type] ?? TYPE.null, []);
}
/** {community, pdu, requestId, bindings: [{oid, type, value}], errorStatus?, errorIndex? (get-bulk: nonRepeaters, maxRepetitions)} -> bytes. */
export function encodeSnmp(m) {
  const bindings = (m.bindings || []).flatMap(b => tlv(0x30, [...oidBytes(b.oid), ...valueBytes(b)]));
  const bulk = m.pdu === "get-bulk-request";
  const body = [...int(m.requestId), ...int(bulk ? m.nonRepeaters ?? 0 : m.errorStatus ?? 0), ...int(bulk ? m.maxRepetitions ?? 0 : m.errorIndex ?? 0), ...tlv(0x30, bindings)];
  return Uint8Array.from(tlv(0x30, [...int(1), ...tlv(TYPE.string, [...text.encode(m.community)]), ...tlv(PDU[m.pdu] ?? PDU.response, body)]));
}
export function decodeSnmp(bytes) {
  let at = 0;
  const head = () => {
    const tag = bytes[at++]; let n = bytes[at++];
    if (n & 128) { let count = n & 127; n = 0; while (count--) n = n * 256 + bytes[at++]; }
    return [tag, at + n];
  };
  const number = (end, signed) => { let v = signed && bytes[at] & 128 ? -1 : 0; while (at < end) v = v * 256 + bytes[at++]; return v; };
  const readInt = () => number(head()[1], true);
  const string = end => { const s = new TextDecoder().decode(bytes.subarray(at, end)); at = end; return s; };
  const oid = end => {
    const out = [Math.floor(bytes[at] / 40), bytes[at] % 40]; at++;
    let v = 0; while (at < end) { v = v * 128 + (bytes[at] & 127); if (!(bytes[at++] & 128)) { out.push(v); v = 0; } }
    return out.join(".");
  };
  head(); readInt();
  const community = string(head()[1]);
  const [pduTag] = head(), pdu = nameOf(PDU, pduTag);
  const requestId = readInt(), first = readInt(), second = readInt();
  const [, end] = head(), bindings = [];
  while (at < end) {
    head();
    const name = oid(head()[1]), [tag, stop] = head(), type = nameOf(TYPE, tag);
    const value = type === "string" ? string(stop) : type === "oid" ? oid(stop) : ["integer", "counter", "gauge", "timeticks"].includes(type) ? number(stop, type === "integer") : (at = stop, undefined);
    bindings.push({oid: name, ...(type && type !== "null" ? {type} : {}), ...(value !== undefined ? {value} : {})});
  }
  return {community, pdu, requestId, ...(pdu === "get-bulk-request" ? {nonRepeaters: first, maxRepetitions: second} : first || second ? {errorStatus: first, errorIndex: second} : {}), bindings};
}
/** What goes into a simulated UDP datagram: the message and its real length. */
const datagram = (sport, dport, message) => ({sport, dport, payload: {snmp: message}, size: encodeSnmp(message).length});

// ---------------------------------------------------------------- the values an agent has
/** The physical ports an agent reports, in order; ifIndex is the position. A switch's IP side reports the switch's ports. */
export function snmpPorts(node) {
  const owner = node.bridge || node;
  return Object.values(owner.ifaces).filter(i => !i.channel && !i.parent && !i.svi && i.media !== "wireless").map((i, n) => ({index: n + 1, name: i.name, iface: i, owner}));
}
export function portStatus({iface, owner, name}) {
  const admin = iface.adminDown || owner.blocked?.has(name) ? 2 : 1;
  return {admin, oper: admin === 1 && (iface.tunnel ? iface.tunnel.up : iface.link && iface.link.up !== false) ? 1 : 2};
}
const TUNNEL_SPEED = 100000;   // what a tunnel says until it is told otherwise: 100 kbit/s
export const portSpeed = ({iface}) => Math.min(4294967295, iface.tunnel ? TUNNEL_SPEED : iface.link?.speed ?? (iface.link?.ethernetSpeed ?? 1000) * 1e6);
const counter = n => n % 4294967296;

/** Every object the agent has, sorted by identifier. */
export function mibView(node) {
  const net = node.net, cfg = node.management?.snmp || {}, ports = snmpPorts(node), rows = [];
  const add = (name, suffix, type, value) => rows.push({oid: `${OID[name]}.${suffix}`, type, value});
  add("sysDescr", 0, "string", `OpenPacketRouter ${(node.bridge || node).kind}`);
  add("sysUpTime", 0, "timeticks", Math.round((net.time - node.bootTime) * 100));
  add("sysContact", 0, "string", cfg.contact ?? "");
  add("sysName", 0, "string", node.hostname ?? node.name);
  add("sysLocation", 0, "string", cfg.location ?? "");
  add("ifNumber", 0, "integer", ports.length);
  for (const p of ports) {
    const s = portStats(net, node.name, p.name), {admin, oper} = portStatus(p), n = p.index;
    add("ifIndex", n, "integer", n); add("ifDescr", n, "string", p.name); add("ifSpeed", n, "gauge", portSpeed(p));
    add("ifAdminStatus", n, "integer", admin); add("ifOperStatus", n, "integer", oper);
    add("ifInOctets", n, "counter", counter(s.inOctets)); add("ifInDiscards", n, "counter", counter(s.inDrops)); add("ifInErrors", n, "counter", counter(s.inErrors));
    add("ifOutOctets", n, "counter", counter(s.outOctets)); add("ifOutDiscards", n, "counter", counter(s.outDrops));
  }
  return rows.sort((a, b) => compareOid(a.oid, b.oid));
}

const END = oid => ({oid, type: "endOfMibView"});
function answer(node, q) {
  const view = mibView(node), next = oid => view.find(v => compareOid(v.oid, oid) > 0) ?? END(oid);
  if (q.pdu === "get-request") return q.bindings.map(b => view.find(v => v.oid === b.oid) ?? {oid: b.oid, type: "noSuchObject"});
  if (q.pdu === "get-next-request") return q.bindings.map(b => next(b.oid));
  // get-bulk: rows of every requested column; stops before the answer would not fit one Ethernet frame
  const rows = [];
  let at = q.bindings.map(b => b.oid);
  for (let r = 0; r < Math.min(q.maxRepetitions ?? 0, 20); r++) {
    const row = at.map(next);
    if (rows.length && encodeSnmp({community: q.community, pdu: "response", requestId: q.requestId, bindings: [...rows, ...row]}).length > 1400) break;
    rows.push(...row); at = row.map(v => v.oid);
  }
  return rows;
}

/** May this source use this community? The community must be configured, and its access list (when it names one) must permit the sender. */
function allowed(node, community, packet) {
  const c = node.management?.snmp?.communities?.find(x => x.name === community);
  if (!c) return false;
  if (!c.acl) return true;
  const acl = node.managementAcl || node.acl;
  return !!acl?.lists[c.acl]?.find(rule => acl.matches(rule, packet))?.permit;
}

export function snmpAgent(node) {
  return (payload, packet) => {
    const q = payload?.snmp;
    if (!q || !["get-request", "get-next-request", "get-bulk-request"].includes(q.pdu)) return undefined;
    if (!allowed(node, q.community, packet)) { node.log("snmp", `request from ${packet.src} with community "${q.community}": not answered (unknown community or not permitted)`); return undefined; }
    const reply = {community: q.community, pdu: "response", requestId: q.requestId, bindings: answer(node, q)};
    return {snmp: reply, wireSize: encodeSnmp(reply).length};
  };
}

// ---------------------------------------------------------------- the manager
/** Send one request; `done(response | null)` is called when the answer arrives or after `timeout` seconds. */
const WALK_LIMIT = 5000;   // far past the largest table here; a walk that gets there says so
/** The next free source port, back to the start of the dynamic range after the last port there is. */
function sourcePort(node) {
  if (node.nextPort > 65535) node.nextPort = 33000;
  const port = node.nextPort;
  node.nextPort = port === 65535 ? 33000 : port + 1;
  return port;
}
export function snmpRequest(node, dst, message, done, timeout = 2) {
  const net = node.net, sport = sourcePort(node), requestId = node.snmpRequestId = (node.snmpRequestId ?? 0) + 1;
  let over = false;
  const finish = r => { if (over) return; over = true; node.udpHandlers.delete(sport); node.sockets.delete(sport); done(r); };
  node.udpHandlers.set(sport, (payload, p) => { const r = payload?.snmp; if (p.src === dst && r?.pdu === "response" && r.requestId === requestId) finish(r); });
  if (!node.sendIp({dst, ttl: 64, proto: "udp", udp: datagram(sport, SNMP_PORT, {...message, requestId})})) return finish(null);
  net._after(timeout, () => finish(null), true);
}

const named = b => ({oid: b.oid, name: oidName(b.oid), type: b.type, value: b.value});
/** snmpget / snmpwalk from `a.src`: {ok, bindings} or {ok: false, error}. */
export function snmpAction(net, a) {
  const host = net.node(a.src), node = host.l3 || host, oid = toOid(a.oid);
  if (!oid) return {ok: false, error: `${a.oid} is not a name or object identifier this simulator knows`};
  const ask = (pdu, target) => {
    let got = null, over = false;
    net._forDevice(host, () => snmpRequest(node, a.dst, {community: a.community, pdu, bindings: [{oid: target}]}, r => { got = r; over = true; }));
    net.waitFor(net.time + 3, () => over);
    return got;
  };
  const silent = {ok: false, error: `No answer from ${a.dst}. Check the address, the community name, any access list and the path.`};
  if (a.next) {   // one step: whatever follows the name given, in this group or a later one
    const r = ask("get-next-request", oid);
    if (!r) return silent;
    return {ok: true, bindings: r.bindings.filter(b => b.type !== "endOfMibView").map(named)};
  }
  if (!a.walk) {
    let r = ask("get-request", oid);
    if (!r) return silent;
    // `snmpget ... sysName` means the one value there is: sysName.0
    if (r.bindings[0]?.type === "noSuchObject" && !oid.endsWith(".0")) r = ask("get-request", `${oid}.0`) ?? r;
    return r.bindings[0]?.type === "noSuchObject" ? {ok: false, error: `${a.dst} has no value at ${a.oid}`} : {ok: true, bindings: r.bindings.map(named)};
  }
  const bindings = [], cut = why => ({ok: true, bindings, stopped: `The walk stopped after ${bindings.length} values: ${why} To see the rest, walk one name at a time, for example ifDescr or ifInOctets.`});
  for (let at = oid; ;) {
    if (bindings.length >= WALK_LIMIT) return cut("that is the most one walk reads.");
    const r = ask("get-next-request", at);
    if (!r) return bindings.length ? cut(`${a.dst} did not answer the next request.`) : silent;
    const b = r.bindings[0];
    if (!b || b.type === "endOfMibView" || !b.oid.startsWith(oid + ".")) break;
    bindings.push(named(b)); at = b.oid;
  }
  if (!bindings.length) {   // the name of one value: print it, as walking a single value does
    const r = ask("get-request", oid), b = r?.bindings[0];
    if (b && !["noSuchObject", "noSuchInstance", "endOfMibView"].includes(b.type)) bindings.push(named(b));
  }
  return bindings.length ? {ok: true, bindings} : {ok: false, error: `${a.dst} has no values under ${a.oid}`};
}

// ---------------------------------------------------------------- traps
/** Send one notification to every trap receiver of `node`. */
export function sendTrap(node, trap, extra = []) {
  const cfg = node.management?.snmp;
  const src = sourceAddress(node, node.management?.trapSource);
  for (const h of cfg?.hosts || []) {
    const message = {community: h.community, pdu: "trap", requestId: node.snmpRequestId = (node.snmpRequestId ?? 0) + 1, bindings: [
      {oid: `${OID.sysUpTime}.0`, type: "timeticks", value: Math.round((node.net.time - node.bootTime) * 100)},
      {oid: TRAP_OID, type: "oid", value: TRAPS[trap]},
      {oid: `${OID.sysName}.0`, type: "string", value: node.hostname ?? node.name},
      ...extra]};
    node.log("snmp", `trap ${trap} to ${h.address}`);
    node.sendIp({...(src ? {src} : {}), dst: h.address, ttl: 64, proto: "udp", udp: datagram(sourcePort(node), TRAP_PORT, message)});
  }
}
export function decodeTrap(message) {
  const value = base => message.bindings.find(b => b.oid === base || b.oid.startsWith(base + "."))?.value;
  const trapOid = message.bindings.find(b => b.oid === TRAP_OID)?.value;
  return {trap: nameOf(TRAPS, trapOid) ?? trapOid, sysName: value(OID.sysName), ifName: value(OID.ifDescr)};
}

const wants = (node, kind) => !!node.management?.snmp?.traps?.includes(kind) && node.management.snmp.hosts?.length;
/** A cable went up or down (network.js): each end with link traps on says so, shortly afterwards. */
export function linkTraps(net, link, was) {
  if (!net.started || link.up === was) return;
  for (const end of [link.a, link.b]) {
    const device = end.node, agent = device.l3 || device;
    if (!agent || !wants(agent, "link")) continue;
    const up = link.up;
    net._forDevice(device, () => net._after(0.05, () => {
      const p = snmpPorts(agent).find(x => x.name === end.name);
      if (!p) return;
      const {admin, oper} = portStatus(p);
      sendTrap(agent, up ? "linkUp" : "linkDown", [
        {oid: `${OID.ifIndex}.${p.index}`, type: "integer", value: p.index}, {oid: `${OID.ifDescr}.${p.index}`, type: "string", value: p.name},
        {oid: `${OID.ifAdminStatus}.${p.index}`, type: "integer", value: admin}, {oid: `${OID.ifOperStatus}.${p.index}`, type: "integer", value: oper}]);
    }));
  }
}
/** A device's settings changed on the running network (live.js). Several changes close together make one trap. */
export function configTraps(net, before, spec) {
  if (!net.started) return;
  const settings = n => JSON.stringify({...n, startupConfig: undefined, pos: undefined});
  for (const now of spec.nodes) {
    const was = before.nodes.find(n => n.name === now.name);
    if (!was || settings(was) === settings(now)) continue;
    const device = net.nodes.get(now.name), agent = device?.l3 || device;
    if (!agent || !wants(agent, "config") || agent.configTrapDue) continue;
    agent.configTrapDue = true;
    net._forDevice(device, () => net._after(1, () => { agent.configTrapDue = false; sendTrap(agent, "configChange"); }));
  }
}

// ---------------------------------------------------------------- the settings (management.snmp)
const object = v => v !== null && typeof v === "object" && !Array.isArray(v);
const word = v => typeof v === "string" && /^[!-~]{1,32}$/.test(v);
const line = v => typeof v === "string" && /^[^\r\n]{1,128}$/.test(v);
const ip = v => typeof v === "string" && /^(\d{1,3}\.){3}\d{1,3}$/.test(v) && v.split(".").every(x => +x <= 255);
const only = (v, checks) => object(v) && Object.entries(v).every(([k, x]) => Object.hasOwn(checks, k) && checks[k](x));
const list = (v, check, max) => Array.isArray(v) && v.length > 0 && v.length <= max && v.every(check);
export const snmpSettingsOk = v => only(v, {
  communities: x => list(x, c => only(c, {name: word, access: a => ["ro", "rw"].includes(a), acl: a => typeof a === "string" && /^[\w.-]+$/.test(a)}) && word(c.name) && !!c.access, 8),
  location: line, contact: line,
  hosts: x => list(x, h => only(h, {address: ip, community: word}) && ip(h.address) && word(h.community), 4),
  traps: x => list(x, t => ["link", "config"].includes(t), 2),
});
