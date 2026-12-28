# TCP loss recovery

**What it shows:** what TCP does when a segment is lost. There are two ways it notices and recovers, and which one happens depends on *where* in the transfer the loss is.

**The network:** C and S are joined through a switch. C sends 7240 bytes to a discard service on S (port 9). That is five full segments of 1448 bytes. The first transfer loses segment two. The next transfer loses segment five.

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

Use the **Actions** list to find the two transfers, then follow their TCP frames in **Simulation**.

On **S**:

```console
S> enable
S# show running-config
```

- `show running-config` on S: the address on `eth0` and the discard service on port 9 that C sends to. The actions before each transfer show which segment will be lost.

## What to expect

**Transfer 1: the second segment is lost.**

- S receives the first segment and logs `discard 1448 bytes`.
- Segments three, four and five arrive, but S is still waiting for segment two. For each one it logs `segment seq ... but expected 2449: kept out of order, ACK 2449 again`. Each of these is a *duplicate ACK*: the same acknowledgment number repeated.
- After the third one C logs `three duplicate ACKs for 2449: fast retransmit of seq 2449` and resends the missing segment immediately. S then logs four more `discard 1448 bytes` lines at the same instant: the resent segment plus the three it was holding.
- Nothing waited for a timer. The whole recovery happens in the same millisecond.

**Transfer 2: the last segment is lost.**

- S discards four segments and then sees nothing more. There is no later segment to trigger a duplicate ACK.
- C's only way to find out is its timer: at 200 ms it logs `no ACK for seq 6793 within 0.2 s: retransmitting 1448 bytes`, and S discards the segment.
- In **Simulation**, compare the time from loss to retransmission. The first recovers immediately. The second takes 200 ms.

## Change something

Open **Lose one segment**, choose `C:eth0` and set **Segment number** to 4. Click **Add to actions** and watch the first transfer again. The new loss replaces both of the lab's losses on that cable, so the second transfer now loses nothing. Only one segment follows the gap, so S sends one duplicate ACK. Fast retransmit needs three, so C waits for its 200 ms timer.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/tcp-recovery/spec.json examples/tcp-recovery/actions.json --text
```

The report has four steps. Steps 1 and 3 read `drop data segment 2 on C:eth0: armed` and `drop data segment 5 on C:eth0: armed`: they tell the network to lose that data segment once, on that cable, and send nothing themselves. Steps 2 and 4 are the two transfers. To repeat the exercise from the terminal, set the first `dropOnce` action’s `dataSegment` to 4 in `actions.json`.

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/tcp-recovery/spec.json S
```
