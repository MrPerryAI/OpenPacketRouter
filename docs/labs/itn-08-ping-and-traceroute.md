# Trace an IPv4 path through three routers

**Course:** ITN, Introduction to Networks. **Topic:** Network troubleshooting. **Time:** about 30 minutes.

Match traceroute replies to router interfaces and use the routing table to explain where traffic goes next.

Task list:

- Utilize command line/graphical tools and interpret the output to verify functionality including, Traceroute, Ipconfig, Ifconfig, and Ping.
- Implement network troubleshooting methodologies.
- Explain the purpose and properties of routing, including IGP vs. EGP, static vs. dynamic, next hop, interpret routing tables and how they pertain to path selection, convergence (steady state).

## The network

A field office technician needs to reach a records PC at the main office. Each PC is cabled directly to its local router, and the office routers are joined through a transit router.

| Device | Model | Role |
|---|---|---|
| R1 | R2 | Field router |
| R2 | R2 | Transit router |
| R3 | R2 | Main office router |
| FIELD | PC | Field PC |
| RECORDS | PC | Records PC |

Cables:

- FIELD:FastEthernet0 to R1:GigabitEthernet0/0
- R1:GigabitEthernet0/1 to R2:GigabitEthernet0/0
- R2:GigabitEthernet0/1 to R3:GigabitEthernet0/0
- R3:GigabitEthernet0/1 to RECORDS:FastEthernet0

Addressing plan:

| Device | Interface | IPv4 address | Default gateway |
|---|---|---|---|
| FIELD | FastEthernet0 | 192.168.81.10/24 | 192.168.81.1 |
| R1 | GigabitEthernet0/0 | 192.168.81.1/24 |  |
| R1 | GigabitEthernet0/1 | 10.8.12.1/30 |  |
| R2 | GigabitEthernet0/0 | 10.8.12.2/30 |  |
| R2 | GigabitEthernet0/1 | 10.8.23.1/30 |  |
| R3 | GigabitEthernet0/0 | 10.8.23.2/30 |  |
| R3 | GigabitEthernet0/1 | 192.168.83.1/24 |  |
| RECORDS | FastEthernet0 | 192.168.83.10/24 | 192.168.83.1 |

## Start

In Studio, choose **Trace an IPv4 path through three routers** in the Lab list, or open `examples/itn-08-ping-and-traceroute/itn-08-ping-and-traceroute.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/itn-08-ping-and-traceroute/spec.json DEVICE
```

## Tasks

1. **Bring up the links.** Configure the addresses and PC gateways from the plan and enable every cabled router interface. Ping the local gateway from FIELD and RECORDS.
2. **Install routes to the office LANs.** On R1, route 192.168.83.0/24 via 10.8.12.2. On R3, route 192.168.81.0/24 via 10.8.23.1. On R2, route 192.168.81.0/24 via 10.8.12.1 and 192.168.83.0/24 via 10.8.23.2.
   Hint: Use `ip route` with a destination prefix and the IPv4 address of the next hop.
3. **Test end-to-end reachability.** Ping RECORDS from FIELD. The ICMP echo request must reach RECORDS, and its echo reply must have a route back.
4. **Read the path.** Run `traceroute` from FIELD to RECORDS. Match each hop address to the plan. Traceroute starts with a TTL of 1 and increases it on each probe. A router replies with ICMP Time Exceeded when it decrements the TTL to zero.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
FIELD> enable
FIELD> ping 192.168.81.1
```

You should see: FIELD reaches its first hop.

```console
FIELD> ping 192.168.83.10
```

You should see: RECORDS replies to FIELD across the routed path.

```console
FIELD> traceroute 192.168.83.10
```

You should see: The trace lists R1, R2, and R3 in order, followed by RECORDS.

```text
Route to 192.168.83.10:
  1  192.168.81.1
  2  10.8.12.2
  3  10.8.23.2
  4  192.168.83.10  (destination reached)
Destination 192.168.83.10 reached.
```

```console
R2> enable
R2> show ip route
```

You should see: The transit router sends traffic for the field office to R1 and traffic for the main office to R3.

```text
Legend: C = connected network, S = static route

C  10.8.12.0/30 on GigabitEthernet0/0 (directly connected)
C  10.8.23.0/30 on GigabitEthernet0/1 (directly connected)
S  192.168.81.0/24 via 10.8.12.1, out GigabitEthernet0/0
S  192.168.83.0/24 via 10.8.23.2, out GigabitEthernet0/1
```

## If a check fails

- If the first hop fails to answer, check FIELD's gateway and R1's LAN interface.
- If a later hop is silent, check routes both toward the destination and back toward FIELD. ICMP error replies also need a return path.

## The finished configuration

The answer for every device is in [answer.cfg](../../examples/itn-08-ping-and-traceroute/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- Trace from RECORDS back to FIELD. Compare the order of the routers and match the reverse hop addresses to the plan.
