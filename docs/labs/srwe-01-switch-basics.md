# Set up a switch for remote management

**Course:** SRWE, Switching, Routing and Wireless Essentials. **Topic:** Switch configuration. **Time:** about 20 minutes.

Document two switch ports and use a management SVI and a default gateway to reach the switch.

Task list:

- Implement remote management technologies.
- Install, configure, and differentiate between common network connectivity devices, including IoT and industrial devices.

## The network

A library technician is commissioning SW1 in a wiring closet. The closet PC and one router port are cabled to SW1. The technician's desk PC is cabled to a second router port on a separate subnet.

| Device | Model | Role |
|---|---|---|
| SW1 | S8 | Closet switch |
| R1 | R2 | Library router |
| CLOSET | PC | Closet PC |
| DESK | PC | Technician PC |

Cables:

- CLOSET:FastEthernet0 to SW1:FastEthernet0/1
- R1:GigabitEthernet0/0 to SW1:GigabitEthernet0/1
- R1:GigabitEthernet0/1 to DESK:FastEthernet0

Addressing plan:

| Device | Interface | Address | Default gateway |
|---|---|---|---|
| SW1 | VLAN 1 | 10.21.1.2/24 | 10.21.1.1 |
| R1 | Gi0/0 | 10.21.1.1/24 |  |
| R1 | Gi0/1 | 10.21.2.1/24 |  |
| CLOSET | Fa0 | 10.21.1.10/24 | 10.21.1.1 |
| DESK | Fa0 | 10.21.2.10/24 | 10.21.2.1 |

## Start

In Studio, choose **Set up a switch for remote management** in the Lab list, or open `examples/srwe-01-switch-basics/srwe-01-switch-basics.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/srwe-01-switch-basics/spec.json DEVICE
```

## Tasks

1. **Label the switch ports.** Set SW1 Fa0/1 and Gi0/1 to access mode in VLAN 1. Use the descriptions Closet PC and Router uplink, respectively.
2. **Set matching link parameters.** Set SW1 Fa0/1 and CLOSET Fa0 to 100 Mb/s, full duplex. Confirm the result with `show interfaces status` on SW1.
3. **Address the devices.** Use the plan to address both PCs and both router ports. Bring up the router ports. On SW1, address the VLAN 1 interface, bring it up and set the switch's default gateway.
4. **Check management access.** Ping the switch from each PC. Then check which ports SW1 learned source MAC addresses on.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
SW1> enable
SW1> show interfaces status
```

You should see: Both labelled ports are connected, and Fa0/1 runs at 100 Mb/s.

```text
Port   Name           Status      VLAN  Duplex  Speed   Type
Fa0/1  Closet PC      connected   1     full    100     copper
Fa0/2                 notconnect  1     auto    auto    copper
Fa0/3                 notconnect  1     auto    auto    copper
Fa0/4                 notconnect  1     auto    auto    copper
Fa0/5                 notconnect  1     auto    auto    copper
Fa0/6                 notconnect  1     auto    auto    copper
Fa0/7                 notconnect  1     auto    auto    copper
Fa0/8                 notconnect  1     auto    auto    copper
Gi0/1  Router uplink  connected   1     a-full  a-1000  copper
```

```console
SW1> show running-config
```

You should see: The configuration has fixed speed and duplex settings and the management default gateway.

```console
CLOSET> enable
CLOSET> ping 10.21.1.2
```

You should see: The closet PC reaches the switch on its local subnet.

```console
DESK> enable
DESK> ping 10.21.1.2
```

You should see: The desk PC reaches the switch through the router.

```console
SW1> show mac address-table
```

You should see: VLAN 1 has dynamic MAC entries on the closet PC port and the router uplink.

```text
VLAN  MAC                Port                Age (s)
1     02:00:00:00:00:0d  FastEthernet0/1     5
1     02:00:00:00:00:0b  GigabitEthernet0/1  1
2 entries
```

## If a check fails

- If only the desk PC fails to reach SW1, check the switch's default gateway and the desk PC's gateway.

## Go further

- Return the speed and duplex to auto at both ends of the closet PC link and compare the port status.
