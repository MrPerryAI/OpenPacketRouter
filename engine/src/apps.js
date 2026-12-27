// Things clients do: ping, traceroute, DNS lookups, a UDP request.
// Each runs the simulation until an answer arrives or the timeout passes.

import {sourceAddress} from "./management.js";
import {deviceOffset, ntpTime} from "./device-clock.js";
import {ICMP6, errName6} from "./ipv6.js";
import {intToIp6, ip6ToInt, isIp6, isLinkLocal6} from "./addr6.js";
const ICMP_ERR = {11: "time exceeded", 3: {0: "net unreachable", 1: "host unreachable", 2: "protocol unreachable", 3: "port unreachable", 4: "fragmentation needed", 13: "administratively prohibited"}};
const errName = i => i.type === 11 ? ICMP_ERR[11] : (ICMP_ERR[3][i.code] || "unreachable");

/** The IP stack of a device: a Layer 3 switch's lives in `l3` (its SVIs); routers and hosts are their own. */
export const stackOf = (net, name) => { const n = net.node(name); if (n.kind === "hub") throw new Error(`${name} is a hub: it has no IP address and sends nothing of its own`); if (n.kind === "modem" || n.kind === "cloud") throw new Error(`${name} has no IP address and sends nothing of its own`); if (n.l3 !== undefined && !n.l3) throw new Error(`${name} is a switch with no IP interfaces: give a VLAN interface an address first (interface vlan 1, ip address, no shutdown)`); return n.l3 || n; };

export function await_(net, srcName, send, match, timeout, later = null) {
  const node = stackOf(net, srcName); let res = null; const t0 = net.time;
  const fn = (n, p) => { if (n === node && !res) { const r = match(p); if (r) { res = {...r, rtt_ms: +((net.time - t0) * 1000).toFixed(3)}; if (later) settled(); } } };
  const settled = () => { net.listeners.delete(fn); later(res); };
  net.listeners.add(fn);
  if (later) {   // Simulation mode's paused PDU (engine/src/pdu.js): send now, return at once; the answer (or the timeout, a daemon event) reaches `later(result)` as the network is stepped
    if (!send(node)) { res = {ok: false, error: "no route"}; settled(); return null; }
    if (!res) net._after(timeout, () => { if (!res) { res = {ok: false, error: "timeout"}; settled(); } }, true);
    return null;
  }
  try {
    if (!send(node)) return {ok: false, error: "no route"};
    const stormy = net.waitFor(net.time + timeout, () => res);
    return res || {ok: false, error: "timeout", ...(stormy ? {storm: true} : {})};
  } finally { net.listeners.delete(fn); }
}

/** One echo request and its answer. Options: ttl, timeout (s), `size` (payload bytes, default 16: it only changes how many bytes the frames occupy on the cables, so shaping
 *  sees it; there is no MTU or fragmentation) and `source` (an IPv4 address of this device to send from; the reply comes back to it). */
/** An echo to one of the device's own addresses is answered inside the device: nothing goes on a cable. */
function localEcho(net, dst, later) {
  const reply = {ok: true, from: dst, rtt_ms: 0};
  if (!later) return reply;
  net._after(0, () => later(reply));
  return {pending: true};
}

export function ping(net, src, dst, {ttl = 64, timeout = 2, size, source, df, iface, later = null} = {}) {
  if (dst.includes(":")) return ping6(net, src, dst, {ttl, timeout, size, later, source, iface});
  if (source !== undefined && !stackOf(net, src).owns(source)) return {ok: false, error: `${source} is not an address of ${src}`};
  if (stackOf(net, src).owns(dst)) return localEcho(net, dst, later);
  const id = net._pingId = ((net._pingId || 0) + 1) & 0xffff;
  const r = await_(net, src, n => n.sendIp({dst, ttl, proto: "icmp", ...(source !== undefined ? {src: source} : {}), ...(df ? {df: true} : {}), icmp: {type: 8, code: 0, id, seq: 1, ...(size !== undefined ? {size} : {})}}), p => {
    if (p.proto !== "icmp") return null;
    if (p.icmp.type === 0 && p.icmp.id === id) return {ok: true, from: p.src};
    if ((p.icmp.type === 3 || p.icmp.type === 11) && p.icmp.orig && p.icmp.orig.id === id) return {ok: false, from: p.src, error: errName(p.icmp)};
    return null;
  }, timeout, later);
  return later ? {pending: true, id} : r;
}

