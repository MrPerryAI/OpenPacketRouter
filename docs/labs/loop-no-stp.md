# Switch ring with no spanning tree

**What it shows:** What happens when switches are cabled in a circle and nothing stops frames going round it.

**The network:** SW1, SW2 and SW3 are cabled in a ring. PC1 (10.0.0.1) and PC2 (10.0.0.2) hang off it.

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

On **PC1**:

```console
PC1> ping 10.0.0.2
```

- `ping 10.0.0.2`: On the console this just reports a timeout: the ring is too busy to deliver anything.

## What to expect

- Find the failed ping in **Actions**. In **Simulation**, filter the event list to **ARP** and watch copies of the same request pass through the switch cables over and over.
- Select an ARP frame and read the notes in **Simulation**. Look for the switch learning PC1’s address on different ports as copies arrive from both directions.

## Change something

Choose **Delete** and click one of the three cables between the switches. Send the ping from PC1 to PC2 again. The remaining cables connect the PCs without a loop, and the ping works.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/loop-no-stp/spec.json examples/loop-no-stp/actions.json --text
```

`--text` prints a readable report of what every device did. Without it you get JSON with the frames on each cable.

To compare the terminal runs, remove one switch-to-switch link from a copy of the network file and run the same actions again.

Developer notes are in [the lab's own README](../../examples/loop-no-stp/README.md).

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/loop-no-stp/spec.json DEVICE
```
