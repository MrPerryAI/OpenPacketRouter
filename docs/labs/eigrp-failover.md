# EIGRP: a backup path ready before the failure

**What it shows:** How EIGRP keeps a loop-free backup path (a feasible successor) and switches to it the moment the main path fails, with no query.

**The network:** H1 - R1, then two paths to R4 and H4: R1 - R2 - R4 and R1 - R3 - R4. All routers run EIGRP AS 10 on FastEthernet links. R1's link to R3 is set to 10 Mbit/s (`bandwidth 10000`), so that path is slower.

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

Advance the clock about 20 seconds before checking for neighbors and routes.

On **R1**:

```console
R1> enable
R1# show running-config
R1# show ip eigrp neighbors
R1# show ip eigrp topology
R1# show ip eigrp interfaces
R1# show ip route
```

- `show running-config`: The `router eigrp 10` block: router ID, network statements with wildcards and the passive LAN interface.
- `show ip eigrp neighbors`: R2 and R3, each with hold time, uptime and queue.
- `show ip eigrp topology`: For 10.4.0.0/24, two paths. The one through R2 is the successor. The one through R3 is a feasible successor, because R3's own metric to that network (30720) is lower than R1's best metric (33280).
- `show ip eigrp interfaces`: Which interfaces run EIGRP, how many neighbors each has, and which are passive.
- `show ip route`: The learned routes marked D with their metric.

## What to expect

- The metric of 10.4.0.0/24 at R1 is 33280: bandwidth 100000 kbit/s and the delays of three FastEthernet links, `256 * (10^7/100000 + (3 * 100 us / 10))`.
- Cut the R1-R2 cable. R1 loses its successor, finds the feasible successor through R3 and switches at once. The topology shows the new metric 263680, and no query was sent for that prefix. The ping from H1 to H4 keeps working.
- Restore the cable. The path through R2 returns as the successor and R3 goes back to being the backup.

## Change something

On R1, enter `router eigrp 10` and `variance 8`: the slower path becomes usable as well when its metric is within 8 times the best. `show ip route 10.4.0.10` then lists both next hops, with traffic share 7 through R2 and 1 through R3: out of every eight source and destination pairs, about seven go through R2 and one through R3. One pair always takes the same path, so the ping from H1 to H4 keeps to one of them.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/eigrp-failover/spec.json examples/eigrp-failover/actions.json --text
```

`--text` prints a readable report of what every device did. Without it you get JSON with the frames on each cable.

This is a teaching model of Cisco's EIGRP. FRRouting's `eigrpd` is incomplete, so the behaviour is covered by unit tests rather than a frame-for-frame comparison; the details are in [the validation notes](../../validate/eigrp/README.md).

Developer notes are in [the lab's own README](../../examples/eigrp-failover/README.md).

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/eigrp-failover/spec.json DEVICE
```
