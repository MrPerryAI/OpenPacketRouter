# RSTP vs mstpd (CI only)

Run: `sudo python3 validate/rstp/run_kernel_rstp.py` on a Linux host with mstpd and `mstpctl` (never sudo on a Mac). Not part of `validate/docker/run.sh`.

Linux hands spanning tree to the userspace daemon mstpd (`stp_state 2`) only in the initial network namespace, so these bridges live there, joined by veth pairs; an unattached veth end stands for a host. The job is a separate workflow, `.github/workflows/rstp.yml` ("RSTP vs mstpd"): it builds mstpd from a pinned commit on the runner and is **path-filtered** (it runs on pull requests only when `validate/rstp/**`, `engine/src/**`, `engine/tools/run_rstp.mjs` or the workflow change; it runs on every push to main). It does not run in `ci.yml`, so a green `ci.yml` says nothing about RSTP on a pull request that touches none of those paths.

Case `tri` (`tri.json`, `tri.steps.json`): waits, cable cuts and returns on a triangle of bridges. `--explore SPEC.json SECONDS [cut|restore SW:port AT]...` prints a timeline for investigating.

**Compared**
- Snapshots of every bridge: root, root port, path cost, and per port role, state and edge flag (from `mstpctl`).
- The kinds of BPDU (flags bytes) each cable direction sent in a window.

**Not compared**
- BPDU send times: snapshots and windows sit on plateaus, away from the daemon's one-second ticks.
- Hosts do not run traffic (no pings, no per-cable data frame counts).
- Only the one triangle; no MSTP, no per-VLAN trees, no mixed STP/RSTP bridges.
