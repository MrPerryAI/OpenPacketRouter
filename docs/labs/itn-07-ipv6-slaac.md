# Learn an IPv6 address with SLAAC

**Course:** ITN, Introduction to Networks. **Topic:** IPv6 addressing. **Time:** about 25 minutes.

Verify that a PC builds its own IPv6 address, learns a default router, and reaches another subnet.

Task list:

- Identify address formats, including IPv6, IPv4, MAC.
- Evaluate the proper use of addressing technologies and addressing schemes, including: subnetting: classful vs. classless, NAT, PAT, SNAT, public vs. private, DHCP, addressing schemes (unicast, multicast, broadcast).

## The network

A media lab wants its editing PC to configure IPv6 automatically. EDIT is cabled to GigabitEthernet0/0 on R1, and the archive server is cabled directly to a second router port on a separate subnet.

| Device | Model | Role |
|---|---|---|
| R1 | R2 | Advertising router |
| EDIT | PC | Editing PC |
| ARCHIVE | SERVER | Archive server |

Cables:

- EDIT:FastEthernet0 to R1:GigabitEthernet0/0
- R1:GigabitEthernet0/1 to ARCHIVE:GigabitEthernet0

Addressing plan:

| Device | Interface | IPv6 address | Default next hop |
|---|---|---|---|
| R1 | GigabitEthernet0/0 | 2001:db8:70:1::1/64 |  |
| R1 | GigabitEthernet0/1 | 2001:db8:70:2::1/64 |  |
| EDIT | FastEthernet0 | Learned from 2001:db8:70:1::/64 | Learned through SLAAC |
| ARCHIVE | GigabitEthernet0 | 2001:db8:70:2::20/64 | 2001:db8:70:2::1 |

## Start

In Studio, choose **Learn an IPv6 address with SLAAC** in the Lab list, or open `examples/itn-07-ipv6-slaac/itn-07-ipv6-slaac.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/itn-07-ipv6-slaac/spec.json DEVICE
```

## Tasks

1. **Set up both router links.** Enable `ipv6 unicast-routing` on R1. In this simulator, routing is on by default and you must also set the advertised prefix. Assign R1 its two IPv6 addresses and bring up both ports. Advertise 2001:db8:70:1::/64 on GigabitEthernet0/0.
   Hint: Use `ipv6 nd prefix` under GigabitEthernet0/0.
2. **Set up the archive server.** Give ARCHIVE its static /64 address and add the ::/0 route through the server-side router address in the plan.
3. **Enable autoconfiguration.** Enable `ipv6 address autoconfig` on EDIT's FastEthernet0. Use `show ipv6 autoconfig` to find the address EDIT built and the gateway it learned. Compare the gateway with R1's link-local address on GigabitEthernet0/0.
4. **Test the learned route.** Ping the router and then the archive server from EDIT. The second ping uses the default route learned from the advertisement.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
R1> enable
R1> show ipv6 nd
```

You should see: R1 advertises the editing prefix on GigabitEthernet0/0.

```text
Interface           Prefix              Interval  Router lifetime  Valid    Preferred
GigabitEthernet0/0  2001:db8:70:1::/64  default   default          default  default
```

```console
EDIT> enable
EDIT> show ipv6 autoconfig
```

You should see: EDIT has built an address in the advertised prefix and learned a link-local gateway.

```text
Interface      Built addresses               Gateways
FastEthernet0  2001:db8:70:1:0:ff:fe00:3/64  fe80::ff:fe00:1
```

```console
EDIT> show ipv6 route
```

You should see: EDIT uses the learned link-local gateway for its IPv6 default route.

```text
Legend: C = connected network, S = static route, A = learned from a router advertisement

C  2001:db8:70:1::/64 on FastEthernet0 (directly connected)
A  ::/0 via fe80::ff:fe00:1, out FastEthernet0
```

```console
EDIT> ping 2001:db8:70:1::1
```

You should see: EDIT reaches R1 on its local subnet.

```console
EDIT> ping 2001:db8:70:2::20
```

You should see: EDIT reaches ARCHIVE on the other subnet.

## If a check fails

- If EDIT has no learned address, verify that the advertised /64 matches R1's address on the port facing EDIT.
- If EDIT can ping R1 but not ARCHIVE, check the archive server's default route and the status of R1's GigabitEthernet0/1.

## Go further

- Compare the host portion of EDIT's link-local address with the host portion of its SLAAC address. Both come from the same interface identifier.