export function traceroute(net, src, dst, {maxHops = 12, timeout = 1, source, iface} = {}) {
  const hops = [];
  for (let ttl = 1; ttl <= maxHops; ttl++) {
    const r = ping(net, src, dst, {ttl, timeout, source, iface});
    if (r.unsent) return {reached: false, hops, error: r.error};   // no probe can be sent: say why instead of listing silent hops
    if (r.storm) return {reached: false, hops, error: "the network is too busy to carry the probe", storm: true};
    hops.push(r.from ? {ttl, from: r.from, kind: r.ok ? "reached" : r.error} : {ttl, from: null, kind: "no answer"});
    if (r.ok || (r.from && r.error !== "time exceeded")) break;   // keep probing past silent hops, like real traceroute
  }
  return {reached: hops.some(h => h.kind === "reached"), hops};
}

export function udpRequest(net, src, dst, dport, payload, {timeout = 2, size, later = null} = {}) {
  let sport; const node = stackOf(net, src);
  if (later) {   // paused PDU: the socket stays open until the answer (or the timeout) arrives
    await_(net, src, n => { sport = n.nextPort++; n.sockets.add(sport); return n.sendIp({dst, ttl: 64, proto: "udp", udp: {sport, dport, payload, ...(size ? {size} : {})}}); }, p => {
      if (p.proto === "udp" && p.udp.dport === sport && p.src === dst) return {ok: true, from: p.src, payload: p.udp.payload};
      if (p.proto === "icmp" && p.icmp.type === 3 && p.icmp.orig && p.icmp.orig.sport === sport) return {ok: false, from: p.src, error: errName(p.icmp)};
      return null;
    }, timeout, r => { node.sockets.delete(sport); later(r); });
    return {pending: true, sport};
  }
  try {
    return await_(net, src, n => { sport = n.nextPort++; n.sockets.add(sport); return n.sendIp({dst, ttl: 64, proto: "udp", udp: {sport, dport, payload, ...(size ? {size} : {})}}); }, p => {
      if (p.proto === "udp" && p.udp.dport === sport && p.src === dst) return {ok: true, from: p.src, payload: p.udp.payload};
      if (p.proto === "icmp" && p.icmp.type === 3 && p.icmp.orig && p.icmp.orig.sport === sport) return {ok: false, from: p.src, error: errName(p.icmp)};
      return null;
    }, timeout);
  } finally { node.sockets.delete(sport); }   // the client closes its socket once it has its answer
}

/** The next DNS transaction id on this network. */
export const dnsId = net => net._dnsId = ((net._dnsId || 0) + 1) & 0xffff;
/** One DNS question, UDP 53. Without a `type` it is an address lookup: A, then AAAA for a name that has no IPv4 address. */
export function dns(net, src, server, name, {type, ...opts} = {}) {
  const ask = t => {
    const r = udpRequest(net, src, server, 53, {id: dnsId(net), message: "query", q: name, type: t}, opts);
    return r.ok ? {ok: true, from: r.from, answer: r.payload.a, rcode: r.payload.rcode, records: r.payload.records ?? []} : r;
  };
  const first = ask(type ?? "A");
  if (type || opts.later || !first.ok || first.answer || first.rcode !== "NOERROR") return first;
  const second = ask("AAAA");
  return second.ok && second.answer ? second : first;
}

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
/**
 * Turn a name into an address the way a client does: an address is used as it is; a name is asked of the node's name server (the
 * configured one, then the one DHCP gave it) with a real DNS query, UDP 53, sent on the wire before anything else happens.
 * Returns {ok, name, address, server} or {ok: false, name, error, server?}. With no name server the error says so (no query is sent).
 */
