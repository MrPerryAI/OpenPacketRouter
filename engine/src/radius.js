// RADIUS PAP (RFC 2865) with Message-Authenticator (RFC 3579).
import {equal, md5, md5Hmac, nonce} from "./wireless-crypto.js";
import {bytes, textBytes} from "./wireless-frames.js";

export const RADIUS_PORT = 1812;
export const RADIUS_ACCT_PORT = 1813;
const labels = {1: "Access-Request", 2: "Access-Accept", 3: "Access-Reject", 4: "Accounting-Request", 5: "Accounting-Response"};
const attribute = (type, value) => bytes([type, value.length + 2], value);
const toWire = data => String.fromCharCode(...data);
const decodeText = new TextDecoder();

function parse(wire) {
  if (typeof wire !== "string" || wire.length < 20 || wire.length > 4096) return null;
  const data = Uint8Array.from(wire, c => c.charCodeAt(0));
  const [code, id, hi, lo] = data;
  const length = hi * 256 + lo;
  if (!Object.hasOwn(labels, code) || length < 20 || length > data.length) return null;
  const attributes = new Map();
  for (let i = 20; i < length;) {
    const [type, size] = data.subarray(i, i + 2);
    if (!(size >= 2 && i + size <= length)) return null;
    if (attributes.has(type) && [1, 2, 80].includes(type)) return null;
    attributes.set(type, {offset: i + 2, value: data.subarray(i + 2, i + size)});
    i += size;
  }
  return {code, id, data: data.subarray(0, length), authenticator: data.subarray(4, 20), attributes};
}

export function describeRadius(wire) {
  const packet = parse(wire);
  if (!packet) return null;
  const username = packet.attributes.get(1)?.value;
  const status = {1: "Start", 2: "Stop"}[packet.attributes.get(40)?.value[3]];
  return {message: labels[packet.code], id: packet.id, ...(username ? {username: decodeText.decode(username)} : {}), ...(status ? {status} : {})};
}

function makePacket(code, id, authenticator, attributes, secret) {
  const size = 38 + attributes.length;
  const packet = bytes([code, id, size >>> 8, size & 255], authenticator, attribute(80, new Uint8Array(16)), attributes);
  packet.set(md5Hmac(secret, packet), 22);
  if (code !== 1) packet.set(md5(bytes(packet, secret)), 4);
  return toWire(packet);
}

function validMessage(packet, secret, requestAuth) {
  const field = packet.attributes.get(80);
  if (field?.value.length !== 16) return false;
  const input = packet.data.slice();
  input.set(requestAuth, 4);
  input.fill(0, field.offset, field.offset + 16);
  return equal(field.value, md5Hmac(secret, input));
}

function passwordBlocks(input, key, authenticator, encrypt) {
  const out = new Uint8Array(input.length);
  let previous = authenticator;
  for (let offset = 0; offset < input.length; offset += 16) {
    const block = input.subarray(offset, offset + 16);
    const mask = md5(bytes(key, previous));
    out.set(block.map((byte, index) => byte ^ mask[index]), offset);
    previous = encrypt ? out.subarray(offset, offset + 16) : block;
  }
  return out;
}

export function radiusRequest({username, password, id, nasAddress, secret, authenticator, portType = 19}) {
  const key = textBytes(secret);
  const plain = textBytes(password);
  const padded = new Uint8Array(Math.max(16, Math.ceil(plain.length / 16) * 16));
  padded.set(plain);
  const encrypted = passwordBlocks(padded, key, authenticator, true);
  return makePacket(1, id, authenticator, bytes(attribute(1, textBytes(username)), attribute(2, encrypted),
    attribute(4, nasAddress.split(".").map(Number)), attribute(61, [0, 0, 0, portType])), key);
}

export function radiusReply(config, source, wire) {
  if (!Object.hasOwn(config.clients, source)) return;
  const request = parse(wire);
  if (request?.code !== 1) return;
  const key = textBytes(config.clients[source]);
  if (!validMessage(request, key, request.authenticator)) return;
  const user = request.attributes.get(1)?.value, password = request.attributes.get(2)?.value;
  if (!user?.length || !password?.length || password.length > 128 || password.length % 16) return;
  const name = decodeText.decode(user);
  const plain = passwordBlocks(password, key, request.authenticator);
  let end = plain.length;
  while (end && plain[end - 1] === 0) end--;
  const accept = Object.hasOwn(config.users, name) && equal(plain.subarray(0, end), textBytes(config.users[name]));
  const admin = accept && config.privilege?.[name] === 15;   // Service-Type 6, Administrative (RFC 2865 5.6)
  return makePacket(accept ? 2 : 3, request.id, request.authenticator, admin ? attribute(6, [0, 0, 0, 6]) : [], key);
}

