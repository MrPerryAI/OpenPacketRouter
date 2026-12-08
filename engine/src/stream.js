// Streams: several exchanges in each direction over one TCP connection, for line protocols (FTP, SMTP and POP3 sit on this; so does the
// "dialog" test service that validate/tcp compares with Linux). The connection is tcp.js's, unchanged: handshake, segments of at most MSS
// bytes, an ACK for each segment, FIN and ACK; queued data and the FIN are kept and retransmitted when the connection is closed.
//
// A stream wraps one connection: `write(text)` queues bytes behind whatever is unsent, `close()` closes behind them, `lines(text)` splits the
// received text into complete CRLF lines. Handlers: `open(s)` (connected, or accepted on a server), `data(s, text)`, `eof(s)` (the peer closed;
// the connection answers with its own FIN), `fail(s, error)`.
import {tcpConnect, tcpListen, tcpWrite, tcpClose} from "./tcp.js";

const ICMP_ERRNO = {2: "refused", 3: "refused"};

export function makeStream(conn) {
  const s = {conn, node: conn.node, net: conn.node.net, local: conn.laddr, lport: conn.lport, peer: conn.raddr, peerPort: conn.rport, closed: false, rx: "",
    write(text) { if (!s.closed && text) tcpWrite(conn, text.length, text); },
    close() { if (!s.closed) { s.closed = true; tcpClose(conn); } },
    lines(text) { s.rx += text; const out = s.rx.split("\r\n"); s.rx = out.pop(); return out; }};
  return s;
}
export function streamEvents(conn, h) {
  const s = makeStream(conn);
  conn.stream = true;   // interactive: delayed ACKs once the application answers (tcp.js ackData)
  const handle = (ev, n, d) => {
    if (ev === "connected") h.open?.(s);
    else if (ev === "data") h.data?.(s, d ?? "");
    else if (ev === "eof") { s.closed = true; h.eof?.(s); }
    else if (ev === "refused") h.fail?.(s, "refused");
    else if (ev === "reset") h.fail?.(s, "reset");
    else if (ev === "icmp") h.fail?.(s, ICMP_ERRNO[n] ?? "unreachable");
  };
  handle.stream = s;
  return handle;
}
/** Accept connections on `port` of `node` with these handlers (until unlistenStream). */
export function listenStream(node, port, handlers) { tcpListen(node, port, c => { c.onEvent = streamEvents(c, handlers); return true; }); }
export function unlistenStream(node, port) { node.tcpApps?.delete(port); }
/** Connect from `node` to dst:port; the handlers get the events. Returns the stream, or null (after `h.fail(null, "no route")`). */
export function connectStream(node, dst, port, h) {
  let handle = null;
  const conn = tcpConnect(node, dst, port, (ev, n, d) => handle && handle(ev, n, d));
  if (!conn) { h.fail?.(null, "no route"); return null; }
  handle = streamEvents(conn, h);
  return handle.stream;
}

// ---- the "dialog" service: a banner, "+OK n" for each line, "+OK bye" and close for QUIT
const dialogServer = {
  open(s) { s.n = 0; s.write("+OK ready\r\n"); },
  data(s, text) {
    for (const line of s.lines(text)) {
      if (/^QUIT\b/i.test(line)) { s.write("+OK bye\r\n"); s.close(); return; }
      s.write(`+OK ${++s.n}\r\n`);
    }
  },
};
const SERVERS = {dialog: dialogServer};

/** The accept function for a service this module serves on `port` of `node` (see tcpInput), or undefined. */
export function streamServices(node, port) {
  const kind = node.services?.tcp?.[port];
  if (SERVERS[kind]) return c => { c.onEvent = streamEvents(c, SERVERS[kind]); return true; };
  return undefined;
}

/** Record the TCP segments on the client's cable while `fn` runs: "out FLAGS [LEN]" / "in FLAGS [LEN]", as the tcp action reports them. */
export function withWire(net, client, fn) {
  const wire = [];
  const tap = (node, ifname, f) => {
    if (f.type !== "ipv4" || f.ip.proto !== "tcp") return;
    const out = node === client, inn = node.ifaces[ifname].peer.node === client;
    if (out || inn) wire.push(`${out ? "out" : "in"} ${f.ip.tcp.flags}${f.ip.tcp.len ? " " + f.ip.tcp.len : ""}`);
  };
  (net.taps ||= new Set()).add(tap);
  try { return {...fn(), wire}; } finally { net.taps.delete(tap); }
}

/** Client of the dialog service: read the banner, send each line after the previous answer, then QUIT. */
export function dialogAction(net, a) {
  const client = net.node(a.src), node = client.kind === "switch" ? client.l3 : client;
  if (!node) return {ok: false, error: "no IP interface"};
  const lines = [...a.dialog], replies = [], timeout = a.timeout ?? 5;
  let res = null, quit = false;
  const done = r => { res ||= r; };
  return (() => {
    const out = withWire(net, client, () => {
      connectStream(node, a.dst, a.port, {
        data(s, text) {
          for (const reply of s.lines(text)) {
            replies.push(reply);
            if (/bye/.test(reply)) done({ok: true, from: a.dst, replies});
            else if (lines.length) s.write(lines.shift() + "\r\n");
            else if (!quit) { quit = true; s.write("QUIT\r\n"); }
          }
        },
        eof() { done({ok: replies.length > 0, from: a.dst, replies}); },
        fail(s, error) { done({ok: false, error, from: a.dst}); },
      });
      net.run(net.time + timeout, () => res);
      const r = res || {ok: false, error: "timeout"};
      net.settle(a.settle ?? 1);
      return r;
    });
    return out;
  })();
}
