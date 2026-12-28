# Link capacity, queues and drops vs Linux `tbf`

Checks the engine's per-cable token bucket (rate, burst, queue limit) against `tc qdisc ... tbf`.

## Run it

```
validate/docker/run.sh links
```

CI step: **Link shaping vs real Linux tbf (frame for frame)**. Needs root, `unshare`, iproute2 (`tc`); without them the script prints a message and exits 0.

## How Linux is configured

Namespaces and veth pairs as in `validate/l3`. Each shaped cable end (`shape` / `shapeBack` in the spec) gets `txqueuelen 1000` and `tc qdisc replace dev IF root tbf rate R burst B limit L`. Every action starts with cold ARP caches and full buckets (a one-second pause lets the buckets fill). UDP bursts come from `burst.py`.

## Cases

| Spec | What it does |
|---|---|
| `tbf-host` | A host cable at 100 kbit (burst 2500, limit 5000): bursts of 20×1000 B, 3×1000 B, 40×200 B, then a ping |
| `tbf-switch` | A shaped switch port at 1 Mbit (burst 3000, limit 4000): bursts of 25×1000 B and 6×500 B |
| `tbf-stp-fit` | A spanning-tree switch with one shaped port, queue limit 52 B; two waits (7 s, then 4 s), counting the BPDUs that pass |
| `tbf-stp-drop` | The same with a 51 B limit, one byte smaller, where the queue drops what the 52 B one lets through |
| `qos-prio` | A router policy that gives voice priority on a 200 kbit port: tbf with a `prio` child |
| `qos-drr` | Priority, then two classes sharing the rest in proportion, with short queues: `prio`, and `drr` in its second band |
| `qos-police` | Marking and policing as packets arrive, policing as they leave: `tc ... police` and `pedit` on the clsact hooks |

The two STP specs start the tree at a known moment and keep each action on the engine's schedule, so hello BPDUs fall in the same windows on both sides (the kernel's hello timer drifts late, so windows end a full second from a hello).

## Compared, per action

- The result.
- The frame count on every cable direction.
- The frames each shaped interface's qdisc dropped.
- For the qos-* networks, the datagrams that arrived, in order, with their DSCP mark.

The qos-* networks take their Linux commands from `NAME.tc.json`. The queue sizes and the drr quanta there are what the engine works out from the policy. How a router combines these (the priority rate only under congestion, default bursts, shares from `bandwidth`) is a teaching model that Linux has nothing alike to.

## Not compared

- Timing between frames (only counts and drops).
- Qdiscs other than `tbf`, `prio` and `drr` (no `htb`, no ECN or red).
- Per-packet queue delay.

Output: `results.md` and `mismatches.json` here.
