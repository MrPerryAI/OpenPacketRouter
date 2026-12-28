# Two layer 3 switches that back each other up

**Course:** SRWE, Switching, Routing and Wireless Essentials. **Topic:** First-hop redundancy. **Time:** about 45 minutes.

Keep two VLANs connected to a server when one of the two routing switches fails.

Task list:

- Explain the purpose and properties of routing, including IGP vs. EGP, static vs. dynamic, next hop, interpret routing tables and how they pertain to path selection, convergence (steady state).

## The network

A school library has a staff network (VLAN 10) and a public network (VLAN 20) on one access switch. Two layer 3 switches, D1 and D2, route for them and connect to the router in front of the catalog server. D1 should be the gateway for VLAN 10 and D2 for VLAN 20, and each should take over the other VLAN when needed.

| Device | Model | Role |
|---|---|---|
| D1 | L3-24 | Gateway for VLAN 10 |
| D2 | L3-24 | Gateway for VLAN 20 |
| ACCESS | S24 | Access switch |
| R1 | R4 | Router |
| STAFF | PC | Staff PC |
| PUBLIC | PC | Public PC |
| CATALOG | SERVER | Catalog server |

Cables:

- STAFF:FastEthernet0 to ACCESS:FastEthernet0/1
- PUBLIC:FastEthernet0 to ACCESS:FastEthernet0/2
- ACCESS:FastEthernet0/23 to D1:GigabitEthernet1/0/1
- ACCESS:FastEthernet0/24 to D2:GigabitEthernet1/0/1
- D1:GigabitEthernet1/0/24 to R1:GigabitEthernet0/0
- D2:GigabitEthernet1/0/24 to R1:GigabitEthernet0/1
- CATALOG:GigabitEthernet0 to R1:GigabitEthernet0/2

Addressing plan:

| Device | Interface | Address | Default gateway |
|---|---|---|---|
| D1 | Gi1/0/24 (routed) | 10.50.0.2/30 |  |
| D2 | Gi1/0/24 (routed) | 10.50.0.6/30 |  |
| D1 | VLAN 10 | 10.50.10.2/24 |  |
| D2 | VLAN 10 | 10.50.10.3/24 |  |
| D1 | VLAN 20 | 10.50.20.2/24 |  |
| D2 | VLAN 20 | 10.50.20.3/24 |  |
| Virtual gateway | Group 10 | 10.50.10.1 |  |
| Virtual gateway | Group 20 | 10.50.20.1 |  |
| R1 | Gi0/0 | 10.50.0.1/30 |  |
| R1 | Gi0/1 | 10.50.0.5/30 |  |
| R1 | Gi0/2 | 10.50.99.1/24 |  |
| STAFF | Fa0 | 10.50.10.10/24 | 10.50.10.1 |
| PUBLIC | Fa0 | 10.50.20.10/24 | 10.50.20.1 |
| CATALOG | Gi0 | 10.50.99.10/24 | 10.50.99.1 |

## Start

