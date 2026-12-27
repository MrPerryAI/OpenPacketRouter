// TCP (RFC 793), the part that decides which frames appear on the wire, modeled on what a Linux
// kernel puts on the cable (validated in validate/tcp/):
//   - three-way handshake SYN → SYN+ACK → ACK; the client's ACK goes out at once, before any data;
//   - SYN retransmission with a 1 s initial timeout that doubles (1, 3, 7 s after the first SYN). Linux 6.7+
//     defaults to four linear 1 s retries first (tcp_syn_linear_timeouts); validation pins that to 0;
//   - an unanswered SYN+ACK is sent again after 1, 2, 4, 8 and 16 s (tcp_synack_retries = 5); 32 s after the last, the half-open
//     connection is forgotten. A client that gets the SYN+ACK again acknowledges it again, and any later ACK completes the handshake;
//   - a segment to a closed port is answered with RST+ACK; the client sees "connection refused";
//   - one ACK per data segment by default. Interactive streams and limited buffers can delay ACKs;
//   - teardown: FIN+ACK, FIN+ACK, ACK (the closing peer's ACK of the FIN rides on its own FIN, because its app
//     closes at once). The side that closes first goes to TIME_WAIT (no frames).
//   - data is cut into segments of MSS bytes (1448: a 1500-byte MTU less 20+20 and the 12 bytes of timestamp option
//     Linux adds); PSH ends a write or follows half the largest advertised window;
//   - data retransmission: every data segment stays on a list until acknowledged. When the oldest unacknowledged
//     segment times out, send it again and double the timeout. Measure round trips from the handshake
//     and later ACKs, also of segments sent again. Add at least 200 ms to the smoothed round trip for variation.
//   - close(): the FIN waits behind unsent data, counts as one byte of sequence space and is retransmitted like data. After a
//     timeout the unacknowledged segments count as lost: each advancing ACK sends the next two at once (slow start);
//   - a segment that is not the next in sequence (a gap, or data already received) is answered with an ACK of what
//     was received so far (a duplicate ACK). Later bytes wait in order until the gap is filled.
//   - Reno starts at ten segments and grows per ACK until the slow-start threshold, then once per window.
//     Three duplicate ACKs trigger fast retransmit and halve the window at recovery. A timeout restarts at one.
//     The peer's advertised byte window also limits sending. Ordinary discard acknowledges each segment.
//     A window the sender does not fill does not grow, and after a pause longer than the timeout a write starts at ten again.
// Not modeled: SACK or proportional rate reduction; PAWS, and that Linux ignores the time in a duplicate that ends before its last ACK.
// Servers: services.tcp = {"7": "echo"} listens on port 7 and echoes what it receives, then closes when
// the client does; {"9": "discard"} reads and acknowledges but never answers.

import {sourceFor} from "./addr.js";
import {resolve} from "./apps.js";
import {credentialDigest, lineCredential, loginFailed, loginResult, loginWait, managementPort, matchesCredential, remoteLine, revealPassword, scryptSalt, sshLimits} from "./management.js";
import {account, authenticate} from "./aaa.js";
import {loginPrompt} from "./aaa-config.js";
import {serveWeb, webListener} from "./webservices.js";
import {tlsClient, tlsServer} from "./tls.js";
import {normIp6} from "./addr6.js";

const sendSegment = (node, p) => p.dst.includes(":") ? node.v6.sendIp({...p, hl: p.ttl}) : node.sendIp(p);
/** Every segment says when it left (`val`) and repeats the time from the newest segment that was in order (`ecr`), as Linux's timestamp option
 *  does. A symbol: it travels with the segment, and frame lists, captures and saved runs stay as they are. */
const STAMP = Symbol("timestamps");
// `conn.confirm`: the peer acknowledged something new (its answer to our SYN or SYN+ACK counts), so the next hop works. As in Linux
// (sk_dst_confirm, sock_confirm_neigh) the neighbor entry hears of it with the next segment we send, and not at all when we send none.
const seg = (conn, flags, len = 0, extra = {}) => {
  conn.ackPending = null;
  if (flags === "S" || flags === "SA") { conn.synResent = conn.synSent !== undefined; conn.synSent ??= conn.node.net.time; }
  conn.wup = conn.rcv;   // what this segment acknowledges
  if (len) conn.lastData = conn.node.net.time;
  if (conn.confirm) { conn.confirm = false; conn.node.confirmNeighbor?.(conn.raddr); }
  return sendSegment(conn.node, {src: conn.laddr, dst: conn.raddr, ttl: conn.ttl ?? 64, proto: "tcp",
  ...(conn.dscp ? {dscp: conn.dscp} : {}),
  tcp: {sport: conn.lport, dport: conn.rport, flags, seq: conn.snd, ack: conn.rcv, len, ...(conn.rcap ? {win: advWindow(conn)} : {}), [STAMP]: {val: conn.node.net.time, ecr: conn.recentStamp}, ...extra}}); };

// Interactive streams (stream.js, `conn.stream`): Linux acknowledges the first data it receives at once, but once the application has sent data
// within 40 ms of receiving some ("ping-pong" mode: a request answered, a command followed by a reply) it holds each ACK for up to 40 ms so
// that the next data segment or the FIN carries it. The timer firing ends ping-pong mode.
const ATO = 0.04;
function ackData(conn) {
  if (!conn.stream || conn.streamQuickAck || !conn.pingpong) return seg(conn, "A");
  if (conn.ackPending) return;
  const pending = conn.ackPending = {};
  conn.node.net._after(ATO, () => {
    if (conn.ackPending === pending && !conn.dead) { conn.pingpong = false; seg(conn, "A"); }
  }, true);
}

export const MSS = 1448, RTO = 0.2, IW = 10, MAX_WRITE = 1024 * MSS;
// Keep the short-connection display unchanged. A null threshold means no loss yet.
export const congestionInfo = c => c.sentSegments > IW ? {cwnd: c.cwnd, ssthresh: c.ssthresh ?? null} : {};
const FLIGHT_GAP = 0.01;
// Linux tcp_rtt_estimator in seconds. Both deviation and margin include the factor of four.
// `sent` is when the acknowledged segment left. When a segment was sent again only the echoed time tells which copy was answered
// (tcp_ack_update_rtt), so that gives a sample too, and the doubled timeout ends with the first ACK of new data.
// A spike raises the margin immediately. It can shrink only once per flight.
function sampleRtt(conn, sent, ack) {
  if (sent === undefined) return;
  const sample = conn.node.net.time - sent;
  if (conn.srtt === undefined) {
    conn.srtt = sample;
    conn.deviation = 2 * sample;
    conn.margin = conn.peak = Math.max(RTO, conn.deviation);
    conn.roundEnd = conn.snd;
  } else {
    const error = sample - conn.srtt;
    conn.srtt += error / 8;
    const change = Math.abs(error) - conn.deviation / 4;
    conn.deviation += error < 0 && change > 0 ? change / 8 : change;
    conn.peak = Math.max(conn.peak, conn.deviation);
    conn.margin = Math.max(conn.margin, conn.peak);
    if (ack > conn.roundEnd) {
      conn.margin += (conn.peak - conn.margin) / 4;
      conn.roundEnd = conn.snd;
      conn.peak = RTO;
    }
  }
  conn.rto = Math.min(120, conn.srtt + conn.margin);
}

