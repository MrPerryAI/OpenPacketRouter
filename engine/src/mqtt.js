// MQTT 3.1.1 (OASIS), on the simulator's own TCP (tcp.js): a broker a server or router can run (services.mqtt), and a client
// the small devices (things.js) and the mosquitto_pub / mosquitto_sub commands use. The packets are the real bytes, one per
// TCP write, so they read the same in the inspector and in a capture file. Compared with mosquitto in validate/mqtt/.
// Built: CONNECT (user name, password, will), CONNACK, PUBLISH at QoS 0 and 1, PUBACK, SUBSCRIBE with + and #, SUBACK,
// retained messages, PINGREQ/PINGRESP and DISCONNECT. Not built: QoS 2, saved sessions (every session is a clean one), TLS.
//
// The broker also does one job of a home automation controller, so a small network needs no second machine: its rules,
// {topic, is, value, send, to} - when a message on `topic` compares so with `value`, it publishes `send` on `to`.

import {tcpListen, tcpConnect, tcpWrite, tcpClose, tcpReset, tcpAbort} from "./tcp.js";

export const MQTT_PORT = 1883;
export const KEEPALIVE = 30;
/** One packet goes in one TCP segment here, so a message has a largest size. */
export const MAX_PAYLOAD = 1024, MAX_TOPIC = 128;
const MAX_PACKET = 1448;          // one TCP segment
const RETRY = [1, 2, 5];          // seconds between a device's attempts to reach its broker
const OPEN_TIMEOUT = 5;           // seconds to connect and be accepted
const CHAIN_LIMIT = 5;            // rules that set off rules
const KEPT_TOPICS = 500;

const encoder = new TextEncoder(), decoder = new TextDecoder();
const utf = text => [...encoder.encode(String(text))];
const str = text => { const b = utf(text); return [b.length >> 8, b.length & 255, ...b]; };
const TYPES = ["", "CONNECT", "CONNACK", "PUBLISH", "PUBACK", "PUBREC", "PUBREL", "PUBCOMP", "SUBSCRIBE", "SUBACK", "UNSUBSCRIBE", "UNSUBACK", "PINGREQ", "PINGRESP", "DISCONNECT"];
export const CONNACK = {0: "accepted", 1: "protocol version not accepted", 2: "client identifier rejected", 3: "server unavailable", 4: "bad user name or password", 5: "not authorized"};

function frame(first, body) {
  const length = []; let n = body.length;
  do { const digit = n % 128; n = Math.floor(n / 128); length.push(n ? digit | 128 : digit); } while (n);
  return [first, ...length, ...body];
}

/** A packet object -> its bytes. */
export function encode(p) {
  if (p.type === "CONNECT") {
    const will = p.will, flags = 2 | (will ? 4 | (will.qos << 3) | (will.retain ? 32 : 0) : 0) | (p.password !== undefined ? 64 : 0) | (p.username !== undefined ? 128 : 0);
    return frame(0x10, [...str("MQTT"), 4, flags, p.keepalive >> 8, p.keepalive & 255, ...str(p.clientId),
      ...(will ? [...str(will.topic), ...str(will.payload)] : []), ...(p.username !== undefined ? str(p.username) : []), ...(p.password !== undefined ? str(p.password) : [])]);
  }
  if (p.type === "CONNACK") return frame(0x20, [p.session ? 1 : 0, p.code]);
  if (p.type === "PUBLISH") return frame(0x30 | (p.dup ? 8 : 0) | (p.qos << 1) | (p.retain ? 1 : 0), [...str(p.topic), ...(p.qos ? [p.id >> 8, p.id & 255] : []), ...utf(p.payload)]);
  if (p.type === "PUBACK") return frame(0x40, [p.id >> 8, p.id & 255]);
  if (p.type === "SUBSCRIBE") return frame(0x82, [p.id >> 8, p.id & 255, ...p.topics.flatMap(t => [...str(t.filter), t.qos])]);
  if (p.type === "SUBACK") return frame(0x90, [p.id >> 8, p.id & 255, ...p.codes]);
  return frame(TYPES.indexOf(p.type) << 4, []);
}