export function radiusResult(wire, id, authenticator, secret) {
  const reply = parse(wire);
  if (!reply || (reply.code !== 2 && reply.code !== 3) || reply.id !== id) return null;
  const key = textBytes(secret);
  const expected = md5(bytes(reply.data.subarray(0, 4), authenticator, reply.data.subarray(20), key));
  if (!equal(reply.authenticator, expected) || !validMessage(reply, key, authenticator)) return null;
  return reply.code === 2;
}

/** Service-Type Administrative in an accepted reply that already passed radiusResult. */
export const radiusAdmin = wire => parse(wire)?.attributes.get(6)?.value[3] === 6;

// Accounting (RFC 2866): the request authenticator is an MD5 over the packet with sixteen zero octets, then the secret.
const zeros = () => new Uint8Array(16);
function accountingPacket(code, id, authenticator, attributes, key) {
  const size = 20 + attributes.length;
  const packet = bytes([code, id, size >>> 8, size & 255], authenticator, attributes);
  packet.set(md5(bytes(packet, key)), 4);
  return toWire(packet);
}
export function accountingRequest({username, id, nasAddress, secret, status, session}) {
  return accountingPacket(4, id, zeros(), bytes(attribute(40, [0, 0, 0, status === "start" ? 1 : 2]), attribute(1, textBytes(username)),
    attribute(4, nasAddress.split(".").map(Number)), attribute(44, textBytes(session))), textBytes(secret));
}
const sealed = (packet, seed, key) => equal(packet.authenticator, md5(bytes(packet.data.subarray(0, 4), seed, packet.data.subarray(20), key)));
/** The server's side: {reply, user, action} for a request from a known client with the right secret, else undefined (no answer). */
export function radiusAccounting(config, source, wire) {
  if (!Object.hasOwn(config.clients, source)) return;
  const request = parse(wire), key = textBytes(config.clients[source]);
  if (request?.code !== 4 || !sealed(request, zeros(), key)) return;
  const action = {1: "start", 2: "stop"}[request.attributes.get(40)?.value[3]];
  if (!action) return;
  return {reply: accountingPacket(5, request.id, request.authenticator, new Uint8Array(0), key),
    user: decodeText.decode(request.attributes.get(1)?.value ?? new Uint8Array(0)), action};
}
export function accountingResult(wire, request, secret) {
  const reply = parse(wire), sent = parse(request);
  return !!reply && reply.code === 5 && reply.id === sent.id && sealed(reply, sent.authenticator, textBytes(secret));
}

export function authenticateRadius(node, {address, secret}, credentials, done) {
  const src = node.ifaces.GigabitEthernet0.ip;
  if (!src || !node.linkUp(node.ifaces.GigabitEthernet0) || !node.route(address)) return done("radius unavailable");
  let sport = node.radiusPort ?? 49152;
  const limit = 65536;
  for (let free = 0; free < limit - 49152; free++) {
    sport = sport === limit - 1 ? 49152 : sport + 1;
    if (!node.udpHandlers.has(sport) && !node.sockets.has(sport) && !node.udpService(sport)) break;
  }
  if (node.udpHandlers.has(sport) || node.sockets.has(sport) || node.udpService(sport)) return done("radius unavailable");
  node.radiusPort = sport;
  const id = sport & 255, authenticator = nonce(16);
  const wire = radiusRequest({...credentials, nasAddress: src, id, authenticator, secret});
  const finish = result => {
    if (node.udpHandlers.get(sport) !== receive) return;
    node.udpHandlers.delete(sport);
    done(result);
  };
  const receive = (payload, ip) => {
    if (ip.src !== address || ip.dst !== src || ip.udp.sport !== RADIUS_PORT) return;
    const result = radiusResult(payload?.radius, id, authenticator, secret);
    if (result !== null) finish(result ? "accepted" : "credentials rejected");
  };
  node.udpHandlers.set(sport, receive);
  // Release the socket even if the station changes configuration during authentication.
  node.net._forDevice(null, () => node.net._after(3, () => finish("radius unavailable"), true));
  node.sendIp({src, dst: address, ttl: 64, proto: "udp",
    udp: {sport, dport: RADIUS_PORT, size: wire.length, payload: {radius: wire}}});
}