const SYNACK_RETRIES = 5;
/** The "slow" service reads nothing for SLOW_DELAY seconds after the connection opens (its receive buffer holds SLOW_BUF bytes), then everything at once. */
export const SLOW_BUF = 4344, SLOW_WND = 2896, SLOW_DELAY = 1, DELAYED_ACK = 0.04, DUPACK_LIMIT = 0.5;
/** The window a receiver with a limited buffer advertises: free space in whole segments (Linux's receiver silly-window avoidance). */
const advWindow = conn => { const free = Math.min(conn.rcap - conn.rbuf, SLOW_WND);   // Linux grows the window slowly (rcv_ssthresh): at most SLOW_WND here
   return free >= MSS ? Math.floor(free / MSS) * MSS : 0; };

/** Queue `total` bytes and send what the peer's advertised window allows. */
export function sendData(conn, total, payload) {
  if (!total) return;
  if (!conn.pend && !conn.unacked?.length) restartAfterIdle(conn);
  (conn.writes ||= []).push({remaining: total, offset: 0, payload});
  conn.pend = (conn.pend || 0) + total;
  pump(conn);
}
/** Linux tcp_slow_start_after_idle: the window halves for every timeout of silence, down to the initial ten segments. */
function restartAfterIdle(conn) {
  let idle = conn.lastData === undefined ? 0 : conn.node.net.time - conn.lastData;
  if (idle <= conn.rto || conn.cwnd === undefined) return;
  if (conn.ssthresh !== undefined && !conn.held) conn.ssthresh = Math.max(conn.ssthresh, (conn.cwnd >> 1) + (conn.cwnd >> 2));
  const floor = Math.min(IW, conn.cwnd);
  while ((idle -= conn.rto) > 0 && conn.cwnd > floor) conn.cwnd >>= 1;
  conn.cwnd = Math.max(conn.cwnd, floor);
}
/** Linux tcp_cwnd_validate: remember whether the window, and not the application or the receiver, was what held the last send back. */
function noteWindowUse(conn, limited) {
  const out = conn.unacked.length;
  if (conn.una >= (conn.usedTo ?? 0) || limited || (!conn.limited && out > conn.maxOut)) { conn.limited = limited; conn.maxOut = out; conn.usedTo = conn.snd; }
}
/** Linux tcp_is_cwnd_limited: a window the sender does not use does not grow. */
const windowUsed = conn => conn.limited || (conn.cwnd < (conn.ssthresh ?? Infinity) && conn.cwnd < 2 * (conn.maxOut ?? 0));
function pump(conn) {
  conn.unacked ||= []; conn.una ??= conn.snd; const wasEmpty = !conn.unacked.length, from = conn.snd;
  let full = false;
  while (conn.pend > 0) {
    const write = conn.writes[0];
    const n = Math.min(MSS, write.remaining);
    if (conn.pwnd !== undefined && conn.snd - conn.una + n > conn.pwnd) break;   // the window is full: wait for an update
    // Measure both limits in bytes. Several short replies can share one MSS of credit.
    if (conn.snd - conn.una + n > (conn.cwnd ??= IW) * MSS) { full = true; break; }
    conn.sentSegments = (conn.sentSegments || 0) + 1;
    conn.pend -= n;
    // Linux sets PSH on the last segment of a write and, while the peer's largest window is known, whenever more than half of
    // that window has been written since the last PSH (tcp_sendmsg's forced_push).
    conn.pushed ??= conn.snd;
    const forced = conn.maxw !== undefined && conn.snd + n - conn.pushed > Math.floor(conn.maxw / 2);
    write.remaining -= n;
    const flags = write.remaining && !forced ? "A" : "PA";
    if (flags === "PA") conn.pushed = conn.snd + n;
    const data = typeof write.payload === "string" ? write.payload.slice(write.offset, write.offset + n)
      : write.remaining ? undefined : write.payload;
    write.offset += n;
    if (!write.remaining) conn.writes.shift();
    if (conn.stream && conn.node.net.time - conn.lrcv < ATO) conn.pingpong = true;   // data sent right after data was received
    seg(conn, flags, n, data === undefined ? {} : {data}); conn.unacked.push({sent: conn.node.net.time, seq: conn.snd, len: n, end: conn.snd + n, flags, data}); conn.snd += n;
  }
  full ||= conn.unacked.length >= conn.cwnd;
  if (full || conn.snd > from) noteWindowUse(conn, full);
  if (conn.finQueued && !conn.finSent && !conn.pend) {        // close(): the FIN goes out behind the last data and is retransmitted like data
    conn.finSent = true; seg(conn, "FA"); conn.unacked.push({sent: conn.node.net.time, seq: conn.snd, len: 0, end: conn.snd + 1, flags: "FA"}); conn.snd += 1;
  }
  // Linux arms the retransmission timer only when nothing was in flight: a new segment or the FIN does not restart the backoff
  if (conn.unacked.length) { conn.persist = (conn.persist || 0) + 1; if (wasEmpty || !conn.rtoTimer) armRto(conn, conn.rto); }
  else if (conn.pend > 0) armPersist(conn, conn.persistRto || conn.rto);
}
/** The application closes: queued data still goes out first, then the FIN (kept until acknowledged). */
export function closeConn(conn) { setState(conn, "FIN_WAIT_1"); conn.finQueued = true; pump(conn); }
/** Window closed and nothing in flight: probe it (an empty ACK with an old sequence number) with doubling timeouts. */
function armPersist(conn, rto) {
  const gen = conn.persist = (conn.persist || 0) + 1; conn.persistRto = rto;
  conn.node.net._after(rto, () => {
    if (conn.dead || conn.persist !== gen || !conn.pend || conn.unacked.length) return;
    conn.node.log("tcp", `window closed with ${conn.pend} bytes waiting: probing after ${+rto.toFixed(3)} s`);
    seg(conn, "A", 0, {seq: conn.snd - 1}); armPersist(conn, Math.min(120, rto * 2));
  });
}
function armRto(conn, rto) {
  const gen = conn.rtoTimer = (conn.rtoTimer || 0) + 1; conn.rto = rto;
  if (!conn.unacked || !conn.unacked.length) return;
  conn.node.net._after(rto, () => {
    if (conn.dead || conn.rtoTimer !== gen || !conn.unacked.length) return;
    const h = conn.unacked[0];
    conn.node.log("tcp", `no ACK for seq ${h.seq} within ${+rto.toFixed(3)} s: retransmitting ${h.len} bytes`);
    conn.retransmits = (conn.retransmits || 0) + 1; h.resent = true;
    // Linux tcp_enter_loss: one cut per loss, so not again during fast recovery or when the resend is lost too.
    if (conn.recover === undefined && !conn.timeouts) conn.ssthresh = halfWindow(conn);
    conn.timeouts = (conn.timeouts || 0) + 1;
    conn.recover = undefined; conn.held = false; conn.dup = 0;
    conn.cwnd = 1; conn.cwndCnt = 0;
    conn.lostTo = conn.snd;   // Linux marks everything in flight lost on a timeout and resends it in slow start as ACKs arrive
    seg(conn, h.flags, h.len, h.data === undefined ? {seq: h.seq} : {seq: h.seq, data: h.data}); armRto(conn, Math.min(120, rto * 2));
  });
}
const halfWindow = conn => Math.max(2, Math.floor((conn.cwnd ?? IW) / 2));   // Linux tcp_reno_ssthresh
/** Reno growth (Linux tcp_slow_start and tcp_reno_cong_avoid): one segment per segment acknowledged up to ssthresh; beyond it
 *  (congestion avoidance) one segment per cwnd segments acknowledged, i.e. one per round trip. */
