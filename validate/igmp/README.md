# IGMP snooping and the querier vs Linux bridges (`mcast_snooping`, `mcast_querier`)

Run: `sudo python3 validate/igmp/run_kernel_igmp.py` on a Linux test machine or in a privileged Linux container (needs Linux 5.15 or later for per-VLAN snooping), then `sudo IGMP_RENDER=cli python3 validate/igmp/run_kernel_igmp.py`. CI step: "IGMP snooping vs real Linux bridges (frame for frame)". `join.py` and `mcast.py` run inside the hosts' namespaces.

The first four cases share one network: hosts A, B, C on a snooping bridge S (ports `pa`, `pb`, `pc`), whose port `pq` leads to a second bridge Q.
- `igmp`: Q is the querier. Data with no members goes to the router port only; a join sends two reports, to the router port only; data then reaches the member and the router port; a leave is flooded, Q asks for the group, the member's entry goes a second later, and Q sends one general query then (S's own report for 224.0.0.106 answers it, to the router port).
- `two`: two members of one group, one member of another, and a group nobody joined.
- `noquerier`: Q does not query, so S never counts a querier: everything is flooded, reports and leaves included, and the groups are still tracked.
- `query`: Q sends a second general query five seconds in; the member answers it with one report.
- `stp`: one switch with spanning tree that is also the querier. B joins, its cable goes down and comes back; the port forwards again after listening and learning, and B is listed again. Only its three snooping tables are compared, and only they are listed as rows, because BPDUs leave on their own timers. The forward delay is 4 s and the second startup query comes 8 s after the port is enabled, so it falls after the port forwards.
- `vlans`: VLANs 10 and 20, two hosts each on S, a trunk from S to Q. The same group is joined in both; data stays in its VLAN, and a leave in one does not touch the other. Each bridge has `mcast_vlan_snooping` and its settings per VLAN.

The kernel's tunables follow the spec (`queryInterval` → `mcast_query_interval`, and so on, in centiseconds); the hosts are pinned to IGMPv2 with a 1 ms unsolicited report interval so a join is exactly two reports.

**One order is pinned.** S and Q both answer a general query for 224.0.0.106 after a random delay, and the first report cancels the other. `igmp_link_local_mcast_reports=0` on the querier keeps its own network stack out of that race, so S always answers, as in the engine. The querier's own report is therefore not compared.

**Compared**
- The frames sent on every cable direction in each action (joins, leaves, sends, waits).
- S's multicast database (group → member ports) and its router ports, per VLAN, at each `igmpSnooping` step.

**Not compared (and not validatable against Linux)**
- When a querier asks after spanning tree opens a port: Linux asks when the port leaves blocking and again a startup interval later (`br_port_state_selection`, `br_multicast_enable_port`), the engine when the port forwards. A switch asking a querier elsewhere to query after such a change is IOS behaviour with no Linux counterpart.
- The first action of each case (the bridges start, Q's startup query and each bridge's report for 224.0.0.106, which waits a random time).
- When inside an action a frame is sent; which of several members answers a general query first (the kernel picks a random delay, the engine uses half the maximum).
- IGMPv3, querier election between two queriers, fast leave, static router and group entries.

**`IGMP_RENDER=cli`**: the same comparison, but each device is configured only from `opr-cli SPEC DEVICE --render linux --lab-parity` (the bridge's `mcast_snooping`, `mcast_querier` and timer settings come from the CLI model, not from this runner); only the hosts' IGMPv2 pins are added by the harness. Results go to `results-cli.md` and `mismatches-cli.json`.
