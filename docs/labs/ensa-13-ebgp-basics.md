# Exchange routes between two networks with eBGP

**Course:** ENSA, Enterprise Networking, Security and Automation. **Topic:** WAN routing. **Time:** about 20 minutes.

Use eBGP to exchange IPv4 routes between two autonomous systems.

Task list:

- Identify common IPv4 and IPv6 routing protocols, including link state, distance vector, and hybrid protocols.
- Explain the purpose and properties of routing, including IGP vs. EGP, static vs. dynamic, next hop, interpret routing tables and how they pertain to path selection, convergence (steady state).
- Categorize common WAN technology types and properties.

## The network

A campus and its service provider share an Ethernet link. Each router has a local LAN. Configure the routers so a campus PC can reach the provider’s test PC.

| Device | Model | Role |
|---|---|---|
| CAMPUS | R2 | Campus router, AS 64512 |
| ISP | R2 | Provider router, AS 64513 |
| CPC | PC | Campus PC |
| IPC | PC | Provider test PC |

Cables:

- CPC:FastEthernet0 to CAMPUS:GigabitEthernet0/0
- CAMPUS:GigabitEthernet0/1 to ISP:GigabitEthernet0/1
- ISP:GigabitEthernet0/0 to IPC:FastEthernet0

Addressing plan:

| Device | Interface | Address | Default gateway |
|---|---|---|---|
| CAMPUS | Gi0/0 | 10.12.0.1/24 |  |
| CAMPUS | Gi0/1 | 192.0.2.1/30 |  |
| ISP | Gi0/1 | 192.0.2.2/30 |  |
| ISP | Gi0/0 | 10.13.0.1/24 |  |
| CPC | Fa0 | 10.12.0.10/24 | 10.12.0.1 |
| IPC | Fa0 | 10.13.0.10/24 | 10.13.0.1 |

## Start

In Studio, choose **Exchange routes between two networks with eBGP** in the Lab list, or open `examples/ensa-13-ebgp-basics/ensa-13-ebgp-basics.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/ensa-13-ebgp-basics/spec.json DEVICE
```

## Tasks

1. **Address the links.** Assign the addresses and gateways in the plan. Bring up the router interfaces.
2. **Configure the BGP neighbors.** Start BGP in AS 64512 on CAMPUS and AS 64513 on ISP. On each router, configure the other router’s transit address and AS number. Wait for the session to reach Established.
   Hint: On CAMPUS, use `neighbor 192.0.2.2 remote-as 64513` under `router bgp 64512`.
3. **Advertise the LANs.** On each router, add a BGP network statement for its local LAN. Use `network ADDRESS mask MASK` with the exact prefix and length from the routing table.
4. **Follow the learned routes.** On CAMPUS, identify the provider’s AS in the path to its LAN. Check the routing table on ISP for the return route, then ping between the PCs in both directions.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
CAMPUS> enable
CAMPUS> show ip bgp summary
```

You should see: The session with ISP is Established.

```text
BGP router identifier 192.0.2.1, local AS number 64512
Neighbor   AS     State        Router ID  Prefixes received
192.0.2.2  64513  Established  192.0.2.2  1
```

```console
CAMPUS> show ip bgp
```

You should see: The provider LAN has next hop 192.0.2.2 and AS path 64513.

```text
Status: * valid, > best path
    Network       Next hop   MED  Local pref  Path
*>  10.12.0.0/24  0.0.0.0    0    100         i
*>  10.13.0.0/24  192.0.2.2  0    100         64513 i
```

```console
ISP> enable
ISP> show ip route
```

You should see: The campus LAN is a BGP route via 192.0.2.1.

```text
Legend: C = connected network, S = static route, B = learned through BGP

C  10.13.0.0/24 on GigabitEthernet0/0 (directly connected)
C  192.0.2.0/30 on GigabitEthernet0/1 (directly connected)
B  10.12.0.0/24 via 192.0.2.1, out GigabitEthernet0/1
```

```console
CPC> enable
CPC> ping 10.13.0.10
```

You should see: The campus PC reaches the provider test PC.

```console
IPC> enable
IPC> ping 10.12.0.10
```

You should see: The provider test PC reaches the campus PC.

## If a check fails

- If the session stays down, check that each router can ping the other router’s transit address. Compare each remote AS with the AS on the other router.
- If the session comes up but a LAN prefix is missing, check that the advertising router has that exact prefix in its routing table.
