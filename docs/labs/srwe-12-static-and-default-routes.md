# Set primary, backup and default routes

**Course:** SRWE, Switching, Routing and Wireless Essentials. **Topic:** Static routing. **Time:** about 30 minutes.

Route a branch PC to a remote LAN over a preferred static route and use a default route for other traffic.

Task list:

- Explain the purpose and properties of routing, including IGP vs. EGP, static vs. dynamic, next hop, interpret routing tables and how they pertain to path selection, convergence (steady state).

## The network

A ferry operator has three routers named TICKET, HUB and OPS cabled in a triangle. A ticket-office PC is cabled to TICKET, and a support PC is cabled to OPS. The direct TICKET–OPS link is the preferred path between the PCs, with HUB available as a backup.

| Device | Model | Role |
|---|---|---|
| TICKET | R4 | Ticket office router |
| HUB | R2 | Transit router |
| OPS | R4 | Operations router |
| DESK | PC | Ticket office PC |
| HELP | PC | Support PC |

Cables:

- TICKET:GigabitEthernet0/0 to OPS:GigabitEthernet0/0
- TICKET:GigabitEthernet0/1 to HUB:GigabitEthernet0/0
- HUB:GigabitEthernet0/1 to OPS:GigabitEthernet0/1
- DESK:FastEthernet0 to TICKET:GigabitEthernet0/2
- HELP:FastEthernet0 to OPS:GigabitEthernet0/2

Addressing plan:

| Device | Interface | Address | Default gateway |
|---|---|---|---|
| TICKET | Gi0/0 | 10.32.0.1/30 |  |
| OPS | Gi0/0 | 10.32.0.2/30 |  |
| TICKET | Gi0/1 | 10.32.0.5/30 |  |
| HUB | Gi0/0 | 10.32.0.6/30 |  |
| HUB | Gi0/1 | 10.32.0.9/30 |  |
| OPS | Gi0/1 | 10.32.0.10/30 |  |
| TICKET | Gi0/2 | 10.32.10.1/24 |  |
| DESK | Fa0 | 10.32.10.10/24 | 10.32.10.1 |
| OPS | Gi0/2 | 10.32.20.1/24 |  |
| HELP | Fa0 | 10.32.20.10/24 | 10.32.20.1 |

## Start

In Studio, choose **Set primary, backup and default routes** in the Lab list, or open `examples/srwe-12-static-and-default-routes/srwe-12-static-and-default-routes.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/srwe-12-static-and-default-routes/spec.json DEVICE
```

## Tasks

1. **Address the links and PCs.** Use the plan to address the router interfaces and bring them up. Address each PC and set its default gateway.
2. **Route each remote LAN.** On TICKET, route 10.32.20.0/24 via 10.32.0.2. On OPS, route 10.32.10.0/24 via 10.32.0.1. On HUB, route the ticket-office LAN via 10.32.0.5 and the operations LAN via 10.32.0.10.
3. **Add floating and default routes.** On TICKET and OPS, add a second route to the same remote LAN with administrative distance 20, via HUB. Use next hops 10.32.0.6 on TICKET and 10.32.0.9 on OPS. On TICKET, also add a default route via 10.32.0.6.
4. **Check destination selection.** Check TICKET's routes to the HELP subnet and the default destination. From DESK, ping HELP and the HUB interface at 10.32.0.9.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
TICKET> enable
TICKET> show ip route
```

You should see: The direct route to the operations LAN and the default route through HUB are present.

```text
Legend: C = connected network, S = static route

C  10.32.0.0/30 on GigabitEthernet0/0 (directly connected)
C  10.32.0.4/30 on GigabitEthernet0/1 (directly connected)
C  10.32.10.0/24 on GigabitEthernet0/2 (directly connected)
S  10.32.20.0/24 via 10.32.0.2, out GigabitEthernet0/0
S  0.0.0.0/0 via 10.32.0.6, out GigabitEthernet0/1
```

```console
OPS> enable
OPS> show running-config
```

You should see: The backup route from OPS through HUB is configured with distance 20.

```console
DESK> enable
DESK> ping 10.32.20.10
```

You should see: DESK reaches HELP through the specific LAN route.

```console
DESK> ping 10.32.0.9
```

You should see: DESK reaches the far HUB interface through TICKET's default route.

## If a check fails

- If a PC ping fails, check the route to its destination and the reverse route back to its source subnet.

## The finished configuration

The answer for every device is in [answer.cfg](../../examples/srwe-12-static-and-default-routes/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- Shut down Gi0/0 on TICKET and OPS. Check both routing tables for the LAN routes via HUB and repeat the ping between the PCs. Bring both ports back up.
