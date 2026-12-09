# Choose the spanning-tree root

**Course:** SRWE, Switching, Routing and Wireless Essentials. **Topic:** Spanning tree and EtherChannel. **Time:** about 25 minutes.

Use classic spanning tree to keep one of three inter-switch links in reserve.

Task list:

- Explain the advanced features of a switch, such as PoE, spanning tree, VLAN, trunking, port mirroring, port authentication.
- Categorize common LAN technology types and ethernet properties, e.g., CSMA/CD, broadcast, collision, bonding, speed, distance.

## The network

A bus depot has three switches cabled in a triangle so a single inter-switch cable can fail without isolating a switch. A PC is cabled to each of BAY and YARD. The depot wants the wiring-room switch to be the root.

| Device | Model | Role |
|---|---|---|
| ROOM | S8 | Wiring-room switch |
| BAY | S8 | Service bay switch |
| YARD | S8 | Yard switch |
| TECH | PC | Service bay PC |
| DISPATCH | PC | Yard PC |

Cables:

- ROOM:FastEthernet0/7 to BAY:FastEthernet0/7
- ROOM:FastEthernet0/8 to YARD:FastEthernet0/7
- BAY:FastEthernet0/8 to YARD:FastEthernet0/8
- TECH:FastEthernet0 to BAY:FastEthernet0/1
- DISPATCH:FastEthernet0 to YARD:FastEthernet0/1

Addressing plan:

| PC | Interface | Address |
|---|---|---|
| TECH | Fa0 | 10.26.1.11/24 |
| DISPATCH | Fa0 | 10.26.1.12/24 |

## Start

In Studio, choose **Choose the spanning-tree root** in the Lab list, or open `examples/srwe-06-stp-root/srwe-06-stp-root.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/srwe-06-stp-root/spec.json DEVICE
```

## Tasks

1. **Enable classic spanning tree.** Set spanning-tree mode to stp on all three switches before sending any test traffic.
2. **Choose the root and break the tie.** Set bridge priorities to 4096 on ROOM and 8192 on BAY. Leave YARD at its default priority. All three inter-switch links have the same speed, so BAY's lower bridge priority breaks the tie on the BAY–YARD link.
3. **Find the blocked port.** Address the PCs with no default gateway. Use `wait 35` on a console before checking spanning tree. Identify the root ports and the port that blocks, then ping from TECH to DISPATCH.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
ROOM> enable
ROOM> show spanning-tree
```

You should see: ROOM is the root bridge.

```text
Protocol spanning tree (STP)
Bridge 1000.020000000001  (this switch is the root)
Root   1000.020000000001
Topology change: none
Priority 4096, hello 2 s, max age 20 s, forward delay 15 s

Port                Role        State       Cost  Port ID
FastEthernet0/1     disabled    disabled    19    128.1
FastEthernet0/2     disabled    disabled    19    128.2
FastEthernet0/3     disabled    disabled    19    128.3
FastEthernet0/4     disabled    disabled    19    128.4
FastEthernet0/5     disabled    disabled    19    128.5
FastEthernet0/6     disabled    disabled    19    128.6
FastEthernet0/7     designated  forwarding  19    128.7
...
```

```console
BAY> enable
BAY> show spanning-tree
```

You should see: BAY forwards on its root port Fa0/7 and its designated port Fa0/8.

```text
Protocol spanning tree (STP)
Bridge 2000.02000000000b
Root   1000.020000000001
Path cost to root 19, through port FastEthernet0/7
Topology change: none
Priority 8192, hello 2 s, max age 20 s, forward delay 15 s

Port                Role        State       Cost  Port ID
FastEthernet0/1     designated  forwarding  19    128.1
FastEthernet0/2     disabled    disabled    19    128.2
FastEthernet0/3     disabled    disabled    19    128.3
FastEthernet0/4     disabled    disabled    19    128.4
FastEthernet0/5     disabled    disabled    19    128.5
FastEthernet0/6     disabled    disabled    19    128.6
...
```

```console
YARD> enable
YARD> show spanning-tree
```

You should see: YARD uses Fa0/7 to reach ROOM and blocks Fa0/8 toward BAY.

```text
Protocol spanning tree (STP)
Bridge 8000.020000000015
Root   1000.020000000001
Path cost to root 19, through port FastEthernet0/7
Topology change: none
Priority 32768, hello 2 s, max age 20 s, forward delay 15 s

Port                Role        State       Cost  Port ID
FastEthernet0/1     designated  forwarding  19    128.1
FastEthernet0/2     disabled    disabled    19    128.2
FastEthernet0/3     disabled    disabled    19    128.3
FastEthernet0/4     disabled    disabled    19    128.4
FastEthernet0/5     disabled    disabled    19    128.5
FastEthernet0/6     disabled    disabled    19    128.6
...
```

```console
TECH> enable
TECH> ping 10.26.1.12
```

You should see: The PCs can communicate over the forwarding path through ROOM.

## If a check fails

- If ports are listening or learning, wait for convergence. If the wrong switch wins, compare all three priorities.

## The finished configuration

The answer for every device is in [answer.cfg](../../examples/srwe-06-stp-root/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- Lower YARD’s priority to 0, wait 55 seconds and find the new root and blocked port. Return YARD to priority 32768 afterward.
