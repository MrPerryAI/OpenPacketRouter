# IPv6 basics vs Linux

Checks addresses, neighbor discovery, ICMPv6 echo and static routes in the engine against Linux namespaces.

## Run it

```
validate/docker/run.sh ipv6
```

CI step: **IPv6 vs Linux (neighbor discovery, ICMPv6 echo, static routes; frames on every cable)**. Needs root, `unshare`, iproute2 and `nft`; in CI missing tools fail the step.

## How Linux is pinned to the engine's model

Hosts and routers keep IPv6 on; switches have it off. On hosts and routers the script sets: duplicate address detection off (addresses added with `nodad`), no router solicitations, no router advertisements, redirects off, ICMP rate limit off, forwarding on for routers only, and a 3600 s `delay_first_probe_time` so used neighbor entries are not re-probed. An nftables output rule drops the interface's own chatter (packets from `::`, router solicitations, MLD reports and done) so only neighbor discovery and echo are counted. Addresses come from `ifaces6`, routes from `routes6` and `gw6` (all global addresses). It also sets `rtr_probe_interval` to a day on every interface: a host that picks a gateway route whose next hop has no valid neighbor entry sends a multicast solicitation from its link-local address once the route is older than that interval (60 s by default, then at most once per interval). Which run it lands in depends on how long the namespaces were up (the `ipv6-ra` run, with the router daemon's start-up wait, crossed 60 s before its first routed ping; `ipv6-lab` never did), not on anything the engine's clock can reproduce, so it is pinned off like the re-probing above.

For the router-advertisement case (`ipv6-ra`), autoconfiguring hosts additionally get `accept_dad=0`, `dad_transmits=0` and `router_solicitation_delay=0` when they come up. Linux otherwise waits a random time (up to 1 s) before a host's first router solicitation, so the order of two hosts' solicitations and the router's advertisement on a cable would differ from run to run. With the delay pinned to zero the engine, which sends its solicitation at once, can be compared in order.

## Cases (`ipv6-lab`, 9 pings)

A switch `SW` with hosts `A` and `B` in 2001:db8:1::/64 (default route via the router), router `R` to host `C` in 2001:db8:2::/64 (C has a static route to subnet 1). Pings: A→B and B→A on one subnet; A→C and C→A routed; A→C with hop limit 1 (the router's error); A and C to the non-existent `::99` hosts (unanswered neighbor solicitation); and C and A to 2001:db8:3::1, which no device owns (no route / unreachable). The neighbor caches are flushed before every action.

## Compared, per action

- The result (ok, replying address, error).
- The frame count on every cable direction.
- The ICMPv6 **message type of every outgoing packet** per cable direction, in order (so a wrong solicitation or advertisement shows up even if the count matches). Types are read from a tcpdump on every cable end.

## Not compared

- Link-local addresses and link-local next hops: not modelled; everything uses global addresses.
- Duplicate address detection, router advertisements and SLAAC, MLD, neighbor reachability (NUD) re-probing.
- RTT, packet bytes other than the ICMPv6 type, and IPv6 extension headers.
- Frames other than ICMPv6 (the capture filter is `icmp6`; the per-direction frame counters see all frames).

Output: `results.md` and `mismatches.json` are written here (also printed as annotations in CI).

Autoconfiguring interfaces come up one second apart, in the order the spec lists them, and the engine's hosts solicit one second apart in the same order. Both sides then see the router's (unicast) answer to one host before the next host's solicitation; with simultaneous starts the order of the two depended on a few milliseconds.
