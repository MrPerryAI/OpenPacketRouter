# Predict the path from the routing table

**Course:** NET, Computer Networking task list. **Topic:** Routing tables. **Time:** about 40 minutes.

Read a routing table the way a router does: the longest matching prefix wins, and the default route catches the rest.

Task list:

- Explain the purpose and properties of routing, including IGP vs. EGP, static vs. dynamic, next hop, interpret routing tables and how they pertain to path selection, convergence (steady state).
- Utilize command line/graphical tools and interpret the output to verify functionality including, Traceroute, Ipconfig, Ifconfig, and Ping.
- Identify address formats, including IPv6, IPv4, MAC.

## The network

The head office router R1 reaches two sites. The regional router R2 serves 10.90.7.0/24. The depot router R3 serves 10.90.4.0/24 and the link to the internet. Both 10.90.7.0/24 and 10.90.4.0/24 sit inside 10.90.0.0/16, so more than one route on R1 matches a depot address.

| Device | Model | Role |
|---|---|---|
| R1 | R4 | Head office router |
| R2 | R2 | Regional router |
| R3 | R4 | Depot and internet router |
| OFFICE | PC | Head office PC |
| REGION | PC | Regional PC |
| DEPOT | PC | Depot PC |
| WEB | SERVER | Internet web server |

Cables:

- OFFICE:FastEthernet0 to R1:GigabitEthernet0/0
- R1:GigabitEthernet0/1 to R2:GigabitEthernet0/0
- R1:GigabitEthernet0/2 to R3:GigabitEthernet0/0
- R2:GigabitEthernet0/1 to REGION:FastEthernet0
- R3:GigabitEthernet0/1 to DEPOT:FastEthernet0
- R3:GigabitEthernet0/2 to WEB:GigabitEthernet0

Addressing plan:

| Device | Interface | IPv4 address | Gateway |
|---|---|---|---|
| OFFICE | Fa0 | 10.90.1.10/24 | 10.90.1.1 |
| R1 | Gi0/0 | 10.90.1.1/24 |  |
| R1 | Gi0/1 | 10.90.12.1/30 |  |
| R1 | Gi0/2 | 10.90.13.1/30 |  |
| R2 | Gi0/0 | 10.90.12.2/30 |  |
| R2 | Gi0/1 | 10.90.7.1/24 |  |
| REGION | Fa0 | 10.90.7.10/24 | 10.90.7.1 |
| R3 | Gi0/0 | 10.90.13.2/30 |  |
| R3 | Gi0/1 | 10.90.4.1/24 |  |
| R3 | Gi0/2 | 203.0.113.1/24 |  |
| DEPOT | Fa0 | 10.90.4.10/24 | 10.90.4.1 |
| WEB | Gi0 | 203.0.113.10/24 | 203.0.113.1 |

## Start

In Studio, choose **Predict the path from the routing table** in the Lab list, or open `examples/net-06-routing-table-and-path/net-06-routing-table-and-path.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-06-routing-table-and-path/spec.json DEVICE
```

## Tasks

1. **Bring up the interfaces.** Address every device from the plan, give the hosts their gateways and bring up the router ports. R2 and R3 each need a default route back to R1 so replies can return.
2. **Write three routes on R1.** Send 10.90.0.0/16 to R2 at 10.90.12.2. Send 10.90.4.0/24 to R3 at 10.90.13.2. Send the default route 0.0.0.0/0 to R3 as well.
   Hint: A route is `ip route PREFIX NEXTHOP`.
3. **Predict before you test.** For each destination, write down which routes on R1 match and which next hop wins: DEPOT at 10.90.4.10, REGION at 10.90.7.10 and WEB at 203.0.113.10. A router picks the matching route with the longest prefix, and the default route only when nothing else matches.
4. **Trace each path.** On OFFICE run `traceroute` to each of the three destinations. The second hop is R2 or R3. Compare it with your prediction. Then read `show ip route` on R1.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
R1> enable
R1> show ip route
```

You should see: R1 holds the broad route, the narrow route and the default route.

```text
Legend: C = connected network, S = static route

C  10.90.1.0/24 on GigabitEthernet0/0 (directly connected)
C  10.90.12.0/30 on GigabitEthernet0/1 (directly connected)
C  10.90.13.0/30 on GigabitEthernet0/2 (directly connected)
S  10.90.0.0/16 via 10.90.12.2, out GigabitEthernet0/1
S  10.90.4.0/24 via 10.90.13.2, out GigabitEthernet0/2
S  0.0.0.0/0 via 10.90.13.2, out GigabitEthernet0/2
```

```console
OFFICE> enable
OFFICE> traceroute 10.90.7.10
```

You should see: REGION is reached through R2: only the /16 route matches.

```text
Route to 10.90.7.10:
  1  10.90.1.1
  2  10.90.12.2
  3  10.90.7.10  (destination reached)
Destination 10.90.7.10 reached.
```

```console
OFFICE> traceroute 10.90.4.10
```

You should see: DEPOT is reached through R3: the /24 route is longer than the /16 route that also matches.

```text
Route to 10.90.4.10:
  1  10.90.1.1
  2  10.90.13.2
  3  10.90.4.10  (destination reached)
Destination 10.90.4.10 reached.
```

```console
OFFICE> traceroute 203.0.113.10
```

You should see: WEB is reached through R3: only the default route matches.

```text
Route to 203.0.113.10:
  1  10.90.1.1
  2  10.90.13.2
  3  203.0.113.10  (destination reached)
Destination 203.0.113.10 reached.
```

```console
WEB> enable
WEB> ping 10.90.1.10
```

You should see: Replies and new requests return to the office.

## If a check fails

- If a trace stops at hop 2, that router has no route back to 10.90.1.0/24. Give it a default route to R1.
- If DEPOT goes through R2, check the prefix length of the route you gave R3's network.

## The finished configuration

The answer for every device is in [answer.cfg](../../examples/net-06-routing-table-and-path/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- Remove the /24 route and trace DEPOT again. The trace bounces between R1 and R2 and never reaches DEPOT. Explain which route sends it to R2 and which route on R2 sends it back.
