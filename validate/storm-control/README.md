# Storm control vs Linux `tc ... police` on bridge ports

Run: `python3 validate/storm-control/run_kernel_storm.py` as root in a privileged Linux container. CI step: "Storm control vs real Linux (tc police on bridge ports, frame for frame)".

For each limited port the harness adds an ingress qdisc and a flower filter (destination `ff:ff:ff:ff:ff:ff`) with `action police rate R burst B conform-exceed drop`; tc ingress runs before the bridge sees the frame. Case `storm` (`storm.json`, `storm.actions.json`): UDP broadcast bursts of different counts and sizes from hosts A and B, pings and waits.

**Compared**
- Every result, the frames sent on every cable direction, and the frames each policer dropped (the action's own drop counter).
- Byte accounting: Linux counts a policed frame without its 14-byte Ethernet header at ingress and the engine's `Police` does the same.

**Not compared**
- Multicast and unknown-unicast limits: only broadcast is validated, because the engine's hosts do not originate multicast traffic that could be policed.
- Percentage-based thresholds or a shutdown/trap action (tc only drops).
