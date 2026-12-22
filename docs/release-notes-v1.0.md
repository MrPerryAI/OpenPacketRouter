# OpenPacketRouter v1.0 release notes (draft)

*Draft kept by the lead. It is not a release: no tag, npm package or GitHub release exists. The owner decides when v1.0 ships.*

OpenPacketRouter is a free, CLI-first network simulator for teaching, a Packet Tracer alternative under Apache-2.0.
What sets it apart is that every protocol it models is checked frame for frame against real Linux software in CI. That
means kernel bridges and routing, FRRouting, dnsmasq, keepalived, lldpd, mstpd, nftables and `tc`. If the engine and Linux disagree on
one frame, one counter or one table row, the check fails.

Get started with the [README quick start](../README.md). The full list of changes is in [CHANGELOG.md](../CHANGELOG.md).

## What you can do with it

- **Build a network** as a JSON or YAML spec, or draw it in the browser Studio. Run actions on it (ping, traceroute,
  DHCP, TCP, cable cuts) and get every frame on every cable.
- **Configure devices from a console** with our own CLI: modes, `?` and Tab help, `show … | json`, and a running config
  that round-trips. The same configuration can be rendered for Linux, FRRouting and OpenWrt, and CI proves that those
  real systems end up with the engine's tables.
- **Teach with ready labs** in `examples/`. Each one has a student guide with commands to try and what to expect.

## Validated features

| Area | Features | Linux reference |
|---|---|---|
| Switching | STP (with BPDU guard and root guard), TCN, RSTP, VLANs and trunks, MAC aging, LACP, LLDP, port security, storm control, DHCP snooping, SPAN | kernel bridge, mstpd, bonding, lldpd, nftables, `tc police`, `tc mirred` |
| Links | capacity, queues and drops, delay, deterministic loss, broadcast storm math | `tbf`, `netem`, kernel bridges |
| IPv4 | ARP, ICMP, static routes, inter-VLAN routing, ACLs, NAT | kernel, nftables, conntrack |
| Services | DHCP and DHCP relay, TCP (retransmission, fast retransmit, receive window, FIN retransmission on close), HTTP GET, syslog, NTP | dnsmasq, udhcpc, Linux sockets, util-linux `logger`, `ntpdate` |
| Routing | RIPv2, RIPng, OSPFv2 (several areas, ABRs, area ranges, redistribution), VRRP first-hop redundancy | FRRouting ripd, ripngd, ospfd, keepalived |
| IPv6 | global addresses, neighbor discovery, ICMPv6 echo, static routes, router advertisements, SLAAC and duplicate address detection | kernel, radvd |

## Not validatable, so not built

Some features have no faithful Linux reference. They are recorded in `docs/STATUS.md` and left out on purpose rather than
built unchecked:

- DHCP snooping's binding table, dynamic ARP inspection and IP source guard.
- Random link loss. Only deterministic loss patterns (every probability 0% or 100%) can match `netem` frame for frame.

## Known limits

- IPv6: static routes can use a link-local next hop with an exit interface. No MLD yet; router advertisements leave out the start-up burst, interval jitter,
  expiring lifetimes and DHCPv6 flags. The validator turns these off in Linux or waits them out,
  so they are not part of the comparison.
- OpenWrt backend: real `uci` accepts and stores the rendered IPv4 and IPv6 addresses, static and default routes, bridge VLANs,
  DHCP pools and NAT (zones, masquerade, static redirects). netifd is not booted and fw4 is not run, so this proves the stored
  configuration, not OpenWrt's forwarding. ACLs are not rendered for OpenWrt yet.

## Still open for v1.0

The checklist in `docs/STATUS.md` is the source of truth. At the time of writing these items are still open: BGP basics and the FRR backend proof for the protocols that are still landing.
OSPFv3 is planned for after v1.0 (RIPng covers IPv6 dynamic routing).

## Later, not in v1.0

The research ideas in `docs/vision.md` (mixed detail levels, device handoff, git-style state, quirk layers), vendor images
and wireless.
