# DHCP snooping (server-message filtering) vs Linux nftables, bridge family

Run: `python3 validate/dhcp-snooping/run_kernel_snoop.py` as root in a privileged Linux container. CI step: "DHCP snooping vs Linux nftables (rogue server dropped on untrusted ports, frame for frame)".

Linux has no DHCP snooping feature, so the reference is the netfilter mechanism that does the one job the engine models: on each untrusted port a bridge-family prerouting rule drops DHCP server messages (UDP source port 67, destination port 68) before the bridge sees them, with a counter per port. The servers are dnsmasq and the clients busybox udhcpc, as in `validate/dhcp`. Case `snoop` (`snoop.json`, `snoop.actions.json`): a rogue server on an untrusted port answers every DISCOVER and none of its offers may reach a client.

**Compared**
- Every client's result, the frames on every cable direction, and each port's drop count.

**Not compared (and not validatable against Linux)**
- The binding table, dynamic ARP inspection and IP source guard.
- DHCP rate limiting and option 82.