export function growCwnd(conn, acked) {
  conn.cwnd ??= IW; const ss = conn.ssthresh ?? Infinity;
  if (conn.cwnd < ss) { const room = ss - conn.cwnd; conn.cwnd += Math.min(acked, room); acked -= Math.min(acked, room); }
  if (conn.cwnd >= ss && acked > 0) {
    conn.cwndCnt = (conn.cwndCnt || 0) + acked;
    while (conn.cwndCnt >= conn.cwnd) { conn.cwndCnt -= conn.cwnd; conn.cwnd++; }
  }
}
/** An ACK number and the window it carries: forget what is covered, restart the timer, send what now fits. */
function onAck(conn, ack, win, pure, echoed) {
  // Fast retransmit (Linux without SACK): the third duplicate ACK (same ack number, no data, no window change) resends the oldest
  // unacknowledged segment before the timer fires; while that recovery lasts, an ACK that advances but stops short of the highest
  // sequence sent is a partial ACK and resends the next hole at once (NewReno).
  if (pure && conn.unacked && conn.unacked.length && conn.una !== undefined && ack === conn.una && (win === undefined || win === conn.pwnd) && conn.recover === undefined && conn.lostTo === undefined) {
    conn.dup = (conn.dup || 0) + 1;
    if (conn.dup === 3) {
      conn.ssthresh = halfWindow(conn);
      conn.cwndCnt = 0;
      const h = conn.unacked[0]; conn.recover = conn.snd; h.resent = true; conn.retransmits = (conn.retransmits || 0) + 1; conn.fastRetransmits = (conn.fastRetransmits || 0) + 1;
      conn.node.log("tcp", `three duplicate ACKs for ${ack}: fast retransmit of seq ${h.seq}`);
      seg(conn, h.flags, h.len, h.data === undefined ? {seq: h.seq} : {seq: h.seq, data: h.data});
    }
  } else if (ack > (conn.una ?? ack)) conn.dup = 0;
  if (win !== undefined) { conn.pwnd = win; conn.maxw = Math.max(conn.maxw || 0, win); if (win > 0) conn.persistRto = undefined; }
  if (conn.una !== undefined && ack > conn.una) { conn.una = ack; conn.confirm = true; }
  if (conn.unacked && conn.unacked.length) {
    const n = conn.unacked.length;
    let {sent} = conn.unacked[0];
    while (conn.unacked.length && conn.unacked[0].end <= ack) if (conn.unacked.shift().resent) sent = echoed;
    if (conn.unacked.length !== n) {
      const acked = n - conn.unacked.length - (conn.finSent && ack >= conn.snd ? 1 : 0);
      conn.timeouts = 0;
      if (conn.held) { conn.held = false; conn.cwnd = conn.ssthresh; }
      if (conn.recover === undefined && windowUsed(conn)) growCwnd(conn, acked);
      sampleRtt(conn, sent, ack);
      armRto(conn, conn.rto);
      if (conn.recover !== undefined) {
        if (ack >= conn.recover) {
          // Linux without SACK stays in recovery until something newer than the loss is acknowledged, and only then sets the window.
          conn.held = ack === conn.recover; conn.recover = undefined; conn.cwnd = conn.ssthresh;
          if (!conn.held && windowUsed(conn)) growCwnd(conn, acked);
        }
        else { const u = conn.unacked[0]; if (u && !u.resent) { u.resent = true; conn.retransmits++; conn.node.log("tcp", `partial ACK ${ack}: resending seq ${u.seq}`); seg(conn, u.flags, u.len, u.data === undefined ? {seq: u.seq} : {seq: u.seq, data: u.data}); } }
      }
      if (conn.lostTo !== undefined && ack >= conn.lostTo) conn.lostTo = undefined;
      else if (conn.lostTo !== undefined)       // after a timeout the congestion window is 1 and doubles per ACK: the next two lost segments go now
        for (const u of conn.unacked.filter(x => !x.resent).slice(0, 2)) { u.resent = true; conn.retransmits++; seg(conn, u.flags, u.len, u.data === undefined ? {seq: u.seq} : {seq: u.seq, data: u.data}); }
    }
  }
  if (conn.pend > 0) pump(conn);
}

const key = (lport, raddr, rport) => `${lport}|${raddr}|${rport}`;
const table = node => node.tcpConns || (node.tcpConns = new Map());
export const flagsName = f => ({S: "SYN", SA: "SYN+ACK", A: "ACK", PA: "PSH+ACK", FA: "FIN+ACK", R: "RST", RA: "RST+ACK"})[f] || f;

function setState(conn, s) { conn.node.log("tcp", `${conn.laddr}:${conn.lport} ↔ ${conn.raddr}:${conn.rport}: ${conn.state} → ${s}`); conn.state = s; }
function drop(conn) { conn.dead = true; table(conn.node).delete(key(conn.lport, conn.raddr, conn.rport)); }

