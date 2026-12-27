# L3 routing vs real Linux (the baseline harness)

The first validator and the harness the others reuse: the engine's hosts, routers, switches, ARP, ICMP, traceroute, UDP and the simple DNS against Linux network namespaces. Most other validators import `run_kernel_l3.py` (`KernelNet`, `comparable`, `gh_note`).

## Run it

```
validate/docker/run.sh l3
```

CI step: **Engine vs real Linux (frame for frame)**. Needs root, `unshare` and iproute2.

## How Linux is built

One namespace per node, one veth pair per cable, one kernel bridge per switch. Routers forward with the kernel's IP routing. Linux settings that change which frames appear are pinned to what the engine models: IPv6 off, ICMP redirects off, ICMP rate limiting off, `rp_filter` off. Before every action the ARP caches and bridge MAC tables are flushed. The DNS server is `dns_server.py`, a stand-in for the engine's simplified teaching protocol (JSON over UDP 53), not a real resolver.

## Cases

| Spec | What it checks |
|---|---|
| `fti-routed` | 8 actions on a four-router network: pings to a router, a host and a remote host, from two sites, a traceroute, a DNS query, a UDP send, and a ping to a nonexistent address |
| `fti-loop` | `R-ZME`'s route for 172.16.20.0/24 points back at `R-NOC`, so the two routers bounce packets: ping and traceroute to 172.16.20.10 |
| `fti-noreturn` | `R-ELD` has no default gateway, so requests arrive and replies cannot return: ping and traceroute |
| `secondary` | Two subnets on one router port: pings between them and to both router addresses, from the router into each, a traceroute, and pings to addresses that do not exist (which address the error comes from) |

(`actions.json` lists the three spec names.)

## Compared, per action

- The result: reached or not, replying address, and for traceroutes each hop's TTL, replying address and kind (ICMP type).
- The frame count on every cable direction.

## Not compared

- Round-trip times (`rtt_ms` is dropped).
- Frame contents: only counts per cable direction and the results.
- IPv6 (disabled on both sides here; see `validate/ipv6`).
- Dynamic routing, TCP and NAT (own validators).

Output: `results.md` and `mismatches.json` here.
