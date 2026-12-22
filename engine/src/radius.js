// RADIUS PAP (RFC 2865) and EAP (RFC 3579) with Message-Authenticator, and the VLAN attributes of RFC 3580.
import {equal, md5, md5Hmac, nonce} from "./wireless-crypto.js";
import {decodeEap, encodeEap, md5Response} from "./eap.js";
import {bytes, textBytes} from "./wireless-frames.js";

export const RADIUS_PORT = 1812;
export const RADIUS_ACCT_PORT = 1813;
const labels = {1: "Access-Request", 2: "Access-Accept", 3: "Access-Reject", 4: "Accounting-Request", 5: "Accounting-Response", 11: "Access-Challenge"};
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
  const eap = decodeEap(packet.attributes.get(79)?.value);
  return {message: labels[packet.code], id: packet.id, ...(username ? {username: decodeText.decode(username)} : {}), ...(status ? {status} : {}),
    ...(eap ? {eap: [eap.code, eap.method].filter(Boolean).join(" ")} : {})};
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

const number = (type, value) => attribute(type, [0, 0, value >>> 8, value & 255]);
const hexBytes = text => Uint8Array.from(text.match(/../g) || [], b => parseInt(b, 16));
const toHex = data => Array.from(data, b => b.toString(16).padStart(2, "0")).join("");

/** What an accepted account is given: the VLAN (RFC 3580 3.31) and, for a telephone, the voice domain (a Cisco vendor attribute). */
function grants(config, name) {
  const out = [];
  if (config.privilege?.[name] === 15) out.push(number(6, 6));   // Service-Type 6, Administrative (RFC 2865 5.6)
  if (Object.hasOwn(config.vlan || {}, name)) out.push(number(64, 13), number(65, 6), attribute(81, textBytes(String(config.vlan[name]))));
  if (config.voice?.[name]) out.push(attribute(26, bytes([0, 0, 0, 9, 1, 28], textBytes("device-traffic-class=voice"))));
  return bytes(...out);
}

// The EAP server keeps no table: the State attribute is the challenge, signed with the client's secret.
const sign = (key, name, challenge) => md5Hmac(key, bytes(textBytes(name), challenge));

function eapReply(config, request, key) {
  const eap = decodeEap(request.attributes.get(79).value), name = decodeText.decode(request.attributes.get(1)?.value ?? new Uint8Array(0));
  if (eap?.code !== "Response") return;
  const answer = (code, body, extra = []) => makePacket(code, request.id, request.authenticator, bytes(attribute(79, encodeEap(body)), extra), key);
  if (eap.method === "Identity") {
    const challenge = nonce(16);
    return answer(11, {code: "Request", id: (eap.id + 1) & 255, method: "MD5-Challenge", challenge: toHex(challenge)},
      attribute(24, bytes(challenge, sign(key, name, challenge))));
  }
  const state = request.attributes.get(24)?.value, challenge = state?.subarray(0, 16);
  const accept = eap.method === "MD5-Challenge" && state?.length === 32 && equal(state.subarray(16), sign(key, name, challenge)) &&
    Object.hasOwn(config.users, name) && equal(textBytes(eap.response), textBytes(md5Response(eap.id, config.users[name], toHex(challenge))));
  return answer(accept ? 2 : 3, {code: accept ? "Success" : "Failure", id: eap.id}, accept ? grants(config, name) : []);
}

export function radiusReply(config, source, wire) {
  if (!Object.hasOwn(config.clients, source)) return;
  const request = parse(wire);
  if (request?.code !== 1) return;
  const key = textBytes(config.clients[source]);
  if (!validMessage(request, key, request.authenticator)) return;
  if (request.attributes.has(79)) return eapReply(config, request, key);
  const user = request.attributes.get(1)?.value, password = request.attributes.get(2)?.value;
  if (!user?.length || !password?.length || password.length > 128 || password.length % 16) return;
  const name = decodeText.decode(user);
  const plain = passwordBlocks(password, key, request.authenticator);
  let end = plain.length;
  while (end && plain[end - 1] === 0) end--;
  const accept = Object.hasOwn(config.users, name) && equal(plain.subarray(0, end), textBytes(config.users[name]));
  return makePacket(accept ? 2 : 3, request.id, request.authenticator, accept ? grants(config, name) : [], key);
}

/** The NAS attributes of a port's Access-Request (RFC 3580 3): who is asking, from which port, for which device. */
const portAttributes = ({username, nasAddress, mac, service}) => bytes(attribute(1, textBytes(username)), attribute(4, nasAddress.split(".").map(Number)),
  number(6, service), attribute(31, textBytes(mac.toUpperCase().replace(/:/g, "-"))), number(61, 15));

/** Access-Request carrying the supplicant's EAP packet (RFC 3579), with the State the server last sent. */
export function eapRequest({username, nasAddress, mac, secret, id, authenticator, eap, state}) {
  return makePacket(1, id, authenticator, bytes(portAttributes({username, nasAddress, mac, service: 2}), attribute(79, encodeEap(eap)),
    state ? attribute(24, hexBytes(state)) : []), textBytes(secret));
}
/** MAC authentication bypass: the MAC address is the user name and the password, Service-Type Call Check (RFC 2865 5.6). */
export function mabRequest({nasAddress, mac, secret, id, authenticator}) {
  const username = mac.replace(/:/g, ""), key = textBytes(secret), padded = new Uint8Array(16);
  padded.set(textBytes(username));
  return makePacket(1, id, authenticator, bytes(portAttributes({username, nasAddress, mac, service: 10}), attribute(2, passwordBlocks(padded, key, authenticator, true))), key);
}
/** A verified reply to a port's request: {code: "accept"|"reject"|"challenge", eap, state, vlan, voice} or null. */
export function portReply(wire, id, authenticator, secret) {
  const reply = parse(wire), key = textBytes(secret);
  if (!reply || ![2, 3, 11].includes(reply.code) || reply.id !== id) return null;
  const expected = md5(bytes(reply.data.subarray(0, 4), authenticator, reply.data.subarray(20), key));
  if (!equal(reply.authenticator, expected) || !validMessage(reply, key, authenticator)) return null;
  const vlan = reply.attributes.get(81)?.value, state = reply.attributes.get(24)?.value;
  return {code: {2: "accept", 3: "reject", 11: "challenge"}[reply.code], eap: decodeEap(reply.attributes.get(79)?.value), state: state && toHex(state),
    vlan: vlan && decodeText.decode(vlan), voice: decodeText.decode(reply.attributes.get(26)?.value ?? new Uint8Array(0)).includes("device-traffic-class=voice")};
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