/** Entry from IpNode.deliver for proto "tcp". */
export function tcpInput(node, p) {
  const t = p.tcp, conn = table(node).get(key(t.dport, p.src, t.sport));
  if (conn) return onSegment(conn, t);
  const app = node.tcpApps?.get(t.dport) || node.net.streamServices?.(node, t.dport);
  if (t.flags === "S" && app) {                                      // an in-engine application (BGP): it decides whether to accept
    const c = newConn(node, p.dst, t.dport, p.src, t.sport, "SYN_RCVD"); c.recentStamp = t[STAMP]?.val;
    c.rcv = t.seq + 1;
    if (app(c)) { node.log("tcp", `SYN to port ${t.dport}: answering SYN+ACK`); return answerSyn(c); }
    drop(c);
  }
  const request = node.net.managementRequests?.get(key(t.sport, p.dst, t.dport));
  const protocol = t.dport === 22 ? "ssh" : t.dport === 23 ? "telnet" : null;
  const line = protocol && remoteLine(node, protocol, p);
  const listener = line ? protocol : (request ? null : webListener(node, t.dport) ? "http" : node.services.tcp?.[t.dport]);
  if (t.flags === "S" && listener) {
    const c = newConn(node, p.dst, t.dport, p.src, t.sport, "SYN_RCVD"); c.recentStamp = t[STAMP]?.val;
    c.rcv = t.seq + 1; c.server = listener; if (listener === "slow") { c.rcap = SLOW_BUF; c.rbuf = 0; }
    if (line && request) c.onEvent = managementServer(c, request, line);
    node.log("tcp", `SYN to port ${t.dport} (${listener}): answering SYN+ACK`);
    return answerSyn(c);
  }
  if (t.flags.includes("R")) return;                                  // never answer a reset
  if (t.flags === "S") { node.log("tcp", `nothing listens on TCP ${t.dport}: RST+ACK`);
    return sendSegment(node, {src: p.dst, dst: p.src, ttl: 64, proto: "tcp", tcp: {sport: t.dport, dport: t.sport, flags: "RA", seq: 0, ack: t.seq + 1, len: 0}}); }
  node.log("tcp", `segment for no connection: RST`);
  sendSegment(node, {src: p.dst, dst: p.src, ttl: 64, proto: "tcp", tcp: {sport: t.dport, dport: t.sport, flags: "R", seq: t.ack, ack: 0, len: 0}});
}

/** Send the SYN+ACK and keep the half-open connection only as long as Linux does (SYNACK_RETRIES, doubling from 1 s). */
function answerSyn(conn, rto = 1, sent = 0) {
  if (!sent) seg(conn, "SA");
  conn.node.net._after(rto, () => {
    if (conn.dead || conn.state !== "SYN_RCVD") return;
    if (sent < SYNACK_RETRIES) { seg(conn, "SA"); return answerSyn(conn, rto * 2, sent + 1); }
    conn.node.log("tcp", `no answer to SYN+ACK from ${conn.raddr}:${conn.rport}: connection forgotten`);
    drop(conn);
    conn.onEvent?.("expired");   // for an application that was told of the SYN (BGP)
  }, true);
}

/** An ICMP "destination unreachable" about one of our segments: a connection still in SYN_SENT fails at once, like
 *  Linux (tcp_v4_err). The error is the errno Linux maps the code to: 111 (refused) for codes 2 and 3, 101 for
 *  net unreachable, 113 for host unreachable and administratively prohibited (13). */
export function tcpIcmpError(node, p) {
  const o = p.icmp.orig; if (!o || o.proto !== "tcp" || p.icmp.type !== 3) return;
  const conn = table(node).get(key(o.sport, o.dst, o.dport));
  if (!conn || conn.state !== "SYN_SENT") return;
  node.log("tcp", `ICMP unreachable (code ${p.icmp.code}) from ${p.src}: connection to ${o.dst}:${o.dport} fails`);
  drop(conn);
  if (conn.onEvent) conn.onEvent("icmp", p.icmp.code);
}
const ICMP_ERRNO = {0: 101, 1: 113, 2: 111, 3: 111, 4: 90, 5: 113, 6: 101, 7: 113, 8: 113, 9: 13, 10: 13, 11: 101, 12: 113, 13: 113, 14: 113, 15: 113};

/** The slow service's application: it reads nothing until SLOW_DELAY, then drains the buffer and keeps up. A window update goes out
 *  when the freed space is at least two segments (Linux sends one when the window grows by 2 MSS or half the buffer). */
function slowReader(conn) {
  conn.rcap = SLOW_BUF; conn.rbuf = 0;
  conn.node.net._after(SLOW_DELAY, () => {
    if (conn.dead) return;
    const before = advWindow(conn); conn.reading = true; const freed = conn.rbuf; conn.rbuf = 0;
    conn.node.log("tcp", `application reads ${freed} bytes`);
    if (advWindow(conn) - before >= Math.min(2 * MSS, conn.rcap / 2)) seg(conn, "A");
  });
}
/** Data arriving at a limited-buffer receiver. Linux acks at once while its quick-ack credit lasts (window / 2 MSS, here one segment),
 *  later only after two segments when the application is reading, otherwise after the 40 ms delayed-ACK timer; when the application
 *  reads (it does so right after the segments that arrived together) a pending ACK goes out with the new window. */
function receiveLimited(conn, len) {
  conn.rbuf += len; conn.quick ??= 1; conn.unackSegs = (conn.unackSegs || 0) + 1;
  const ack = () => { conn.unackSegs = 0; conn.dackGen = (conn.dackGen || 0) + 1; seg(conn, "A"); };
  if (conn.quick > 0) { conn.quick--; ack(); }
  else if (conn.reading && conn.unackSegs >= 2) ack();
  else if (!conn.dackArmed) {
    conn.dackArmed = true; const gen = conn.dackGen = (conn.dackGen || 0) + 1;
    conn.node.net._after(DELAYED_ACK, () => { conn.dackArmed = false; if (!conn.dead && conn.dackGen === gen && conn.unackSegs) ack(); });
  }
  if (conn.reading) conn.node.net._after(0, () => {
    if (conn.dead) return;
    conn.rbuf = 0; conn.dackArmed = false;
    if (conn.unackSegs) ack();
  });
}
function newConn(node, laddr, lport, raddr, rport, state) {
  const c = {node, laddr, lport, raddr, rport, state, snd: 1000, rcv: 0, dead: false};
  table(node).set(key(lport, raddr, rport), c); return c;
}

