// A PDU that does not run to completion: Simulation mode's "add PDU".
//
// The blocking actions (ping, udp, tcp in spec.js) put the first frame on the wire and then run the network until the answer comes back, so
// a front end can only replay what already happened. startPdu() sends the same first frame and RETURNS: the network stays where it is, and
// the answer (or the timeout, which is an ordinary daemon event on the queue) reaches `onDone(result)` as the network is stepped
// (Network.stepEvent) or run by a clock. Nothing else about the exchange changes: same frames, same decisions, same result objects.
//
//   const h = startPdu(net, {do: "ping", src: "A", dst: "10.0.0.2"}, result => ...);
//   h.error            // set when the PDU cannot be started (the reason, one line); onDone is not called
//   h.matches(frame)   // true for a frame (a cable-level frame object) that belongs to this PDU, so a front end can follow it hop by hop
//
// Only the PDU kinds the Studio offers are supported (ping, udp, tcp, http-over-tcp) and the destination must be an address: a host
// name needs a DNS exchange first, which is a PDU of its own (use the blocking action for it).

import {notRunning} from "./poe.js";
import {ping, udpRequest} from "./apps.js";
import {tcpRequest, tcpCapture} from "./tcp.js";
import {innerPacket} from "./gre.js";
import {hasLoop} from "./storm.js";

const V4 = /^\d{1,3}(\.\d{1,3}){3}$/;
export const PAUSABLE = ["ping", "udp", "tcp"];

/** True when `a` can be started as a paused PDU on this network (right kind, a literal address as destination). */
export const canPause = a => !!a && PAUSABLE.includes(a.do) && typeof a.dst === "string" && (V4.test(a.dst) || a.dst.includes(":"));

const pair = (p, sport, dport, a, b) => p && ((p.src === a && p.dst === b) || (p.src === b && p.dst === a)) &&
  (p.sport === sport && p.dport === dport || p.sport === dport && p.dport === sport);

export function startPdu(net, a, onDone) {
  if (!canPause(a)) return {error: `${a.do} to ${a.dst}: a paused PDU needs a ping, udp or tcp action to an IP address`};
  // cancel(): the front end no longer wants the answer (the console aborted a probe): onDone will not be called; frames already on the wire travel on
  const h = {matches: () => false, done: false, cancel() { h.done = true; }};
  const finish = r => { if (h.done) return; h.done = true; onDone(r); };
  let r;
  const why = notRunning(net, a.src);
  if (why) finish({ok: false, error: why});
  else if (a.do === "ping") {
    r = ping(net, a.src, a.dst, {ttl: a.ttl ?? 64, timeout: a.timeout ?? 2, size: a.size, source: a.source, df: a.df, iface: a.iface, later: finish});
    if (r.pending) h.matches = f => { const i = f.ip6 ? f.ip6.icmp : f.type === "ipv4" ? f.ip && innerPacket(f.ip).icmp : null; return !!i && (i.id === r.id || (!!i.orig && i.orig.id === r.id)); };
    else finish(r);
  } else if (a.do === "udp") {
    r = udpRequest(net, a.src, a.dst, a.port, {probe: true}, {later: finish});   // the same datagram the blocking `udp` action sends
    if (r.pending) h.matches = f => f.type === "ipv4" && !!f.ip && ((f.ip.proto === "udp" && !!f.ip.udp && (f.ip.udp.sport === r.sport || f.ip.udp.dport === r.sport)) ||
      (f.ip.proto === "icmp" && !!f.ip.icmp && !!f.ip.icmp.orig && f.ip.icmp.orig.sport === r.sport));
    else finish(r);
  } else {
    const wire = [], flights = [], tap = tcpCapture(net, a, wire, flights);
    (net.taps ||= new Set()).add(tap);
    // like the blocking action: the exchange is over a moment later (the closing handshake), then the tap is removed
    r = tcpRequest(net, a.src, a.dst, a.port, {size: a.size ?? 100, timeout: a.timeout ?? 5, discard: a.discard === true, pause: a.pause ?? 0, http: a.http ?? null, body: a.body === true, tls: a.tls === true, size2: a.size2, gap: a.gap, cwnd: a.cwnd,
      later: res => { net._after(a.settle ?? 1, () => net.taps.delete(tap), true); finish({...res, wire, ...(a.flights ? {flights} : {})}); }});
    if (r.pending) h.matches = f => {
      const ip = f.ip6 ?? f.ip;
      return ip?.proto === "tcp" && pair(ip.tcp && {src: ip.src, dst: ip.dst, sport: ip.tcp.sport, dport: ip.tcp.dport}, r.lport, r.rport, r.laddr, r.raddr);
    };
    else { net.taps.delete(tap); finish({...r, wire}); }
  }
  // In a broadcast storm simulated time all but stands still, so the answer's own time limit is never reached: end it after as much work as a
  // ping that is run at once (network.js). Only where there is a loop.
  if (!h.done && hasLoop(net)) {
    const busy = net.stormGuard(), check = () => { if (h.done) return; if (busy()) finish({ok: false, error: "timeout", storm: true}); else net._after(0.001, check, true); };
    net._after(0.001, check, true);
  }
  return h;
}

// A connection an ICMP error ended carries Linux's errno ("os error 113"), which validate/ compares with a real kernel. People get words.
const ERRNO_WORDS = {13: "blocked by a filter", 90: "the packet is too big", 101: "no route to the network", 113: "no route to the host, or a filter blocked it"};
/** `text` as it is shown to a person. */
/** FTP signs in on one connection and moves files on a second one, which a filter can stop on its own. */
export const FTP_DATA_FAILED = "The FTP data connection failed: a firewall or an access list on the way may be blocking it.";
/** Did the second connection fail? In active mode the server says so with reply 425. */
export const ftpDataFailed = r => !!r?.dataFailed || /^425 Data connection failed/.test(r?.error);
export const errorWords = text => String(text).replace(/\bos error (\d+)\b/g, (_, n) => ERRNO_WORDS[n] ?? "the connection failed");
