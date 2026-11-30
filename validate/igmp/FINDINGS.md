# IGMP snooping vs the Linux bridge: probe findings (kernel 7.0 azure, GitHub runner)

Probe: `validate/igmp/probe.py` (workflow `igmp-probe.yml`, temporary; delete both before the real PR).
Topology: hosts a, b, c and querier switch Q (bridge, querier on) on snooping switch S (bridge ports pa pb pc pq). Q is cabled to pq.

## What can be pinned (deterministic every run)
- Host: `force_igmp_version=2`, `igmpv2_unsolicited_report_interval=1` (ms) -> a join sends exactly 2 v2 reports ~3 ms apart; a leave sends 1 leave (to 224.0.0.2).
- Q: `mcast_startup_query_count 1`, `mcast_startup_query_interval 100` (cs), `mcast_query_interval 360000` (a general query only at startup),
  `mcast_query_response_interval 100` (1 s), `mcast_last_member_interval 100`, `mcast_last_member_count 1`, `mcast_querier_interval 360000`.
- S: `mcast_snooping 1`, `mcast_querier 0`, `mcast_querier_interval/membership_interval 360000`, `mcast_last_member_interval 100`, `mcast_last_member_count 1`.

## Kernel behaviour seen (what the engine must reproduce)
1. S forwards known groups to member ports ONLY once it counts a querier as existing. Its own querier counts only if enabled; another bridge's counts
   after a query was heard AND the query's max response time (here 1 s) has passed (`delay_timer`). Before that everything is flooded.
2. With a querier: IGMP reports (dst = the group) go to router ports only (pq); unknown-group data goes to router ports only; known-group data goes to
   member ports + router ports. pc (no member) gets nothing.
3. Link-local control (leave to 224.0.0.2, queries to 224.0.0.1) is flooded to every port.
4. Router port pq is learned from Q's query (`bridge -d mdb show`: "router ports on br0: pq").
5. After a leave on pb: Q sends a group-specific query (flooded, same instant), S drops pb's entry ~1 s (lmqt) later: data then goes to pq only.
   Q then sends ONE general query lmqt (1 s) after the leave.
6. The bridge device itself joins 224.0.0.106 (all snoopers) with 0.0.0.0 source: one v2 report at bridge-up and one report answering each general query
   (random delay within the max response time, so pin the response interval small).
7. mdb shows entries as `temp`.
8. `/sys/class/net` is stale inside `unshare -n`: read counters with `ip -s link`, not sysfs.
