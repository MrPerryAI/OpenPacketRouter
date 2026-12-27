// A TCP connect scan, the port scanner of a PC's desktop: try to open a connection to every port in a list and
// report what answered. open: the connection was accepted (and is reset right away, as nmap's connect scan does); closed: the host refused it (reset, or ICMP port
// unreachable); filtered: nothing came back in time, or an ICMP error said something in between blocked it.
import {tcpConnect, tcpReset, tcpAbort} from "./tcp.js";
import {resolve} from "./apps.js";

export const SCAN_MAX_PORTS = 4096;

/** "22,80,1000-1010" -> [22, 80, 1000, ..., 1010] sorted and without duplicates, or null when it is not a port list. */
export function parsePorts(text) {
  const ports = new Set();
  for (const part of String(text).split(",")) {
    const m = /^\s*(\d{1,5})(?:\s*-\s*(\d{1,5}))?\s*$/.exec(part);
    if (!m) return null;
    const lo = +m[1], hi = m[2] === undefined ? lo : +m[2];
    if (lo < 1 || hi > 65535 || lo > hi || hi - lo >= SCAN_MAX_PORTS) return null;
    for (let p = lo; p <= hi; p++) ports.add(p);
    if (ports.size > SCAN_MAX_PORTS) return null;
  }
  return [...ports].sort((a, b) => a - b);
}

/** The `scan` action: {src, dst, ports?: "1-1024", timeout?: seconds}. */
export function scanAction(net, a) {
  const ports = parsePorts(a.ports ?? "1-1024");
  if (!ports) return {ok: false, error: `ports is a list like 22,80,1000-1024 with at most ${SCAN_MAX_PORTS} ports`};
  const device = net.node(a.src), node = device.kind === "switch" ? device.l3 : device;
  if (!node) return {ok: false, error: "no IP interface"};
  let dst = a.dst, named = {};
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(dst)) {
    const r = resolve(net, a.src, dst);
    if (!r.ok) { net.settle(1); return {ok: false, error: r.error, name: dst}; }
    if (r.address.includes(":")) { net.settle(1); return {ok: false, error: `${dst} has an IPv6 address, and TCP over IPv6 is not simulated`, name: dst}; }
    named = {name: dst, address: r.address}; dst = r.address;
  }
  if (!node.route(dst)) return {ok: false, error: "no route"};
  const state = new Map(), conns = [];
  const settle = (port, s) => { if (!state.has(port)) state.set(port, s); };
  for (const port of ports) {
    const conn = tcpConnect(node, dst, port, (ev, n) => {
      if (ev === "connected") { settle(port, "open"); tcpReset(conn); }   // like nmap: complete the handshake, then reset instead of closing politely
      else if (ev === "refused" || ev === "reset") settle(port, "closed");
      else if (ev === "icmp") settle(port, n === 2 || n === 3 ? "closed" : "filtered");
    });
    conns.push(conn);
  }
  const timeout = a.timeout ?? 3;
  net.waitFor(net.time + timeout, () => state.size === ports.length);
  for (const [i, conn] of conns.entries()) if (!state.has(ports[i])) { settle(ports[i], "filtered"); tcpAbort(conn); }
  net.settle(a.settle ?? 1);
  const results = ports.map(port => ({port, state: state.get(port)}));
  const of = s => results.filter(r => r.state === s).map(r => r.port);
  return {ok: true, target: dst, ...named, scanned: ports.length, open: of("open"), closed: of("closed"), filtered: of("filtered"), results};
}
