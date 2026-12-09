# Route between sites with single-area OSPF

**Course:** ENSA, Enterprise Networking, Security and Automation. **Topic:** OSPF. **Time:** about 30 minutes.

Build two OSPF adjacencies so hosts at opposite ends can reach each other.

Task list:

- Identify common IPv4 and IPv6 routing protocols, including link state, distance vector, and hybrid protocols.
- Explain the purpose and properties of routing, including IGP vs. EGP, static vs. dynamic, next hop, interpret routing tables and how they pertain to path selection, convergence (steady state).

## The network

A district library links its East and West branches through a router at the district office. Each branch has one PC cabled to its local router, and each branch router has a separate Ethernet link to the district router.

| Device | Model | Role |
|---|---|---|
| EAST | R2 | East branch router |
| CORE | R2 | District router |
| WEST | R2 | West branch router |
| EPC | PC | East branch PC |
| WPC | PC | West branch PC |

Cables:

- EPC:FastEthernet0 to EAST:GigabitEthernet0/0
- EAST:GigabitEthernet0/1 to CORE:GigabitEthernet0/0
- CORE:GigabitEthernet0/1 to WEST:GigabitEthernet0/1
- WEST:GigabitEthernet0/0 to WPC:FastEthernet0

Addressing plan:

| Device | Interface | Address | Default gateway |
|---|---|---|---|
| EAST | Gi0/0 | 10.11.1.1/24 |  |
| EAST | Gi0/1 | 10.11.12.1/30 |  |
| CORE | Gi0/0 | 10.11.12.2/30 |  |
| CORE | Gi0/1 | 10.11.23.1/30 |  |
| WEST | Gi0/1 | 10.11.23.2/30 |  |
| WEST | Gi0/0 | 10.11.3.1/24 |  |
| EPC | Fa0 | 10.11.1.10/24 | 10.11.1.1 |
| WPC | Fa0 | 10.11.3.10/24 | 10.11.3.1 |

## Start

In Studio, choose **Route between sites with single-area OSPF** in the Lab list, or open `examples/ensa-01-ospf-single-area/ensa-01-ospf-single-area.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/ensa-01-ospf-single-area/spec.json DEVICE
```

## Tasks

1. **Address the links.** Assign the IPv4 addresses and PC gateways in the plan. Bring up the router interfaces.
2. **Set the router IDs.** Start OSPFv2 with `router ospf` on EAST, CORE and WEST. Set their router IDs to 1.1.1.1, 2.2.2.2 and 3.3.3.3 respectively.
3. **Add the connected networks to area 0.** Use a network statement for each connected subnet on each router, including the PC LANs.
   Hint: `network 10.11.12.0/30 area 0` selects both ends of the East transit link when entered on EAST and CORE.
4. **Trace the learned routes.** Find both OSPF neighbors on CORE and identify the next hop for the West LAN on EAST. Ping between the PCs in both directions.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
CORE> enable
CORE> show ip ospf neighbor
```

You should see: Both branch routers are in the FULL state.

```text
Neighbor ID  State  Role    Address     Interface
1.1.1.1      Full   Backup  10.11.12.1  GigabitEthernet0/0
3.3.3.3      Full   DR      10.11.23.2  GigabitEthernet0/1
```

```console
EAST> enable
EAST> show ip route
```

You should see: The West LAN appears as an OSPF route through CORE.

```text
Legend: C = connected network, S = static route, O = learned through OSPF

C  10.11.1.0/24 on GigabitEthernet0/0 (directly connected)
C  10.11.12.0/30 on GigabitEthernet0/1 (directly connected)
O  10.11.3.0/24 via 10.11.12.2 (cost 3), out GigabitEthernet0/1
O  10.11.23.0/30 via 10.11.12.2 (cost 2), out GigabitEthernet0/1
```

```console
WEST> enable
WEST> show ip route
```

You should see: The East LAN appears as an OSPF route through CORE.

```text
Legend: C = connected network, S = static route, O = learned through OSPF

C  10.11.3.0/24 on GigabitEthernet0/0 (directly connected)
C  10.11.23.0/30 on GigabitEthernet0/1 (directly connected)
O  10.11.1.0/24 via 10.11.23.1 (cost 3), out GigabitEthernet0/1
O  10.11.12.0/30 via 10.11.23.1 (cost 2), out GigabitEthernet0/1
```

```console
EPC> enable
EPC> ping 10.11.3.10
```

You should see: The East PC reaches the West PC.

```console
WPC> enable
WPC> ping 10.11.1.10
```

You should see: The West PC reaches the East PC.

## If a check fails

- If a neighbor is missing, check that the transit interfaces are up and their subnets are in area 0 on both ends.
- If the routes are present but pings fail, check the default gateway on each PC.

## The finished configuration

The answer for every device is in [answer.cfg](../../examples/ensa-01-ospf-single-area/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- Use `show ip ospf database` on CORE to find the advertisements from both branch routers.
