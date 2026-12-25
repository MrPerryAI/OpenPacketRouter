# OSPFv2 vs FRRouting ospfd

`run_kernel_ospf.py` builds each network in Linux namespaces, runs one `zebra` + `ospfd` (FRRouting) per router
and the same steps in the engine (`engine/tools/run_ospf.mjs`), then compares neighbor states, DR/BDR,
the routes ospfd installs, the link state database and the OSPF packets on every cable. On a Mac:
`validate/docker/run.sh ospf`. The result table is [results.md](results.md); a mismatch lists both sides in
`mismatches.json`.

| Network | What it covers |
|---|---|
| `ospf-defaultcost` | The same triangle with the default interface costs (100 Mb/s reference against 1000 Mb/s interfaces: cost 1) beside explicit ones. |
| `ospf-p2p` | A ring of point-to-point links with unequal costs (no ties: the engine does not forward over equal-cost paths), passive host LANs. One cable cut and repaired. |
| `ospf-timers` | The p2p ring with three timer settings: R1-R2 differ in dead interval (4 s vs 8 s, so neither accepts the other's Hellos and no adjacency forms), R2-R3 both use hello 2 s / dead 8 s (adjacent), R1-R3 default. One cable cut and restored. |
| `ospf-lan` | Three routers on a switched LAN: the highest router ID is DR. The DR's cable is cut (BDR takes over) and repaired (no preemption). |
| `ospf-priority` | DR election by priority, one router with priority 0 (never DR or BDR). Host LANs are passive interfaces. |
| `ospf-mixed` | Five routers: point-to-point links on both sides of a transit LAN with DR R3 / BDR R4, so paths cross a network LSA and LSAs are flooded over several hops; passive host LANs, unequal costs. A router's LAN cable is cut and repaired. |
| `ospf-areas` | Three areas: a switched backbone (R2, R3, R4) and ABRs R2 (to area 1) and R4 (to area 2). Type 3 summary LSAs and inter-area routes, a separate LSDB per area. R1-R2 is cut and repaired; R4's backbone cable is cut (it stops being an ABR, its area is cut off) and repaired. |
| `ospf-redist` | ASBRs R3 and R4 redistribute connected (E1, metric 30) and static routes (E2) into area 0; ABR R2 passes them to area 1 with type 4 ASBR summary LSAs. Two ASBRs advertise the same prefix (lowest E2 metric wins). A LAN cable is cut (redistributed routes withdrawn), then an ASBR becomes unreachable. FRR's `redistribute kernel` stands for the engine's static routes (`ip route` adds kernel routes). |
| `ospf-big` | 200 redistributed static routes: database description, link state update and acknowledgment packets are split at the 1500-byte MTU, and the fullest update and description on every cable are as full as ospfd's. The cable is cut and restored. |
| `ospf-ranges` | ABR R2 summarizes area 1 (two LANs) with the range 10.1.0.0/16: the backbone sees one type 3 LSA at the largest cost inside the range. One LAN is cut (the range stays), then the whole area is cut (the range goes). |

The specs end in `.net`, not `.json`, on purpose: `cli/test/roundtrip.test.js` reads every `*.json` spec in
`validate/` and `examples/` and needs a CLI command for every key in them. OSPF gets its CLI commands in a later
change; then these files can be renamed.

FRR originates a router LSA (and a network LSA, as DR) on every neighbor or interface state change even when the contents are the same, at most once every 5 s; the engine does the same, which is what makes the packet types on every cable match.

Timers are short (hello 1 s, dead 4 s) so a full run takes about five minutes. ospfd's own timing is real time, so
the comparison is of states after convergence, not of exact send times: Hello counts are shown in the table, and
which packet types crossed each cable (other than Hello) is compared, not how many.
Before each compared step the engine's Hello timers get the phase of ospfd's last Hellos, taken only from packets sent
before that step. A wrong interval still shows, but a phase that the engine alone loses between two steps does not.
One exception: a Link State Request on a switched LAN is compared per switch ("one crossed SW"), not per cable. A router that rejoins a LAN is adjacent to two or more routers at once and asks each only for the LSAs still missing when that neighbor's Database Description arrives; which neighbor's updates arrive first is a race in real time, so ospfd skips the request to one of them in some runs (seen in 6 of 9 runs of `ospf-lan` under CPU load). The engine asks both.

## Acknowledgments on point-to-point cables

Which Acknowledgment packets ospfd sends is not one fixed behavior when the same LSA reaches a router over two paths
at about the same time (a triangle, as in `ospf-p2p` after the R1-R2 cable returns). In passing runs ospfd sent a
delayed ack about 1 s after the Updates (49.9 s in one capture), or none until both sides retransmitted 5 s later and
answered with a direct ack (52.9 s). In two failing runs (2 of 24 runs of `ospf-p2p` under CPU load, always "cable
restored", `R2:eth0>R1:eth0`) R2 never acknowledged R1's router LSA, R1 never retransmitted it, and R3's copy of the
same LSA reached R2 eight seconds after R1's direct one; R2 then sent that LSA back to R1 twice and R1 acknowledged
the second. Which copy arrives first decides it. RFC 2328 13.5 requires every LSA received in an Update to be
acknowledged, and allows the acknowledgment to be implied: the receiver sends the same LSA instance back in an Update
of its own (section 13, step 7a, from the sender's side).

So on a cable between two routers, where one end sent Link State Updates in a window, the presence of an explicit Ack
from the other end is not compared (a cable on a switch, and a direction that had nothing to acknowledge, are compared
as before). What is checked instead, on the engine and on ospfd alike, is the duty itself ("every LSA acknowledged"):
every LSA instance sent in an Update is, in the same window, named in an Ack or sent back in an Update by the far end. A
router that forgets an acknowledgment, or acknowledges the wrong LSA, still fails. Any other difference (another packet
type, neighbors, routes, database, Hellos) fails at once.

With `OSPF_RENDER=cli`, redistribution comes from the device CLI too (`redistribute connected|static [metric N] [metric-type 1|2]` under `router ospf`, rendered by the FRR backend). The only translation: `redistribute static` becomes `redistribute kernel`, because the namespace setup adds static routes with `ip route`.

`ospf-svi` is a Layer 3 switch that runs OSPF on two VLAN interfaces (in Linux: VLAN devices on a filtering bridge), with a router behind one of them.

## MaxAge remover phase

ospfd arms one MaxAge-remover timer per router when its first MaxAge LSA arrives (60 s later it deletes every MaxAge LSA not on a retransmission list).
Whether that timer is already armed after start-up depends on a start-up race of ospfd's own (some runs flush a transient summary at about 3.7 s,
others do not), and the timer's phase decides whether a router still holds its MaxAge copy when it re-originates (sequence number 2) or has lost it
(sequence number 1, and a neighbor that still holds the MaxAge copy then sends it back).

The validator reads from ospfd's debug log (`remover Start` lines) only that start-up fact: per router, the time at which ospfd armed the timer during
start-up, or none (`removerStartup` in `engine/src/ospf.js`, third argument of `engine/tools/run_ospf.mjs`). Every later pass is the engine's own 60 s rule,
and it is compared: the engine's passes against ospfd's `remover Start` times, each turned back into the moment of arming and given as seconds after the
last cable event before it (the two runs' cable events are not at the same second, ospfd's is stretched by the pings): the same number of passes, armed
after the same cable event, within 1 s. The window applies only to this check (never compared before); the packet comparisons stay exact. It exists because a pass armed by a dead timer follows the Hello phase: R2 saw R4 die 3.7 s after the cut in ospfd, 4.0 s in the engine. A difference is a mismatch ("MaxAge remover passes"), not
something to absorb. A router without a debug log keeps the engine's own timer and is not compared. Unit test: "remover phase" in `engine/test/ospf.test.js`.

Run the classic OSPF scenario with `validate/docker/run.sh -- python3 validate/ospf/run_kernel_ospf.py ospf-classic`.
It compares interface and LSA costs using the configured reference bandwidth and checks the external
default originated by a router without an installed default. The namespace config sets the port
bandwidth in zebra so ospfd derives the cost from the same rate the engine uses.

## Authentication, equal paths and stub areas

- `ospf-equal` uses plain authentication on the point-to-point links.
  R1 has two paths to the R3 LAN with cost 30. Both must appear in the routing table.
- `ospf-stub` uses MD5 in area 1. R2 advertises only a default into that
  area. Hosts on both sides must still reach one another.

The last Hello comparison includes authentication type and MD5 key ID.
The parser checks the MD5 trailer length separately from the OSPF body.

## Loopbacks

`ospf-loopback` advertises a /24 loopback (a host route), a second loopback set to point-to-point (its whole subnet), shuts the first one and
brings it back, and gives the other router a loopback while OSPF runs.

ospfd treats a Linux dummy as a LAN port, so `Loopback0` is the namespace's own `lo`, renamed: it keeps the loopback flag. A second loopback
can only be a dummy, which is why the scenario sets it to point-to-point and gives it the lower address (ospfd takes the router ID from a
real loopback first; a router takes the highest loopback address). The FRRouting rendering of a device CLI configuration uses a dummy too and
says so when that changes what is announced.

Where ospfd differs from a router, and where `tools/run_ospf.mjs` sets `net.frrLoopback` so that the engine does as ospfd does:

- ospfd advertises a loopback's host route with metric 0; the engine (as IOS) uses cost 1.
- With a subnet wider than /32 on the loopback, ospfd also installs that host route on the router itself; the engine does not.
- ospfd reports a loopback as passive only when `passive-interface` names it; the engine always does.

`engine/test/loopback.test.js` asserts the router behaviour.

`ip route` writes a /32 route without its length; the validator adds it, and fails when zebra has no OSPF cost for a kernel route.
