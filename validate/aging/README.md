# MAC address aging vs Linux kernel bridges (`ageing_time`)

Run: `validate/docker/run.sh aging`. CI step: "MAC address aging vs real Linux bridges (ageing_time, frame for frame)".

Case `aging` (`aging.json`, `aging.steps.json`): two switches with different aging times run the same steps on the engine and on kernel bridges in namespaces: pings, real waits, and snapshots of every switch's learned MAC table. `validate/tcn` and `validate/lacp` reuse this step runner; they set `delay_first_probe_time` high on both sides (`PIN_PROBE`), because their steps were not placed around ARP checks.

Five seconds after the first ping C checks A's ARP entry. The second ping's window is 2 s long (`settle`), so that check falls inside it and its frames are compared.

**Compared**
- Frames per cable direction per ping (flooding versus unicast shows the table state).
- Every switch's learned MAC table at each snapshot, exactly.

**Not compared**
- The exact expiry instant: the kernel removes entries from a garbage-collection timer, so waits are placed away from an expiry.
- The instant an ARP entry stops being reachable: the kernel draws it from 15 to 45 s, the engine uses 30, and no step uses an entry 10 to 45 s after it was confirmed.
- Static entries and per-port learning limits.
