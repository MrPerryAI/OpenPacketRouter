# IPv6 autoconfiguration

**What it shows:** how a host gets an IPv6 address and a default gateway with nothing typed on it: the router announces a network, and the host builds its own address inside it.

**The network:** router R sits between a LAN and C. A and B are hosts on the LAN (2001:db8:1::/64) behind a switch. C is on 2001:db8:2::/64 and has a static route back to the LAN. R is set to advertise 2001:db8:1::/64 on the LAN. A and B are set to listen for advertisements.

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

On **R**, look at what it announces:

```console
R> enable
R> show running-config
R> show ipv6 nd
```

- `ipv6 nd prefix 2001:db8:1::/64` on eth0 is the whole announcement. Without it, R stays silent.
- `show ipv6 nd`: one row per interface that announces, with the network and its timers (`default` means R uses the standard value).

Advance the clock with **+10 s**, then check what **A** learned:

```console
A> enable
A> show running-config
A> show ipv6 route
A> show ipv6 autoconfig
A> show ipv6 neighbors
A> ping 2001:db8:2::c
```

- `show running-config`: the only IPv6 line is `ipv6 address autoconfig`. No address was typed.
- `show ipv6 route`: a connected route for the LAN, and a default route marked `A` (learned from an advertisement). Its next hop is R's *link-local* address (it starts with fe80::), not the 2001:db8 one.
- `show ipv6 autoconfig`: the address A built and the gateway it chose, in one place.
- `show ipv6 neighbors`: R's link-local address with its hardware address.
- `ping`: the reply from C comes back, so the default route works.

## What to expect

- A and B each build an address from the announced network plus a value derived from their own hardware address. That is why their addresses end in `ff:fe00:1` and `ff:fe00:2`: you get a different address on every host without anyone choosing one.
- The default gateway is a link-local address. It does not depend on which global network is in use.
- C has no autoconfiguration: it uses typed addresses and a static route. Both ways of configuring a host live side by side.

## Change something

Stop R from acting as a gateway while still announcing the network. On R:

```text
enable
configure terminal
interface eth0
ipv6 nd router-lifetime 0
ipv6 nd interval 5
end
```

Click **+10 s** to give R time to send another router advertisement, then check three things on A:

- `show ipv6 route` on A lists only `2001:db8:1::/64 (directly connected)`. There is no default route.
- `show ipv6 autoconfig` still lists A's own address `2001:db8:1::ff:fe00:1/64`, with Gateways `none yet`. The router still announces the network, so the host still builds an address from it. Only the gateway is withheld.
- `ping 2001:db8:2::c` on A fails at once with "no route": A has nowhere to send traffic for a network that is not on its own LAN.

A lifetime of 0 tells hosts "build an address from this network, but do not use me as a gateway". Put the lifetime back (`ipv6 nd router-lifetime 1800` on R's eth0) and look for the default route after the next advertisement.

Or remove the announcement entirely: `no ipv6 nd` on R's eth0. Without advertisements, a host coming online cannot build an address or learn a default route.

Or give A a typed address instead: on A, `interface eth0`, `ipv6 address 2001:db8:1::50/64`, then `no ipv6 address autoconfig`. A can reach R on the LAN, but with no default route it cannot reach C.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/ipv6-autoconfig/spec.json examples/ipv6-autoconfig/actions.json --text
```

`--text` prints what every device did, step by step. The first step shows the whole story in about four milliseconds per host: the host asks "is there a router here?", R answers with the network, and the host reports the address it built.

For machine-readable console output, use `show ipv6 autoconfig | json`.

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/ipv6-autoconfig/spec.json DEVICE
```