/** The bytes of one packet -> the packet, or null when they are not a whole, well formed MQTT packet this module knows. */
export function decode(bytes) {
  if (!Array.isArray(bytes) || bytes.length < 2) return null;
  let length = 0, at = 1;
  for (let shift = 1; ; shift *= 128) {
    if (at > 4 || at >= bytes.length) return null;
    const b = bytes[at++]; length += (b & 127) * shift;
    if (!(b & 128)) break;
  }
  if (at + length !== bytes.length) return null;
  const type = TYPES[bytes[0] >> 4], flags = bytes[0] & 15;
  let bad = false;
  const u8 = () => { if (at >= bytes.length) bad = true; return bytes[at++] ?? 0; };
  const u16 = () => u8() * 256 + u8();
  const text = () => { const n = u16(); if (at + n > bytes.length) bad = true; const out = decoder.decode(Uint8Array.from(bytes.slice(at, at + n))); at += n; return out; };
  let p = null;
  if (type === "CONNECT") {
    const name = text(), level = u8(), f = u8(), keepalive = u16();
    p = {type, name, level, keepalive, clean: !!(f & 2), clientId: text()};
    if (f & 4) p.will = {topic: text(), payload: text(), qos: (f >> 3) & 3, retain: !!(f & 32)};
    if (f & 128) p.username = text();
    if (f & 64) p.password = text();
  } else if (type === "CONNACK") p = {type, session: !!(u8() & 1), code: u8()};
  else if (type === "PUBLISH") {
    const qos = (flags >> 1) & 3, topic = text(), id = qos ? u16() : undefined;
    p = {type, qos, retain: !!(flags & 1), dup: !!(flags & 8), topic, ...(qos ? {id} : {}), payload: decoder.decode(Uint8Array.from(bytes.slice(at)))};
  } else if (type === "PUBACK") p = {type, id: u16()};
  else if (type === "SUBSCRIBE") {
    p = {type, id: u16(), topics: []};
    while (at < bytes.length && !bad) p.topics.push({filter: text(), qos: u8()});
  } else if (type === "SUBACK") p = {type, id: u16(), codes: bytes.slice(at)};
  else if (["PINGREQ", "PINGRESP", "DISCONNECT"].includes(type) && !length) p = {type};
  return bad ? null : p;
}

/** One line for the packet inspector, or null. */
export function describeMqtt(bytes) {
  const p = decode(bytes);
  if (!p) return null;
  if (p.type === "CONNECT") return `MQTT CONNECT from client "${p.clientId}"${p.username !== undefined ? `, user name ${p.username}` : ""}${p.password !== undefined ? ", password sent in the clear" : ""}, keepalive ${p.keepalive} s${p.will ? `, last will "${p.will.payload}" on ${p.will.topic}` : ""}.`;
  if (p.type === "CONNACK") return `MQTT CONNACK: ${CONNACK[p.code] ?? p.code}.`;
  if (p.type === "PUBLISH") return `MQTT PUBLISH ${p.topic}: "${p.payload}" (QoS ${p.qos}${p.retain ? ", retained" : ""}).`;
  if (p.type === "SUBSCRIBE") return `MQTT SUBSCRIBE to ${p.topics.map(t => `${t.filter} (QoS ${t.qos})`).join(", ")}.`;
  if (p.type === "SUBACK") return `MQTT SUBACK: ${p.codes.map(c => c === 128 ? "refused" : `granted QoS ${c}`).join(", ")}.`;
  if (p.type === "PUBACK") return `MQTT PUBACK for message ${p.id}.`;
  return `MQTT ${p.type}.`;
}

