# Cables: a wrong cable and a fiber uplink

**What it shows:** Which copper cable goes where (straight-through or crossover), what a wrong cable does (the link stays down), and a fiber uplink at 1 Gbit/s. A teaching model: Linux has no cable types, so this is not validated against Linux.

**The network:** PC1 and PC2 on SW1, SW1 joined to SW2 by fiber, SRV on SW2. PC2's cable is a crossover where a straight-through is needed.

## Run it

```bash
node engine/bin/openpacketrouter.mjs check examples/cables-lab/spec.json
node engine/bin/openpacketrouter.mjs run examples/cables-lab/spec.json examples/cables-lab/actions.json --text
```

`check` prints a warning for the wrong cable. The run shows PC1 reaching SRV and PC2 failing.

## Try it on a device console

Open a console with `node cli/bin/opr-cli.mjs examples/cables-lab/spec.json DEVICE`, or use the Studio.

```console
SW1> enable
SW1> show interfaces p2
SW1> show ip interface brief
SW1> show interfaces p9
```

- `show interfaces p2`: the port is down, with `Down because: wrong cable: ...`.
- `show interfaces p9`: `Port media: fiber`.

In configuration mode, `mdix auto` makes all of a device's copper ports adapt to the cable (and `no mdix auto` turns it off again).

## What to expect

- PC1 reaches SRV across the fiber uplink.
- PC2's link is down, so it reaches nobody. Fix: use a straight-through cable, or `"autoMdix": true` on SW1 or PC2.

## Change something

Make SW2's `p9` copper (remove its `media`): the spec is now refused, because a fiber cable cannot be plugged into a copper port.
