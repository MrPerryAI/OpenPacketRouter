# Choose the link for an IPv6 default route

**Course:** SRWE, Switching, Routing and Wireless Essentials. **Topic:** IPv6 static routing. **Time:** about 10 minutes.

Explain why a link-local next hop needs an exit interface.

Task list:

- Identify address formats, including IPv6, IPv4, MAC.
- Explain the purpose and properties of routing, including IGP vs. EGP, static vs. dynamic, next hop, interpret routing tables and how they pertain to path selection, convergence (steady state).

## The network

Both PCs have IPv6 addresses. Neither PC has a route beyond its own subnet.

| Device | Model | Role |
|---|---|---|
| R1 | R2 | IPv6 router |
| PC1 | PC | First subnet PC |
| PC2 | PC | Second subnet PC |

Cables:

- PC1:FastEthernet0 to R1:GigabitEthernet0/0
- PC2:FastEthernet0 to R1:GigabitEthernet0/1

## Start

In Studio, choose **Choose the link for an IPv6 default route** in the Lab list, or open `examples/srwe-18-ipv6-link-local/srwe-18-ipv6-link-local.opr` with Open project. Every device is cabled and configured, but the network has faults you must find.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/srwe-18-ipv6-link-local/spec.json DEVICE
```

## Tasks

1. **Identify the neighbor.** On R1 use `show ipv6 interface brief`. Find the fe80:: address on Gi0/0 facing PC1. How does it differ from the global address?
2. **Try the address alone.** In PC1 configuration mode try `ipv6 route ::/0 fe80::ff:fe00:1`. The same address could exist on another link. Read the refusal and identify PC1's local port.
3. **Supply the exit.** Insert FastEthernet0 before the next hop. Repeat on PC2 using the link-local address of Gi0/1. Check each default in `show ipv6 route`, then from PC1 ping PC2 at 2001:db8:60:2::10.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
PC1> enable
PC1> show ipv6 route
```

You should see: The default names PC1's exit and R1's address.

```text
Legend: C = connected network, S = static route

C  2001:db8:60:1::/64 on FastEthernet0 (directly connected)
S  ::/0 via fe80::ff:fe00:1, out FastEthernet0
```

```console
PC2> enable
PC2> show ipv6 route
```

You should see: The reply leaves through the second link.

```text
Legend: C = connected network, S = static route

C  2001:db8:60:2::/64 on FastEthernet0 (directly connected)
S  ::/0 via fe80::ff:fe00:2, out FastEthernet0
```

```console
PC1> ping 2001:db8:60:2::10
```

You should see: PC2 replies across R1.

## If a check fails

- Use the router's address on the near link and the PC's own port name.

## The fixes

The faults and the fix for every device are in [answer.cfg](../../examples/srwe-18-ipv6-link-local/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- Remove the route with the same command prefixed by `no`. Which subnet can PC1 still reach?
