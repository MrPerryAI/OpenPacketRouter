# Carry two VLANs over one trunk

**Course:** SRWE, Switching, Routing and Wireless Essentials. **Topic:** VLANs and trunks. **Time:** about 25 minutes.

Carry two departments across one 802.1Q trunk with an explicit allowed list and native VLAN.

Task list:

- Explain the advanced features of a switch, such as PoE, spanning tree, VLAN, trunking, port mirroring, port authentication.

## The network

A clinic has a switch on each floor with one cable between them. Each switch has a reception PC and a records PC attached. The same department needs connectivity between floors.

| Device | Model | Role |
|---|---|---|
| LOWER | S8 | Lower-floor switch |
| UPPER | S8 | Upper-floor switch |
| REC1 | PC | Reception PC |
| REC2 | PC | Reception PC |
| FILE1 | PC | Records PC |
| FILE2 | PC | Records PC |

Cables:

- LOWER:GigabitEthernet0/1 to UPPER:GigabitEthernet0/1
- REC1:FastEthernet0 to LOWER:FastEthernet0/1
- REC2:FastEthernet0 to UPPER:FastEthernet0/1
- FILE1:FastEthernet0 to LOWER:FastEthernet0/2
- FILE2:FastEthernet0 to UPPER:FastEthernet0/2

Addressing plan:

| PC | Address | VLAN |
|---|---|---|
| REC1 | 10.23.20.11/24 | 20 |
| REC2 | 10.23.20.12/24 | 20 |
| FILE1 | 10.23.30.11/24 | 30 |
| FILE2 | 10.23.30.12/24 | 30 |

## Start

In Studio, choose **Carry two VLANs over one trunk** in the Lab list, or open `examples/srwe-03-trunks/srwe-03-trunks.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/srwe-03-trunks/spec.json DEVICE
```

## Tasks

1. **Set up the access ports.** On both switches, use access VLAN 20 on Fa0/1 and access VLAN 30 on Fa0/2. Create VLAN 99 on both switches. Address the PCs from the plan, with no default gateway.
2. **Compare DTP modes.** Set Gi0/1 at both ends to dynamic auto and look for the link in `show interfaces trunk`. Then set LOWER Gi0/1 to dynamic desirable, leave UPPER in auto and check both switches again.
3. **Set a static trunk.** Put Gi0/1 at both ends in trunk mode. Set native VLAN 99 and replace the allowed list with VLANs 20, 30 and 99.
4. **Test both VLANs.** Verify the trunk settings at each end and ping the other floor from each department.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
LOWER> enable
LOWER> show interfaces trunk
```

You should see: Gi0/1 trunks with native VLAN 99 and allows VLANs 20, 30 and 99.

```text
Port   Mode  Encapsulation  Status    Native vlan
Gi0/1  on    802.1q         trunking  99

Port   Vlans allowed on trunk
Gi0/1  20,30,99

Port   Vlans allowed and active in the VLAN database
Gi0/1  20,30,99

Port   Vlans in spanning tree forwarding state
Gi0/1  20,30,99
```

```console
UPPER> enable
UPPER> show interfaces trunk
```

You should see: The other end lists the same native and allowed VLANs.

```text
Port   Mode  Encapsulation  Status    Native vlan
Gi0/1  on    802.1q         trunking  99

Port   Vlans allowed on trunk
Gi0/1  20,30,99

Port   Vlans allowed and active in the VLAN database
Gi0/1  20,30,99

Port   Vlans in spanning tree forwarding state
Gi0/1  20,30,99
```

```console
REC1> enable
REC1> ping 10.23.20.12
```

You should see: Reception can reach the other floor.

```console
FILE1> enable
FILE1> ping 10.23.30.12
```

You should see: Records can reach the other floor.

## If a check fails

- If only one department loses connectivity, check its access VLAN and the trunk allowed list at both ends.

## The finished configuration

The answer for every device is in [answer.cfg](../../examples/srwe-03-trunks/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- Remove VLAN 30 from the allowed list at both ends, repeat both pings and then restore VLAN 30.
