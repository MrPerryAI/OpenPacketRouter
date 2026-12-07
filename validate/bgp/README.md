# BGP-4 vs FRRouting bgpd

`run_kernel_bgp.py` builds each `*.net` spec from namespaces, runs zebra + bgpd in every router, and compares the engine
(`engine/tools/run_bgp.mjs`, same steps) with what bgpd does: sessions, the BGP table, routes in the kernel, what every
router announced to every neighbor, OPEN contents, message types, OPEN/NOTIFICATION counts and KEEPALIVE counts per cable (KEEPALIVEs over a window aligned on both sides: from the first one after the snapshot, whole intervals, ending mid-interval), and LOCAL_PREF in what iBGP peers are told. Every UPDATE per cable direction is compared too: how many, how many End-of-RIB markers, and for each prefix the ordered list of its announcements (AS path, next hop, origin, LOCAL_PREF) and withdrawals. The order between different prefixes is not compared: it is the order two other routers' announcements were processed in, a few milliseconds apart. `validate/docker/run.sh bgp` runs it on a Mac.
Files carry the `.net` extension so the CLI's round-trip test (which reads every `*.json`) leaves them alone.

| Spec | What it shows |
|---|---|
| bgp-chain | eBGP over three ASes; an eBGP session ends at once when its cable loses carrier |
| bgp-ibgp | iBGP, next-hop-self, an iBGP session that ends only when its hold timer runs out |
| bgp-paths | shortest AS path wins; fall back and return |
| bgp-med | lower MED (same neighbor AS) beats lower router ID; fall back and return |
| bgp-localpref | a higher local preference beats a shorter AS path |

Not modelled: the IGP metric to the next hop (a best-path step after eBGP-over-iBGP), MED, weight, communities, route maps, multipath, route reflectors, confederations, IPv6, graceful restart.

How the sessions come up: a pair has one dialing end (the earlier router in the spec) and one `passive` end, and the harness loads the routers last first, so the dialing end's config is loaded after the passive end is listening. With both ends dialing, Linux's outcome (one connection or two, how many OPENs and NOTIFICATIONs) depends on which vtysh process finishes first, and it differed between identical runs. The engine does model the collision (RFC 4271 6.8: both ends dial, the connection opened by the router with the higher BGP identifier survives), but that path is not compared against bgpd. The engine also holds bgpd's timing facts: the table goes out 1 s after a session is up, followed by the empty End-of-RIB UPDATE, and best-path selection runs 50 ms after the first change in a batch.

After an iBGP cable cut and its return, Linux keeps the KEEPALIVEs and the NOTIFICATION it wrote into the dead cable in its TCP send queue and retransmits them when the cable comes back. The engine's TCP does the same (`tcpClose` keeps unacknowledged data and the FIN queued), so these windows are compared like the others.

Load sensitivity: the KEEPALIVE counts, and the message counts after a cable returns, depend on bgpd's timers drifting by a few milliseconds per interval and on how late the harness loads each router (the run prints `bgp load offsets`). On a busy host the counts differ by one and the comparison fails with no change in what the engine does; run it with nothing else on the machine (the run printed offsets under 0.1 s when it passed).

Limits of the comparison: the message types per cable are compared as a set (weak on its own; UPDATE count and order are compared separately), the KEEPALIVE count uses the aligned window described above (a normalisation, not strict frame-for-frame), and the TCP frames of the session (SYN, ACK, FIN) are not compared, only the BGP messages.

Known TCP limit (not covered by this validator): the engine's `tcpClose` does not retransmit a lost FIN, which Linux does on the normal RTO.

With `BGP_RENDER=cli` (also a CI step) bgpd's config comes only from the device CLI's FRR rendering (`opr-cli --render frr`), not from the validator's own writer; every comparison is unchanged.
