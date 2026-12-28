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

In Studio, choose **Choose the spanning-tree root** in the Lab list. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/srwe-06-stp-root/spec.json DEVICE
```

## Tasks

1. **Enable classic spanning tree.** Use `spanning-tree mode pvst` on all three switches before sending any test traffic.
2. **Choose the root and break the tie.** Use `spanning-tree vlan 1 priority N`. Set bridge priorities to 4096 on ROOM and 8192 on BAY. Leave YARD at its default priority. All three inter-switch links have the same speed, so BAY's lower bridge priority breaks the tie on the BAY–YARD link.
3. **Find the blocked port.** Address the PCs with no default gateway. Use `wait 35` on a console before checking spanning tree. Identify the root ports and the port that blocks, then ping from TECH to DISPATCH.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

At the ROOM console:

```console
Switch> enable
Switch# show spanning-tree vlan 1 detail
```

You should see: ROOM is the root bridge.

```text
VLAN0001
  Protocol: PVST+ (802.1D state machines, one tree per VLAN)
  Root ID    priority 4097, address 0200.0000.0001  (this switch is the root)
             hello 2 s, max age 20 s, forward delay 15 s
  Bridge ID  priority 4097 (priority 4096 + VLAN 1), address 0200.0000.0001

Interface  Role  Sts  Cost  Prio.Nbr  Type
Fa0/1      Dis   DIS  19    128.1     P2p
Fa0/2      Dis   DIS  19    128.2     P2p
Fa0/3      Dis   DIS  19    128.3     P2p
Fa0/4      Dis   DIS  19    128.4     P2p
Fa0/5      Dis   DIS  19    128.5     P2p
Fa0/6      Dis   DIS  19    128.6     P2p
Fa0/7      Desg  FWD  19    128.7     P2p
...
```

At the BAY console:

```console
Switch> enable
Switch# show spanning-tree vlan 1 detail
```

You should see: BAY forwards on its root port Fa0/7 and its designated port Fa0/8.

```text
VLAN0001
  Protocol: PVST+ (802.1D state machines, one tree per VLAN)
  Root ID    priority 4097, address 0200.0000.0001, cost 19, root port Fa0/7
             hello 2 s, max age 20 s, forward delay 15 s
  Bridge ID  priority 8193 (priority 8192 + VLAN 1), address 0200.0000.000b

Interface  Role  Sts  Cost  Prio.Nbr  Type
Fa0/1      Desg  FWD  19    128.1     P2p
Fa0/2      Dis   DIS  19    128.2     P2p
Fa0/3      Dis   DIS  19    128.3     P2p
Fa0/4      Dis   DIS  19    128.4     P2p
Fa0/5      Dis   DIS  19    128.5     P2p
Fa0/6      Dis   DIS  19    128.6     P2p
Fa0/7      Root  FWD  19    128.7     P2p
...
```

At the YARD console:

```console
Switch> enable
Switch# show spanning-tree vlan 1 detail
```

You should see: YARD uses Fa0/7 to reach ROOM and blocks Fa0/8 toward BAY.

```text
VLAN0001
  Protocol: PVST+ (802.1D state machines, one tree per VLAN)
  Root ID    priority 4097, address 0200.0000.0001, cost 19, root port Fa0/7
             hello 2 s, max age 20 s, forward delay 15 s
  Bridge ID  priority 32769 (priority 32768 + VLAN 1), address 0200.0000.0015

Interface  Role  Sts  Cost  Prio.Nbr  Type
Fa0/1      Desg  FWD  19    128.1     P2p
Fa0/2      Dis   DIS  19    128.2     P2p
Fa0/3      Dis   DIS  19    128.3     P2p
Fa0/4      Dis   DIS  19    128.4     P2p
Fa0/5      Dis   DIS  19    128.5     P2p
Fa0/6      Dis   DIS  19    128.6     P2p
Fa0/7      Root  FWD  19    128.7     P2p
...
```

```console
TECH> enable
TECH# ping 10.26.1.12
```

You should see: The PCs can communicate over the forwarding path through ROOM.

## If a check fails

- If ports are listening or learning, wait for convergence. If the wrong switch wins, compare all three priorities.

## Go further

- Lower YARD’s priority to 0, wait 55 seconds and find the new root and blocked port. Return YARD to priority 32768 afterward.
