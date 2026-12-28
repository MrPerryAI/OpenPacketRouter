# Join two offices with a GRE tunnel

**Course:** ENSA, Enterprise Networking, Security and Automation. **Topic:** Site-to-site VPN. **Time:** about 35 minutes.

Carry private traffic and routing updates between two sites across a network that knows nothing about them.

Task list:

- Categorize common WAN technology types and properties.
- Configure network access security, such as access control lists, filtering, and VPN tunneling and encryption.
- Identify common IPv4 and IPv6 routing protocols, including link state, distance vector, and hybrid protocols.

## The network

The head office and a branch each have a router connected to the same internet provider. The provider routes its own addresses only, so it cannot carry packets for your private LANs. A GRE tunnel wraps each private packet inside a packet the provider can route. GRE does not encrypt anything.

| Device | Model | Role |
|---|---|---|
| HQ | R2 | Head office router |
| ISP | R2 | Provider router |
| BRANCH | R2 | Branch router |
| HPC | PC | Head office PC |
| BPC | PC | Branch PC |

Cables:

- HPC:FastEthernet0 to HQ:GigabitEthernet0/0
- HQ:GigabitEthernet0/1 to ISP:GigabitEthernet0/0
- ISP:GigabitEthernet0/1 to BRANCH:GigabitEthernet0/1
- BRANCH:GigabitEthernet0/0 to BPC:FastEthernet0

Addressing plan:

| Device | Interface | Address | Default gateway |
|---|---|---|---|
| HQ | Gi0/0 | 10.14.1.1/24 |  |
| HQ | Gi0/1 | 203.0.113.1/30 | 203.0.113.2 |
| HQ | Tunnel0 | 172.16.14.1/30 |  |
| ISP | Gi0/0 | 203.0.113.2/30 |  |
| ISP | Gi0/1 | 198.51.100.2/30 |  |
| BRANCH | Gi0/1 | 198.51.100.1/30 | 198.51.100.2 |
| BRANCH | Gi0/0 | 10.14.2.1/24 |  |
| BRANCH | Tunnel0 | 172.16.14.2/30 |  |
| HPC | Fa0 | 10.14.1.10/24 | 10.14.1.1 |
| BPC | Fa0 | 10.14.2.10/24 | 10.14.2.1 |

## Start

In Studio, choose **Join two offices with a GRE tunnel** in the Lab list. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/ensa-14-gre-tunnel/spec.json DEVICE
```

## Tasks

1. **Address the network.** Give every cabled interface and both PCs their addresses from the plan, and bring up the router interfaces. Do not add the tunnels yet.
2. **Reach the other side of the provider.** On HQ and on BRANCH, add a default route to the provider. Check that HQ can ping 198.51.100.1. The provider needs no routes to your LANs.
   Hint: `ip route 0.0.0.0 0.0.0.0` followed by the address of the provider's end of the link.
3. **Build the tunnel.** On each office router, create Tunnel0 with its address. The tunnel source is the interface that faces the provider. The tunnel destination is the address of the other office's provider-facing interface. Check `show interfaces tunnel 0`, then ping the other end of the tunnel.
   Hint: `interface tunnel 0`, then `ip address`, `tunnel source g0/1` and `tunnel destination`.
4. **Route through the tunnel.** Run OSPF on both office routers. Include the office LAN and the tunnel network. Leave the networks that face the provider out of OSPF. Find the other office's LAN in the routing table and ping from PC to PC.
5. **Look inside a packet.** Ping from HPC to BPC again and open one of the packets on a cable next to the provider. Find the outer addresses, the GRE header and the original addresses. Run `traceroute 10.14.2.10` on HPC and explain why the provider router is not in the list.
6. **Test the tunnel's size limit.** The new headers take room, so the tunnel carries smaller packets than an Ethernet link. On HQ, run `ping 10.14.2.1 size 1400 df-bit`, then try size 1472 with df-bit, and then size 1472 without it.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

At the HQ console:

```console
Router> enable
Router# show interfaces tunnel 0
```

You should see: Tunnel0 is up and points at the branch.

```text
Tunnel0 is up, line protocol is up
  Internet address is 172.16.14.1/30
  Tunnel source 203.0.113.1 (GigabitEthernet0/1), destination 198.51.100.1
  Tunnel protocol is GRE over IPv4, no key, outer TTL 255, MTU 1476 bytes
  Keepalive is not set
```

At the HQ console:

```console
Router# show ip ospf neighbor
```

You should see: HQ and BRANCH are OSPF neighbors through the tunnel.

```text
Neighbor ID   State  Role  Address      Interface
198.51.100.1  Full   -     172.16.14.2  Tunnel0
```

At the HQ console:

```console
Router# show ip route
```

You should see: The branch LAN is an OSPF route out Tunnel0.

```text
Legend: C = connected network, S = static route, O = learned through OSPF

C  10.14.1.0/24 on GigabitEthernet0/0 (directly connected)
C  203.0.113.0/30 on GigabitEthernet0/1 (directly connected)
C  172.16.14.0/30 on Tunnel0 (directly connected)
S  0.0.0.0/0 via 203.0.113.2, out GigabitEthernet0/1
O  10.14.2.0/24 via 172.16.14.2 (cost 1001), out Tunnel0
```

```console
HPC> enable
HPC# ping 10.14.2.10
```

You should see: The head office PC reaches the branch PC.

```console
BPC> enable
BPC# ping 10.14.1.10
```

You should see: The branch PC reaches the head office PC.

At the HQ console:

```console
Router# ping 10.14.2.1 size 1472 df-bit
```

You should see: A packet too large for the tunnel, with df-bit set, is refused.

## If a check fails

- If Tunnel0 says line protocol is down, read the line under it in `show interfaces tunnel 0`: it gives the reason. A missing default route is the usual one.
- If the tunnel is up but nothing crosses it, compare the two routers: each tunnel destination must be the other router's tunnel source address.
- If the tunnel goes up and down and a message mentions recursive routing, a network facing the provider is in OSPF. The router then tries to reach the tunnel's destination through the tunnel. Remove that network statement.

## Go further

- Add `keepalive 5 3` to HQ's tunnel, shut down BRANCH's tunnel, and watch how long HQ takes to notice. Try it again without the keepalive.
- Add `tunnel key 100` on one router only and find out what happens to the ping.
