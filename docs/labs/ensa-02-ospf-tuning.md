# Tune OSPF and advertise a default route

**Course:** ENSA, Enterprise Networking, Security and Automation. **Topic:** OSPF. **Time:** about 35 minutes.

Keep OSPF hellos off the branch LAN and give its clients a route to an upstream test address.

Task list:

- Identify common IPv4 and IPv6 routing protocols, including link state, distance vector, and hybrid protocols.
- Explain the purpose and properties of routing, including IGP vs. EGP, static vs. dynamic, next hop, interpret routing tables and how they pertain to path selection, convergence (steady state).

## The network

A clinic connects its branch router and its edge router through a shared Ethernet switch. A PC plugs into the branch router, and an upstream provider router plugs into the edge router on a separate link. A test PC plugs into another port on the provider router.

| Device | Model | Role |
|---|---|---|
| BR | R2 | Branch router |
| EDGE | R2 | Edge router |
| ISP | R2 | Provider router |
| TRANSIT | S8 | Transit switch |
| PC | PC | Branch PC |
| REMOTE | PC | Provider test PC |

Cables:

- PC:FastEthernet0 to BR:GigabitEthernet0/0
- BR:GigabitEthernet0/1 to TRANSIT:FastEthernet0/1
- EDGE:GigabitEthernet0/0 to TRANSIT:FastEthernet0/2
- EDGE:GigabitEthernet0/1 to ISP:GigabitEthernet0/0
- ISP:GigabitEthernet0/1 to REMOTE:FastEthernet0

Addressing plan:

| Device | Interface | Address | Default gateway |
|---|---|---|---|
| BR | Gi0/0 | 10.12.1.1/24 |  |
| BR | Gi0/1 | 10.12.12.1/24 |  |
| EDGE | Gi0/0 | 10.12.12.2/24 |  |
| EDGE | Gi0/1 | 192.0.2.1/30 |  |
| ISP | Gi0/0 | 192.0.2.2/30 |  |
| ISP | Gi0/1 | 203.0.113.1/24 |  |
| REMOTE | Fa0 | 203.0.113.9/24 | 203.0.113.1 |
| PC | Fa0 | 10.12.1.10/24 | 10.12.1.1 |

## Start

In Studio, choose **Tune OSPF and advertise a default route** in the Lab list. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/ensa-02-ospf-tuning/spec.json DEVICE
```

## Tasks

1. **Address the devices.** Use the plan and bring up the addressed interfaces. On ISP, add a return route for 10.12.1.0/24 through 192.0.2.1.
2. **Set the transit priority.** Start the OSPF process on BR and EDGE, then set the priority on EDGE Gi0/0 to 100. Set BR Gi0/1 to priority 0 so it cannot become the designated router.
3. **Advertise the internal networks.** Add network statements for area 0 on the transit subnet and branch LAN. Use router IDs 2.2.2.2 on BR and 1.1.1.1 on EDGE. Make BR Gi0/0 passive.
4. **Set the costs.** Use an OSPF reference bandwidth of 10000 Mbps on both routers. Override the cost on BR Gi0/1 with 25.
   Hint: Use `auto-cost reference-bandwidth` in OSPF mode and `ip ospf cost` in interface mode.
5. **Advertise the default route.** On EDGE, add a static default route via 192.0.2.2 and advertise it with `default-information originate`. Verify that BR learns the default and ping the provider test PC from PC.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

At the BR console:

```console
Router> enable
Router# show ip ospf neighbor
```

You should see: EDGE is fully adjacent and is the designated router.

```text
Neighbor ID  State  Role  Address     Interface
1.1.1.1      Full   DR    10.12.12.2  GigabitEthernet0/1
```

At the BR console:

```console
Router# show ip protocols
```

You should see: Gi0/0 is listed as passive.

```text
OSPF, distance 110
  Networks: 10.12.12.0/24, 10.12.1.0/24
  Passive interfaces: GigabitEthernet0/0
```

At the BR console:

```console
Router# show ip ospf interface
```

You should see: The transit interface has cost 25.

```text
Interface           State    Type       Cost  Priority  DR          BDR      Area     Authentication
GigabitEthernet0/0  DR       broadcast  10    1         10.12.1.1   0.0.0.0  0.0.0.0  none
GigabitEthernet0/1  DROther  broadcast  25    0         10.12.12.2  0.0.0.0  0.0.0.0  none
```

At the EDGE console:

```console
Router> enable
Router# show ip ospf interface
```

You should see: The transit interface has cost 10, derived from the reference bandwidth.

```text
Interface           State  Type       Cost  Priority  DR          BDR      Area     Authentication
GigabitEthernet0/0  DR     broadcast  10    100       10.12.12.2  0.0.0.0  0.0.0.0  none
```

At the BR console:

```console
Router# show ip route
```

You should see: BR learns the default route through EDGE.

```text
Legend: C = connected network, S = static route, O = learned through OSPF

C  10.12.1.0/24 on GigabitEthernet0/0 (directly connected)
C  10.12.12.0/24 on GigabitEthernet0/1 (directly connected)
O  0.0.0.0/0 via 10.12.12.2 (cost 1), out GigabitEthernet0/1
```

```console
PC> enable
PC# ping 203.0.113.9
```

You should see: PC reaches the provider test PC through the default route.

## If a check fails

- If EDGE is missing as DR, check the area and both interface priorities.
- If the default is missing on BR, check the static default and the OSPF advertisement on EDGE.

## Go further

- Remove the static default on EDGE and check what happens to the default route on BR.
