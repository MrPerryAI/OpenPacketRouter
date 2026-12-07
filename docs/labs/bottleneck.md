# A 1 Mbit bottleneck

**What it shows:** What happens when a fast sender meets a slow link with a small queue: frames get dropped.

**The network:** PC is cabled to a switch through a 1 Mbit/s link with a 4000-byte queue. SERVER is 10.0.0.2.

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

On **PC**:

```console
PC> ping 10.0.0.2
PC> show interfaces
```

- `ping 10.0.0.2`: A single ping fits easily: works.
- `show interfaces`: The shaping rate, burst and queue limit on the PC's port.

## What to expect

- In **Actions**, compare the two UDP bursts. The short burst fits. The second loses 15 frames at the PC’s cable. Select the second burst and step through its frames in **Simulation** to find the queue-full notes.
- UDP never resends, so lost frames are simply gone; this is why TCP needs retransmission.

## Change something

Try a larger queue on the PC’s cable. Switch to **Simulation**. In the **Lab** picker, choose a different lab, then return to **A 1 Mbit bottleneck**. Before advancing, enter configuration mode on PC, select `interface eth0`, and enter `shape rate 1mbit burst 3000 limit 20000`. Step through the bursts again and compare how many frames reach SERVER. The cable rate stays at 1 Mbit/s.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/bottleneck/spec.json examples/bottleneck/actions.json --text
```

`--text` prints a readable report of what every device did. Without it, the JSON result lists the frames on each cable. The second burst records 15 dropped frames at `PC:eth0` in the `drops` field.

Developer notes are in [the lab's own README](../../examples/bottleneck/README.md).

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/bottleneck/spec.json DEVICE
```
