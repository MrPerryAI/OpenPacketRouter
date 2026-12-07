# Port mirroring (SPAN)

**What it shows:** A switch can copy the traffic of chosen ports to a monitor port, so a sniffer plugged in there sees it without being part of the conversation.

**The network:** Switch SW with A, B and C on `p1`-`p3` and a monitoring host M on `p4`. SW mirrors port `p1` (both directions) to `p4`.

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

On **SW**:

```console
SW> enable
SW> show monitor
SW> show running-config
```

- `enable`: Privileged mode.
- `show monitor`: The mirroring sessions: destination port and source ports with their direction.
- `show running-config`: The `monitor session` lines.

## What to expect

- B pings C: only the broadcast ARP request is flooded to `p1`, so M gets one copy; the pings themselves never go near `p1`.
- A pings B: every frame A sends or receives is also sent out of `p4`, so the frame notes in **Simulation** show "copy of what p1 sends/receives, out p4" lines.

## Change something

Mirror only what A sends with `monitor session 1 source interface p1 rx` (frames received on `p1`), or `tx` for what leaves it. Add `p2` as a second source.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/span-mirror/spec.json examples/span-mirror/actions.json --text
```

`--text` prints a readable report of what every device did. Without it you get JSON with the frames on each cable.

For machine-readable console output, use `show monitor | json`.

Developer notes are in [the lab's own README](../../examples/span-mirror/README.md).

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/span-mirror/spec.json DEVICE
```
