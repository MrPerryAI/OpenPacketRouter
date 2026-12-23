# Port security vs Linux (nftables, bridge family)

Run: `python3 validate/portsec/run_kernel_portsec.py` as root in a privileged Linux container. CI step: "Port security vs real Linux (nftables bridge sets, frame for frame)".

Linux bridges have no "maximum MACs per port" setting, so the reference is the netfilter mechanism that does the same job: per limited port a dynamic nftables set of source MACs (`size N`) and three rules in a bridge-family prerouting chain (accept a secured address, add a new one while the set has room, drop and count everything else).

Case `portsec` (`portsec.json`, `portsec.steps.json`): pings between hosts, with flushes and snapshots between groups. `delay_first_probe_time` is set high on both sides, because the steps were not placed around ARP checks.

**Compared**
- Ping results and frames per cable direction.
- After each group: which hosts' addresses each limited port secured, and how many frames it dropped (the nft counter).

**Not compared**
- The `shutdown` violation action: a netfilter rule cannot take a port down, so it is covered only by the engine's own tests (`engine/test`).
- Sticky/persistent addresses and aging of secured addresses; violation logging.
- Dropped-frame counts are the nft counter, not any Linux "violation" counter (Linux has none).
