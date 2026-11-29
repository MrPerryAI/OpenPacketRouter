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
| `tcp-fastrx` | The `dropOnce` action loses the second of five segments of a 7240-byte upload; the receiver keeps the three behind the gap and sends three duplicate ACKs; the sender resends the missing segment on the third (fast retransmit), then one ACK covers everything |
| `tcp-cwnd` | A 101360-byte (seventy-segment) upload over a cable with a 20 ms delay each way: the client sends the initial window of ten segments, then twenty, then forty, one round trip apart (slow start). The result carries `flights` (data segments leaving the client, a gap over 10 ms starts a new flight), compared exactly |
| `tcp-cwndcut` | The same seventy-segment upload with the 35th data segment lost (`dropOnce`), then a second 100-segment write on the same connection a second later. Reno halves the window on fast retransmit (ssthresh = cwnd/2 = 22 after 44), sets cwnd = ssthresh when recovery ends and grows by congestion avoidance. The result carries `cwnd` and `ssthresh` (Linux `tcp_info`) and `flights`, compared exactly. Pins: Reno, GRO/LRO off, SACK and RACK off (as `tcp-fastrx`), `tcp_slow_start_after_idle=0` (the engine has no idle restart), quickack receiver |
| `tcp-window` | A 10000-byte upload to a discard server whose receive buffer is pinned, so window sizes and the zero-window handling are visible |

## The `dropOnce` action and the pins for `tcp-fastrx`

`{"do": "dropOnce", "cable": "C:eth0", "dataSegment": 2}` loses the Nth TCP segment *with payload* that leaves that cable end, once, after it crossed the cable (the cable's frame counter and the sender's capture show it; the far end never receives it). ARP, SYN, bare ACKs and FINs do not count; a retransmission is a later segment and passes. In Linux it is an nftables rule in the netdev family on the **far end's** device, hook `ingress`: `meta protocol ip ip protocol tcp ip length > 52 numgen inc mod 1000 == N-1 drop;`. `ip length > 52` matches a segment with payload (20 bytes IP + 32 bytes TCP with timestamps, as a bare ACK is exactly 52); `numgen inc` is evaluated only for packets that matched everything before it, so it counts payload segments only. It is not an output-hook rule on the sender: Linux treats an output-hook drop as a local send error, stops sending and retries by timer, which is not a network loss.

For `tcp-fastrx` only, Linux is pinned to `tcp_sack=0` and `tcp_recovery=0` (RACK). Reason: with SACK and RACK Linux decides what is lost from SACK blocks and from timing, not by counting duplicate ACKs; the engine models the classic duplicate-ACK rule (RFC 5681) with NewReno partial ACKs, which is what Linux does without those two. The other cases keep the defaults (SACK changes the SYN size and the shaper math of `tcp-loss`).

## Congestion window: `tcp-cwnd`

The engine's sender has a Reno congestion window (RFC 5681): ten segments to start (Linux's initial window), +1 per segment acknowledged in slow start, threshold = half the flight and window = 1 after a timeout. Linux is pinned to `tcp_congestion_control=reno` for this case only, because CUBIC's growth depends on wall-clock time. The segment list does not change with the window (only *when* segments leave does), so the case adds a `flights` result: over a cable with a 20 ms delay (netem on both ends in Linux, the link delay in the engine) the data segments leaving the client are grouped by time, a gap over 10 ms starting a new flight, and the flight sizes are compared exactly. The client's send buffer is set to 4 MB so the whole write is queued at once, as in the engine. The upload is seventy segments: the receiver is a `quickack` service (Linux: `ip route replace PEER/32 dev eth0 quickack 1` on the receiver; setting the TCP_QUICKACK socket option was tried and does not make Linux ACK every segment), so every segment is acknowledged at once. Without it Linux stretches its ACKs (one per segment for the first 19, then one per burst), driven by the receive window and how fast the reader drains, which the engine does not model; the engine's receiver acknowledges every segment at once (what Linux does in quick-ack mode), so the stretch pattern is not modelled and not compared in any case, and the sender marks PSH on every segment after half the SYN+ACK window (65160 bytes) was written since the last PSH. The receiver's window (about 64 KB) never binds: at most forty segments are in flight. Congestion avoidance is modelled (engine test only: no case reaches ssthresh yet); the cut on fast retransmit is not modelled or validated yet.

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

**FIN behind a gap (engine-only, no Linux case yet).** When data is lost and the application closes, the engine keeps a FIN that arrives behind the gap instead of accepting it, so the sender resends at 3 s (`engine/test/tcp.test.js`, the fast-retransmit timing test). No `validate/tcp` case covers this yet: `tcp-fastrx` closes only after recovery, and `tcp-close` drops the FIN itself, not data before it.
