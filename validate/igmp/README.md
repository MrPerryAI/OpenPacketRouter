# IGMP snooping and the querier vs Linux bridges (`mcast_snooping`, `mcast_querier`)

Run: `sudo python3 validate/igmp/run_kernel_igmp.py` on a Linux test machine or in a privileged Linux container (needs Linux 5.15 or later for per-VLAN snooping), then `sudo IGMP_RENDER=cli python3 validate/igmp/run_kernel_igmp.py`. CI step: "IGMP snooping vs real Linux bridges (frame for frame)". `join.py` and `mcast.py` run inside the hosts' namespaces.

The first four cases share one network: hosts A, B, C on a snooping bridge S (ports `pa`, `pb`, `pc`), whose port `pq` leads to a second bridge Q.
- `igmp`: Q is the querier. Data with no members goes to the router port only; a join sends two reports, to the router port only; data then reaches the member and the router port; a leave is flooded, Q asks for the group, the member's entry goes a second later, and Q sends one general query then (S's own report for 224.0.0.106 answers it, to the router port).
- `two`: two members of one group, one member of another, and a group nobody joined.
- `noquerier`: Q does not query, so S never counts a querier: everything is flooded, reports and leaves included, and the groups are still tracked.
- `query`: Q sends a second general query five seconds in; the member answers it with one report.
- `vlans`: VLANs 10 and 20, two hosts each on S, a trunk from S to Q. The same group is joined in both; data stays in its VLAN, and a leave in one does not touch the other. Each bridge has `mcast_vlan_snooping` and its settings per VLAN.

The kernel's tunables follow the spec (`queryInterval` → `mcast_query_interval`, and so on, in centiseconds); the hosts are pinned to IGMPv2 with a 1 ms unsolicited report interval so a join is exactly two reports.

**One row is random.** In `query`, step 2, the second startup query also reaches Q's own network stack, which answers it for 224.0.0.106 after a random delay. S answers the same query after its own random delay. When Q's delay is the shorter one, its report goes out to S and Linux sends one frame more on `Q:q0>S:pq` than the engine; when S's report arrives first, Q's is cancelled and the row matches. The engine always shows the second outcome, so this row fails in about half of the runs. Run it again to tell this from a real difference: only that one direction differs, by exactly one frame.

**Compared**
- The frames sent on every cable direction in each action (joins, leaves, sends, waits).
- S's multicast database (group → member ports) and its router ports, per VLAN, at each `igmpSnooping` step.

**Not compared (and not validatable against Linux)**
- The first action of each case (the bridges start, Q's startup query and each bridge's report for 224.0.0.106, which waits a random time).
- When inside an action a frame is sent; which of several members answers a general query first (the kernel picks a random delay, the engine uses half the maximum).
- IGMPv3, querier election between two queriers, fast leave, static router and group entries.

**`IGMP_RENDER=cli`**: the same comparison, but each device is configured only from `opr-cli SPEC DEVICE --render linux --lab-parity` (the bridge's `mcast_snooping`, `mcast_querier` and timer settings come from the CLI model, not from this runner); only the hosts' IGMPv2 pins are added by the harness. Results go to `results-cli.md` and `mismatches-cli.json`.
