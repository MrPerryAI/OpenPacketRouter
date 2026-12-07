# Student guides for the example labs

Choose a lab in Studio to see what to try and what to look for. To run a lab from a shell, open its Markdown guide below and follow **Run it from a terminal** from the repository root. Studio hides that section and any **For developers** sections. Find the lab files in [examples/](../../examples/), the file format in [spec-format.md](../spec-format.md), and console commands in [cli-reference.md](../cli-reference.md).

| Guide | In one line |
|---|---|
| [Switch ring with no spanning tree](loop-no-stp.md) | What happens when switches are cabled in a circle and nothing stops frames going round it. |
| [Switch ring with spanning tree](loop-with-stp.md) | How spanning tree breaks a loop: it picks a root switch and blocks exactly enough ports to leave a tree. |
| [Spanning tree topology change](stp-topology-change.md) | What a switch does when a cable fails: it announces the change and shortens how long it remembers addresses. |
| [Spanning tree guards: BPDU guard and root guard](stp-guards.md) | How a switch refuses a better root from a customer port (root guard) and shuts a port where a rogue switch is plugged in (BPDU guard). |
| [PVST+ load sharing](pvst-load-sharing.md) | Per-VLAN spanning tree: each VLAN gets its own root and blocked port, so every uplink of a trunk triangle carries traffic (teaching model). |
| [Rapid spanning tree: fast failover](rstp-fast-failover.md) | How rapid spanning tree replaces a failed link in a moment, using a blocked alternate port, with no timers. |
| [MAC address aging](mac-aging.md) | A switch forgets a host that has been silent for the aging time, and floods traffic to it until it learns again. |
| [Device security](device-security.md) | Protect the switch and router consoles, set up SSH, and test what survives a reload. |
| [Port security](port-security.md) | A switch port that accepts only a limited number of source MAC addresses; the others are dropped and counted. |
| [Storm control](storm-control.md) | A switch port that rate-limits broadcasts: a burst gets only its first frames through and the rest are dropped. |
| [A lossy, slow cable](link-loss.md) | A cable with 40 ms delay whose one end drops every second frame: pings time out and the drops are counted. |
| [DHCP snooping](dhcp-snooping.md) | A switch accepts DHCP server messages only from its trusted port, so a rogue DHCP server is ignored. |
| [Two VLANs across a trunk](vlans.md) | How VLANs split one switch network into separate broadcast domains, and how one trunk cable carries several of them. |
| [LACP port-channel](lacp-channel.md) | Several cables between two switches behaving as one fat link, negotiated with LACP. |
| [Router on a stick](intervlan-roas.md) | One router, one cable, several VLANs: the router has a subinterface per VLAN and routes between them. |
| [Layer 3 switch](l3-switch.md) | A switch that routes: virtual interfaces (SVIs) act as the gateways for each VLAN. |
| [Two LANs, a router and DNS](routed-lan-dns.md) | The basics of routing: ARP for the gateway, forwarding between subnets, traceroute, and DNS. |
| [DHCP on the same LAN, then a router](dhcp-router.md) | A host with no address gets one automatically, then uses the router DHCP told it about. |
| [DHCP through a relay](dhcp-relay.md) | Why a router does not forward DHCP broadcasts, and how a relay hands them to a server on another network. |
| [DHCP, then DNS, then a web page by name](dhcp-dns-web.md) | The chain a client follows to open a page by name: DHCP gives an address and a DNS server, a real DNS query answers the name, then the connection. |
| [A router as DHCP server for two LANs](dhcp-two-lans.md) | One router serving two LANs with one pool each, chosen by the interface a request arrives on. |
| [A 1 Mbit bottleneck](bottleneck.md) | What happens when a fast sender meets a slow link with a small queue: frames get dropped. |
| [TCP across a router](tcp.md) | The TCP handshake, an echo, a clean close, and what a refused port and a silent host look like. |
| [OSPF with three areas](ospf-areas.md) | How OSPF splits a network into areas, how ABRs pass summaries between areas. |
| [OSPF external routes](ospf-external.md) | How an ASBR brings a connected LAN and a static route into OSPF, and how E1 and E2 count cost. |
| [TCP loss recovery](tcp-recovery.md) | A lost segment is recovered by fast retransmit (three duplicate ACKs) or, when it is the last one, by the 200 ms timer. |
| [IPv6 autoconfiguration](ipv6-autoconfig.md) | A router announces a network; hosts build their own addresses and default route from it. |
| [IPv6 basics](ipv6-basics.md) | IPv6 addresses, neighbor discovery instead of ARP, ping, and a static route. |
| [RIP on a chain of routers](rip-chain.md) | How routers learn routes from each other with RIPv2, and how a cut cable poisons them. |
| [EIGRP: a backup path ready before the failure](eigrp-failover.md) | How EIGRP keeps a feasible successor and switches to it with no query when the main path fails. |
| [BGP: the shorter AS path wins](bgp-paths.md) | How eBGP routers pick the shortest AS path and fall back when a cable fails. |
| [Redistribution between EIGRP and OSPF](eigrp-ospf-border.md) | How a border router carries routes between two routing protocols. |
| [Count to infinity](count-to-infinity.md) | After a cable is cut, an outdated RIP route keeps circulating through three routers. |
| [Access lists on a router](acl-lab.md) | Filtering traffic with ordered permit/deny rules on an interface, and what a denied sender is told. |
| [NAT on a router](nat-lab.md) | Private addresses sharing one public address (overload), a fixed 1:1 mapping, and a port forward. |
| [VRRP gateway](vrrp-gateway.md) | Two routers sharing a virtual gateway address: cut the master's cable and the backup takes over. |
| [Syslog and NTP services](services-lab.md) | A server with a log receiver and a time server, and a client using both. |
| [RIPng on a chain of routers](ripng-chain.md) | RIP for IPv6: routers learn prefixes, a cut cable makes a route unreachable, and restoring it brings it back. |
| [LLDP neighbors](lldp-neighbors.md) | Devices in a line learn their direct neighbors with LLDP; a cut cable removes the neighbor at once. |
| [Port mirroring (SPAN)](span-mirror.md) | A switch copies one port's traffic to a monitor port so a sniffer sees it. |
| [Cables](cables-lab.md) | Straight vs crossover, what a wrong cable does, and a fiber uplink. |
| [Serial WAN](serial-wan.md) | Two routers over a serial line: clock rate, HDLC/PPP, OSPF, a console cable. |
| [Switch front panel](switch-hardware.md) | Read port states and configure a range of ports on a 24-port switch. |
| [Voice VLAN: an IP phone with a PC behind it](voice-vlan.md) | One switch port, two VLANs: the phone learns its voice VLAN from CDP and is tagged, the PC behind it is untagged. |
