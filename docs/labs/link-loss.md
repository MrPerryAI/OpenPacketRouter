# A lossy, slow cable

**What it shows:** One end of a cable drops every second frame it sends. Compare the two pings in **Actions**.

**The network:** Hosts A and B are joined by one cable. A's end has the loss pattern `loss pattern 1 1 1 0`.

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

On **A**:

```console
A> enable
A> show interfaces eth0
A> show running-config
```

- `enable`: Privileged mode.
- `show interfaces eth0`: The cable delay and the loss pattern.
- `show running-config`: The `delay 40` and `loss pattern 1 1 1 0` lines on `eth0`.

## What to expect

- A's first frame (the ARP request) gets through and B answers. A's second frame (the ping) is lost, so the ping times out.
- The next ping, from B, succeeds. B already knows A’s hardware address, and A’s next frame gets through. In **Simulation**, compare the ARP frames from the first ping with the echo request and reply from the second.

## Change something

In A’s CLI, enter configuration mode and select `interface eth0`. Enter `no loss`, then send another ping. With a 40 ms delay each way, the round trip takes about 80 ms. Use `delay 5` to shorten the delay on the cable and compare the round-trip time.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/link-loss/spec.json examples/link-loss/actions.json --text
```

`--text` prints a readable report of what every device did. Without it you get JSON with the frames on each cable.

Both pings time out in the terminal run. The second test starts with fresh neighbor lookup, so A’s echo reply is the second frame it sends in that test.

For machine-readable console output, use `show interfaces eth0 | json`.

Developer notes are in [the lab's own README](../../examples/link-loss/README.md).

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/link-loss/spec.json DEVICE
```
