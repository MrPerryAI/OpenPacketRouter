// The telephone side of an IP phone (phone.js): registering with a call manager (telephony.js) and making calls.
//
//   - The phone takes the call manager's address from DHCP option 150 and connects to it on TCP port 2000 (DSCP CS3). It sends a
//     keepalive every 10 s; with no answer for 25 s it is unregistered, and it keeps trying until it is registered again.
//   - Voice is RTP over UDP, DSCP EF, straight to the other phone. A real G.711 phone sends 50 packets a second, each with 20 ms of
//     sound (160 bytes plus a 12-byte RTP header). These phones send packets of the same size but only 5 a second, so that a network
//     with a classroom of calls stays fast to simulate. A call therefore loads a link a tenth as much as a real one.
//   - At the end of a call the phone reports what the voice packets it was sent really did: how many arrived, how long they took and
//     how uneven that time was (the jitter estimate of RFC 3550 section 6.4.1).

import {tcpConnect, tcpWrite, tcpAbort} from "./tcp.js";
import {SIGNAL_PORT, CS3, EF, KEEPALIVE, DEAD, lineNumber} from "./telephony.js";

export const VOICE_INTERVAL = 0.2, VOICE_BYTES = 172;
const RETRY = 5, RENEW = 30, SILENCE = 5;

