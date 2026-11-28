# OSPFv2 vs FRRouting ospfd

`run_kernel_ospf.py` builds each network in Linux namespaces, runs one `zebra` + `ospfd` (FRRouting) per router
and the same steps in the engine (`engine/tools/run_ospf.mjs`), then compares neighbor states, DR/BDR,
the routes ospfd installs, the link state database and the OSPF packets on every cable. On a Mac:
`validate/docker/run.sh ospf`. The result table is [results.md](results.md); a mismatch lists both sides in
`mismatches.json`.

| Network | What it covers |
|---|---|
| `ospf-p2p` | A ring of point-to-point links with unequal costs (no ties: the engine does not forward over equal-cost paths), passive host LANs. One cable cut and repaired. |
| `ospf-timers` | The p2p ring with three timer settings: R1-R2 differ in dead interval (4 s vs 8 s, so neither accepts the other's Hellos and no adjacency forms), R2-R3 both use hello 2 s / dead 8 s (adjacent), R1-R3 default. One cable cut and restored. |
| `ospf-lan` | Three routers on a switched LAN: the highest router ID is DR. The DR's cable is cut (BDR takes over) and repaired (no preemption). |
| `ospf-priority` | DR election by priority, one router with priority 0 (never DR or BDR). Host LANs are passive interfaces. |
| `ospf-mixed` | Five routers: point-to-point links on both sides of a transit LAN with DR R3 / BDR R4, so paths cross a network LSA and LSAs are flooded over several hops; passive host LANs, unequal costs. A router's LAN cable is cut and repaired. |
| `ospf-areas` | Three areas: a switched backbone (R2, R3, R4) and ABRs R2 (to area 1) and R4 (to area 2). Type 3 summary LSAs and inter-area routes, a separate LSDB per area. R1-R2 is cut and repaired; R4's backbone cable is cut (it stops being an ABR, its area is cut off) and repaired. |
| `ospf-redist` | ASBRs R3 and R4 redistribute connected (E1, metric 30) and static routes (E2) into area 0; ABR R2 passes them to area 1 with type 4 ASBR summary LSAs. Two ASBRs advertise the same prefix (lowest E2 metric wins). A LAN cable is cut (redistributed routes withdrawn), then an ASBR becomes unreachable. FRR's `redistribute kernel` stands for the engine's static routes (`ip route` adds kernel routes). |

The specs end in `.net`, not `.json`, on purpose: `cli/test/roundtrip.test.js` reads every `*.json` spec in
`validate/` and `examples/` and needs a CLI command for every key in them. OSPF gets its CLI commands in a later
change; then these files can be renamed.

FRR originates a router LSA (and a network LSA, as DR) on every neighbor or interface state change even when the contents are the same, at most once every 5 s; the engine does the same, which is what makes the packet types on every cable match.

Timers are short (hello 1 s, dead 4 s) so a full run takes about five minutes. ospfd's own timing is real time, so
the comparison is of states after convergence, not of exact send times: Hello counts are shown in the table, and
which packet types crossed each cable (other than Hello) is compared, not how many.
One exception: a Link State Request on a switched LAN is compared per switch ("one crossed SW"), not per cable. A router that rejoins a LAN is adjacent to two or more routers at once and asks each only for the LSAs still missing when that neighbor's Database Description arrives; which neighbor's updates arrive first is a race in real time, so ospfd skips the request to one of them in some runs (seen in 6 of 9 runs of `ospf-lan` under CPU load). The engine asks both.

## Acknowledgments on point-to-point cables, and the retry

Which Acknowledgment packets ospfd sends is not one fixed behavior when the same LSA reaches a router over two paths
at about the same time (a triangle, as in `ospf-p2p` after the R1-R2 cable returns). In passing runs ospfd sent a
delayed ack about 1 s after the Updates (49.9 s in one capture), or none until both sides retransmitted 5 s later and
answered with a direct ack (52.9 s). In two failing runs (2 of 24 runs of `ospf-p2p` under CPU load, always "cable
restored", `R2:eth0>R1:eth0`) R2 never acknowledged R1's router LSA, R1 never retransmitted it, and R3's copy of the
same LSA reached R2 eight seconds after R1's direct one; R2 then sent that LSA back to R1 twice and R1 acknowledged
the second. Which copy arrives first decides it, so the engine (delayed ack after 1 s, implied ack, direct ack of a
duplicate, as RFC 2328 13.5) cannot match every run.

The comparison stays strict. If a network's only differences are Acknowledgments on point-to-point cables, its Linux
side is run again in fresh namespaces, up to two more times, and the network passes if one real ospfd run matches the
engine on every row; the results table then says "matched on run N of 3". Any other difference (another packet type,
a cable on a switch, neighbors, routes, database, Hellos) fails at once with no retry.

With `OSPF_RENDER=cli`, redistribution comes from the device CLI too (`redistribute connected|static [metric N] [metric-type 1|2]` under `router ospf`, rendered by the FRR backend). The only translation: `redistribute static` becomes `redistribute kernel`, because the namespace setup adds static routes with `ip route`.

## Why `ospf-areas` waits 45 s before R4's cable returns

R2 re-originates the summary LSAs for area 2 when R4 comes back. If R1 still holds the flushed (MaxAge) copy of the old instance at that moment, R1 answers the new instance with its MaxAge copy (RFC 2328 13.4, the stored copy is more recent); if R1 has already removed it, R1 only acknowledges. ospfd's MaxAge removal and its slow ABR re-origination (about 17 s after the cable returns) land within a second or two of each other, so with an immediate repair the Update from R1 to R2 appeared in some runs and not in others, and no engine behaviour matches both. The step now waits until the flushed copies are certainly gone on both sides (the 60 s remover delay has passed) before the cable returns. The comparison itself is unchanged.
