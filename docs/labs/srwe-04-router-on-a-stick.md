# Route between VLANs over one trunk

**Course:** SRWE, Switching, Routing and Wireless Essentials. **Topic:** Inter-VLAN routing. **Time:** about 25 minutes.

Route between VLANs 10 and 20 using one Ethernet cable between the switch and router.

Task list:

- Explain the advanced features of a switch, such as PoE, spanning tree, VLAN, trunking, port mirroring, port authentication.
- Install, configure, and differentiate between common network connectivity devices, including IoT and industrial devices.

## The network

A library connects its circulation desk and its office to the same switch. The PCs are in separate VLANs and need to reach each other through the branch router.

| Device | Model | Role |
|---|---|---|
| SW1 | S8 | Access switch |
| R1 | R2 | Branch router |
| DESK | PC | Circulation PC |
| OFFICE | PC | Office PC |

Cables:

- SW1:GigabitEthernet0/1 to R1:GigabitEthernet0/0
- DESK:FastEthernet0 to SW1:FastEthernet0/1
- OFFICE:FastEthernet0 to SW1:FastEthernet0/2

Addressing plan:

| Device | Interface | VLAN | Address | Default gateway |
|---|---|---|---|---|
| R1 | Gi0/0.10 | 10 | 10.24.10.1/24 |  |
| R1 | Gi0/0.20 | 20 | 10.24.20.1/24 |  |
| DESK | Fa0 | 10 | 10.24.10.10/24 | 10.24.10.1 |
| OFFICE | Fa0 | 20 | 10.24.20.10/24 | 10.24.20.1 |

## Start

In Studio, choose **Route between VLANs over one trunk** in the Lab list, or open `examples/srwe-04-router-on-a-stick/srwe-04-router-on-a-stick.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/srwe-04-router-on-a-stick/spec.json DEVICE
```

## Tasks

1. **Set up the access ports.** On SW1, create VLANs 10 and 20. Set Fa0/1 to access VLAN 10 and Fa0/2 to access VLAN 20.
2. **Set up the trunk.** Set SW1 Gi0/1 to trunk mode and allow VLANs 10 and 20.
3. **Configure the VLAN gateways.** Bring up R1 Gi0/0 with `no shutdown` and leave it without an IP address. Configure Gi0/0.10 and Gi0/0.20 with the addresses in the plan. On each subinterface use `encapsulation dot1q` with its VLAN number.
4. **Address the PCs and test.** Set each PC's address and default gateway from the plan. Check the trunk and the router's connected routes. From each PC, ping its own gateway and the PC in the other VLAN.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
SW1> enable
SW1> show interfaces trunk
```

You should see: Gi0/1 is trunking and carries VLANs 10 and 20.

```text
Port   Mode  Encapsulation  Status    Native vlan
Gi0/1  on    802.1q         trunking  1

Port   Vlans allowed on trunk
Gi0/1  10,20

Port   Vlans allowed and active in the VLAN database
Gi0/1  1,10,20

Port   Vlans in spanning tree forwarding state
Gi0/1  1,10,20
```

```console
R1> enable
R1> show ip interface brief
```

You should see: Both subinterfaces are up with their gateway addresses.

```text
Interface  Address        Method  Admin  Link  Protocol
Gi0/0      -              none    up     up    up
Gi0/1      -              none    down   down  down
Se0/1/0    -              none    down   down  down
Se0/1/1    -              none    down   down  down
Gi0/0.10   10.24.10.1/24  manual  up     up    up
Gi0/0.20   10.24.20.1/24  manual  up     up    up
```

```console
R1> show ip route
```

You should see: R1 has one connected route through each subinterface.

```text
Legend: C = connected network, S = static route

C  10.24.10.0/24 on GigabitEthernet0/0.10 (directly connected)
C  10.24.20.0/24 on GigabitEthernet0/0.20 (directly connected)
```

```console
DESK> enable
DESK> ping 10.24.10.1
```

You should see: The desk PC reaches its gateway.

```console
OFFICE> enable
OFFICE> ping 10.24.20.1
```

You should see: The office PC reaches its gateway.

```console
DESK> ping 10.24.20.10
```

You should see: The desk PC reaches the office PC through R1.

```console
OFFICE> ping 10.24.10.10
```

You should see: The office PC reaches the desk PC through R1.

## If a check fails

- If both subinterfaces show a down link, check that R1 Gi0/0 is up and that SW1 Gi0/1 is trunking.
- If one gateway fails to answer, check that its VLAN is allowed on the trunk, that the PC's access port is in that VLAN, and that the router subinterface uses the same tag.

## The finished configuration

The answer for every device is in [answer.cfg](../../examples/srwe-04-router-on-a-stick/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- Shut down Gi0/0.20 on R1 and try both gateway pings again. Bring it back up with `no shutdown`.
