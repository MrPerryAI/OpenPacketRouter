// The call manager on a router (teaching model: follows the documented behaviour of a small router-based call manager, not compared
// frame-for-frame with real equipment; Linux has no such service, so validate/ has nothing to check it against).
//
// Spec, on a router:
//   telephony: {maxEphones, maxDn, sourceAddress, autoReg?, lines: {"1": "1001"}, phones: {"1": {mac, buttons: {"1": lineTag}}}}
//
//   - Phones connect to sourceAddress, TCP port 2000. Their signalling is marked DSCP CS3. It is a small message set of our own carried
//     on the engine's TCP (tcp.js), not the real SCCP encoding.
//   - A phone whose MAC address is on an ephone gets that ephone's line number. An unknown phone registers with no line, unless
//     automatic registration is off (autoReg: false), when it is refused.
//   - A call is set up here; the voice goes straight between the two phones (phonecall.js), never through the call manager. So a call that
//     is already connected carries on when the call manager goes away.
//   - A phone that has sent nothing for DEAD seconds is forgotten, and whoever it was talking to is told the call is over.

import {tcpListen, tcpWrite, tcpAbort} from "./tcp.js";
const isIp = s => typeof s === "string" && /^(\d{1,3}\.){3}\d{1,3}$/.test(s) && s.split(".").every(o => +o <= 255);

export const SIGNAL_PORT = 2000;
export const CS3 = 24, EF = 46;
export const KEEPALIVE = 10, DEAD = 25, RING_TIMEOUT = 20;
const VOICE_PORT = 16384;                 // the bottom of the usual voice port range (16384-32767)

const isObj = x => x !== null && typeof x === "object" && !Array.isArray(x);
const whole = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
export const lineNumber = s => typeof s === "string" && /^[0-9]{1,16}$/.test(s);
export const MAX_PHONES = 100, MAX_LINES = 300;

/** Spec validation of a router's `telephony`. `err(path, message)`. */
export function checkTelephony(n, p, err) {
  const t = n.telephony, at = `${p}.telephony`, say = (path, m) => err(path, `node "${n.name}": ${m}`);
  if (!isObj(t)) return say(at, "telephony must be an object");
  for (const k of Object.keys(t)) if (!["maxEphones", "maxDn", "sourceAddress", "autoReg", "lines", "phones"].includes(k)) say(`${at}.${k}`, `unknown telephony setting "${k}"`);
  if (t.maxEphones !== undefined && !whole(t.maxEphones, 1, MAX_PHONES)) say(`${at}.maxEphones`, `max-ephones is a number from 1 to ${MAX_PHONES}`);
  if (t.maxDn !== undefined && !whole(t.maxDn, 1, MAX_LINES)) say(`${at}.maxDn`, `max-dn is a number from 1 to ${MAX_LINES}`);
  if (t.sourceAddress !== undefined && !isIp(t.sourceAddress)) say(`${at}.sourceAddress`, "the source address is an IPv4 address");
  if (t.autoReg !== undefined && typeof t.autoReg !== "boolean") say(`${at}.autoReg`, "autoReg is true or false");
  if (t.lines !== undefined && !(isObj(t.lines) && Object.entries(t.lines).every(([k, v]) => whole(+k, 1, MAX_LINES) && (v === "" || lineNumber(v)))))
    say(`${at}.lines`, "lines maps a line tag to a number of up to 16 digits");
  const numbers = isObj(t.lines) ? Object.values(t.lines).filter(v => v !== "") : [];
  const twice = numbers.find((v, i) => numbers.indexOf(v) !== i);
  if (twice !== undefined) say(`${at}.lines`, `number ${twice} is already on another ephone-dn`);
  if (t.phones !== undefined && !(isObj(t.phones) && Object.entries(t.phones).every(([k, v]) => whole(+k, 1, MAX_PHONES) && isObj(v) &&
      (v.mac === undefined || /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(v.mac)) && (v.buttons === undefined || (isObj(v.buttons) && Object.entries(v.buttons).every(([b, tag]) => b === "1" && whole(tag, 1, MAX_LINES)))))))
    say(`${at}.phones`, "phones maps an ephone tag to {mac, buttons: {\"1\": line tag}}");
}

