# Route IPv6 with single-area OSPFv3

**Course:** ENSA, Enterprise Networking, Security and Automation. **Topic:** OSPFv3. **Time:** about 30 minutes.

Let an IPv6 host on one LAN reach an IPv6 host on another through OSPFv3 routes.

Task list:

- Identify common IPv4 and IPv6 routing protocols, including link state, distance vector, and hybrid protocols.
- Identify address formats, including IPv6, IPv4, MAC.

## The network

A school has three routers in a row: WEST, MID and EAST. A host is cabled to WEST and another to EAST. All addresses are IPv6.

| Device | Model | Role |
|---|---|---|
| WEST | R4 | West router |
| MID | R4 | Middle router |
| EAST | R4 | East router |
| H1 | PC | West host |
| H2 | PC | East host |

Cables:

- H1:FastEthernet0 to WEST:GigabitEthernet0/0
- WEST:GigabitEthernet0/1 to MID:GigabitEthernet0/0
- MID:GigabitEthernet0/1 to EAST:GigabitEthernet0/0
- EAST:GigabitEthernet0/1 to H2:FastEthernet0

Addressing plan:

| Device | Interface | IPv6 address | Router ID |
|---|---|---|---|
| WEST | Gi0/0 | 2001:db8:42:1::1/64 | 1.1.1.1 |
| WEST | Gi0/1 | 2001:db8:42:12::1/64 |  |
| MID | Gi0/0 | 2001:db8:42:12::2/64 | 2.2.2.2 |
| MID | Gi0/1 | 2001:db8:42:23::2/64 |  |
| EAST | Gi0/0 | 2001:db8:42:23::3/64 | 3.3.3.3 |
| EAST | Gi0/1 | 2001:db8:42:3::3/64 |  |
| H1 | Fa0 | 2001:db8:42:1::10/64 | gateway 2001:db8:42:1::1 |
| H2 | Fa0 | 2001:db8:42:3::10/64 | gateway 2001:db8:42:3::3 |

## Start

In Studio, choose **Route IPv6 with single-area OSPFv3** in the Lab list, or open `examples/ensa-12-ospfv3/ensa-12-ospfv3.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/ensa-12-ospfv3/spec.json DEVICE
```

## Tasks

1. **Address the devices.** Enable `ipv6 unicast-routing` on each router (already on in this simulator). Give each router interface its IPv6 address and bring it up. Give each host its address and an IPv6 default route to its router.
2. **Start OSPFv3.** On each router create OSPFv3 process 1 with the router ID from the plan.
3. **Enable it on the interfaces.** Put every router interface in area 0. Keep the host-facing interfaces passive.
   Hint: `ipv6 ospf 1 area 0` on the interface, `passive-interface` under the process.
4. **Verify.** Wait for the neighbors, then show the IPv6 routes on WEST and ping H2 from H1.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
WEST> enable
WEST> show ipv6 ospf neighbor
```

You should see: WEST has MID as a neighbor.

```text
Neighbor ID  State  Role  Interface
2.2.2.2      Full   BDR   GigabitEthernet0/1
```

```console
WEST> show ipv6 route
```

You should see: WEST learned the far networks.

```text
Legend: C = connected network, S = static route, O = learned by OSPFv3

C  2001:db8:42:1::/64 on GigabitEthernet0/0 (directly connected)
C  2001:db8:42:12::/64 on GigabitEthernet0/1 (directly connected)
O  2001:db8:42:3::/64 via fe80::ff:fe00:5, out GigabitEthernet0/1 [metric 30]
O  2001:db8:42:23::/64 via fe80::ff:fe00:5, out GigabitEthernet0/1 [metric 20]
```

```console
H1> enable
H1> ping 2001:db8:42:3::10
```

You should see: H1 reaches H2 across the three routers.

## If a check fails

- If no neighbor appears, check that both ends of the link are in area 0 and have IPv6 addresses.
- If routes are missing, check the router ID: each router needs a different one, written like an IPv4 address.

## Go further

- Shut down the MID Gi0/1 interface and watch the neighbor and the routes disappear on EAST's side.