/** Data that arrived in order reaches the application (or the built-in server). */
function deliver(conn, t) {
  if (conn.server === "echo") { conn.node.log("tcp", `echo ${t.len} bytes`); sendData(conn, t.len); }
  else if (conn.server === "discard" || conn.server === "quickack" || conn.server === "slow") conn.node.log("tcp", `discard ${t.len} bytes`);
  else if (conn.server === "http") httpServe(conn, t);
  else if (conn.server === "https") httpsServe(conn, t);
  else if (conn.onEvent) conn.onEvent("data", t.len, t.data);
}
/** The peer's FIN was accepted in order (rcv already counts it). */
function finish(conn) {
  if (conn.state === "ESTABLISHED" && conn.stream) {
    setState(conn, "LAST_ACK");
    conn.finQueued = true;
    pump(conn);
  } else if (conn.state === "ESTABLISHED") {          // the peer closed first: the app sees EOF and closes at once, so our ACK
    if (conn.server === "quickack") seg(conn, "A");
    setState(conn, "LAST_ACK"); seg(conn, "FA"); conn.snd += 1;                 // rides on our own FIN (Linux does not ACK a FIN on its own here)
  } else {
    seg(conn, "A");
    setState(conn, "TIME_WAIT");
    if (conn.stream) conn.node.net._after(60, () => { if (!conn.dead) drop(conn); }, true);
    else drop(conn);
  }       // our FIN was already out
}
function establish(conn, ack, echoed) {
  conn.confirm = true;
  sampleRtt(conn, conn.synResent ? echoed : conn.synSent, ack);
  setState(conn, "ESTABLISHED");
}

function onSegment(conn, t) {
  const f = t.flags;
  if (f.includes("R")) { const was = conn.state; drop(conn); conn.node.log("tcp", `reset received in ${was}`);
    return conn.onEvent && conn.onEvent(was === "SYN_SENT" ? "refused" : "reset"); }
  // Linux tcp_replace_ts_recent: only a segment that starts at or before the last ACK sent, so a gap or a delayed ACK keeps the older time.
  if (t[STAMP] && (conn.wup === undefined || conn.state === "SYN_SENT" || (conn.state !== "SYN_RCVD" || f !== "S") && t.seq <= conn.wup)) conn.recentStamp = t[STAMP].val;
  switch (conn.state) {
    case "SYN_SENT":
      if (f === "SA") { conn.pwnd = t.win; conn.maxw = t.win ?? 65160;   /* typical SYN+ACK window for forced PSH */ conn.rcv = t.seq + 1; conn.snd += 1; conn.rtoGen = (conn.rtoGen || 0) + 1; establish(conn, t.ack, t[STAMP]?.ecr); seg(conn, "A"); conn.onEvent && conn.onEvent("connected"); }
      return;
    case "SYN_RCVD":
      if (f === "S") return seg(conn, "SA");
      if (f.includes("A") && !f.includes("S")) {   // any ACK completes the handshake, also one that carries data or a FIN
        conn.snd += 1; establish(conn, t.ack, t[STAMP]?.ecr); if (conn.server === "slow") slowReader(conn); if (conn.onEvent) conn.onEvent("connected");
        if ((t.len > 0 || f.includes("F")) && !conn.dead) onSegment(conn, t);
      }
      return;
    case "ESTABLISHED": case "FIN_WAIT_1": case "FIN_WAIT_2": {
      if (f === "SA") return seg(conn, "A");   // our ACK of the handshake was lost: say it again
      if (f.includes("A") && t.ack !== undefined) onAck(conn, t.ack, t.win, t.len === 0 && f === "A", t[STAMP]?.ecr);
      if (f === "A" && conn.state === "FIN_WAIT_1" && conn.finSent && !conn.unacked.length) { setState(conn, "FIN_WAIT_2"); return; }
      if (t.len === 0 && f === "A" && t.seq < conn.rcv) {                        // a window probe: answer with the current window
        conn.node.log("tcp", `window probe: ACK ${conn.rcv}, window ${conn.rcap ? advWindow(conn) : "open"}`);
        const now = conn.node.net.time;                                           // Linux rate-limits these ACKs (tcp_invalid_ratelimit, 500 ms)
        if (conn.rcap && conn.lastDupack !== undefined && now - conn.lastDupack < DUPACK_LIMIT) return;
        conn.lastDupack = now; seg(conn, "A"); return;
      }
      if ((t.len > 0 || f.includes("F")) && t.seq > conn.rcv) {                    // a gap: keep it (Linux's out-of-order queue) and ACK what we have
        conn.node.log("tcp", `segment seq ${t.seq} but expected ${conn.rcv}: kept out of order, ACK ${conn.rcv} again`);
        (conn.ofo ||= []).push({seq: t.seq, len: t.len, flags: f, data: t.data, win: t.win}); seg(conn, "A"); return;
      }
      if (t.len > 0 && t.seq !== conn.rcv) {                                      // data already received: ACK what we have
        conn.node.log("tcp", `segment seq ${t.seq} but expected ${conn.rcv}: ACK ${conn.rcv} again`);
        seg(conn, "A"); return;
      }
      if (conn.ofo && conn.ofo.length && t.len > 0) {                             // this fills the gap: take the queued segments that now follow, one ACK for all
        conn.rcv += t.len; deliver(conn, t);
        conn.ofo.sort((a, b) => a.seq - b.seq); let fin = false;
        while (conn.ofo.length && conn.ofo[0].seq <= conn.rcv) {
          const q = conn.ofo.shift(); if (q.seq + q.len <= conn.rcv && !q.flags.includes("F")) continue;
          if (q.len > 0) { conn.rcv += q.len; deliver(conn, q); }
          if (q.flags.includes("F")) { fin = true; break; }
        }
        if (fin) { conn.rcv += 1; if (conn.onEvent) conn.onEvent("eof"); finish(conn); } else seg(conn, "A");
        return;
      }
      if (t.len > 0) {
        conn.rcv += t.len;
        conn.lrcv = conn.node.net.time;
        if (conn.rcap) receiveLimited(conn, t.len); else ackData(conn);                  // quick ack
        deliver(conn, t);
      }
      if (f.includes("F")) { conn.rcv += 1; if (conn.onEvent) conn.onEvent("eof"); finish(conn); }
      return;
    }
    case "LAST_ACK":
      if (conn.stream && f.includes("A")) {
        onAck(conn, t.ack, t.win, f === "A" && t.len === 0, t[STAMP]?.ecr);
        if (!conn.finSent || conn.unacked.length) return;
      }
      if (f === "A") { setState(conn, "CLOSED"); drop(conn); }
      return;
    case "TIME_WAIT":
      if (f.includes("F")) seg(conn, "A");
      return;
  }
}

/** The "http" server: collect request bytes until the blank line, answer with the page for the path (HTTP/1.0 style: the
 *  server closes after the response, so its FIN follows the data). services.http maps a path to its body; anything else is a 404. */
