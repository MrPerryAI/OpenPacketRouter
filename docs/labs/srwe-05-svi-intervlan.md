# Route between VLANs on a Layer 3 switch

**Course:** SRWE, Switching, Routing and Wireless Essentials. **Topic:** Inter-VLAN routing. **Time:** about 20 minutes.

Configure an SVI for each VLAN and enable IPv4 routing on the switch.

Task list:

- Identify the functions of specialized network devices, such as multilayer switch, content switch, IDS/IPS, load balancer, multifunction network devices, DNS server, bandwidth shaper, proxy server, CSU/DSU.
- Explain the advanced features of a switch, such as PoE, spanning tree, VLAN, trunking, port mirroring, port authentication.

## The network

A fabrication shop has a design PC and a floor PC on separate subnets. Both PCs are cabled to CORE. CORE will be the gateway for both subnets.

| Device | Model | Role |
|---|---|---|
| CORE | L3-24 | Layer 3 switch |
| DESIGN | PC | Design PC |
| FLOOR | PC | Shop floor PC |

Cables:

- DESIGN:FastEthernet0 to CORE:GigabitEthernet1/0/1
- FLOOR:FastEthernet0 to CORE:GigabitEthernet1/0/2

Addressing plan:

| Device | Interface | Address | Default gateway |
|---|---|---|---|
| CORE | VLAN 60 | 10.25.60.1/24 |  |
| CORE | VLAN 70 | 10.25.70.1/24 |  |
| DESIGN | Fa0 | 10.25.60.10/24 | 10.25.60.1 |
| FLOOR | Fa0 | 10.25.70.10/24 | 10.25.70.1 |

## Start

In Studio, choose **Route between VLANs on a Layer 3 switch** in the Lab list, or open `examples/srwe-05-svi-intervlan/srwe-05-svi-intervlan.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/srwe-05-svi-intervlan/spec.json DEVICE
```

## Tasks

1. **Set access port membership.** Set CORE Gi1/0/1 to access VLAN 60 and Gi1/0/2 to access VLAN 70.
2. **Set up both gateways.** On CORE, configure `vlan60` and `vlan70` with the addresses in the plan and bring them up. Enable IPv4 routing with `ip routing`.
3. **Address the PCs and test.** Give the PCs the addresses and gateways in the plan. Test the local gateway, then ping the PC in the other VLAN.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
CORE> enable
CORE> show ip route
```

You should see: The switch has connected routes through VLAN 60 and VLAN 70.

```text
Legend: C = connected network, S = static route

C  10.25.60.0/24 on vlan60 (directly connected)
C  10.25.70.0/24 on vlan70 (directly connected)
```

```console
DESIGN> enable
DESIGN> ping 10.25.60.1
```

You should see: The design PC reaches its local SVI.

```console
DESIGN> ping 10.25.70.10
```

You should see: CORE routes the ping to the floor PC.

```console
FLOOR> enable
FLOOR> ping 10.25.60.10
```

You should see: The floor PC can initiate a ping to the design PC.

## If a check fails

- If the local SVI answers but the remote PC cannot be reached, check IPv4 routing and the remote PC's gateway.

## The finished configuration

The answer for every device is in [answer.cfg](../../examples/srwe-05-svi-intervlan/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- Disable IPv4 routing with `no ip routing`, compare the local and remote pings, and re-enable routing.
