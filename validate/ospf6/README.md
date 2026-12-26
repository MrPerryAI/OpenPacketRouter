# OSPFv3 vs FRRouting ospf6d

`run_kernel_ospf6.py` builds `ospf6-chain.net` (R1 — R2 — R3, a host LAN at each end) in Linux namespaces, runs zebra and ospf6d on every
router with an `ospf6` key, and compares the engine with them at each snapshot of `ospf6-chain.steps.json`: converged, the R2–R3 cable cut,
and the cable restored. `ospf6-default.net` is the same chain with `default-information originate` on R1: the default is learned,
withdrawn when R1's own static route goes (its LAN cable is cut), and comes back. R1's static route is configured in FRR (staticd).

**Compared (exactly):** each router's neighbors (router ID, interface, state, DR/BDR/DROther role), its interfaces (state, interface ID,
cost, priority, DR and BDR), the link state database (router, network, link, intra-area-prefix and external default LSAs with their contents), zebra's route costs, the kernel's IPv6 routes (prefix, next hop, interface, metric), the OSPFv3 packet types sent on every cable, the last Hello on each
cable, and ping results. Link-local addresses are random in Linux, so each fe80:: address is replaced by `NODE:iface` on both sides.

**Not compared:** exact send times, sequence numbers and ages, and how many packets of a type were sent.

Two ospf6d habits are copied by the engine (see the header of `engine/src/ospf6.js`): a new instance of a router's own LSA is originated the
moment its contents change, with no MinLSInterval wait, and the DR election wait ends after one Hello interval.

CI: the `OSPFv3 vs ospf6d` workflow runs `validate/docker/run.sh ospf6` on pull requests that touch this folder or `engine/src/ospf6.js`.
Unit tests that need no Linux: `engine/test/ospf6.test.js`.
