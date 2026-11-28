# Spanning-tree topology change notices vs Linux kernel bridges

Run: `validate/docker/run.sh tcn`. CI step: "STP topology change notices vs real Linux bridges (flags, aging, MAC tables)".

Case `ring` (`ring.json`, `tcn.steps.json`): four STP bridges in a ring (hello 1 s, max-age 6 s, forward delay 4 s, MAC aging 20 s) run the same timed steps on the engine and on kernel bridges: waits, a cable cut, pings, a leaf-port flap. It reuses the step runner of `validate/aging`.

**Compared**
- Per bridge: the `topology_change` flag, `topology_change_detected`, and the MAC aging time in force (the kernel cuts it to twice the forward delay while the flag is set).
- Each switch's learned MAC table.
- The kinds of BPDU each cable direction carried in a window (config, config+TC, config+TCA, config+TC+TCA, TCN).
- Frame counts per cable direction for pings, leaving out spanning-tree frames, so flooding after the fast aging is checked.

**Not compared**
- Windows that end in the middle of a reconvergence are reported as `"bpdus": "mark"` and not compared: whether an acknowledgment carries the TC flag too depends on which hello slot it lands in.
- Exact BPDU send times (only the sets of kinds per window). The kernel starts half a second after a jiffies-second boundary and the engine models `round_jiffies` (`jiffyHolds = 0.5`); snapshots sit on plateaus.
- Only this one four-bridge ring.
