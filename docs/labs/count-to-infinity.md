# Count to infinity

**What it shows:** After a cable is cut, an outdated RIP route keeps circulating through three routers.

This lab was not compared with real routers.

**The network:** A triangle R1, R2, R3; the LAN 10.3.0.0/24 hangs off R3. Triggered updates are off on purpose.

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

Use **+60 s** a few times to advance the lab. The route checks in **Actions** show each router’s metric for 10.3.0.0/24 before and after the cable is cut.

On **R1**:

```console
R1> enable
R1> show running-config
```

- `enable`: Privileged mode.
- `show running-config`: RIP with `no triggered-updates`.

## What to expect

- R3's LAN cable is cut. R3 poisons the route, but a neighbor's older update still offers it, so the false route circles the triangle with the metric rising by one each time until it reaches 16.
- Split horizon does not stop this: three routers in a loop can still fool each other.

## Change something

Switch to **Simulation**. In the **Lab** picker, choose a different lab, then return to **Count to infinity**. Before advancing, enter configuration mode on R1, R2 and R3. On each router, enter `router rip`, then `triggered-updates`. Advance past the cable cut and compare the route checks. The routers advertise the failure immediately, so the metric no longer climbs around the loop.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/count-to-infinity/spec.json examples/count-to-infinity/actions.json --text
```

`--text` prints a readable report of what every device did. Without it you get JSON with the frames on each cable.

To compare the terminal runs, set `triggered` to true on all three routers in a copy of the network file and run the same actions again.

Developer notes are in [the lab's own README](../../examples/count-to-infinity/README.md).

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/count-to-infinity/spec.json DEVICE
```
