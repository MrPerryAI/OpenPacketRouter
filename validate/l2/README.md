# Layer 2 (spanning tree and VLANs) vs Linux kernel bridges

Run: `validate/docker/run.sh l2` (privileged Linux container; on a Mac never with sudo on the host). In CI it is the step "Engine L2 (STP + VLANs) vs real Linux" in `.github/workflows/ci.yml`.

Cases: `stp-ring` and `stp-tiebreak` (spanning tree, with their `*.steps.json`), `vlan-trunk`, `vlan-native` and `vlan-native-pruned` (with `*.actions.json`).

**Compared**
- Spanning tree: after convergence, after a cable is cut and after it is restored: the root bridge, root path cost, and per port the state, designated root/cost/bridge/port and the derived role (root, designated, blocked), read from the kernel's sysfs; plus ping reachability.
- VLANs: the same actions on the engine and on bridges with `vlan_filtering 1` (access ports `pvid untagged`, trunks tagged, native VID); every result and the frame counts per cable direction.

**Not compared**
- BPDU timing and the BPDUs themselves (the kernel's hello timers are not frame-deterministic). Topology change BPDUs are checked in `validate/tcn`, RSTP in `validate/rstp`.
- Anything on the Layer 3 side of a switch beyond what the actions ping.