// ---------------------------------------------------------------- topics
/** A topic a message can be published on: no wildcards, no spaces at all here. */
export const validTopic = t => typeof t === "string" && t.length >= 1 && t.length <= MAX_TOPIC && !/[\s+#\0]/.test(t);
/** A subscription filter: `+` stands for one whole level, `#` (last) for the rest. */
export const validFilter = f => typeof f === "string" && f.length >= 1 && f.length <= MAX_TOPIC && !/[\s\0]/.test(f) &&
  f.split("/").every((level, i, all) => level === "+" || (level === "#" && i === all.length - 1) || !/[+#]/.test(level));
export function topicMatches(filter, topic) {
  if (topic.startsWith("$") && /^[+#]/.test(filter)) return false;
  const f = filter.split("/"), t = topic.split("/");
  for (let i = 0; i < f.length; i++) {
    if (f[i] === "#") return true;
    if (i >= t.length || (f[i] !== "+" && f[i] !== t[i])) return false;
  }
  return f.length === t.length;
}

const number = s => /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null;
export const COMPARISONS = ["=", "!=", "<", "<=", ">", ">="];
export function compare(got, is, want) {
  const a = number(got), b = number(want);
  if (is === "=" || is === "!=") return ((a !== null && b !== null) ? a === b : got === want) === (is === "=");
  if (a === null || b === null) return false;
  return is === "<" ? a < b : is === "<=" ? a <= b : is === ">" ? a > b : a >= b;
}

// ---------------------------------------------------------------- the broker
export class Broker {
  constructor(node) {
    this.node = node;
    this.sessions = new Set();
    this.retained = new Map();    // topic -> {payload, qos}
    this.last = new Map();        // topic -> the last payload seen, retained or not
    this.settings = accessOf(node);
    this.listen();
  }
  get net() { return this.node.net; }
  set net(_) {}
  get config() { return this.node.services.mqtt || {}; }
  listen() { tcpListen(this.node, MQTT_PORT, conn => this.accept(conn)); }
  start() { this.listen(); }
  shutdown() {
    this.retired = true;
    this.node.tcpApps?.delete(MQTT_PORT);
    for (const s of this.sessions) tcpReset(s.conn);
    this.sessions.clear();
  }
  /** Users changed: everyone has to sign in again. Each one's last will goes out, or a client that cannot come back would stay "online". */
  dropClients() {
    const gone = [...this.sessions];
    this.sessions.clear();
    for (const s of gone) tcpReset(s.conn);
    for (const {will} of gone) if (will) this.publish(will.topic, will.payload, {qos: will.qos, retain: will.retain});
  }
  accept(conn) {
    const session = {conn, id: null, subs: new Map(), will: null, lastId: 0, heard: this.net.time, keepalive: 0};
    this.sessions.add(session);
    conn.onEvent = (event, count, data) => {
      if (this.retired || this.node.retired || !this.sessions.has(session)) return;
      if (event === "data") this.receive(session, data);
      else if (event === "eof" || event === "reset") this.end(session, "the connection closed");
    };
    return true;
  }
  send(session, packet) {
    const bytes = encode(packet);
    tcpWrite(session.conn, bytes.length, bytes);
  }
  /** The session is over. Without a DISCONNECT first, the client's last will is published. */
  end(session, why) {
    if (!this.sessions.delete(session)) return;
    const will = session.will; session.will = null;
    if (session.id !== null) this.node.log("mqtt", `${session.id} is gone: ${why}${will ? ", publishing its last will" : ""}`);
    if (will) this.publish(will.topic, will.payload, {qos: will.qos, retain: will.retain});
  }
  receive(session, data) {
    const p = decode(data);
    session.heard = this.net.time;
    const refuse = why => { this.node.log("mqtt", why); tcpReset(session.conn); this.end(session, why); };
    if (!p || (session.id === null) !== (p.type === "CONNECT")) return refuse("that is not a valid MQTT exchange");
    if (p.type === "CONNECT") return this.connect(session, p);
    if (p.type === "PUBLISH") {
      if (!validTopic(p.topic) || p.qos > 1) return refuse("unsupported publish");
      if (p.qos) this.send(session, {type: "PUBACK", id: p.id});
      this.publish(p.topic, p.payload, {qos: p.qos, retain: p.retain});
    } else if (p.type === "SUBSCRIBE") {
      const codes = p.topics.map(t => validFilter(t.filter) ? Math.min(t.qos, 1) : 128);
      this.send(session, {type: "SUBACK", id: p.id, codes});
      p.topics.forEach((t, i) => {
        if (codes[i] === 128) return;
        session.subs.set(t.filter, codes[i]);
        for (const [topic, m] of this.retained) if (topicMatches(t.filter, topic)) this.deliver(session, topic, m.payload, Math.min(codes[i], m.qos), true);
      });
    } else if (p.type === "PINGREQ") this.send(session, {type: "PINGRESP"});
    else if (p.type === "DISCONNECT") { session.will = null; this.end(session, "it disconnected"); }
  }
  connect(session, p) {
    const users = this.config.users;
    const code = p.name !== "MQTT" || p.level !== 4 ? 1
      : users && !(p.username !== undefined && Object.hasOwn(users, p.username) && users[p.username] === p.password) ? 5 : 0;
    if (code) {
      this.node.log("mqtt", `refused a client: ${CONNACK[code]}`);
      this.send(session, {type: "CONNACK", code});
      this.sessions.delete(session);
      return tcpClose(session.conn);
    }
    const id = p.clientId || `client-${session.conn.raddr}-${session.conn.rport}`;
    for (const other of [...this.sessions]) if (other !== session && other.id === id) { tcpReset(other.conn); this.end(other, "the same client connected again"); }
    Object.assign(session, {id, will: p.will && validTopic(p.will.topic) ? p.will : null, keepalive: p.keepalive});
    this.node.log("mqtt", `${id} connected from ${session.conn.raddr}`);
    this.send(session, {type: "CONNACK", code: 0});
    if (p.keepalive) this.watch(session);
  }
  /** A client that says nothing for one and a half keepalive periods is taken to be gone. */
  watch(session) {
    const limit = session.keepalive * 1.5;
    this.net._after(Math.max(0.001, session.heard + limit - this.net.time), () => {
      if (this.retired || this.node.retired || !this.sessions.has(session)) return;
      if (this.net.time - session.heard < limit - 1e-6) return this.watch(session);
      tcpReset(session.conn);
      this.end(session, "nothing was heard within its keepalive time");
    }, true);
  }
  deliver(session, topic, payload, qos, retain) {
    if (qos) session.lastId = session.lastId % 65535 + 1;
    this.send(session, {type: "PUBLISH", topic, payload, qos, retain, ...(qos ? {id: session.lastId} : {})});
  }
  publish(topic, payload, {qos = 0, retain = false} = {}, depth = 0) {
    if (retain) {
      if (payload === "") this.retained.delete(topic);
      else if (this.retained.size < KEPT_TOPICS || this.retained.has(topic)) this.retained.set(topic, {payload, qos});
    }
    if (this.last.size < KEPT_TOPICS || this.last.has(topic)) this.last.set(topic, payload);
    this.node.log("mqtt", `${topic}: "${payload}"`);
    for (const s of this.sessions) {
      if (s.id === null) continue;
      let granted = -1;
      for (const [filter, q] of s.subs) if (topicMatches(filter, topic)) granted = Math.max(granted, q);
      if (granted >= 0) this.deliver(s, topic, payload, Math.min(qos, granted), false);
    }
    for (const [i, r] of (this.config.rules || []).entries()) {
      if (!topicMatches(r.topic, topic) || !compare(payload, r.is, r.value)) continue;
      if (depth >= CHAIN_LIMIT) { this.node.log("mqtt", `rule ${i + 1} not run: the rules set each other off`); continue; }
      this.net._after(0.001, () => {
        if (this.retired || this.node.retired) return;
        this.node.log("mqtt", `rule ${i + 1}: ${topic} ${r.is} ${r.value}, sending "${r.send}" to ${r.to}`);
        this.publish(r.to, r.send, {}, depth + 1);
      });
    }
  }
  status() {
    return {clients: [...this.sessions].filter(s => s.id !== null).map(s => ({id: s.id, address: s.conn.raddr, subscriptions: [...s.subs.keys()]})),
      topics: [...this.last].map(([topic, payload]) => ({topic, payload, retained: this.retained.has(topic)}))};
  }
}
const accessOf = node => JSON.stringify(node.services.mqtt?.users ?? null);

/** Keep the node's broker in step with services.mqtt after the settings change. */
export function syncBroker(node) {
  if (node.services.mqtt && !node.broker) node.broker = new Broker(node);
  else if (!node.services.mqtt && node.broker) { node.broker.shutdown(); node.broker = null; }
  else if (node.broker && accessOf(node) !== node.broker.settings) { node.broker.settings = accessOf(node); node.broker.dropClients(); }
}

// ---------------------------------------------------------------- the client
/** One connection to a broker. `on`: {connected(), message(topic, payload, packet), acked(id), subscribed(codes), closed(reason)}. */
export class MqttClient {
  constructor(node, {host, port = MQTT_PORT, clientId, username, password, keepalive = KEEPALIVE, will, on = {}}) {
    Object.assign(this, {node, host, port, clientId, username, password, keepalive, will, on});
    this.accepted = false; this.over = false; this.nextId = 1; this.sent = 0;
  }
  get net() { return this.node.net; }
  open() {
    this.conn = tcpConnect(this.node, this.host, this.port, (event, count, data) => {
      if (this.over || this.node.retired) return;
      if (event === "connected") this.send({type: "CONNECT", clientId: this.clientId, keepalive: this.keepalive, will: this.will,
        ...(this.username !== undefined ? {username: this.username, password: this.password} : {})});
      else if (event === "data") this.receive(data);
      else if (event === "refused") this.close("the connection was refused");
      else if (event === "icmp") this.close("the broker cannot be reached");
      else if (event === "eof" || event === "reset") this.close("the broker closed the connection");
    });
    if (!this.conn) return this.close("there is no route to the broker");
    this.net._after(OPEN_TIMEOUT, () => { if (!this.over && !this.accepted && !this.node.retired) this.close("no answer from the broker"); }, true);
  }
  send(packet) {
    const bytes = encode(packet);
    this.sent = this.net.time;
    tcpWrite(this.conn, bytes.length, bytes);
  }
  receive(data) {
    const p = decode(data);
    if (!p) return this.close("the answer was not MQTT");
    if (p.type === "CONNACK") {
      if (p.code) return this.close(`the broker refused: ${CONNACK[p.code] ?? p.code}`);
      this.accepted = true;
      if (this.keepalive) this.ping();
      this.on.connected?.();
    } else if (p.type === "PUBLISH") {
      if (p.qos) this.send({type: "PUBACK", id: p.id});
      this.on.message?.(p.topic, p.payload, p);
    } else if (p.type === "PUBACK") this.on.acked?.(p.id);
    else if (p.type === "SUBACK") this.on.subscribed?.(p.codes);
    else if (p.type === "PINGRESP") this.waiting = false;
  }
  /** A PINGREQ after a quiet keepalive period; no reply to the one before means the broker is gone. */
  ping() {
    this.net._after(Math.max(0.001, this.sent + this.keepalive - this.net.time), () => {
      if (this.over || this.node.retired) return;
      if (this.net.time - this.sent >= this.keepalive - 1e-6) {
        if (this.waiting) return this.close("the broker stopped answering");
        this.waiting = true; this.send({type: "PINGREQ"});
      }
      this.ping();
    }, true);
  }
  publish(topic, payload, {qos = 0, retain = false} = {}) {
    const id = qos ? this.nextId++ : undefined;
    this.send({type: "PUBLISH", topic, payload, qos, retain, ...(qos ? {id} : {})});
    return id;
  }
  subscribe(topics) { this.send({type: "SUBSCRIBE", id: this.nextId++, topics}); }
  disconnect() {
    if (this.over) return;
    this.send({type: "DISCONNECT"});
    this.over = true;
    tcpClose(this.conn);
  }
  close(reason) {
    if (this.over) return;
    this.over = true;
    if (this.conn && !this.conn.dead) tcpAbort(this.conn);
    this.on.closed?.(reason);
  }
}

/** A client that comes back by itself, as a device's firmware does: retries, subscribes again, keeps one last will. */
export class LastingClient {
  constructor(node, options) { Object.assign(this, {node, options, client: null, tries: 0, problem: "not connected yet"}); }
  get connected() { return !!this.client?.accepted && !this.client.over; }
  start() { this.attempt(); }
  attempt() {
    if (this.stopped || this.node.retired) return;
    this.client = new MqttClient(this.node, {...this.options, on: {
      connected: () => { this.tries = 0; this.problem = ""; this.options.on.connected(this.client); },
      message: this.options.on.message,
      closed: reason => {
        this.problem = reason;
        this.node.net._after(RETRY[Math.min(this.tries++, RETRY.length - 1)], () => this.attempt(), true);
      },
    }});
    this.client.open();
  }
}

// ---------------------------------------------------------------- one-shot clients (mosquitto_pub, mosquitto_sub)
const stackOf = (net, name) => { const n = net.node(name); return n.l3 || n; };
const login = a => a.username === undefined ? {} : {username: a.username, password: a.password ?? ""};
const clientId = (net, a) => a.clientId ?? `${a.src}-${net.nodes.get(a.src)?.nextPort ?? 0}`;

/** {do: "mqttPublish", src, broker, topic, message, qos?, retain?, username?, password?} */
export function publishAction(net, a) {
  if (!validTopic(a.topic)) return {ok: false, error: "a topic has no spaces, + or #"};
  if (utf(a.message ?? "").length > MAX_PAYLOAD) return {ok: false, error: `a message is at most ${MAX_PAYLOAD} bytes here`};
  const node = stackOf(net, a.src);
  let result = null;
  const client = new MqttClient(node, {host: a.broker, clientId: clientId(net, a), keepalive: 60, ...login(a), on: {
    connected: () => {
      client.publish(a.topic, String(a.message ?? ""), {qos: a.qos ?? 0, retain: !!a.retain});
      if (!a.qos) { client.disconnect(); result = {ok: true}; }
    },
    acked: () => { client.disconnect(); result = {ok: true}; },
    closed: reason => { result = {ok: false, error: reason}; },
  }});
  client.open();
  if (!result) net.waitFor(net.time + OPEN_TIMEOUT + 1, () => result);
  return result ?? {ok: false, error: "no answer from the broker"};
}

/** {do: "mqttSubscribe", src, broker, topics: [filter], qos?, count?, seconds?, username?, password?}: what arrives while waiting. */
export function subscribeAction(net, a) {
  if (!a.topics?.length || !a.topics.every(validFilter)) return {ok: false, error: "give a topic; + stands for one level and a final # for the rest"};
  if (encode({type: "SUBSCRIBE", id: 1, topics: a.topics.map(filter => ({filter, qos: 0}))}).length > MAX_PACKET) return {ok: false, error: "too many topics for one subscription; give fewer or shorter ones"};
  const node = stackOf(net, a.src), messages = [], seconds = Math.min(a.seconds ?? 5, 600);
  let result = null, done = false;
  const client = new MqttClient(node, {host: a.broker, clientId: clientId(net, a), keepalive: 60, ...login(a), on: {
    connected: () => client.subscribe(a.topics.map(filter => ({filter, qos: a.qos ?? 0}))),
    subscribed: codes => { if (codes.includes(128)) result = {ok: false, error: "the broker refused the subscription"}; },
    message: (topic, payload, p) => {
      if (done) return;
      messages.push({topic, payload, qos: p.qos, retain: p.retain});
      if (a.count && messages.length >= a.count) done = true;
    },
    closed: reason => { result = {ok: false, error: reason}; },
  }});
  client.open();
  net.waitFor(net.time + seconds, () => result || done);
  if (result) return {...result, messages};
  if (!client.accepted) { client.close("no answer from the broker"); return {ok: false, error: "no answer from the broker", messages}; }
  client.disconnect();
  return {ok: true, messages};
}
