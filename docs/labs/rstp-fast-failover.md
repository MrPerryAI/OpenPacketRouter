# Rapid spanning tree: fast failover

**What it shows:** How rapid spanning tree (RSTP) replaces a failed link in a moment, using a blocked "alternate" port that is ready to take over.

**The network:** A triangle of three switches running rapid spanning tree. SW1 is the root. Host A is on SW2 (an edge port), host B on SW3.

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

On **SW3**:

```console
SW3> enable
SW3# show spanning-tree
SW3# show spanning-tree interface p1
SW3# show running-config
```

- `enable`: Privileged mode.
- `show spanning-tree`: The protocol in use, the root, and every port's role and state.
- `show spanning-tree interface p1`: One port's role, cost and what it heard from its neighbour.
- `show running-config`: `spanning-tree mode rstp` is how the switch is told to run rapid spanning tree; `spanning-tree portfast` marks an edge port (SW2's `p3`).

## What to expect

- SW3 has a **root** port toward SW1 and an **alternate** port toward SW2. The alternate port is blocked, but it already knows the way to the root.
- When the cable between SW1 and SW3 is cut, the alternate port becomes the root port and forwards **at once**: the next ping works. Classic spanning tree would keep it blocked for up to 30 seconds.
- When the cable comes back, SW1 sends a *proposal* and SW3 answers with an *agreement*: the port is back in use without any timer. Open a spanning tree frame in Simulation: its **Flags** row names both.

## Change something

Switch all three switches back to classic spanning tree with `spanning-tree mode stp`, give them a minute to settle, and cut the same cable: now `p2` on SW3 goes through listening and learning, about 30 seconds, before it forwards. (With only SW3 changed, its cable costs change too and a different port ends up blocked.)

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/rstp-fast-failover/spec.json examples/rstp-fast-failover/actions.json --text
```

`--text` prints a readable report of what every device did. Without it you get JSON with the frames on each cable.

For machine-readable console output, use `show spanning-tree | json`.

Developer notes are in [the lab's own README](../../examples/rstp-fast-failover/README.md).

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/rstp-fast-failover/spec.json DEVICE
```
