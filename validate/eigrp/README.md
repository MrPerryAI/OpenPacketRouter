# EIGRP vs FRRouting eigrpd

`run_kernel_eigrp.py` builds each `*.json` network from namespaces, runs zebra + eigrpd in every router, and compares the engine
(`engine/tools/run_eigrp.mjs`, same steps) with eigrpd at a snapshot after convergence: the neighbors, the topology table (state, feasible
distance, and every path with its metric and the neighbor's reported distance), the EIGRP routes in the kernel (one row per equal-cost
next hop), and ping results. `validate/docker/run.sh eigrp` runs it on a Mac. Results are in [results.md](results.md).

| Spec | What it shows |
|---|---|
| eigrp-chain | wildcard network statements, a classful statement, passive LAN interfaces that are still advertised |
| eigrp-named | the chain with two routers configured in named mode; the CLI-rendered run feeds eigrpd from that configuration |
| eigrp-big | 200 connected networks on 802.1Q subinterfaces: updates are split at the MTU; the largest update towards the other router is the size of eigrpd's and none is over 1500 bytes |
| eigrp-detour | a ring with a long and a short path: metrics add up over five routers, equal-cost paths are all installed, and a path that fails the feasibility condition is not listed |

The links use `ethernet` speed 100 because eigrpd's interfaces keep their defaults (100 Mbit/s, 100 microseconds), which are FastEthernet's.

## What eigrpd does not do, so it is not compared

FRR 8.4's eigrpd is partial. These behaviours were tried and differ from Cisco's, so they are covered by the unit tests in
`engine/test/eigrp.test.js` instead:

- **Carrier loss.** After a cable cut, the routers at both ends list neighbors with garbage next-hop addresses (for example 192.94.104.2) and do not withdraw
  the connected network at once. Failover to a feasible successor, queries and replies are therefore unit-tested only.
- **Per-interface bandwidth and delay.** The `bandwidth` interface command has no effect on the metric, so paths of different cost through links of different speed cannot be built.
  Feasible successors need such paths, so they are unit-tested only.
- **K values other than the defaults.** With K1 = 1 and the rest 0, eigrpd leaves out the factor 256 and drops the learned routes; with K2 set it ignores K1.
- **Equal-cost ties with `maximum-paths 1`.** Which next hop eigrpd keeps depends on the order its neighbors came up; the engine keeps the lowest.
- **Which path carries a given flow.** Both the engine and Linux keep a source and destination pair on one path, but each uses its own hash, so only the installed next hops are compared. Unequal-cost paths (`variance`) and their traffic shares are unit-tested only (`engine/test/eigrp-share.test.js`).
- **Redistribution.** eigrpd 8.4 accepts `redistribute static metric ...` but originates nothing: the other routers never learn the route. Redistribution is unit-tested only (`engine/test/eigrp.test.js`). Redistributing OSPF, EIGRP or RIP also takes the connected subnets that protocol runs on, as Cisco documents ("Configure Routing Protocol Redistribution", document 8606; shown there for OSPF and EIGRP, applied to RIP by the same rule). FRRouting does not: a network exported to it needs `redistribute connected` as well.
- **Listing quirks.** eigrpd repeats "via Connected" once per interface a connected network is on; the validator keeps one entry.
- **Packets.** Hellos, updates, queries and replies have a different layout and timing in eigrpd, so there is no frame-for-frame comparison. The engine's packets are a model: it sends updates, queries and replies as unicast to each neighbor.

The engine follows Cisco where eigrpd and Cisco differ: a metric is `256 * (K1 * 10^7/bandwidth + K3 * delay)` with the usual K weighting, a feasible successor needs a reported distance below the feasible distance, and the topology table lists successors and feasible successors only.
