# Share an outside address with PAT

**Course:** ENSA, Enterprise Networking, Security and Automation. **Topic:** IPv4 address translation. **Time:** about 25 minutes.

Generate traffic from both inside PCs and identify their separate translations under one outside address.

Task list:

- Evaluate the proper use of addressing technologies and addressing schemes, including: subnetting: classful vs. classless, NAT, PAT, SNAT, public vs. private, DHCP, addressing schemes (unicast, multicast, broadcast).

## The network

A small parts distributor has two warehouse PCs on a switch connected to its edge router. An order test server plugs into the router's outside port and has an address only on the outside subnet.

| Device | Model | Role |
|---|---|---|
| EDGE | R2 | NAT router |
| SW | S8 | Warehouse switch |
| PICK | PC | Picking station |
| PACK | PC | Packing station |
| ORDERS | SERVER | Outside server |

Cables:

- PICK:FastEthernet0 to SW:FastEthernet0/1
- PACK:FastEthernet0 to SW:FastEthernet0/2
- SW:GigabitEthernet0/1 to EDGE:GigabitEthernet0/0
- EDGE:GigabitEthernet0/1 to ORDERS:GigabitEthernet0

Addressing plan:

| Device | Interface | Address | Default gateway |
|---|---|---|---|
| EDGE | Gi0/0 | 10.16.1.1/24 |  |
| EDGE | Gi0/1 | 198.51.100.1/24 |  |
| PICK | Fa0 | 10.16.1.10/24 | 10.16.1.1 |
| PACK | Fa0 | 10.16.1.11/24 | 10.16.1.1 |
| ORDERS | Gi0 | 198.51.100.50/24 |  |

## Start

In Studio, choose **Share an outside address with PAT** in the Lab list, or open `examples/ensa-06-pat-overload/ensa-06-pat-overload.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/ensa-06-pat-overload/spec.json DEVICE
```

## Tasks

1. **Address both sides.** Use the plan and bring up both router ports. Leave ORDERS without a default gateway.
2. **Select inside sources.** On EDGE, create standard ACL 16 and permit sources from 10.16.1.0/24. Mark Gi0/0 as NAT inside and Gi0/1 as NAT outside.
3. **Enable interface overload.** Use ACL 16 to select traffic for overload and use the address of Gi0/1 for translation.
   Hint: Use the `list` and `interface` options of `ip nat inside source`.
4. **Read the translations.** Ping ORDERS once from each PC, then read the NAT table on EDGE. For ICMP, compare identifiers in the two rows. PAT uses port numbers for TCP and UDP instead.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
PICK> enable
PICK> ping 198.51.100.50 repeat 1
```

You should see: PICK reaches the outside server.

```console
PACK> enable
PACK> ping 198.51.100.50 repeat 1
```

You should see: PACK also reaches the outside server.

```console
EDGE> enable
EDGE> show ip nat translations
```

You should see: Both inside local addresses have separate ICMP entries under the same inside global address.

```text
Proto  Inside global   Inside local  Outside local    Outside global   Expires in
icmp   198.51.100.1:1  10.16.1.10:1  198.51.100.50:1  198.51.100.50:1  28s
icmp   198.51.100.1:2  10.16.1.11:2  198.51.100.50:2  198.51.100.50:2  29s
```

```console
EDGE> show ip nat statistics
```

You should see: The NAT statistics show the inside and outside ports and ACL 16 as the overload selector.

```text
Inside interfaces:  GigabitEthernet0/0
Outside interfaces: GigabitEthernet0/1
Overload: list 16 via GigabitEthernet0/1   Fixed mappings: 0
Flows being translated: 2   Table hits: 2   Misses: 2
```

## If a check fails

- If both pings fail, check the NAT interface markings and the overload rule's outside interface.
- If one PC is absent from the table, check its address, default gateway and the wildcard in ACL 16.

## Go further

- Clear the active translations with `clear ip nat translation *`, then ping from only one PC and compare the table.
