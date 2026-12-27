// "The same transfer over each connection": a host asks another for a block of data (download), then sends one back (upload), as UDP
// datagrams one after another, and both are timed. A TEACHING TOOL, not a protocol: real speed tests use TCP and run for seconds.
// The speed is taken between the first and the last datagram to arrive, so it is the slowest link's rate; the delay is reported apart.
import {stackOf} from "./apps.js";

export const SPEED_PORT = 5201;
export const DEFAULT_BYTES = 40000, MAX_BYTES = 250000;
const PIECE = 1400, WAIT = 2;

export function speedTest(net, src, dst, {bytes = DEFAULT_BYTES} = {}) {
  const client = stackOf(net, src);
  const far = [...net.nodes.values()].map(n => n.l3 === undefined ? n : n.l3).find(n => n?.owns?.(dst));
  if (!far?.udpHandlers) return {ok: false, error: `no device here has the address ${dst}`};
  const count = Math.max(2, Math.ceil(Math.min(bytes, MAX_BYTES) / PIECE));
  const port = client.nextPort++, before = far.udpHandlers.get(SPEED_PORT);
  let back = null;   // where the far end answers: the address and port it heard from (a home router's translated ones)
  const down = [], up = [], started = net.time;
  const piece = (node, to, dport, sport, n) => node.sendIp({dst: to, ttl: 64, proto: "udp", udp: {sport, dport, size: PIECE, payload: {speed: n}}});
  far.udpHandlers.set(SPEED_PORT, (m, p) => {
    if (m?.speed === "get") { back = p; for (let n = 0; n < count; n++) piece(far, p.src, p.udp.sport, SPEED_PORT, n); }
    else if (m?.speed !== undefined) up.push(net.time);
  });
  client.udpHandlers.set(port, () => down.push(net.time));
  try {
    if (!client.sendIp({dst, ttl: 64, proto: "udp", udp: {sport: port, dport: SPEED_PORT, size: 16, payload: {speed: "get"}}})) return {ok: false, error: "no route"};
    net.waitFor(net.time + WAIT + count * PIECE * 8 / 64000, () => down.length === count);
    if (!down.length) return {ok: false, error: back ? "the data never arrived" : "timeout"};
    const sending = net.time;
    for (let n = 0; n < count; n++) piece(client, dst, SPEED_PORT, port, n);
    net.waitFor(net.time + WAIT + count * PIECE * 8 / 64000, () => up.length === count);
    const measure = (times, from) => {
      const span = times.length > 1 ? times.at(-1) - times[0] : 0;
      return {received: times.length, mbps: span > 1e-6 ? +((times.length - 1) * PIECE * 8 / span / 1e6).toFixed(3) : null,
        ms: times.length ? +((times.at(-1) - from) * 1000).toFixed(1) : null};
    };
    return {ok: true, from: dst, bytes: count * PIECE, sent: count, delay_ms: +((down[0] - started) * 1000).toFixed(1), down: measure(down, started), up: measure(up, sending)};
  } finally {
    client.udpHandlers.delete(port);
    if (before) far.udpHandlers.set(SPEED_PORT, before); else far.udpHandlers.delete(SPEED_PORT);
  }
}

/** The result in words, for a console. */
export function speedText(r, dst) {
  if (!r.ok) return `Speed test with ${dst} failed: ${r.error}.`;
  const size = `${+(r.bytes / 1000).toFixed(1)} kB`;
  const line = (label, m) => `${label}  ${m.received} of ${r.sent} pieces in ${m.ms ?? "-"} ms${m.mbps ? `, ${m.mbps >= 1 ? `${+m.mbps.toFixed(1)} Mb/s` : `${Math.round(m.mbps * 1000)} kb/s`}` : ", too fast to time"}`;
  return [`Speed test with ${dst}: ${size} each way`, `Delay to the first data: ${r.delay_ms} ms`, line("Download:", r.down), line("Upload:  ", r.up)].join("\n");
}