export class CallManager {
  constructor(node, cfg) {
    this.node = node; this.cfg = cfg;
    this.phones = new Map();              // MAC -> {mac, name, conn, number, heard, call, busyElsewhere}
    this.listen();
  }
  get net() { return this.node.net; }     // the node's network, also after the device is moved to another one (reload)
  set net(_) {}
  start() { this.listen(); }
  listen() { tcpListen(this.node, SIGNAL_PORT, conn => this.accept(conn)); }
  /** `telephony-service` was removed: the connections just stop, as when the manager dies. Calls in progress carry on. */
  shutdown() {
    this.node.tcpApps?.delete(SIGNAL_PORT);
    for (const ph of this.phones.values()) tcpAbort(ph.conn);
    this.phones.clear();
  }
  /** The settings changed while running: registered phones hear their new line at once. */
  reconfigure(next) {
    this.cfg = next.cfg; this.listen();
    for (const ph of [...this.phones.values()]) {
      const verdict = this.admit(ph.mac);
      if (verdict.reason) { this.send(ph, {type: "rejected", reason: verdict.reason}); this.forget(ph, false); }
      else if (verdict.number !== ph.number) { ph.number = verdict.number; this.send(ph, {type: "registered", number: ph.number}); }
    }
    return true;
  }
  entryOf(mac) {
    const max = this.cfg.maxEphones ?? 0;
    return Object.entries(this.cfg.phones || {}).find(([tag, e]) => +tag <= max && e.mac === mac);
  }
  numberOf(entry) {
    const tag = entry?.[1].buttons?.[1];
    return tag && tag <= (this.cfg.maxDn ?? 0) ? this.cfg.lines?.[tag] || null : null;
  }
  /** Whether a phone may register, and with which line: {number} or {reason}. */
  admit(mac) {
    const max = this.cfg.maxEphones ?? 0, entry = this.entryOf(mac);
    if (!max) return {reason: "max-ephones is not set"};
    if (!entry && this.cfg.autoReg === false) return {reason: "no ephone has this phone's MAC address"};
    if ([...this.phones.keys()].filter(m => m !== mac).length >= max) return {reason: "no room for another phone (max-ephones)"};
    return {number: this.numberOf(entry)};
  }
  accept(conn) {
    if (!this.cfg.sourceAddress || conn.laddr !== this.cfg.sourceAddress) return false;   // the manager answers on its source address only
    conn.dscp = CS3;
    let ph = null;
    conn.onEvent = (ev, len, data) => {
      if (ev === "data" && data?.sccp) ph = this.message(conn, ph, data.sccp);
      else if ((ev === "reset" || ev === "eof") && ph && this.phones.get(ph.mac) === ph) this.forget(ph);
    };
    return true;
  }
  write(conn, msg) { tcpWrite(conn, 12 + JSON.stringify(msg).length, {sccp: msg}); }
  send(ph, msg) { this.write(ph.conn, msg); }
  message(conn, ph, m) {
    if (m.type === "register") {
      const old = this.phones.get(m.mac);
      if (old && old.conn !== conn) this.forget(old);
      const verdict = this.admit(m.mac);
      if (verdict.reason) {
        this.node.log("telephony", `${m.name} (${m.mac}) is refused: ${verdict.reason}`);
        this.write(conn, {type: "rejected", reason: verdict.reason}); return null;
      }
      ph = {mac: m.mac, name: m.name, conn, number: verdict.number, heard: this.net.time, call: null, busyElsewhere: !!m.inCall};
      this.phones.set(m.mac, ph);
      this.node.log("telephony", `${m.name} registered${ph.number ? ` as ${ph.number}` : " with no line"}`);
      this.send(ph, {type: "registered", number: ph.number});
      this.watch();
      return ph;
    }
    if (!ph || this.phones.get(ph.mac) !== ph) return ph;
    ph.heard = this.net.time;
    const call = ph.call;
    if (m.type === "keepalive") { ph.busyElsewhere = !!m.inCall && !call; this.send(ph, {type: "keepalive-ack"}); }
    else if (m.type === "call") this.dial(ph, m.number);
    else if (m.type === "answer" && call?.state === "ringing" && call.to === ph) this.connect(call);
    else if (m.type === "decline" && call?.state === "ringing" && call.to === ph) this.release(call, ph, "Call declined");
    else if (m.type === "hangup" && call) this.release(call, ph, "Call ended by the other phone");
    return ph;
  }
  dial(from, number) {
    const refuse = reason => { this.node.log("telephony", `${from.number} dials ${number}: ${reason}`); this.send(from, {type: "released", reason}); };
    if (from.call?.state === "ringing" && from.call.to === from) {   // it dialled before the ring reached it
      refuse("Busy");
      return this.send(from, {type: "ring", call: from.call.id, number: from.call.from.number});
    }
    if (from.call || !from.number) return;
    if (!Object.values(this.cfg.lines || {}).includes(number)) return refuse("Wrong number: no line has it");
    const to = [...this.phones.values()].find(p => p.number === number);
    if (!to) return refuse("That number's phone is not registered");
    if (to === from || to.call || to.busyElsewhere) return refuse("Busy");
    const call = {id: this.net._callId = (this.net._callId || 0) + 1, from, to, state: "ringing"};
    from.call = to.call = call;
    this.send(from, {type: "ringing", call: call.id, number});
    this.send(to, {type: "ring", call: call.id, number: from.number});
    this.net._after(RING_TIMEOUT, () => { if (call.state === "ringing") this.release(call, null, "No answer"); }, true);
  }
  connect(call) {
    call.state = "connected";
    const port = VOICE_PORT + 2 * (call.id % 8000);
    for (const [a, b] of [[call.from, call.to], [call.to, call.from]]) this.send(a, {type: "connected", call: call.id, peer: b.conn.raddr, peerMac: b.mac, port});
    this.node.log("telephony", `${call.from.number} and ${call.to.number} are connected`);
  }
  /** End a call. `by` (the phone that ended it) is not told: it already knows. */
  release(call, by, reason) {
    if (call.state === "over") return;
    call.state = "over";
    for (const ph of [call.from, call.to]) {
      ph.call = null;
      if (ph !== by && this.phones.get(ph.mac) === ph) this.send(ph, {type: "released", call: call.id, reason});
    }
  }
  forget(ph, abort = true) {
    this.phones.delete(ph.mac);
    if (ph.call) this.release(ph.call, ph, "Call ended: the other phone was lost");
    if (abort) tcpAbort(ph.conn);
  }
  watch() {
    if (this.watching) return;
    this.watching = true;
    this.net._after(5, () => {
      this.watching = false;
      if (this.node.retired) return;
      for (const ph of [...this.phones.values()]) if (this.net.time - ph.heard > DEAD) { this.node.log("telephony", `nothing heard from ${ph.name} for ${DEAD} s: unregistered`); this.forget(ph); }
      if (this.phones.size) this.watch();
    }, true);
  }
  /** For `show ephone`: every ephone entry and every registered phone. */
  describe() {
    const seen = new Set(), rows = [];
    const row = (mac, tag, entry) => {
      const ph = this.phones.get(mac);
      return {tag, mac, name: ph?.name ?? null, number: ph ? ph.number : this.numberOf(entry), ip: ph?.conn.raddr ?? null, registered: !!ph, state: ph?.call ? ph.call.state : "idle"};
    };
    for (const [tag, e] of Object.entries(this.cfg.phones || {})) {
      const counted = +tag <= (this.cfg.maxEphones ?? 0) && !seen.has(e.mac);
      rows.push(counted ? row(e.mac, +tag, [tag, e]) : {tag: +tag, mac: e.mac ?? null, name: null, number: null, ip: null, registered: false, state: "idle"});
      if (counted) seen.add(e.mac);
    }
    for (const mac of this.phones.keys()) if (!seen.has(mac)) rows.push(row(mac, null, null));
    const address = this.cfg.sourceAddress ?? null;
    return {sourceAddress: address, port: SIGNAL_PORT, maxEphones: this.cfg.maxEphones ?? 0, maxDn: this.cfg.maxDn ?? 0,
      listening: !!address && this.node.owns(address), phones: rows};
  }
}
