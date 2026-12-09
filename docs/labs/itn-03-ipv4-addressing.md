# Connect two IPv4 LANs

**Course:** ITN, Introduction to Networks. **Topic:** IPv4 addressing. **Time:** about 20 minutes.

Use connected routes and host default gateways to carry IPv4 traffic between two LANs.

Task list:

- Evaluate the proper use of addressing technologies and addressing schemes, including: subnetting: classful vs. classless, NAT, PAT, SNAT, public vs. private, DHCP, addressing schemes (unicast, multicast, broadcast).
- Identify address formats, including IPv6, IPv4, MAC.

## The network

A workshop has a PC at the reception desk and another on the shop floor. Each PC is cabled to its own access switch, and each switch is cabled to a different interface on R1.

| Device | Model | Role |
|---|---|---|
| R1 | R2 | Workshop router |
| SW1 | S8 | Reception switch |
| SW2 | S8 | Shop floor switch |
| DESK | PC | Reception PC |
| SHOP | PC | Shop floor PC |

Cables:

- R1:GigabitEthernet0/0 to SW1:GigabitEthernet0/1
- R1:GigabitEthernet0/1 to SW2:GigabitEthernet0/1
- DESK:FastEthernet0 to SW1:FastEthernet0/1
- SHOP:FastEthernet0 to SW2:FastEthernet0/1

Addressing plan:

| Device | Interface | IPv4 address | Default gateway |
|---|---|---|---|
| R1 | GigabitEthernet0/0 | 192.168.21.1/24 |  |
| R1 | GigabitEthernet0/1 | 192.168.22.1/24 |  |
| DESK | FastEthernet0 | 192.168.21.10/24 | 192.168.21.1 |
| SHOP | FastEthernet0 | 192.168.22.10/24 | 192.168.22.1 |

## Start

In Studio, choose **Connect two IPv4 LANs** in the Lab list, or open `examples/itn-03-ipv4-addressing/itn-03-ipv4-addressing.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/itn-03-ipv4-addressing/spec.json DEVICE
```

## Tasks

1. **Address the router.** Set the IPv4 address and mask on each of R1's cabled interfaces using the plan. Enable both interfaces and verify their statuses with `show ip interface brief`.
2. **Address the PCs.** Set the IPv4 address, subnet mask, and default gateway on DESK and SHOP. The gateway on each PC is the address of the router interface on that PC's LAN.
3. **Test both LANs.** Ping the local gateway from each PC. Then ping SHOP from DESK and find both LAN prefixes in R1's routing table.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
R1> enable
R1> show ip interface brief
```

You should see: Both router interfaces have the planned addresses and are up and up.

```text
Interface  Address          Method  Admin  Link  Protocol
Gi0/0      192.168.21.1/24  manual  up     up    up
Gi0/1      192.168.22.1/24  manual  up     up    up
Se0/1/0    -                none    down   down  down
Se0/1/1    -                none    down   down  down
```

```console
R1> show ip route
```

You should see: R1 has one connected route for each LAN.

```text
Legend: C = connected network, S = static route

C  192.168.21.0/24 on GigabitEthernet0/0 (directly connected)
C  192.168.22.0/24 on GigabitEthernet0/1 (directly connected)
```

```console
DESK> enable
DESK> ping 192.168.21.1
```

You should see: DESK reaches the reception gateway.

```console
SHOP> enable
SHOP> ping 192.168.22.1
```

You should see: SHOP reaches the shop floor gateway.

```console
DESK> ping 192.168.22.10
```

You should see: SHOP replies to DESK across R1.

## If a check fails

- If a local gateway fails to answer, compare the address and mask on both ends and check that the router port is up.
- If both gateways answer locally but the remote PC fails to reply, check the default gateway on each PC.

## The finished configuration

The answer for every device is in [answer.cfg](../../examples/itn-03-ipv4-addressing/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- Shut down R1's GigabitEthernet0/1, check which connected route disappears, then bring the interface back up.
