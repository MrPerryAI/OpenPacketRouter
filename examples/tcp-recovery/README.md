# TCP loss recovery

C sends 7240 bytes (five segments) to a discard service on S through a switch, twice. The first time the second segment is lost on the way (the `dropOnce` action): S answers each later segment with a duplicate ACK, and after the third C resends the missing one at once. The second time the last segment is lost: nothing comes after it, so there are no duplicate ACKs and C has to wait for its 200 ms retransmission timer.

```bash
node engine/bin/openpacketrouter.mjs run examples/tcp-recovery/spec.json examples/tcp-recovery/actions.json --text
```

The student guide is [docs/labs/tcp-recovery.md](../../docs/labs/tcp-recovery.md). Fast retransmit is validated against the Linux kernel's TCP in `validate/tcp` (case `tcp-fastrx`).
