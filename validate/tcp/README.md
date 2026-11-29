# TCP vs the real Linux TCP stack

Checks the engine's TCP (handshake, data, retransmission, windows, close) and its simple echo and HTTP servers against the Linux TCP stack.

## Run it

```
validate/docker/run.sh tcp
```

CI step: **TCP vs real Linux (frame for frame)**. Needs root, `unshare` and iproute2; without them the script prints "Skipping" and exits 0.

## How Linux is configured

Namespaces and veth pairs as in `validate/l3`. A node with `services.tcp = {"7": "echo"}` runs `tcp_server.py` on those ports (kinds: echo, discard, HTTP pages from `services.http`). The `tcp` action runs `tcp_probe.py` in the client's namespace: connect, send SIZE bytes, read the echo (or an HTTP response), close. Linux is pinned to the engine's model: classic exponential SYN backoff (`tcp_syn_linear_timeouts=0`), no tail loss probes (`tcp_early_retrans=0`), one skb per segment (`gso_max_segs 1`). Cable `shape` entries become `tbf` qdiscs, as in `validate/links`.

## Cases

| Spec | What it does |
|---|---|
| `tcp-lan` | Routed LAN: echo of 100 bytes and 1 byte, a connect to a closed port (reset), and a connect to an address with no host (SYN retransmissions, timeout 4 s) |
| `tcp-loss` | A shaped cable (10 Mbit, a 1600-byte queue) drops segments of a 3000-byte and a 1000-byte upload; retransmissions |
| `tcp-http` | GET `/`, `/about`, `/missing` (404) and a closed port 81 |
| `tcp-http-big` | GET `/big`, a multi-segment response |
| `tcp-close` | A 2896-byte upload closed at once while the shaped cable drops the FIN: the FIN is retransmitted after the 200 ms RTO (`unacked` is not compared at pause 0: the ACKs race the read) |
| `tcp-window` | A 10000-byte upload to a discard server whose receive buffer is pinned, so window sizes and the zero-window handling are visible |

## Compared, per action

- The result: success or error, bytes echoed or HTTP status and body length, and the **client-side segment list** (direction, flags, payload length, in order).
- The frame count on every cable direction.
- Advertised windows only in `tcp-window`.

For `tcp-loss`, `tcp-http`, `tcp-http-big` and `tcp-window` the two directions of the segment list are compared separately, not interleaved: over a zero-latency veth Linux handles an ACK between segments of one write, the engine sends the whole write at once. Segments, flags and ACKs within each direction are identical.

## Not compared

- Round-trip times and wall-clock timing (`rtt_ms`, `times_s` are dropped); only order and counts.
- Congestion-control details, SACK/timestamps options, sequence numbers, and checksums.
- Interleaving of the two directions in the four specs above.
- Servers other than echo, discard and static HTTP pages.

Output: `results.md` and `mismatches.json` here.