export function resolve(net, src, name, opts) {
  const r = lookUp(net, src, name, opts);
  // An IPv6 address may be written in capitals or long form; the network compares the short form.
  return r.ok && isIp6(r.address) ? {...r, address: intToIp6(ip6ToInt(r.address))} : r;
}
function lookUp(net, src, name, {timeout = 1, tries = 2} = {}) {
  if (IPV4.test(name) || name.includes(":")) return {ok: true, name, address: name, server: null};   // an address (IPv4 or IPv6) is used as it is
  const node = stackOf(net, src), servers = node.nameServers ? node.nameServers() : [];
  if (!servers.length) return {ok: false, name, error: "no name server configured (ip name-server A.B.C.D, or take one from DHCP)"};
  let last = null;
  for (const server of servers) for (let k = 0; k < tries; k++) {
    if (node.owns(server)) {
      if (!node.services.dns) return {ok: false, name, server, error: `${name}: unknown host (name server ${server} has no such name)`};
      let reply = node.dnsAnswer(name);
      if (!reply.a && reply.rcode === "NOERROR") reply = node.dnsAnswer(name, "AAAA");
      return addressResult(name, server, {answer: reply.a, records: reply.records});
    }
    const r = dns(net, src, server, name, {timeout});
    if (r.ok) return addressResult(name, server, r);
    last = {ok: false, name, server, error: `name server ${server} did not answer${r.error && r.error !== "timeout" ? ` (${r.error})` : ""}`};
    if (r.error !== "timeout") break;   // an ICMP error (port unreachable, no route) will not get better by asking again
  }
  return last;
}
/** The result of an address lookup from the server's answer. A CNAME on the way gives the real name (`canonical`). */
export function addressResult(name, server, {answer, records = []}) {
  if (!answer) return {ok: false, name, server, error: records.some(r => r.type === "CNAME")
    ? `${name}: the alias leads to no address (name server ${server})` : `${name}: unknown host (name server ${server} has no such name)`};
  const alias = records.filter(r => r.type === "CNAME").at(-1);
  return {ok: true, name, address: answer, server, ...(alias ? {canonical: alias.value} : {})};
}
/** Run `fn(address)` for a destination that may be a host name; a failed lookup comes back as the result, with the resolver's `name`, `server` and `error`. */
export function byName(net, src, dst, fn, opts) {
  const r = resolve(net, src, dst, opts);
  if (!r.ok) return {ok: false, error: r.error, name: dst, ...(r.server ? {server: r.server} : {}), resolved: false};
  const out = fn(r.address);
  return r.server ? {...out, name: dst, address: r.address, server: r.server} : out;
}

/** ICMPv6 echo (ipv6.js): same result shape as ping(); errors are named "no route", "address unreachable", "time exceeded". */
function ping6(net, src, dst, {ttl, timeout, size, later, source, iface}) {
  const own = stackOf(net, src);
  if (source && !own.v6?.owns(source)) return {ok: false, error: "Choose a local IPv6 address"};
  if (own.v6?.addrs.some(a => a.ip === dst && own.v6.usable(a.iface, a.ip) && !own.ifaces[a.iface].adminDown)) return localEcho(net, dst, later);
  // A link-local address means something on one link only: the interface says which.
  let link = null;
  if (own.v6 && isLinkLocal6(dst)) {
    const up = own.v6.ifaceNames().filter(name => own.ifaces[name] && own.linkUp(own.ifaces[name]));
    if (iface ? !up.includes(iface) : up.length !== 1) return {ok: false, unsent: true, error: iface ? `${iface} is down or has no IPv6` : up.length ? "add source INTERFACE to say which link" : "no interface with IPv6 is up"};
    link = iface || up[0];
    if (own.v6.linkLocal(link) === intToIp6(ip6ToInt(dst))) return localEcho(net, dst, later);
  }
  const id = net._pingId = ((net._pingId || 0) + 1) & 0xffff;
  const echo = {dst, hl: ttl, proto: "icmp6", icmp: {type: ICMP6.echoRequest, code: 0, id, seq: 1, ...(size !== undefined ? {size} : {})}};
  const r = await_(net, src, n => {
    if (!n.v6) return false;
    if (!link) return n.v6.sendIp({...echo, ...(source ? {src: source} : {})});
    const to = intToIp6(ip6ToInt(dst));
    n.v6.out({iface: link, nextHop: to}, {...echo, dst: to, src: source || n.v6.linkLocal(link)}, false);
    return true;
  }, p => {
    if (p.proto !== "icmp6") return null;
    if (p.icmp.type === ICMP6.echoReply && p.icmp.id === id) return {ok: true, from: p.src};
    if (p.icmp.type < 128 && p.icmp.orig && p.icmp.orig.id === id) return {ok: false, from: p.src, error: errName6(p.icmp)};
    return null;
  }, timeout, later);
  return later ? {pending: true, id} : r;
}

