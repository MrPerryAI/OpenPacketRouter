# Port mirroring (SPAN) vs Linux tc mirred

Checks the engine's switch `monitor` sessions against Linux `tc ... action mirred egress mirror`.

## Run it

```
validate/docker/run.sh span
```

CI step: **Port mirroring (SPAN) vs Linux tc mirred (frame for frame, monitor cables included)**. Needs root, `unshare`, iproute2 (`ip`, `tc`) and `tcpdump`; in CI missing tools fail the step.

## How Linux is configured

The switch is a kernel bridge (the `validate/l2` harness). For each monitor session the destination port is removed from the bridge (`nomaster`). Each source port gets a `clsact` qdisc and a `matchall` filter with `action mirred egress mirror dev DEST` on ingress (`rx`), egress (`tx`) or both (`both`).

## Cases (`span-lab`, 5 pings)

Switch `SW` has two sessions: session 1 mirrors p1 (both directions) and p2 (rx) to p4; session 2 mirrors p3 (tx) to p5. Hosts `A`, `B`, `C` are on the bridge ports, `M` and `N` are monitors. Pings: A→B, B→C, C→A, A→B again, and M→A (sent from a monitor host). ARP caches and MAC tables are flushed before each, so every ping starts with ARP.

## Spanning tree (`span-stp`)

The second bridge runs classic spanning tree. After 32 seconds both forwarding delays have elapsed. A ping from A to B runs between the 30 and 40 second hellos. Compare every cable count and both monitor captures during that ping.

## Compared, per action

- The result.
- The frame count on every cable direction, monitor cables included.
- The **list of frames each monitor port sent**, in order, from a tcpdump of outgoing frames on the switch side: source MAC, destination MAC and kind (ARP request/reply, ICMP type, other IP protocol). MACs are named by node and interface.

## Not compared

- Frames other than ARP and IPv4 on the monitor cables (they are skipped when listing contents).
- VLAN tags on mirrored frames, session limits, mirrored STP/BPDU or other control frames.
- Frame timing; only order and counts.
- Behaviour when the destination port is also a source, or a destination shared by several sessions.

Output: `results.md` and `mismatches.json` here (annotations in CI too).
