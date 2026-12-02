# A router as DHCP server for two LANs

One router, R1, is the default gateway of two LANs and also their DHCP server. It has one pool per LAN, named STAFF (192.168.10.0/24, 1-hour leases) and LAB (192.168.20.0/24, 10-minute leases). The pool is chosen by the interface a request arrives on: PCA1 and PCA2 are on `lan-a` and get STAFF addresses with 192.168.10.1 as gateway; PCB1 and PCB2 are on `lan-b` and get LAB addresses with 192.168.20.1. No relay is needed, because the server is the router.

```bash
node engine/bin/openpacketrouter.mjs run examples/dhcp-two-lans/spec.json examples/dhcp-two-lans/actions.json --text
```

**Look for:** the DHCP broadcast of each PC reaches only its own LAN; R1 answers with unicast; the lease times differ (3600 s on LAN A, 600 s on LAN B); PCA1 can then ping PCB1 across R1; and PCB2 asks R1's DNS service for `gateway.school.lan` using the DNS server address DHCP gave it.

**Try:** on R1, `show ip dhcp pool` and `show ip dhcp binding`; `clear ip dhcp binding *` forgets the bindings (the PCs keep their addresses until they renew). To make R1 serve one LAN and relay the other, put `ip helper-address A.B.C.D` on that LAN's interface: a relay applies only to the interface it is set on.

The `dhcp` actions are the scripted client that the Linux check compares frame for frame for the first exchange; pools per attached LAN, lease times beyond that exchange and the router doubling as server are a teaching model.