export function httpResponse(pages, path) {
  const body = Object.prototype.hasOwnProperty.call(pages || {}, path) ? pages[path] : null;
  const text = body === null ? "not found\n" : body;
  return `HTTP/1.0 ${body === null ? "404 Not Found" : "200 OK"}\r\nContent-Type: text/plain\r\nContent-Length: ${text.length}\r\n\r\n${text}`;
}
export const httpRequest = (path, host, via) => `GET ${path} HTTP/1.0\r\nHost: ${host}\r\n${via ? `Via: ${via}\r\n` : ""}\r\n`;
/** The port a web proxy listens on (services.filter, webservices.js). */
export const PROXY_PORT = 8080;
function httpServe(conn, t) {
  conn.rx = (conn.rx || "") + (t.data || "");
  if (conn.answered) return;
  if (conn.rx.startsWith("\x16\x03")) return badRequest(conn, "This port speaks plain HTTP. Use an http:// address.\n");   // a TLS hello
  if (!conn.rx.includes("\r\n\r\n")) return;
  conn.answered = true;
  if (serveWeb(conn, conn.rx)) return;
  const path = (conn.rx.split(" ")[1] || "/"), resp = httpResponse(conn.node.services.http, path);
  conn.node.log("tcp", `HTTP GET ${path}: answering ${resp.length} bytes, then closing`);
  sendData(conn, resp.length, resp);
  closeConn(conn);
}

function badRequest(conn, text) {
  conn.answered = true;
  const resp = `HTTP/1.0 400 Bad Request\r\nContent-Type: text/plain\r\nContent-Length: ${text.length}\r\n\r\n${text}`;
  sendData(conn, resp.length, resp);
  closeConn(conn);
}
/** The load balancer passes on HTTP only: an HTTPS visitor is told so instead of being shown this server's own pages. */
function balancedOverHttp() {
  const text = "This server's load balancer carries HTTP only. Use an http:// address.\n";
  return `HTTP/1.0 503 Service Unavailable\r\nContent-Type: text/plain\r\nContent-Length: ${text.length}\r\n\r\n${text}`;
}

/** The "https" server: the same pages as the "http" server, inside the TLS exchange of tls.js. */
function httpsServe(conn, t) {
  if (conn.answered) return;
  const data = t.data || "";
  if (!conn.tls) {
    if (/^(GET|HEAD|POST) /.test(data)) return badRequest(conn, "A plain HTTP request was sent to the HTTPS port. Use an https:// address.\n");
    conn.tls = tlsServer({name: conn.node.services.certificate ?? conn.node.hostname ?? conn.node.name, seed: `${conn.laddr} ${conn.raddr}:${conn.rport}`,
      send(bytes, last) { sendData(conn, bytes.length, bytes); if (last) { conn.answered = true; closeConn(conn); } },
      request(asked) {
        const path = asked.split(" ")[1] || "/";
        if (conn.node.services.balancer) return balancedOverHttp();
        conn.node.log("tcp", `HTTPS GET ${path}: answering, then closing`);
        return httpResponse(conn.node.services.http, path);
      }});
  }
  if (!conn.tls(data)) { conn.node.log("tcp", "not a TLS message: closing"); conn.answered = true; closeConn(conn); }
}

/** Client side: connect, send `size` bytes, read the echo, close. Returns the result object. */
export function tcpRequest(net, srcName, dst, port, {size = 100, timeout = 5, discard = false, pause = 0, http = null, via = null, direct = false, exchange = null, host = null, body = false, tls = false, later = null, size2 = 0, gap = 0.5, cwnd = false} = {}) {
  const device = net.node(srcName), node = device.kind === "switch" ? device.l3 : device;
  if (!node) return {ok: false, error: "no IP interface"};
  if (tls && node.services.webProxy) return {ok: false, error: "HTTPS through a web proxy is not simulated: remove the web proxy setting to open https:// pages"};
  if (http !== null && !direct && node.services.webProxy) {   // the web proxy setting: ask the proxy for the whole address
    host ??= dst;
    if (port !== 80) host += `:${port}`;
    http = `http://${host}${http}`;
    dst = node.services.webProxy; port = PROXY_PORT;
  }
  const plain = exchange?.wire ?? (http === null ? null : httpRequest(http, host ?? dst, via));
  const req = tls ? null : plain; if (req) size = req.length;
  if (!Number.isSafeInteger(size2) || size2 < 0 || (size2 && (!Number.isFinite(gap) || gap < 0)))
    return {ok: false, error: "Use a whole number of bytes for the second write and a delay of zero seconds or more."};
  if (size > MAX_WRITE || size2 > MAX_WRITE) return {ok: false, error: `a write is limited to ${MAX_WRITE} bytes`};
  const v6 = dst.includes(":");
  const route = v6 ? node.v6?.route(dst) : node.route(dst); if (!route) return {ok: false, error: "no route"};
  const laddr = v6 ? node.v6.sourceAddress(route.iface, dst) : sourceFor(node.ifaces[route.iface], route.nextHop);
  if (v6 && !laddr) return {ok: false, error: "no route"};
  const lport = node.nextPort++;
  const conn = newConn(node, laddr, lport, dst, port, "SYN_SENT");
  const requestKey = key(lport, dst, port);
  if (exchange) (net.managementRequests ||= new Map()).set(requestKey, exchange);
  let received = 0;
  let res = null; const t0 = net.time;
  const done = r => { if (!res) { res = {...r, rtt_ms: +((net.time - t0) * 1000).toFixed(3)}; if (later) later(res); } };
  const name = host?.replace(/:\d+$/, "");
  const secure = tls && tlsClient({serverName: name && !/^[\d.]+$/.test(name) ? name : null, seed: `${laddr}:${lport} ${dst}:${port}`,
    send: bytes => sendData(conn, bytes.length, bytes)});
  const notTls = () => { done({ok: false, error: `${dst} does not speak TLS on port ${port}: it is not an HTTPS server`, from: dst}); closeConn(conn); };
  const page = (text, extra = {}) => {
    const i = text.indexOf("\r\n\r\n"), content = i < 0 ? "" : text.slice(i + 4);
    return {ok: true, from: dst, status: +(text.split(" ")[1]), bytes: content.length, ...(body ? {body: content} : {}), ...extra};
  };
  conn.onEvent = (ev, n, d) => {
    if (secure && ev === "connected") secure.start();
    else if (secure && ev === "data") { if (!res && (typeof d !== "string" || secure.receive(d, plain ?? httpRequest("/", host ?? dst)).error)) notTls(); }
    else if (secure && ev === "eof") {
      if (secure.reply.startsWith("HTTP/")) done(page(secure.reply, {certificate: secure.certificate}));
      else done({ok: false, error: `${dst} closed the connection before it sent a page`, from: dst});
    }
    else if (ev === "connected") {
      sendData(conn, size, req === null ? undefined : req);
      if (discard && size2) net._after(gap, () => { if (!conn.dead && !res) sendData(conn, size2); });
      if (discard) net._after((size2 ? gap : 0) + pause, () => {         // nothing comes back: write, wait `pause` seconds, close
        if (conn.dead || res) return;
        done({ok: true, from: dst, bytes: size + size2, ...(cwnd ? {cwnd: conn.cwnd ?? IW, ssthresh: conn.ssthresh ?? 2147483647} : {}), ...(pause > 0 ? {unacked: conn.unacked?.length ?? 0} : {}), retransmits: conn.retransmits || 0}); closeConn(conn); });
    }
    else if (exchange && ev === "data") {
      received += n;
      if (received >= exchange.responseLength) { done(exchange.result); closeConn(conn); }
    }
    else if (!exchange && req !== null && ev === "data") conn.rx = (conn.rx || "") + (d || "");
    else if (!exchange && req !== null && ev === "eof") done(page(conn.rx || ""));
    else if (ev === "data") {
      received += n;
      // Older short probes close on the first reply. Long echoes must wait for all flights.
      if (size <= IW * MSS || received >= size) { done({ok: true, from: dst, bytes: received}); closeConn(conn); }
    }
    else if (ev === "refused") done({ok: false, error: "refused", from: dst});
    else if (ev === "reset") done({ok: false, error: "reset", from: dst});
    else if (ev === "icmp") done({ok: false, error: ICMP_ERRNO[n] === 111 ? "refused" : `os error ${ICMP_ERRNO[n]}`});
  };
  // SYN with retransmissions: 1 s, then doubling
  const syn = (rto, gen) => {
    if (conn.dead || conn.state !== "SYN_SENT" || gen !== conn.rtoGen) return;
    seg(conn, "S", 0, {seq: 1000 - 0}); conn.snd = 1000;
    net._after(rto, () => syn(rto * 2, gen));
  };
  conn.rtoGen = 1; syn(1, 1);
  if (later) {   // Simulation mode's paused PDU (engine/src/pdu.js): the connection proceeds as the network is stepped; `later(result)` fires when it ends or times out
    net._after(timeout, () => { if (!res) { done({ok: false, error: "timeout"}); conn.rtoGen = -1; drop(conn); } }, true);
    return {pending: true, lport, laddr, raddr: dst, rport: port};
  }
  try {
    const stormy = net.waitFor(net.time + timeout, () => res);
    if (!res) { done({ok: false, error: "timeout", ...(stormy ? {storm: true} : {})}); conn.rtoGen = -1; drop(conn); }
    return res;
  } finally {
    if (exchange) net.managementRequests.delete(requestKey);
  }
}

