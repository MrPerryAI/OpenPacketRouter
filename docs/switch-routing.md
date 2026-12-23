# Switch and router settings

## Find the device on the other end of a cable

Switches start with LLDP off. Enter `lldp run` on each switch, then use
`show lldp neighbors`. Add `detail` for IDs, capabilities and the system
description. The first announcement takes a second. The normal interval is
30 seconds and entries last 120 seconds.

On a physical switch port, `no lldp transmit` stops announcements and
`no lldp receive` stops learning. Use `lldp transmit` or `lldp receive`
to restore that direction. An existing project with `lldp forward` still
passes frames through the switch. That setting alone does not start LLDP.

## Carry an untagged VLAN on a router link

On the switch trunk, set `switchport trunk native vlan 10`. On the router,
use the matching subinterface number.

```
interface eth0.10
 encapsulation dot1q 10 native
 ip address 10.0.10.1 255.255.255.0
```

Only one subinterface on that cable can be native. Use
`encapsulation dot1q 10` to send tagged frames again. Leave the physical
interface unnumbered when the native subinterface handles untagged traffic.

## OSPF paths and areas

Under `router ospf 1`, use `maximum-paths 2` to install up to two
equal-cost next hops per prefix. The range is 1 to 32 and the default is 4.
`show ip route` lists the installed paths. `show ip ospf route` shows
the paths OSPF computed. Forwarding uses the source and destination IPs,
protocol and TCP or UDP ports so packets of a flow use the same path while
the set of paths stays the same.

Use `area 1 stub` on all routers in area 1 to keep external routes out.
The area border router supplies a default route. For a totally stubby
area use `area 1 stub no-summary` on the border router. Other routers in
the area still use `area 1 stub`. Area 0 is the backbone and cannot be stub.

| Method | Under router ospf | On each link |
| --- | --- | --- |
| Plain | `area 1 authentication` | `ip ospf authentication-key example` |
| MD5 | `area 1 authentication message-digest` | `ip ospf message-digest-key 1 md5 example` |

To override the area method on one interface, use `ip ospf authentication`,
`ip ospf authentication message-digest` or `ip ospf authentication null`.
Use `no ip ospf authentication` to inherit again. Match methods, key IDs
and keys on both ends. Use up to 8 printable ASCII characters without
spaces for plain keys or 16 for MD5. Use practice keys only. The project
and running configuration include the keys. Check `show ip ospf neighbor`
and the log if an adjacency fails.

## Protect the spanning tree

On a link where the switch expects BPDUs, `spanning-tree guard loop`
keeps the port blocked if the BPDUs stop while the cable stays up.
`show spanning-tree` shows the role as `loop-inconsistent`. The port
recovers when BPDUs return. On a downstream link,
`spanning-tree guard root` prevents a switch there from taking over as
root. Choose one guard per port. Use `no spanning-tree guard` to remove it.

## Check NAT and DHCP

Use `ip nat translation udp-timeout 60` to expire an idle UDP flow after
60 seconds. The same command accepts `tcp-timeout`, `icmp-timeout`,
`dns-timeout` for UDP port 53, `syn-timeout` for opening TCP connections
and `finrst-timeout` for closing connections. The more specific timer
takes precedence. Use `ip nat translation timeout 600` for dynamic address
mappings without overload. Static mappings stay in place. Prefix a command
with `no` and omit the seconds to restore its default. Check the remaining
time with `show ip nat translations`.

On a DHCP server, `show ip dhcp conflict` lists addresses already in use
or declined by clients and the time the server detected each conflict.
The server skips these addresses. The simulator checks active addresses
on the wired LAN without sending extra ping packets.

VTP, MST, PPP authentication and QoS are outside this simulator's scope.
