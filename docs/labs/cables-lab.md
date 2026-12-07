# Cables: a wrong cable and a fiber uplink

**What it shows:** Which copper cable goes where (straight-through or crossover), what a wrong cable does (the link stays down), and a fiber uplink at 1 Gbit/s. Cable compatibility is a teaching model.

**The network:** PC1 and PC2 on SW1, SW1 joined to SW2 by fiber, SRV on SW2. PC2's cable is a crossover where a straight-through is needed.

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

On **SW1**:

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
- PC2's link is down, so it reaches nobody. Replace it with a straight-through cable, or turn on `mdix auto` on SW1 or PC2.

## Change something

Select the fiber cable and delete it. Choose **Fiber** and open the port picker on SW2. Compare which ports you can use with the **Straight-through** cable tool. A fiber cable needs a fiber port.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs check examples/cables-lab/spec.json
node engine/bin/openpacketrouter.mjs run examples/cables-lab/spec.json examples/cables-lab/actions.json --text
```

This lab has no Linux comparison for cable types. `check` prints a warning for the wrong cable. The run shows PC1 reaching SRV and PC2 failing.

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/cables-lab/spec.json DEVICE
```
