# TCP loss recovery

**What it shows:** what TCP does when a segment is lost. There are two ways it notices and recovers, and which one happens depends on *where* in the transfer the loss is.

**The network:** C and S are joined through a switch. C sends 7240 bytes to a discard service on S (port 9). That is five full segments of 1448 bytes. The `dropOnce` action in `actions.json` makes the network lose one chosen segment, once.

## Run it

```bash
node engine/bin/openpacketrouter.mjs run examples/tcp-recovery/spec.json examples/tcp-recovery/actions.json --text
```

The report has four steps. Steps 1 and 3 read `drop data segment 2 on C:eth0: armed` and `drop data segment 5 on C:eth0: armed`: they tell the network to lose that data segment once, on that cable, and send nothing themselves. Steps 2 and 4 are the two transfers.

## Try it on a device console

Open a console with `node cli/bin/opr-cli.mjs examples/tcp-recovery/spec.json S`, or use the Studio. The console shows configuration; the loss and the recovery happen while a run's clock advances, so use the run command for those.

```console
S> enable
S> show running-config
```

- `show running-config` on S: the address on `eth0` and the discard service on port 9 that C sends to. Nothing here mentions loss; the loss is added by the `dropOnce` action in `actions.json`, not by any device.

## What to expect

**Transfer 1: the second segment is lost.**

- S receives the first segment and logs `discard 1448 bytes`.
- Segments three, four and five arrive, but S is still waiting for segment two. For each one it logs `segment seq ... but expected 2449: kept out of order, ACK 2449 again`. Each of these is a *duplicate ACK*: the same acknowledgment number repeated.
- After the third one C logs `three duplicate ACKs for 2449: fast retransmit of seq 2449` and resends the missing segment immediately. S then logs four more `discard 1448 bytes` lines at the same instant: the resent segment plus the three it was holding.
- Nothing waited for a timer. The whole recovery happens in the same millisecond.

**Transfer 2: the last segment is lost.**

- S discards four segments and then sees nothing more. There is no later segment to trigger a duplicate ACK.
- C's only way to find out is its timer: at 200 ms it logs `no ACK for seq 6793 within 0.2 s: retransmitting 1448 bytes`, and S discards the segment.
- Compare the times in the two reports: the first recovers at 0 ms, the second at 200 ms.

## Change something

In `actions.json` change the `dataSegment` of the first `dropOnce` from 2 to 4. Run again. Only one segment sits behind the gap, so S sends just one duplicate ACK, not three, and fast retransmit never triggers. Recovery now waits for the 200 ms timer, like transfer 2. Fast retransmit needs at least three segments after the lost one.
