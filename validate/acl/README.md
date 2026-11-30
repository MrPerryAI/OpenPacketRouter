# IPv4 access lists vs Linux nftables

Checks the engine's `acl` key (permit/deny lists bound to router interfaces) against nftables rules.

## Run it

```
validate/docker/run.sh acl
```

CI step: **Access lists vs Linux nftables (frames, pings, UDP and TCP connects)**. Needs root, `unshare`, iproute2 and `nft`; in CI missing tools fail the step.

## How Linux is configured

Each router's lists become an `ip opr_acl` table:

- `in` lists: a prerouting chain, rules matched on `iifname` (the engine drops before routing);
- `out` lists: the forward chain, rules matched on `oifname` (the engine drops after the route lookup);
- permit → `accept`; deny and the implicit deny at the end of every bound list → `reject with icmp type admin-prohibited`;
- multicast and the limited broadcast are accepted first, because the engine never filters them.

Rules can match source and destination address, `tcp`/`udp` with port or range (`dport` / `sport`), `established` (ACK or RST set) and ICMP type.

## Cases (`acl-lab`, 12 actions)

Host `A` (10.1.0.0/24) – router `R` – server `S` (10.2.0.0/24), two cables, no switch. Actions: ping the server, a DNS query, UDP to ports 8000, 9000 and 5000 (inside and outside the permitted 8000-9100 range), ping the router and a nonexistent 10.2.0.99, ping from `S` to `A`, a traceroute, and TCP connects to ports 80, 7 and 8080 (permitted, not listed, and listed but only for `established` segments).

## Compared, per action

- The result, including the ICMP unreachable that a deny produces (replying address and kind).
- The frame count on every cable direction.

## Not compared

- Packet contents beyond what the result shows.
- Rule counters, logging, and list syntax: the spec's lists are translated to nft, not parsed from device text.
- Stateful tracking beyond the `established` flag test; Linux conntrack is not enabled in the table.

On a mismatch, `mismatches.json` (and the log) also carry `linux_frames`: the decoded `tcpdump -nn -e` lines Linux sent on each differing cable direction during that action (needs `tcpdump`, present in the validate Docker image; the capture is skipped if it is missing). This is how an unexpected extra Linux frame is identified.

Output: `results.md` and `mismatches.json` here. Copy them from the log; never hand-edit.
