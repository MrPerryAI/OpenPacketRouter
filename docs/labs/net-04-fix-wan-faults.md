# Restore a branch office WAN link

**Course:** NET, Computer Networking task list. **Topic:** Troubleshooting. **Time:** about 45 minutes.

Work from the cable up: link address, next hop, return route and name server, and prove each fix with a show command.

Task list:

- Troubleshoot and resolve common WAN issues, such as loss of connectivity, DNS, router configurations, and default gateways.
- Implement network troubleshooting methodologies.
- Explain the purpose and properties of routing, including IGP vs. EGP, static vs. dynamic, next hop, interpret routing tables and how they pertain to path selection, convergence (steady state).
- Categorize common WAN technology types and properties.

## The network

A branch office reaches the headquarters server over a serial WAN link between two routers. Since a maintenance window, the branch PC cannot reach the server by address or by name. Both routers are powered and cabled correctly.

| Device | Model | Role |
|---|---|---|
| BRPC | PC | Branch PC |
| BR | R2 | Branch router |
| HQ | R2 | Headquarters router |
| SRV | SERVER | Headquarters server and DNS |

Cables:

- BRPC:FastEthernet0 to BR:GigabitEthernet0/0
- BR:Serial0/1/0 to HQ:Serial0/1/0 (serial cable)
- HQ:GigabitEthernet0/0 to SRV:GigabitEthernet0

Addressing plan:

| Device | Interface | IPv4 address | Gateway or route |
|---|---|---|---|
| BRPC | Fa0 | 10.70.1.10/24 | gateway 10.70.1.1, DNS 10.70.2.53 |
| BR | Gi0/0 | 10.70.1.1/24 |  |
| BR | Se0/1/0 | 10.70.12.1/30 | default route via 10.70.12.2, HDLC, clock rate 64000 |
| HQ | Se0/1/0 | 10.70.12.2/30 | route to 10.70.1.0/24 via 10.70.12.1, HDLC |
| HQ | Gi0/0 | 10.70.2.1/24 |  |
| SRV | Gi0 | 10.70.2.53/24 | gateway 10.70.2.1; answers DNS for www.hq.test |

## Start

In Studio, choose **Restore a branch office WAN link** in the Lab list, or open `examples/net-04-fix-wan-faults/net-04-fix-wan-faults.opr` with Open project. Every device is cabled and configured, but the network has faults you must find.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-04-fix-wan-faults/spec.json DEVICE
```

## Tasks

1. **Start at the bottom.** On BR run `show interfaces s0/1/0` and `show ip interface brief`. Both ends of a serial link need the same encapsulation, and addresses in the same subnet. Compare the address and encapsulation with HQ.
2. **Follow the path out.** From BRPC ping its gateway, then the BR serial address, then the HQ serial address 10.70.12.2, then SRV at 10.70.2.53. The first address that fails marks the layer to look at. Read `show ip route` on BR for the next hop of the default route.
3. **Follow the path back.** A reply needs a route too. Run `show ip route` on HQ and look for the branch LAN.
4. **Check names last.** When ping to SRV works, run `nslookup www.hq.test` from BRPC. A failure here with a working ping points to the DNS setting on the PC.
5. **Record the fix.** For each fault write the symptom, the command that showed it and the command that fixed it.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
HQ> enable
HQ> show interfaces s0/1/0
```

You should see: The serial line is up and HQ has the second address of the 10.70.12.0/30 subnet.

```text
Serial0/1/0 is up, line protocol is up
  Serial line, point-to-point: no MAC address, no ARP
  Frames on the cable: 0 sent, 0 received
  30 second input rate 0 bits/sec, 0 packets/sec
  30 second output rate 0 bits/sec, 0 packets/sec
  0 packets input, 0 bytes, 0 input drops
  0 input errors, 0 CRC, 0 runts, 0 giants
  0 packets output, 0 bytes, 0 output drops
  IPv4 address 10.70.12.2/30
  Encapsulation HDLC, no clock rate set
```

```console
BR> enable
BR> show ip route
```

You should see: BR's default route uses HQ as the next hop.

```text
Legend: C = connected network, S = static route

C  10.70.1.0/24 on GigabitEthernet0/0 (directly connected)
C  10.70.12.0/30 on Serial0/1/0 (directly connected)
S  0.0.0.0/0 via 10.70.12.2, out Serial0/1/0
```

```console
HQ> show ip route
```

You should see: HQ has a route to the branch LAN.

```text
Legend: C = connected network, S = static route

C  10.70.2.0/24 on GigabitEthernet0/0 (directly connected)
C  10.70.12.0/30 on Serial0/1/0 (directly connected)
S  10.70.1.0/24 via 10.70.12.1, out Serial0/1/0
```

```console
BRPC> enable
BRPC> ping 10.70.12.2
```

You should see: BRPC reaches the HQ end of the WAN.

```console
BRPC> ping 10.70.2.53
```

You should see: BRPC reaches the server across the WAN.

```console
BRPC> nslookup www.hq.test
```

You should see: The name resolves through the headquarters DNS server.

```text
Server:  10.70.2.53
Name:    www.hq.test
Address: 10.70.2.53
```

## If a check fails

- If the first hop fails, compare `show interfaces s0/1/0` on both routers: the address, the subnet, the encapsulation and the clock rate.
- If BRPC reaches HQ's serial address but not SRV, HQ probably has no route back to the branch LAN.

## Go further

- Replace the static routes with OSPF on both routers and repeat the checks.
