# Route between sites over a serial WAN

**Course:** ENSA, Enterprise Networking, Security and Automation. **Topic:** OSPF. **Time:** about 25 minutes.

Make two site LANs reachable over a point-to-point OSPF adjacency on a serial line.

Task list:

- Categorize common WAN technology types and properties.
- Identify common IPv4 and IPv6 routing protocols, including link state, distance vector, and hybrid protocols.

## The network

A water utility connects its dispatch office to a pump station over a serial line. A PC at each site plugs into its local router's Ethernet port. The dispatch router is cabled to the DCE end of the serial line.

| Device | Model | Role |
|---|---|---|
| DISPATCH | R2 | Dispatch router and DCE |
| PUMP | R2 | Pump station router and DTE |
| DESK | PC | Dispatch PC |
| CONTROL | PC | Pump station PC |

Cables:

- DESK:FastEthernet0 to DISPATCH:GigabitEthernet0/0
- DISPATCH:Serial0/1/0 to PUMP:Serial0/1/0 (serial cable)
- PUMP:GigabitEthernet0/0 to CONTROL:FastEthernet0

Addressing plan:

| Device | Interface | Address | Default gateway |
|---|---|---|---|
| DISPATCH | Gi0/0 | 10.19.1.1/24 |  |
| DISPATCH | Se0/1/0 | 10.19.12.1/30 |  |
| PUMP | Se0/1/0 | 10.19.12.2/30 |  |
| PUMP | Gi0/0 | 10.19.2.1/24 |  |
| DESK | Fa0 | 10.19.1.10/24 | 10.19.1.1 |
| CONTROL | Fa0 | 10.19.2.10/24 | 10.19.2.1 |

## Start

In Studio, choose **Route between sites over a serial WAN** in the Lab list. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/ensa-09-wan-serial-and-ospf/spec.json DEVICE
```

## Tasks

1. **Address the LANs.** Configure the router Ethernet ports and both PCs from the plan. Bring the Ethernet ports up and confirm each PC can ping its local gateway.
2. **Bring up the serial line.** Address both Se0/1/0 ports and use HDLC on both. Configure a clock rate of 64000 bits per second on DISPATCH only. Bring both ports up and check the line protocol.
3. **Exchange routes.** Run OSPF in area 0 on both routers and include both connected networks on each. Set the router IDs to 1.1.1.1 on DISPATCH and 2.2.2.2 on PUMP. Make each PC-facing interface passive.
4. **Verify the WAN path.** Confirm that the serial adjacency comes up as point-to-point and that each router learns the opposite LAN. Ping between the PCs in both directions.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

At the DISPATCH console:

```console
Router> enable
Router# show interfaces s0/1/0
```

You should see: The serial line protocol is up and DISPATCH uses HDLC at 64000 bits per second.

```text
Serial0/1/0 is up, line protocol is up
  Serial line, point-to-point: no MAC address, no ARP
  Frames on the cable: 18 sent, 17 received
  30 second input rate 108 bits/sec, 0 packets/sec
  30 second output rate 108 bits/sec, 0 packets/sec
  17 packets input, 1366 bytes, 0 input drops
  0 input errors, 0 CRC, 0 runts, 0 giants
  18 packets output, 1424 bytes, 0 output drops
  IPv4 address 10.19.12.1/30
  Encapsulation HDLC, clock rate 64000 bit/s (this end is the DCE: it supplies the clock)
```

At the DISPATCH console:

```console
Router# show ip ospf interface
```

You should see: OSPF treats the serial interface as point-to-point.

```text
Interface           State           Type            Cost  Priority  DR         BDR      Area     Authentication
GigabitEthernet0/0  DR              broadcast       1     1         10.19.1.1  0.0.0.0  0.0.0.0  none
Serial0/1/0         Point-To-Point  point-to-point  65    1         0.0.0.0    0.0.0.0  0.0.0.0  none
```

At the DISPATCH console:

```console
Router# show ip ospf neighbor
```

You should see: PUMP is fully adjacent on the serial port.

```text
Neighbor ID  State  Role  Address     Interface
2.2.2.2      Full   -     10.19.12.2  Serial0/1/0
```

At the DISPATCH console:

```console
Router# show ip route
```

You should see: DISPATCH learns the pump station LAN across the WAN.

```text
Legend: C = connected network, S = static route, O = learned through OSPF

C  10.19.1.0/24 on GigabitEthernet0/0 (directly connected)
C  10.19.12.0/30 on Serial0/1/0 (directly connected)
O  10.19.2.0/24 via 10.19.12.2 (cost 66), out Serial0/1/0
```

At the PUMP console:

```console
Router> enable
Router# show ip route
```

You should see: PUMP learns the dispatch LAN across the WAN.

```text
Legend: C = connected network, S = static route, O = learned through OSPF

C  10.19.2.0/24 on GigabitEthernet0/0 (directly connected)
C  10.19.12.0/30 on Serial0/1/0 (directly connected)
O  10.19.1.0/24 via 10.19.12.1 (cost 66), out Serial0/1/0
```

```console
DESK> enable
DESK# ping 10.19.2.10
```

You should see: The dispatch PC reaches the pump station PC.

```console
CONTROL> enable
CONTROL# ping 10.19.1.10
```

You should see: The pump station PC reaches the dispatch PC.

## If a check fails

- If line protocol is down, check the clock rate on DISPATCH, matching HDLC encapsulation and that both serial ports are enabled.
- If the line is up but there is no neighbor, check that both serial addresses belong to 10.19.12.0/30 and that both routers include it in area 0.

## Go further

- Change encapsulation to PPP on one end, check line protocol, then match it on the other end and verify that connectivity returns.
