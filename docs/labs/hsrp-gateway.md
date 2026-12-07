# HSRP gateway

**What it shows:** Two routers sharing one gateway address per LAN with HSRP. The active router answers for the address with a virtual MAC. When it loses its tracked interface, its priority drops, the standby router (with preempt on) takes over, and the host's pings keep working. HSRP is a Cisco protocol that Linux does not have, so this is a teaching model checked by unit tests rather than against a real daemon.

**The network:** Host H1 (`10.0.0.10`, gateway `10.0.0.254`) and routers R1 (`10.0.0.1`) and R2 (`10.0.0.2`) connect to switch S1. R1 and R2 also connect to switch S2 with server SRV (`10.1.0.10`, gateway `10.1.0.254`). Each LAN has an HSRP group: group 1 for `10.0.0.254`, group 2 for `10.1.0.254`. R1 has priority 110 and R2 has 100, both with preempt. R1 tracks its S2-side interface `eth1` with a decrement of 20.

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

On **R1**:

```console
R1> enable
R1> show standby brief
R1> show standby
R1> show running-config
```

- `show standby brief`: One row per group: interface, group, priority, `P` when preempt is on, state, the active and standby routers, and the virtual address.
- `show standby`: The full view of each group: virtual MAC, hello and hold times, preempt, tracked interfaces and the priority in use.
- `show running-config`: The `standby` lines under `eth0` and `eth1`.

On **R2**:

```console
R2> enable
R2> show standby brief
```

- `show standby brief`: The same groups from the standby side.

## What to expect

- About 20 seconds after start, R1 is Active and R2 is Standby for both groups. The first ping from H1 to SRV goes through R1. H1 learns the virtual MAC `0000.0c07.ac01` for its gateway.
- After the cut of `R1:eth1`, R1's priority in group 1 drops from 110 to 90. R2 hears the lower priority in R1's hello, sends a coup and becomes active; R1 steps back to Standby. R2 also takes group 2 when R1's hellos stop. The next ping still works, now through R2.
- When the cable returns, R1's priority is 110 again and it preempts: R1 is Active again in both groups.

## Change something

- On R2, run `no standby 1 preempt` in `eth0` configuration mode, then repeat the cut. R1's priority still drops to 90 but R2 does not take the role: without preempt it waits until R1's hellos stop.
- Run `standby 1 timers 1 4` on both routers: failover after a silent failure takes about 4 s instead of 10 s.
- Run `standby version 2` on both routers and watch the virtual MAC change to `0000.0c9f.f001`.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/hsrp-gateway/spec.json examples/hsrp-gateway/actions.json --text
```

For machine-readable console output, use `show standby | json`.

Developer notes are in [the lab's own README](../../examples/hsrp-gateway/README.md).

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/hsrp-gateway/spec.json DEVICE
```
