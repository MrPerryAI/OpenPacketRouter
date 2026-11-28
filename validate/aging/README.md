# MAC address aging vs Linux kernel bridges (`ageing_time`)

Run: `validate/docker/run.sh aging`. CI step: "MAC address aging vs real Linux bridges (ageing_time, frame for frame)".

Case `aging` (`aging.json`, `aging.steps.json`): two switches with different aging times run the same steps on the engine and on kernel bridges in namespaces: pings, real waits, and snapshots of every switch's learned MAC table. `validate/tcn` and `validate/lacp` reuse this step runner.

**Compared**
- Frames per cable direction per ping (flooding versus unicast shows the table state).
- Every switch's learned MAC table at each snapshot, exactly.

**Not compared**
- The exact expiry instant: the kernel removes entries from a garbage-collection timer, so waits are placed away from an expiry.
- The run stays under 5 s because a Linux host re-probes an ARP entry 5 s after first using it (a unicast ARP pair the engine does not model); the harness pins `delay_first_probe_time` high on every interface.
- Static entries and per-port learning limits.
