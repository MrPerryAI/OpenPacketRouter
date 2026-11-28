# IPv6 basics vs Linux

Checks addresses, neighbor discovery, ICMPv6 echo and static routes in the engine against Linux namespaces.

## Run it

```
validate/docker/run.sh ipv6
```

CI step: **IPv6 vs Linux (neighbor discovery, ICMPv6 echo, static routes; frames on every cable)**. Needs root, `unshare`, iproute2 and `nft`; in CI missing tools fail the step.

## How Linux is pinned to the engine's model

Hosts and routers keep IPv6 on; switches have it off. On hosts and routers the script sets: duplicate address detection off (addresses added with `nodad`), no router solicitations, no router advertisements, redirects off, ICMP rate limit off, forwarding on for routers only, and a 3600 s `delay_first_probe_time` so used neighbor entries are not re-probed. An nftables output rule drops the interface's own chatter (packets from `::`, router solicitations, MLD reports and done) so only neighbor discovery and echo are counted. Addresses come from `ifaces6`, routes from `routes6` and `gw6` (all global addresses).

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

## IPV6_RENDER=cli: configured only by the device CLI

`IPV6_RENDER=cli validate/docker/run.sh ipv6` builds the same cabling, but every device is configured only by the commands `opr-cli SPEC DEVICE --render linux --lab-parity` prints for it (addresses with `nodad`, `ip -6 route`, IPv6 forwarding, and the pins listed above, including the nftables chatter rule). The comparison with the engine is unchanged; results go to `results-cli.md` and `mismatches-cli.json`. CI runs both modes.