// ---- syslog (RFC 3164 over UDP 514): one datagram from the client, no answer. The text mirrors what util-linux `logger -n HOST -P 514 -d`
// sends: "<PRI>Mmm dd hh:mm:ss HOSTNAME TAG: MESSAGE", PRI = facility * 8 + severity (default user.notice = 13).
export const FACILITIES = {kern: 0, user: 1, mail: 2, daemon: 3, auth: 4, syslog: 5, lpr: 6, news: 7, uucp: 8, cron: 9, authpriv: 10, ftp: 11,
  local0: 16, local1: 17, local2: 18, local3: 19, local4: 20, local5: 21, local6: 22, local7: 23};
export const SEVERITIES = {emerg: 0, alert: 1, crit: 2, err: 3, warning: 4, notice: 5, info: 6, debug: 7};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** The datagram text. The clock is the simulation's (a fixed day), so the same run always gives the same text. */
export function syslogText(host, time, {message, tag = "user", facility = "user", severity = "notice"}, clock = null) {
  const s = Math.floor(time), two = n => String(n).padStart(2, "0"), pri = FACILITIES[facility] * 8 + SEVERITIES[severity];
  if (clock !== null) {   // a device with its own date and time (clock set, or its default): the header carries what its local log shows
    const d = new Date(clock + s * 1000);
    return `<${pri}>${MONTHS[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2)} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} ${host} ${tag}: ${message}`;
  }
  return `<${pri}>${MONTHS[0]}  1 ${two(Math.floor(s / 3600) % 24)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)} ${host} ${tag}: ${message}`;
}
/** Send one syslog message from `src` to `dst` and let the network settle. Returns what the destination's syslog service logged because of it. */
export function syslogSend(net, src, dst, opts) {
  if (opts.facility !== undefined && !(opts.facility in FACILITIES)) return {ok: false, error: `unknown facility ${opts.facility}`};
  if (opts.severity !== undefined && !(opts.severity in SEVERITIES)) return {ok: false, error: `unknown severity ${opts.severity}`};
  const node = stackOf(net, src), before = {};
  for (const n of net.nodes.values()) before[n.name] = (n.syslogLog || []).length;
  const sport = node.nextPort++;
  if (!node.sendIp({dst, ttl: 64, proto: "udp", udp: {sport, dport: 514, payload: syslogText(node.name, net.time, opts)}})) return {ok: false, error: "no route"};
  net.settle(opts.settle ?? 1);
  const got = [...net.nodes.values()].flatMap(n => (n.syslogLog || []).slice(before[n.name]));
  return {ok: true, received: got};
}

// ---- NTP (RFC 5905, client/server mode over UDP 123). Packets are 48 bytes on the wire, like a real client's (`ntpdate -q`) request.
// Timestamps come from the simulation's clock (seconds), so they never match a wall clock; the validation compares everything else.
export const NTP_SIZE = 48;
/** One client query from `src` to the NTP service on `dst`. Returns {ok, from, stratum, version} from the server's answer. */
export function ntpQuery(net, src, dst, {version = 4, timeout = 2} = {}) {
  const r = udpRequest(net, src, dst, 123, {ntp: {li: 0, vn: version, mode: 3, stratum: 0, poll: 0, tx: ntpTime(stackOf(net, src))}}, {timeout, size: NTP_SIZE});
  if (!r.ok) return r;
  const n = r.payload && r.payload.ntp;
  if (!n || n.mode !== 4) return {ok: false, from: r.from, error: "not an NTP server answer"};
  return {ok: true, from: r.from, stratum: n.stratum, version: n.vn};
}
/** The server side: answers a mode 3 (client) packet with mode 4 at `stratum`, copying the client's version and transmit time. */
export function ntpServer(node, stratum) {
  return payload => {
    const q = payload && payload.ntp;
    if (!q || q.mode !== 3) return undefined;
    (node.ntpLog ||= []).push({vn: q.vn, mode: q.mode, size: NTP_SIZE});
    node.log("ntp", `client query (version ${q.vn}): answered at stratum ${stratum}`);
    const t = ntpTime(node);
    return {ntp: {li: 0, vn: q.vn, mode: 4, stratum, poll: q.poll, ref: t, orig: q.tx, rx: t, tx: t}, wireSize: NTP_SIZE};
  };
}

