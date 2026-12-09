# Route between two IPv6 subnets

**Course:** ITN, Introduction to Networks. **Topic:** IPv6 addressing. **Time:** about 25 minutes.

Use two IPv6 prefixes and host default routes to carry traffic between the PCs.

Task list:

- Identify address formats, including IPv6, IPv4, MAC.
- Explain the purpose and properties of routing, including IGP vs. EGP, static vs. dynamic, next hop, interpret routing tables and how they pertain to path selection, convergence (steady state).

## The network

A training room has two PCs for an IPv6 routing exercise. Each PC is cabled directly to a different Ethernet port on R1.

| Device | Model | Role |
|---|---|---|
| R1 | R2 | IPv6 router |
| PC1 | PC | First subnet PC |
| PC2 | PC | Second subnet PC |

Cables:

- PC1:FastEthernet0 to R1:GigabitEthernet0/0
- PC2:FastEthernet0 to R1:GigabitEthernet0/1

Addressing plan:

| Device | Interface | IPv6 address | Default next hop |
|---|---|---|---|
| R1 | GigabitEthernet0/0 | 2001:db8:60:1::1/64 |  |
| R1 | GigabitEthernet0/1 | 2001:db8:60:2::1/64 |  |
| PC1 | FastEthernet0 | 2001:db8:60:1::10/64 | 2001:db8:60:1::1 |
| PC2 | FastEthernet0 | 2001:db8:60:2::10/64 | 2001:db8:60:2::1 |

## Start

In Studio, choose **Route between two IPv6 subnets** in the Lab list, or open `examples/itn-06-ipv6-addressing/itn-06-ipv6-addressing.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/itn-06-ipv6-addressing/spec.json DEVICE
```

## Tasks

1. **Configure the IPv6 addresses.** Apply the /64 addresses from the plan with `ipv6 address` and bring up both router interfaces.
2. **Read the link-local addresses.** Use `show ipv6 interface brief` on R1 and each PC. Identify each interface's automatically assigned link-local address by its fe80:: prefix and compare it with the configured address.
3. **Set a default route on each PC.** Add an IPv6 route for ::/0 on each PC. Use the address of R1 on that PC's link as the next hop, as listed in the plan.
   Hint: `ipv6 route` takes a destination prefix and a next-hop address.
4. **Test local and routed traffic.** Use `ping` with an IPv6 destination to test the local router from PC1, then test PC2 from PC1.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
R1> enable
R1> show ipv6 interface brief
```

You should see: Each cabled port is up and lists its link-local and configured IPv6 addresses.

```text
Gi0/0 [up]
  link-local fe80::ff:fe00:1
  2001:db8:60:1::1/64
Gi0/1 [up]
  link-local fe80::ff:fe00:2
  2001:db8:60:2::1/64
```

```console
PC1> enable
PC1> show ipv6 route
```

You should see: PC1 has a static IPv6 default route through R1.

```text
Legend: C = connected network, S = static route

C  2001:db8:60:1::/64 on FastEthernet0 (directly connected)
S  ::/0 via 2001:db8:60:1::1, out FastEthernet0
```

```console
PC1> ping 2001:db8:60:1::1
```

You should see: R1 replies from the address on PC1's link.

```console
PC1> ping 2001:db8:60:2::10
```

You should see: PC2 answers from the other IPv6 subnet.

## If a check fails

- If the local ping fails, check that PC1 and its router interface share the first /64 and that R1's port is up.
- If the local ping works but the remote ping fails, check the ::/0 route on both PCs.

## The finished configuration

The answer for every device is in [answer.cfg](../../examples/itn-06-ipv6-addressing/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- After the remote ping, use `show ipv6 neighbors` on PC1 to find the MAC address of its next hop.