In Studio, choose **Two layer 3 switches that back each other up** in the Lab list. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/srwe-20-layer3-switch-gateways/spec.json DEVICE
```

## Tasks

1. **Build the VLANs.** Create VLAN 10 and VLAN 20 on all three switches. Put the staff PC in VLAN 10 and the public PC in VLAN 20, and make the links between the switches trunks. The access switch is the only link between D1 and D2 at layer 2.
2. **Route on the switches.** On D1 and D2, turn on routing, make Gi1/0/24 a routed port and give the VLAN interfaces their addresses. Address R1, the PCs and the server.
   Hint: `no switchport` comes before the address on a routed port.
3. **Share the gateways.** Create HSRP groups 10 and 20 on both switches. Give D1 priority 110 in group 10 and D2 priority 110 in group 20. Turn on preempt, and track Gi1/0/24 with a decrement of 20.
4. **Run OSPF.** Run OSPF in area 0 on D1, D2 and R1 for every 10.50 network.
5. **Fail a switch.** When both PCs reach the server, unplug both cables of D1 (to ACCESS and to R1). Watch D2 become active for both VLANs and ping the server again. Then plug the cables back in and watch D1 take VLAN 10 back.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

At the D1 console:

```console
Switch> enable
Switch# show standby brief
```

You should see: D1 is active for VLAN 10 and standby for VLAN 20.

```text
Interface  Grp  Pri  P  State    Active      Standby     Virtual IP
vlan10     10   110  P  Active   local       10.50.10.3  10.50.10.1
vlan20     20   100  P  Standby  10.50.20.3  local       10.50.20.1
```

At the D2 console:

```console
Switch> enable
Switch# show standby brief
```

You should see: D2 is active for VLAN 20 and standby for VLAN 10.

```text
Interface  Grp  Pri  P  State    Active      Standby     Virtual IP
vlan10     10   100  P  Standby  10.50.10.2  local       10.50.10.1
vlan20     20   110  P  Active   local       10.50.20.2  10.50.20.1
```

At the D1 console:

```console
Switch# show ip ospf neighbor
```

You should see: D1 has a full adjacency with R1.

```text
Neighbor ID  State  Role  Address     Interface
3.3.3.3      Full   DR    10.50.0.1   GigabitEthernet1/0/24
2.2.2.2      Full   DR    10.50.10.3  vlan10
2.2.2.2      Full   DR    10.50.20.3  vlan20
```

At the D1 console:

```console
Switch# show ip route
```

You should see: D1 learned the server network from OSPF.

```text
Legend: C = connected network, S = static route, O = learned through OSPF

C  10.50.0.0/30 on GigabitEthernet1/0/24 (directly connected)
C  10.50.10.0/24 on vlan10 (directly connected)
C  10.50.20.0/24 on vlan20 (directly connected)
O  10.50.0.4/30 via 10.50.0.1 (cost 2), out GigabitEthernet1/0/24
O  10.50.0.4/30 via 10.50.10.3 (cost 2), out vlan10
O  10.50.0.4/30 via 10.50.20.3 (cost 2), out vlan20
O  10.50.99.0/24 via 10.50.0.1 (cost 2), out GigabitEthernet1/0/24
```

```console
STAFF> enable
STAFF# ping 10.50.99.10
```

You should see: The staff PC reaches the catalog server.

```console
PUBLIC> enable
PUBLIC# ping 10.50.99.10
```

You should see: The public PC reaches the catalog server.

Unplug the cable from ACCESS FastEthernet0/23. In Studio, double-click ACCESS, open **Physical**, select the port and choose **Unplug cable**.

At the D2 console:

```console
Switch# show standby brief
```

You should see: With the access switch's cable to D1 pulled, D2 is now active for both VLANs.

```text
Interface  Grp  Pri  P  State   Active  Standby  Virtual IP
vlan10     10   100  P  Active  local   unknown  10.50.10.1
vlan20     20   110  P  Active  local   unknown  10.50.20.1
```

Unplug the cable from D1 GigabitEthernet1/0/24. In Studio, double-click D1, open **Physical**, select the port and choose **Unplug cable**.

At the D2 console:

```console
Switch# show standby brief
```

You should see: D1 has now lost its way to the router too. D2 stays active for both VLANs.

```console
STAFF# ping 10.50.99.10
```

You should see: The staff PC still reaches the server, now through D2.

```console
PUBLIC# ping 10.50.99.10
```

You should see: The public PC still reaches the server.

## If a check fails

- If both switches say Active for a group, check that both cables to the access switch are trunks carrying both VLANs.
- If OSPF shows no neighbor, check that Gi1/0/24 is a routed port with an address in the right /30.
- If a PC cannot reach the server, check its default gateway: it is the virtual address, not a switch's own.

## Go further

- Plug the cables back in and time how long D1 takes to become active for VLAN 10 again.
- Unplug only D1 Gi1/0/24 and see how tracking moves the VLAN 10 gateway while D1 stays powered and cabled.
