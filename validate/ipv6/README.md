# IPv6 basics vs Linux

Checks addresses, neighbor discovery, ICMPv6 echo and static routes in the engine against Linux namespaces.

## Run it

```
validate/docker/run.sh ipv6
```

CI step: **IPv6 vs Linux (neighbor discovery, ICMPv6 echo, static routes; frames on every cable)**. Needs root, `unshare`, iproute2 and `nft`; in CI missing tools fail the step.

## How Linux is pinned to the engine's model

Hosts and routers keep IPv6 on; switches have it off. On hosts and routers the script sets: duplicate address detection off (addresses added with `nodad`) unless the node has `"dad": true` (then it is on with Linux's defaults: one probe, one second, and the node's interfaces stay down until the first action so the probes are part of that action), no router solicitations, no router advertisements, redirects off, ICMP rate limit off, forwarding on for routers only, and a 3600 s `delay_first_probe_time` so used neighbor entries are not re-probed. An nftables output rule drops the interface's own chatter (router solicitations, MLD reports and done; duplicate address probes from `::` are counted) so only neighbor discovery and echo are counted. Addresses come from `ifaces6`, routes from `routes6` and `gw6` (all global addresses). Router reachability probing is left at the kernel default (see the `ipv6-ra` actions): a host that uses a gateway route whose next hop has no valid neighbor entry sends one multicast solicitation from its link-local address when the route is older than 60 s, then at most once per 60 s. The engine does the same on its own clock, and `ipv6-ra` has an explicit 62 s wait before its first routed ping so both sides cross 60 s at the same action (`ipv6-lab` stays under it).

The `ipv6-connected` case repeats the `ipv6-ra` actions, without the 62 s wait (router reachability probing is `ipv6-ra`'s job, and Linux sends that probe from deferred work, so its order against the echo request varies), with only `ipv6UnicastRouting` and the two interface addresses on R. The Linux harness derives both radvd prefixes independently from those addresses.

For the router-advertisement cases (`ipv6-ra` and `ipv6-connected`), autoconfiguring hosts get `router_solicitation_delay=0` when they come up (and `dad_transmits=1`, one probe, as they have `dad`). Linux otherwise waits a random time (up to 1 s) before a host's first probe and router solicitation, so the order of two hosts' solicitations and the router's advertisement on a cable would differ from run to run. With the delay pinned to zero the engine, which sends at once, can be compared in order. Hosts come up three seconds apart, which keeps one host's probe, solicitation and the answer clear of the next host's. Router R keeps `nodad` there (radvd needs its interface up when it starts).

The `ipv6-advert` case: router R has only a typed link-local address (`fe80::1`) on the cable to A, so A learns a gateway and makes no address; on the cable to B it advertises its connected prefix and the one `ipv6 nd prefix` adds, and B makes an address in each. Layer 3 switch S has `no ip routing` with `ipv6 unicast-routing`: it advertises to C from typed link-local addresses, forwards IPv6 between its two VLANs, and drops IPv4 between them (D still reaches its own gateway). With `IPV6_RENDER=cli` the routers, the switch and the static PCs are configured by the rendered commands, and radvd reads the rendered file; A, B and C are set up from the spec, since the export has no commands for autoconfiguring PCs.

In every case with advertisements, what each one says is compared cable by cable as well: source and destination, hop limits, flags, lifetimes, the source link-layer option and the prefixes.

The `ipv6-dad` case: three hosts probe their addresses at the first action (every cable shows one probe per address, the link-local one included, flooded by the switch), then B is given A's address with the `addr6` action: Linux's A answers the probe with a neighbor advertisement to all nodes, B marks the address `dadfailed` and never uses it, so a ping to that address is answered by A only.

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

## IPV6_RENDER=cli: configured only by the device CLI

`IPV6_RENDER=cli validate/docker/run.sh ipv6` builds the same cabling, but every device is configured only by the commands `opr-cli SPEC DEVICE --render linux --lab-parity` prints for it (addresses with `nodad`, `ip -6 route`, IPv6 forwarding, and the pins listed above, including the nftables chatter rule). The comparison with the engine is unchanged; results go to `results-cli.md` and `mismatches-cli.json`. CI runs both modes. The default run handles staged host startup for SLAAC and duplicate detection.

The `ipv6-ll` case: a chain A - R1 - R2 - C where every static route (one of them a default route) names a neighbour's link-local address and the interface to reach it on. Pings both ways, to a router's far address, to an unrouted destination from a host (no route) and from a router (unreachable) are compared frame for frame, as in the other cases. The engine's MACs are set on the Linux interfaces so both sides use the same link-local addresses.
