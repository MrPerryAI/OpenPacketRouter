# OpenWrt rendering applied by real `uci`

Checks that the device CLI's OpenWrt output is accepted by a real OpenWrt and stored exactly as the spec says.

## Run it

```
python3 validate/openwrt/run_openwrt.py
```

CI step: **Device CLI's OpenWrt rendering applied by real OpenWrt uci (official rootfs container), read back**. It needs Docker and runs directly on the CI runner; there is no `validate/docker/run.sh` target, because it starts its own container (`openwrt/rootfs:x86_64-23.05.5`, override with `OPENWRT_IMAGE`). It does not need the privileged image or root.

## What it does

For every device of every example lab that has addresses or static routes:

1. Renders the UCI batch: `node cli/bin/opr-cli.mjs SPEC DEVICE --render openwrt`.
2. Feeds it to `uci batch` in the container, with an empty `/etc/config/network`.
3. Reads it back with `uci show network`.
4. Compares with the spec.

## Compared

- Every interface's address and mask (static), or `proto=dhcp` with no static address for DHCP clients.
- Every static route: target, mask, gateway.
- IPv6: `ip6addr` lists and `route6` sections.
- Bridge VLAN sections where the device has VLANs.

## Not compared

- No kernel configuration is applied and netifd is not started; nothing here checks frames or actual traffic. This proves OpenWrt accepts and stores the configuration, not that it forwards correctly.
- Firewall, wireless, DHCP server and other UCI files.
- Switches with no addresses, routes or VLANs are skipped.

Output: a line per device (`ok` or the difference), printed to the log and as annotations in CI. No `results.md` is written.
