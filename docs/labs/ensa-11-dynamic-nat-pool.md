# Translate inside hosts with a NAT pool

**Course:** ENSA, Enterprise Networking, Security and Automation. **Topic:** IPv4 address translation. **Time:** about 25 minutes.

Let two inside PCs reach an outside server using addresses taken from a pool.

Task list:

- Evaluate the proper use of addressing technologies and addressing schemes, including: subnetting: classful vs. classless, NAT, PAT, SNAT, public vs. private, DHCP, addressing schemes (unicast, multicast, broadcast).

## The network

A print shop has one router, EDGE. Two PCs sit on the inside network and a web server sits on the outside network. The provider gave the shop the public addresses 203.0.113.20 to 203.0.113.21.

| Device | Model | Role |
|---|---|---|
| EDGE | R2 | NAT router |
| SW | S8 | Inside switch |
| PC1 | PC | Inside PC |
| PC2 | PC | Inside PC |
| WEB | SERVER | Outside server |

Cables:

- PC1:FastEthernet0 to SW:FastEthernet0/1
- PC2:FastEthernet0 to SW:FastEthernet0/2
- EDGE:GigabitEthernet0/0 to SW:GigabitEthernet0/1
- EDGE:GigabitEthernet0/1 to WEB:GigabitEthernet0

Addressing plan:

| Device | Interface or pool | Address | Default gateway |
|---|---|---|---|
| EDGE | Gi0/0 | 10.41.1.1/24 |  |
| EDGE | Gi0/1 | 203.0.113.1/24 |  |
| EDGE | Pool PUBLIC | 203.0.113.20 to 203.0.113.21, /24 |  |
| PC1 | Fa0 | 10.41.1.10/24 | 10.41.1.1 |
| PC2 | Fa0 | 10.41.1.11/24 | 10.41.1.1 |
| WEB | Gi0 | 203.0.113.50/24 |  |

## Start

In Studio, choose **Translate inside hosts with a NAT pool** in the Lab list, or open `examples/ensa-11-dynamic-nat-pool/ensa-11-dynamic-nat-pool.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/ensa-11-dynamic-nat-pool/spec.json DEVICE
```

## Tasks

1. **Address the devices.** Use the plan. WEB needs no gateway: the pool addresses are on its own network.
2. **Mark the inside and the outside.** On EDGE, mark Gi0/0 as inside and Gi0/1 as outside.
3. **Choose who is translated.** Create standard access list 1 that permits 10.41.1.0 with wildcard 0.0.0.255.
4. **Create the pool and the rule.** Define the pool PUBLIC with 203.0.113.20 to 203.0.113.21 and a /24 mask. Translate the hosts in list 1 with that pool.
   Hint: `ip nat pool PUBLIC 203.0.113.20 203.0.113.21 netmask 255.255.255.0`, then `ip nat inside source list 1 pool PUBLIC`.
5. **Test.** Ping WEB from both PCs, then look at the translation table and the statistics on EDGE.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
PC1> enable
PC1> ping 203.0.113.50
```

You should see: PC1 reaches WEB.

```console
PC2> enable
PC2> ping 203.0.113.50
```

You should see: PC2 reaches WEB.

```console
EDGE> enable
EDGE> show ip nat translations
```

You should see: Each PC took its own address from the pool.

```text
Proto  Inside global   Inside local  Outside local   Outside global  Expires in
---    203.0.113.20    10.41.1.10    ---             ---             86395s
---    203.0.113.21    10.41.1.11    ---             ---             86399s
icmp   203.0.113.20:1  10.41.1.10:1  203.0.113.50:1  203.0.113.50:1  22s
icmp   203.0.113.20:2  10.41.1.10:2  203.0.113.50:2  203.0.113.50:2  23s
icmp   203.0.113.20:3  10.41.1.10:3  203.0.113.50:3  203.0.113.50:3  24s
icmp   203.0.113.20:4  10.41.1.10:4  203.0.113.50:4  203.0.113.50:4  25s
icmp   203.0.113.21:5  10.41.1.11:5  203.0.113.50:5  203.0.113.50:5  26s
icmp   203.0.113.21:6  10.41.1.11:6  203.0.113.50:6  203.0.113.50:6  27s
icmp   203.0.113.21:7  10.41.1.11:7  203.0.113.50:7  203.0.113.50:7  28s
icmp   203.0.113.21:8  10.41.1.11:8  203.0.113.50:8  203.0.113.50:8  29s
```

```console
EDGE> show ip nat statistics
```

You should see: The statistics list the pool.

```text
Inside interfaces:  GigabitEthernet0/0
Outside interfaces: GigabitEthernet0/1
Overload: off   Fixed mappings: 0
Flows being translated: 10   Table hits: 8   Misses: 8
Pool PUBLIC: 203.0.113.20 - 203.0.113.21, netmask 255.255.255.0, 2 addresses, 2 in use (100%), 0 misses; used by list 1
```

## If a check fails

- If no ping works, check the inside and outside markings and the access list.
- If a PC gets no translation, check that the access list permits its address and that the rule names the pool.

## Go further

- Add a third inside PC. With only two pool addresses, find out what happens to its ping, and what `overload` on the rule changes.
