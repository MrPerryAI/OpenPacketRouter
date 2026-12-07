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

- `ping 10.0.0.2`: A single ping fits in the queue and reaches SERVER.
- `show interfaces`: The shaping rate, burst and queue limit on the PC's port.

## What to expect

- In **Actions**, compare the two UDP bursts. The short burst fits. The second loses 15 frames at the PC’s cable. Select the second burst and step through its frames in **Simulation** to find the queue-full notes.
- UDP never resends, so lost frames are simply gone; this is why TCP needs retransmission.

## Change something

Increase the queue size and compare the two runs.

1. Switch to **Simulation**. Choose another lab in the **Lab** picker, then reopen **A 1 Mbit bottleneck** to reset the run.
2. Before stepping forward, open PC's CLI. In configuration mode, select `interface eth0` and enter `shape rate 1mbit burst 3000 limit 20000`.
3. Step through both UDP bursts again. Compare the queue-full decisions and how many frames reach SERVER. The link still runs at 1 Mbit/s.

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