/** Record the client cable for both scripted actions and paused Studio transfers. */
export function tcpCapture(net, a, wire, flights, inWin) {
  const client = net.node(a.src);
  let last;
  return (node, ifname, f) => {
    const packet = f.ip6 ?? f.ip;
    if (packet?.proto !== "tcp") return;
    const out = node === client, inn = node.ifaces[ifname].peer.node === client;
    if (a.flights && out && packet.tcp.len) {
      if (net.time - last <= FLIGHT_GAP) flights[flights.length - 1]++;
      else flights.push(1);
      last = net.time;
    }
    if (out || inn) wire.push(`${out ? "out" : "in"} ${packet.tcp.flags}${packet.tcp.len ? " " + packet.tcp.len : ""}`);
    if (inWin && inn && packet.tcp.win !== undefined) inWin.push(packet.tcp.win);   // the receiver's advertised window, only on a limited-buffer service
  };
}

/** The `tcp` action: connect, send `size` bytes, read the echo, close (against a `discard` service: wait `pause` s after the write, then close). `wire` lists the TCP segments on the client's cable. */
export function tcpAction(net, a) {
  const client = net.node(a.src), wire = [], inWin = [], flights = [];
  let dst = a.dst, named = {};
  const proxied = a.http != null && !!(client.l3 || client).services.webProxy;   // the proxy looks the name up itself
  if (!proxied && !/^\d{1,3}(\.\d{1,3}){3}$/.test(dst) && !String(dst).includes(":")) {   // a host name: a DNS query first (UDP 53), then the connection to what it answered
    const r = resolve(net, a.src, dst);
    if (!r.ok) { net.settle(a.settle ?? 1); return {ok: false, error: r.error, wire: [], name: dst, ...(r.server ? {server: r.server} : {})}; }
    if (r.address.includes(":")) { net.settle(a.settle ?? 1); return {ok: false, error: `${dst} has an IPv6 address, and TCP over IPv6 is not simulated`, wire: [], name: dst, server: r.server}; }
    named = {name: dst, address: r.address, server: r.server}; dst = r.address;
  }
  const tap = tcpCapture(net, a, wire, flights, inWin);
  (net.taps ||= new Set()).add(tap);
  const r = tcpRequest(net, a.src, dst, a.port, {host: a.host ?? named.name, size: a.size ?? 100, timeout: a.timeout ?? 5, discard: a.discard === true, pause: a.pause ?? 0, http: a.http ?? null, body: a.body === true, tls: a.tls === true, size2: a.size2, gap: a.gap, cwnd: a.cwnd});
  net.settle(a.settle ?? 1); net.taps.delete(tap);
  return {...r, ...named, wire, ...(a.flights ? {flights} : {}), ...(inWin.length ? {win: inWin} : {})};   // `win`: advertised windows of the segments arriving at the client
}


// SSH wire bytes are independent of the typed credential. Its digest is passed to the application in simulator
// metadata. Telnet delivers the actual typed lines, and the target checks the credential after TCP reassembly.
function opaqueBytes(count, seed) {
  let state = (seed ^ 0x9e3779b9) >>> 0;
  return Array.from({length: count}, () => {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    return state & 255;
  });
}

/** The salts of the accounts with a scrypt secret, so that the signing-in side can hash what is typed. */
function saltsOf(m) {
  const salts = Object.entries(m.users || {}).map(([name, user]) => [name, scryptSalt(user.secret)]).filter(([, salt]) => salt);
  return salts.length ? {salts: Object.fromEntries(salts)} : {};
}

