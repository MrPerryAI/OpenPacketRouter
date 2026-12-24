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
2. Feeds it to `uci batch` in the container, with empty `/etc/config/network`, `dhcp` and `firewall` files.
3. Reads it back with `uci show network`, `uci show dhcp` and `uci show firewall`.
4. Compares with the spec.

## Compared

- Every interface's address and mask (static), or `proto=dhcp` with no static address for DHCP clients.
- Every static route: target, mask, gateway.
- IPv6: `ip6addr` lists and `route6` sections.
- IPv6 router advertisements: a router with `ipv6UnicastRouting` or explicit `ra` settings gets an odhcpd `dhcp` section per interface (`ra server`, router lifetime, minimum and maximum interval); a `slaac` interface becomes an advertisement-only `dhcpv6` interface (`reqaddress none`, `reqprefix no`). The prefix's valid and preferred lifetimes have no UCI option and are named on stderr. The harness covers `ipv6-ra` and `ipv6-connected`.
- Bridge VLAN sections where the device has VLANs.
- DHCP server pools on a local subnet (`dhcp` sections): interface, start offset, limit, lease time. The sections must be exactly the ranges left after the excluded addresses and the router's own: none missing, none extra. A pool with no address left fails. A pool for a remote subnet (served via relay) has no section and is skipped, as is a subnet's second pool, which the server never uses. DHCP options are not compared.
- NAT (`firewall`): the inside and outside zones with their networks, `masq` and `masq_src` for overload, and one `redirect` per static entry (outside address, inside address, protocol, ports).

## Not compared

- No kernel configuration is applied and netifd is not started; nothing here checks frames or actual traffic. This proves OpenWrt accepts and stores the configuration, not that it forwards correctly.
- ACLs (not rendered for OpenWrt), that fw4 turns the zones and redirects into the engine's nftables rules (fw4 is not run), wireless and other UCI files.
- Switches with no addresses, routes or VLANs are skipped.

Output: a line per device (`ok` or the difference), printed to the log and as annotations in CI. No `results.md` is written.