export class PhoneCalls {
  constructor(phone) {
    this.phone = phone;
    this.conn = null; this.registered = false; this.number = null; this.problem = null;
    this.call = null; this.lastCall = null; this.retryAt = 0; this.lostAt = 0;
  }
  get net() { return this.phone.net; }
  start() {
    this.lostAt = this.net.time;
    const tick = () => { this.tick(); this.net._after(1, tick, true); };
    this.net._after(1, tick, true);
  }
  /** The call manager's address from the DHCP lease (option 150), or null. */
  managerAddress() { return this.phone.ownIface()?.dhcpLease?.tftp ?? null; }
  tick() {
    const now = this.net.time, address = this.phone.ownAddress(), manager = this.managerAddress();
    if (!address) {
      if (this.call) this.end("The phone lost its IP address");
      this.lose(null);
      return;
    }
    if (this.conn && (this.conn.dead || this.conn.laddr !== address || this.conn.raddr !== manager)) this.lose(null);
    if (!manager) this.problem = "No call manager address: the DHCP server sent no option 150";
    else if (!this.conn) { if (now >= this.retryAt) this.connect(manager); }
    else if (this.registered) {
      if (now - this.heard > DEAD) this.lose(`The call manager at ${manager} stopped answering`);
      else if (now - this.sent >= KEEPALIVE) this.send({type: "keepalive", inCall: !!this.call});
    } else if (now - this.since > RETRY) this.lose(`The call manager at ${manager} does not answer`);
    // A phone that stays unregistered asks DHCP again, so that a corrected option 150 reaches it.
    if (!this.registered && !this.call && now - this.lostAt > RENEW) {
      this.lostAt = now;
      this.phone.dhcpClients?.get(this.phone.ownIface().name)?.start();
    }
    // Both ends lose the call manager together; if the other phone then hangs up, only the silence tells this one.
    if (this.call?.orphaned && now - (this.call.rx.lastAt ?? this.call.since) > SILENCE) this.end("Call ended: no more voice from the other phone");
  }
  connect(manager) {
    this.since = this.net.time; this.retryAt = this.net.time + RETRY;
    const conn = tcpConnect(this.phone, manager, SIGNAL_PORT, (ev, len, data) => {
      if (this.conn !== conn) return;
      if (ev === "connected") this.send({type: "register", mac: this.phone.ifaces[this.phone.uplink].mac, name: this.phone.name, inCall: !!this.call});
      else if (ev === "data" && data?.sccp) this.message(data.sccp);
      else if (ev === "refused") this.lose(`Nothing at ${manager} accepts phones`);
      else if (ev === "icmp") this.lose(`The call manager at ${manager} cannot be reached`);
      else if (ev === "reset" || ev === "eof") this.lose(`The call manager at ${manager} closed the connection`);
    }, {dscp: CS3});
    this.conn = conn;
    if (!conn) this.problem = `No route to the call manager at ${manager}: check the gateway`;
  }
  send(msg) {
    if (!this.conn) return;
    this.sent = this.net.time;
    tcpWrite(this.conn, 12 + JSON.stringify(msg).length, {sccp: msg});
  }
  /** Forget the call manager. A connected call carries on: its voice does not go through the manager. */
  lose(problem) {
    if (problem) this.problem = problem;
    if (this.registered) this.lostAt = this.net.time;
    const conn = this.conn; this.conn = null; this.registered = false; this.number = null;
    if (conn) tcpAbort(conn);
    if (this.call?.state === "connected") this.call.orphaned = true;
    else if (this.call) this.end("Call ended: the call manager was lost");
  }
  linkDown() {
    if (this.call) this.end("Cable unplugged");
    this.lose("Cable unplugged");
  }
  message(m) {
    this.heard = this.net.time;
    if (m.type === "registered") { this.registered = true; this.number = m.number; this.problem = null; }
    else if (m.type === "rejected") { this.lose(`Registration refused: ${m.reason}`); this.retryAt = this.net.time + RETRY; }
    else if (m.type === "ringing" && this.call?.state === "calling") { this.call.id = m.call; this.listen(); }
    else if (m.type === "ring" && !this.call) { this.call = this.newCall("ringing", m.number, m.call); this.listen(); }
    else if (m.type === "connected" && this.call?.id === m.call) {
      Object.assign(this.call, {state: "connected", peer: m.peer, peerMac: m.peerMac, port: m.port, since: this.net.time});
      this.listen();
      this.talk(this.call);
    } else if (m.type === "released" && this.call && (m.call === undefined || m.call === this.call.id)) this.end(m.reason);
  }
  newCall(state, number, id = null) { return {state, number, id, seq: 0, since: this.net.time, rx: {received: 0, delay: 0, jitter: 0, transit: null, lastAt: null}}; }
  /** Open the voice port of this call (it depends on the call's number, which both phones learn from the manager). */
  listen() {
    const call = this.call, port = 16384 + 2 * (call.id % 8000);
    this.phone.udpHandlers.set(port, payload => this.hear(call, payload?.rtp));
  }
  hear(call, rtp) {
    if (!rtp || rtp.call !== call.id || (call.endedAt !== undefined && rtp.sent > call.endedAt)) return;
    const rx = call.rx, transit = this.net.time - rtp.sent;
    rx.received++; rx.delay += transit; rx.lastAt = this.net.time;
    if (rx.transit !== null) rx.jitter += (Math.abs(transit - rx.transit) - rx.jitter) / 16;
    rx.transit = transit;
  }
  /** Every voice packet each phone of a call has put on the wire, by the time it was sent: what the other end should have heard. */
  sentTimes(id, mac) {
    const all = this.net.voiceSent ||= new Map(), key = `${id}:${mac}`;
    if (!all.has(key)) all.set(key, []);
    return all.get(key);
  }
  talk(call) {
    if (this.call !== call || call.state !== "connected" || this.phone.retired) return;
    const src = this.phone.ownAddress(), mac = this.phone.ifaces[this.phone.uplink].mac;
    if (src) {
      this.sentTimes(call.id, mac).push(this.net.time);
      this.phone.sendIp({src, dst: call.peer, ttl: 64, proto: "udp", dscp: EF,
        udp: {sport: call.port, dport: call.port, size: VOICE_BYTES, payload: {rtp: {call: call.id, seq: ++call.seq, sent: this.net.time}}}});
    }
    this.net._after(VOICE_INTERVAL, () => this.talk(call), true);
  }
  /** What the voice heard in a call did: {received, expected, lossPercent, delayMs, jitterMs, silentSeconds?}. */
  quality(call, until) {
    const expected = this.sentTimes(call.id, call.peerMac).filter(t => t <= until).length, rx = call.rx;
    const silent = until - (rx.lastAt ?? call.since);
    return {received: rx.received, expected, lossPercent: expected ? Math.round(100 * Math.max(0, expected - rx.received) / expected) : 0,
      delayMs: rx.received ? +(1000 * rx.delay / rx.received).toFixed(1) : null, jitterMs: rx.received ? +(1000 * rx.jitter).toFixed(1) : null,
      ...(silent > 1 ? {silentSeconds: Math.round(silent)} : {})};
  }
  end(reason) {
    const call = this.call, now = this.net.time;
    if (!call) return;
    this.call = null;
    const talked = call.state === "connected";
    const last = this.lastCall = {number: call.number, reason, seconds: talked ? Math.round(now - call.since) : 0};
    if (!talked) return;
    call.endedAt = now;
    Object.assign(last, this.quality(call, call.endedAt));
    // packets still on the way count, so look again a moment later
    this.net._after(1, () => Object.assign(last, this.quality(call, call.endedAt)), true);
  }
  /** What the person at the phone does: op is "call" (with number), "answer", "decline" or "hangup". {ok} or {ok: false, error}. */
  user(op, number) {
    const no = error => ({ok: false, error});
    if (op === "call") {
      if (this.call) return no("Already on a call: hang up first");
      if (!this.registered) return no(`Not registered. ${this.problem ?? ""}`.trim());
      if (!this.number) return no("This phone has no line number");
      if (!lineNumber(String(number ?? ""))) return no("Dial a number using digits");
      this.call = this.newCall("calling", String(number));
      this.send({type: "call", number: String(number)});
    } else if (op === "answer") {
      if (this.call?.state !== "ringing") return no("No call is ringing");
      this.send({type: "answer"});
    } else if (op === "decline") {
      if (this.call?.state !== "ringing") return no("No call is ringing");
      this.send({type: "decline"}); this.end("You declined the call");
    } else if (op === "hangup") {
      if (!this.call) return no("There is no call to hang up");
      this.send({type: "hangup"}); this.end("You hung up");
    } else return no("A phone can call, answer, decline or hang up");
    return {ok: true};
  }
  status() {
    const c = this.call;
    return {registered: this.registered, number: this.number, callManager: this.managerAddress(),
      registration: this.registered ? (this.number ? `Registered as ${this.number}` : "Registered, but no line number: the call manager has no ephone with this MAC address and a line")
        : this.problem ?? "Not registered yet",
      call: c ? {state: c.state, number: c.number, ...(c.state === "connected" ? {seconds: Math.round(this.net.time - c.since), received: c.rx.received} : {})} : null,
      lastCall: this.lastCall ? {...this.lastCall} : null};
  }
}

/** The `phone` action: {do: "phone", src, op, number?}. */
export function phoneAction(net, a) {
  net._start();
  const node = net.node(a.src);
  if (!node.isPhone) return {ok: false, error: `${a.src} is not an IP phone`};
  return net._forDevice(node, () => node.calls.user(a.op, a.number));
}