function managementServer(conn, request, line) {
  const {action, wire} = request;
  let received = 0, text = "";
  const answer = () => {
    const m = conn.node.management;
    const respond = (result, reply) => {
      const payload = action.protocol === "ssh" ? opaqueBytes(32, conn.rport + 1) : reply;
      request.result = result.ok && action.stage === "authenticate"
        ? {...result, serverPeer: conn.raddr, serverPeerPort: conn.rport} : result;
      request.responseLength = payload.length;
      sendData(conn, payload.length, payload);
    };
    // Under aaa new-model the line asks for what its method list needs.
    const login = line.login !== "aaa" ? line.login : {username: "local", password: "password", none: "none"}[loginPrompt(m, "vty")];
    let result = {ok: true, device: conn.node.name, login, ...(line.login === "aaa" ? {aaa: true} : {}),
      ...(action.protocol === "ssh" && action.stage === "probe" ? {limits: sshLimits(m), ...(line.login === "local" ? saltsOf(m) : {})} : {})};
    let reply = login === "local" && action.protocol === "telnet" ? "Username: " : "Password: ";
    if (action.stage === "authenticate" && line.login === "aaa") {
      const typed = text.split("\r\n");
      const username = action.protocol === "ssh" ? action.username : (login === "local" ? typed[0] : undefined);
      const password = action.protocol === "ssh" ? revealPassword(action.sealed || "") : typed[login === "local" ? 1 : 0] ?? "";
      return authenticate(conn.node, {line: "vty", username: username ?? "", password}, outcome => {
        if (conn.dead) return;
        if (outcome.ok) loginResult(conn.node, true), respond({...result, level: outcome.level}, "Signed in.\r\n");
        else loginFailed(conn.node), respond({ok: false, error: outcome.reason === "not authorized" ? "not authorized" : "credentials refused"}, "Credentials refused.\r\n");
      });
    }
    if (action.stage === "authenticate") {
      const [first, second] = text.split("\r\n");
      const username = action.protocol === "ssh" ? action.username : (line.login === "local" ? first : undefined);
      const typed = action.protocol === "ssh" ? undefined : line.login === "local" ? second ?? "" : first;
      const digest = typed === undefined ? action.digest : credentialDigest(typed);
      if (!matchesCredential(lineCredential(m, line, username), digest, typed, action.scrypt)) {
        loginFailed(conn.node);
        result = {ok: false, error: "credentials refused"};
        reply = "Credentials refused.\r\n";
      } else {
        loginResult(conn.node, true);
        reply = "Signed in.\r\n";
        if (line.login === "local" && m.privileges?.[username] === 15) result = {...result, level: 15};
      }
    }
    respond(result, reply);
  };
  return (event, count, data) => {
    if (event !== "data") return;
    received += count;
    if (action.protocol === "telnet") text += data;
    if (received < wire.length) return;
    const wait = action.stage === "authenticate" ? loginWait(conn.node) : 0;
    if (wait) conn.node.net._after(wait, () => { if (!conn.dead) answer(); });
    else answer();
  };
}

export function managementAction(net, a) {
  if (a.dst.includes(":")) a = {...a, dst: normIp6(a.dst)};
  if (a.readyAt > net.time) net.run(a.readyAt);
  const device = net.node(a.src), stack = device.kind === "switch" ? device.l3 : device;
  if (!stack) return {ok: false, error: "no IP interface"};
  const wire = a.protocol === "ssh" ? opaqueBytes(32 + (a.length ?? 0), stack.nextPort) :
    a.stage === "probe" ? "\r\n" : `${a.username === undefined ? "" : a.username + "\r\n"}${a.sealed === undefined ? a.password : revealPassword(a.sealed)}\r\n`;
  // A login may wait through several silent servers before the device answers.
  const lport = stack.nextPort, laddr = a.dst.includes(":") ? stack.v6?.sourceAddress(stack.v6.route(a.dst)?.iface, a.dst) : (r => r ? sourceFor(stack.ifaces[r.iface], r.nextHop) : undefined)(stack.route(a.dst));   // the connection's own end, for `netstat`
  const r = tcpRequest(net, a.src, a.dst, managementPort(a.protocol), {exchange: {action: a, wire}, ...(a.stage === "authenticate" ? {timeout: 600} : {})});
  return r.ok && a.stage === "authenticate" ? {...r, laddr, lport} : r;
}


/** A console login or `enable` checked by the device's method list ({kind: "login" | "enable"}), or the end of a session ({kind: "stop"}). */
export function aaaAction(net, a) {
  const device = net.node(a.src), node = device.l3 || device;
  if (!node.management) return {ok: false, reason: "no method answered"};
  let result = null;
  const done = r => { result = r || {ok: true}; };
  if (a.kind === "stop") account(node, {username: a.username, status: "stop"}, done);
  else authenticate(node, {kind: a.kind, line: a.line, username: a.username, password: a.sealed ? revealPassword(a.sealed) : a.password ?? ""}, done);
  if (!result) net.waitFor(net.time + 600, () => result);
  return result ?? {ok: false, reason: "no method answered"};
}

// ---- API for in-engine applications that keep a connection (BGP) -------------------------------------------------
/** Listen on `port`: accept(conn) is called for every SYN, sets conn.onEvent and returns true to answer SYN+ACK (false: RST). */
export function tcpListen(node, port, accept) { (node.tcpApps ||= new Map()).set(port, accept); }
/** Open a connection from the route's address to dst:port; returns the connection, or null without a route.
 *  conn.onEvent(ev, n, data): "connected", "data", "eof", "reset", "refused", "icmp". SYN retransmits like Linux (1, 2, 4 s). */
export function tcpConnect(node, dst, port, onEvent, source = {}) {
  const route = node.route(dst); if (!route) return null;
  const conn = newConn(node, source.address ?? sourceFor(node.ifaces[route.iface], route.nextHop), source.port ?? node.nextPort++, dst, port, "SYN_SENT");
  conn.onEvent = onEvent; if (source.ttl) conn.ttl = source.ttl; if (source.dscp) conn.dscp = source.dscp;
  const syn = (rto, gen) => {
    if (conn.dead || conn.state !== "SYN_SENT" || gen !== conn.rtoGen) return;
    seg(conn, "S", 0, {seq: 1000}); conn.snd = 1000;
    node.net._after(rto, () => syn(rto * 2, gen));
  };
  conn.rtoGen = 1; syn(1, 1);
  return conn;
}
/** Write one application message of `len` bytes (carried as `data` on the last segment). */
export function tcpWrite(conn, len, data) { if (!conn.dead && conn.state === "ESTABLISHED") sendData(conn, len, data); }
/** Close from our side: data still unacknowledged (or not yet sent) stays queued and is retransmitted like any data, then the FIN follows and is retransmitted too, as Linux's close() does. */
export function tcpClose(conn) {
  if (conn.dead) return;
  if (conn.state === "ESTABLISHED") closeConn(conn); else drop(conn);
}
/** Abort with a reset, as closing a socket with a zero linger time does: RST+ACK to the peer, then forget the connection. */
export function tcpReset(conn) { if (conn.dead) return; seg(conn, "RA"); conn.unacked = []; conn.rtoGen = -1; drop(conn); }
/** Forget the connection without a word (the cable is down). */
export function tcpAbort(conn) { if (!conn.dead) { conn.unacked = []; conn.rtoGen = -1; drop(conn); } }
