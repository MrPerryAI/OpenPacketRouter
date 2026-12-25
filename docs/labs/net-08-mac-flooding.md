# Limit how many MAC addresses a port may use

**Course:** NET, Computer Networking task list. **Topic:** Network attacks and defences. **Time:** about 35 minutes.

Explain why a flood of different source addresses is a problem for a switch, and cap a port with port security in restrict mode.

Task list:

- Describe TCP/IP protocol vulnerabilities.
- Evaluate issues that affect device security, such as physical security and network access.
- Explain the advanced features of a switch, such as PoE, spanning tree, VLAN, trunking, port mirroring, port authentication.

## The network

A switch learns one MAC address per source it hears and keeps them in a table of fixed size. A device that sends frames from thousands of invented MAC addresses can fill the table. A full table forces the switch to send frames for unknown destinations out of every port, so other users' traffic can be read from any port. Here four PCs on a small switch stand in for the many addresses: each one has its own MAC address, and they all arrive on one port of SW1.

| Device | Model | Role |
|---|---|---|
| SW1 | S8 | Access switch |
| MINI | S8 | Small switch under a desk |
| FLOOD1 | PC | PC behind MINI |
| FLOOD2 | PC | PC behind MINI |
| FLOOD3 | PC | PC behind MINI |
| FLOOD4 | PC | PC behind MINI |
| SRV | SERVER | File server |

Cables:

- MINI:GigabitEthernet0/1 to SW1:FastEthernet0/1
- FLOOD1:FastEthernet0 to MINI:FastEthernet0/1
- FLOOD2:FastEthernet0 to MINI:FastEthernet0/2
- FLOOD3:FastEthernet0 to MINI:FastEthernet0/3
- FLOOD4:FastEthernet0 to MINI:FastEthernet0/4
- SRV:GigabitEthernet0 to SW1:FastEthernet0/2

Addressing plan:

| Device | Interface | IPv4 address |
|---|---|---|
| SRV | Gi0 | 10.91.0.10/24 |
| FLOOD1 | Fa0 | 10.91.0.11/24 |
| FLOOD2 | Fa0 | 10.91.0.12/24 |
| FLOOD3 | Fa0 | 10.91.0.13/24 |
| FLOOD4 | Fa0 | 10.91.0.14/24 |

## Start

In Studio, choose **Limit how many MAC addresses a port may use** in the Lab list, or open `examples/net-08-mac-flooding/net-08-mac-flooding.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-08-mac-flooding/spec.json DEVICE
```

## Tasks

1. **Address the hosts.** Set the addresses from the plan. Ping SRV from FLOOD1 through FLOOD4 and look at `show mac address-table` on SW1. Every PC behind MINI appears on Fa0/1.
2. **Cap the port.** Clear the learned table with `clear mac address-table dynamic`. On SW1 make Fa0/1 an access port, turn on port security, allow at most 2 addresses, and set the violation mode to restrict. Restrict drops frames from extra addresses and counts them, and the port stays up.
3. **Test the limit.** Ping SRV from FLOOD1, then FLOOD2, then FLOOD3, then FLOOD4. The first two addresses are learned and secured. The third and fourth are over the limit.
4. **Read the evidence.** Run `show port-security interface fa0/1` and `show mac address-table` on SW1. Count the addresses on Fa0/1 and the violations.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
FLOOD1> enable
FLOOD1> ping 10.91.0.10
```

You should see: The first address on the port is learned and works.

```console
FLOOD2> enable
FLOOD2> ping 10.91.0.10
```

You should see: The second address is within the limit.

```console
FLOOD3> enable
FLOOD3> ping 10.91.0.10
```

You should see: The third address is over the limit and is dropped.

```console
FLOOD4> enable
FLOOD4> ping 10.91.0.10
```

You should see: The fourth address is over the limit and is dropped.

```console
SW1> enable
SW1> show port-security interface fa0/1
```

You should see: Fa0/1 allows 2 addresses, has secured 2, runs in restrict mode and has counted violations.

```text
Port FastEthernet0/1
  Port security: enabled
  Port status: secure-up
  Violation mode: restrict
  Aging time: none (addresses do not age)
  Aging type: absolute
  Static address aging: off
  Maximum addresses: 2
  Secured addresses now: 2 (configured 0, sticky 0, learned 2)
  Sticky learning: off
  Last violation source: 02:00:00:00:00:18 (VLAN 1)
  Violation count: 24
```

```console
SW1> show mac address-table
```

You should see: No more than two addresses are on Fa0/1.

```text
VLAN  MAC                Port             Age (s)
1     02:00:00:00:00:15  FastEthernet0/1  27
1     02:00:00:00:00:19  FastEthernet0/2  23
1     02:00:00:00:00:16  FastEthernet0/1  23
3 entries
```

## If a check fails

- If FLOOD3 still works, the port-security limit was probably set after the table was filled. Run `clear mac address-table dynamic`, then ping in the order FLOOD1, FLOOD2, FLOOD3, FLOOD4.
- If FLOOD1 fails, check that Fa0/1 is an access port and that the addresses match the plan.

## Go further

- Change the violation mode to shutdown and ping from FLOOD3. Which port goes down, and who loses service?