// ---- NTP client on routers and switches (management.ntp.servers): a router or switch told to follow a server asks it with the same mode 3
// packet as ntpQuery, a few seconds after it starts and then every 64 seconds. The first valid answer makes the device synchronized at the server's
// stratum + 1 and steps its clock by the four-timestamp offset (RFC 5905). The clock keeps ticking if the source stops answering.
export const NTP_FIRST_POLL = 5, NTP_POLL = 64, NTP_TIMEOUT = 2;

export function startNtpClient(node, cfg) {
  const net = node.net, servers = cfg?.servers || [];
  if (node.ntpClient && JSON.stringify(node.ntpClient.servers.map(s => s.address)) === JSON.stringify(servers)) return;   // unchanged: it keeps its state
  node.ntpClient = null;   // an old poll loop sees this and stops
  if (!servers.length || !net) return;
  const state = node.ntpClient = {servers: servers.map(address => ({address, stratum: null, polls: 0, answers: 0, lastPoll: null, reachable: false})), synced: null};
  const poll = () => {
    if (node.ntpClient !== state) return;
    for (const s of state.servers) {
      const sport = node.nextPort++;
      let done = false;
      const finish = ok => {
        if (done) return; done = true;
        node.udpHandlers.delete(sport);
        s.reachable = ok;
        if (!ok && state.synced === s.address) state.synced = null;
      };
      const sentAt = ntpTime(node);
      const offset = node.clockOffset;
      node.udpHandlers.set(sport, (payload, packet) => {
        const n = payload?.ntp;
        if (node.ntpClient !== state) return finish(false);
        if (packet.src !== s.address || packet.udp.sport !== 123 || n?.orig !== sentAt) return;
        if (n.mode !== 4 || n.li === 3 || n.stratum < 1 || n.stratum > 15 ||
            !Number.isFinite(n.rx) || !Number.isFinite(n.tx)) return finish(false);
        s.stratum = n.stratum; s.answers++;
        if ((!state.synced || state.synced === s.address) && node.clockOffset === offset) {
          state.synced = s.address;
          const correction = ((n.rx - sentAt) + (n.tx - ntpTime(node))) * 500;
          node.clockOffset = deviceOffset(node) + correction;
        }
        node.log("ntp", `answer from ${s.address}: stratum ${n.stratum}`);
        finish(true);
      });
      s.polls++; s.lastPoll = net.time;
      const src = sourceAddress(node, node.management?.ntpSource);
      const sent = node.sendIp({...(src ? {src} : {}), dst: s.address, ttl: 64, proto: "udp", udp: {sport, dport: 123, payload: {ntp: {li: 0, vn: 4, mode: 3, stratum: 0, poll: 6, tx: sentAt}}, size: NTP_SIZE}});
      if (!sent) { finish(false); continue; }
      net._after(NTP_TIMEOUT, () => finish(false), true);
    }
    net._after(NTP_POLL, poll, true);
  };
  net._forDevice(node, () => net._after(NTP_FIRST_POLL, poll, true));
}

/** What `show ntp status` and `show ntp associations` report. */
export function ntpClientState(node) {
  const c = node.ntpClient;
  if (!c) return null;
  const syncedServer = c.servers.find(s => s.address === c.synced);
  return {synchronized: !!syncedServer, stratum: syncedServer ? syncedServer.stratum + 1 : 16, reference: syncedServer ? syncedServer.address : null,
    servers: c.servers.map(s => ({address: s.address, stratum: s.stratum, reachable: s.reachable, polls: s.polls, answers: s.answers, selected: s.address === c.synced}))};
}
