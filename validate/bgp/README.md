# BGP-4 vs FRRouting bgpd

`run_kernel_bgp.py` builds each `*.net` spec from namespaces, runs zebra + bgpd in every router, and compares the engine
(`engine/tools/run_bgp.mjs`, same steps) with what bgpd does: sessions, the BGP table, routes in the kernel, what every
router announced to every neighbor, OPEN contents, message types, OPEN/NOTIFICATION counts and exact KEEPALIVE counts per cable in every snapshot window, and LOCAL_PREF in what iBGP peers are told. Every UPDATE per cable direction is compared too: how many, how many End-of-RIB markers, and for each prefix the ordered list of its announcements (AS path, next hop, origin, LOCAL_PREF) and withdrawals. The order between different prefixes is not compared: it is the order two other routers' announcements were processed in, a few milliseconds apart. `validate/docker/run.sh bgp` runs it on a Mac.
Files carry the `.net` extension so the CLI's round-trip test (which reads every `*.json`) leaves them alone.

| Spec | What it shows |
|---|---|
| bgp-chain | eBGP over three ASes; an eBGP session ends at once when its cable loses carrier |
| bgp-ibgp | iBGP, next-hop-self, an iBGP session that ends only when its hold timer runs out |
| bgp-paths | shortest AS path wins; fall back and return |
| bgp-med | lower MED (same neighbor AS) beats lower router ID; fall back and return |
| bgp-localpref | a higher local preference beats a shorter AS path |

Not modelled: the IGP metric to the next hop, weight, communities, route maps, multipath, route reflectors, confederations, IPv6, graceful restart.

The harness loads each configuration with its peers shut down, then enables the routers in reverse spec order. Each pair has one passive end, so the accepting router is enabled first. The engine replays the activation times from bgpd’s command log alongside the recorded cable, ping and snapshot times. The snapshots fall between nominal keepalive deadlines. Every message from startup through the last snapshot contributes to the comparison.

FRR 8.4 uses one keepalive worker per router. It sends for peers with nearby deadlines during the same wake. When a previously unreachable next hop becomes reachable, the connection can start before the connect-retry timer expires. The engine models both behaviors. [Keepalive worker](https://github.com/FRRouting/frr/blob/frr-8.4.4/bgpd/bgp_keepalives.c) · [Session state machine](https://github.com/FRRouting/frr/blob/frr-8.4.4/bgpd/bgp_fsm.c)

The iBGP case uses a two-second keepalive and a seven-second hold time. The hold timer expires between keepalive deadlines during the cut. TCP can retransmit messages queued during the cut after the cable comes back. Those messages count in the snapshot window in which they cross.

Engine tests cover connection collisions when both ends dial. The validator compares BGP messages carried by TCP and the route-table MED. TCP control frames and MED inside individual UPDATEs are outside this comparison. The checked-in results predate the replay and full-window counts.

With `BGP_RENDER=cli` (also a CI step) the device CLI supplies bgpd's routing configuration via `opr-cli --render frr`. The harness still controls when each peer starts.
