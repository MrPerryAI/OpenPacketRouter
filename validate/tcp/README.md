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
| `tcp-close` | A 2896-byte upload closed at once while the shaped cable drops the FIN: the FIN is retransmitted after the RTO (the round trip and at least 200 ms) (`unacked` is not compared at pause 0: the ACKs race the read) |
| `tcp-fastrx` | The `dropOnce` action loses the second of five segments of a 7240-byte upload; the receiver keeps the three behind the gap and sends three duplicate ACKs; the sender resends the missing segment on the third (fast retransmit), then one ACK covers everything |
| `tcp-window` | A 10000-byte upload to a discard server whose receive buffer is pinned, so window sizes and the zero-window handling are visible |
| `tcp-synack` | The `dropSynAck` action loses every SYN+ACK from the server (nftables ingress on the far end). The client gives up after 0.5 s; over 70 s the server sends the SYN+ACK six times in all (`tcp_synack_retries`, default 5) and forgets the connection. The frame counts per cable show the retransmissions. Both sides get the same long `delay_first_probe_time`, because Linux draws the reachable time of the ARP entry at random; `validate/aging` compares those checks |

## The `dropOnce` action and the pins for `tcp-fastrx`

`{"do": "dropOnce", "cable": "C:eth0", "dataSegment": 2}` loses the Nth TCP segment *with payload* that leaves that cable end, once, after it crossed the cable (the cable's frame counter and the sender's capture show it; the far end never receives it). ARP, SYN, bare ACKs and FINs do not count; a retransmission is a later segment and passes. In Linux it is an nftables rule in the netdev family on the **far end's** device, hook `ingress`: `meta protocol ip ip protocol tcp tcp flags & syn == 0 ip length > 52 numgen inc mod 1000 == N-1 drop;`. `ip length > 52` matches a segment with payload (20 bytes IP + 32 bytes TCP with timestamps, as a bare ACK is exactly 52); a SYN is 60 bytes because of its options, so its flag keeps it out of the count (until December 2026 it was counted, and Linux lost segment N-1); `numgen inc` is evaluated only for packets that matched everything before it, so it counts payload segments only. It is not an output-hook rule on the sender: Linux treats an output-hook drop as a local send error, stops sending and retries by timer, which is not a network loss.

For `tcp-fastrx`, `tcp-cwndcut` and `tcp-cwndrto`, Linux is pinned to `tcp_sack=0` and `tcp_recovery=0` (RACK). Reason: with SACK and RACK Linux decides what is lost from SACK blocks and from timing, not by counting duplicate ACKs; the engine models the classic duplicate-ACK rule (RFC 5681) with NewReno partial ACKs, which is what Linux does without those two. The other cases keep the defaults (SACK changes the SYN size and the shaper math of `tcp-loss`).

## Congestion window

The uploads use Linux Reno and 20 ms delay each way. A gap over 10 ms starts a new flight. Compare the flight sizes, each direction of the wire trace (including the separate FIN acknowledgment) and all cable counts exactly.

- `tcp-slowlink` has 120 ms each way: 40 segments without a loss need no resend, and one lost at the end needs one.
- `tcp-twoloss` loses a segment, waits for the resend, and loses another. `retransmits` and `unacked` show that the second wait is not doubled.
- `tcp-idle` opens a connection and says nothing for 7 seconds. A server has the client's ARP entry only from the client's own request, so it checks it 5 seconds after its SYN+ACK. The ACK that ends the handshake would confirm the entry, but Linux passes that on only with the next segment it sends (`sk_dst_confirm`, `sock_confirm_neigh`), and an idle server sends none. In the second connection it acknowledges data after 1 second, and there is no check. The frame counts show both. In the third it acknowledges data at once, and the check comes again: Linux's 5 second timer fires 0.04 to 0.25 s late (measured on 6.12; the timer wheel rounds up), so a confirmation in the first moments is already too old. The engine fires 0.125 s late. Data 0.05 to 0.25 s after the start can go either way in Linux; no case uses it.
- `tcp-cwnd` sends 70 full segments in flights of 10, 20 and 40.
- `tcp-cwndcut` loses segment 35. After 34 acknowledgments the window is 44. Three duplicate acknowledgments trigger a resend and set the threshold to 22. A second write one second later starts at ten segments, returns to 22 and grows by one per round trip. Compare the final window and threshold with Linux TCP_INFO.
- `tcp-cwndrto` loses segment 70, the last, so only the timer can resend it. The threshold is half of 79 and the window restarts at one segment.

Only these cases use a route with `quickack 1`, large buffers, one CPU, disabled segmentation and receive offloads, and a server that accepts the connection 0.75 s after the handshake, when the bursts of the first write are over, and then sleeps until close. This keeps Linux from combining acknowledgments during a burst: while a program holds the socket, even for one system call, arriving segments wait in a queue and get one ACK together (`tcp_backlog_ack_defer`, on by default since Linux 6.7). Ordinary simulated discard already acknowledges each segment. Linux's variable delayed ACK pattern is outside this comparison.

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

The `tcp-dialog` case checks a server banner, multiple alternating commands and replies, and shutdown after QUIT. Both Linux sockets request immediate acknowledgments so the comparison can use exact ordered segment lists in each direction, as well as per-cable frame counts. Linux still performs its own handshake, segmentation, ACKs and FIN exchange.
