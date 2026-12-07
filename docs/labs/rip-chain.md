# RIP on a chain of routers

**What it shows:** How routers learn routes from each other with RIPv2, and how a cut cable poisons them.

**The network:** H1 - R1 - R2 - R3 - H3. All three routers run RIP; updates every 5 s.

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

Advance the clock about 14 seconds before checking for learned routes.

On **R1**:

```console
R1> enable
R1> show running-config
R1> show ip route
```

- `enable`: Privileged mode.
- `show running-config`: The `router rip` block: networks and the passive interface.
- `show ip route`: Connected networks and the routes RIP has learned so far.

## What to expect

- After about 14 seconds R1 learns 10.3.0.0/24 with metric 3, R2 with metric 2. The ping from H1 to H3 works.
- Cut the R2-R3 cable: a triggered update sets the route to metric 16 (unreachable) at once and the ping gets net unreachable. Later the route is deleted. Restore the cable and the routes return.

## Change something

On R2, enter configuration mode, select `router rip`, and enter `no split-horizon`. In **Simulation**, compare which routes R2 advertises back toward R3.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/rip-chain/spec.json examples/rip-chain/actions.json --text
```

`--text` prints a readable report of what every device did. Without it you get JSON with the frames on each cable.

Developer notes are in [the lab's own README](../../examples/rip-chain/README.md).

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/rip-chain/spec.json DEVICE
```
