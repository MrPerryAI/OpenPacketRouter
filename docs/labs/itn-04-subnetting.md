# Divide a /24 into four /26 subnets

**Course:** ITN, Introduction to Networks. **Topic:** IPv4 addressing. **Time:** about 30 minutes.

Derive the network, usable host range, and broadcast address for each /26 and route between three of them.

Task list:

- Evaluate the proper use of addressing technologies and addressing schemes, including: subnetting: classful vs. classless, NAT, PAT, SNAT, public vs. private, DHCP, addressing schemes (unicast, multicast, broadcast).
- Identify address formats, including IPv6, IPv4, MAC.

## The network

A community centre wants separate subnets for the office, studio, and classroom, with one block reserved for later. Each room's PC is cabled directly to a different port on R1 for the initial setup.

| Device | Model | Role |
|---|---|---|
| R1 | R4 | Centre router |
| OFFICE | PC | Office PC |
| STUDIO | PC | Studio PC |
| CLASS | PC | Classroom PC |

Cables:

- R1:GigabitEthernet0/0 to OFFICE:FastEthernet0
- R1:GigabitEthernet0/1 to STUDIO:FastEthernet0
- R1:GigabitEthernet0/2 to CLASS:FastEthernet0

## Start

In Studio, choose **Divide a /24 into four /26 subnets** in the Lab list, or open `examples/itn-04-subnetting/itn-04-subnetting.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/itn-04-subnetting/spec.json DEVICE
```

## Tasks

1. **Calculate four blocks.** Start with 192.168.10.0/24 and borrow two host bits to create four /26 subnets. Convert /26 to a dotted-decimal subnet mask and use the six remaining host bits to calculate the block size.
   Hint: Each block has 2 to the power of 6 addresses, including its network and broadcast addresses.
2. **Write the subnet table.** Starting at 192.168.10.0, add one block size to find each next subnet. Record the subnet, first usable address, last usable address, and broadcast address for all four blocks. The last address in each block is its broadcast address.
3. **Assign three blocks.** Use the first block for OFFICE on R1's GigabitEthernet0/0, the second for STUDIO on GigabitEthernet0/1, and the third for CLASS on GigabitEthernet0/2. Reserve the fourth block. Assign the first usable address in each active block to R1 and the last usable address to the PC.
4. **Bring up the LANs.** Configure the addresses and /26 masks on R1 and the PCs, enable the three router ports, and set each PC's default gateway to R1's address on its subnet. Ping between the PCs and compare the connected routes with your subnet table.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
R1> enable
R1> show ip route
```

You should see: R1 has three connected /26 routes. The reserved fourth block is absent.

```text
Legend: C = connected network, S = static route

C  192.168.10.0/26 on GigabitEthernet0/0 (directly connected)
C  192.168.10.64/26 on GigabitEthernet0/1 (directly connected)
C  192.168.10.128/26 on GigabitEthernet0/2 (directly connected)
```

```console
OFFICE> enable
OFFICE> ping 192.168.10.126
```

You should see: OFFICE reaches STUDIO at the last usable address in the second block.

```console
STUDIO> enable
STUDIO> ping 192.168.10.190
```

You should see: STUDIO reaches CLASS at the last usable address in the third block.

## If a check fails

- If R1 lists a /24 route, check that the mask on every cabled router port is 255.255.255.192.
- If a PC can reach its gateway only, check the other PC's mask and default gateway.

## Go further

- Compare your calculations with the completed plan.

  | Subnet | First host | Last host | Broadcast |
  |---|---|---|---|
  | 192.168.10.0/26 | 192.168.10.1 | 192.168.10.62 | 192.168.10.63 |
  | 192.168.10.64/26 | 192.168.10.65 | 192.168.10.126 | 192.168.10.127 |
  | 192.168.10.128/26 | 192.168.10.129 | 192.168.10.190 | 192.168.10.191 |
  | 192.168.10.192/26 | 192.168.10.193 | 192.168.10.254 | 192.168.10.255 |

- Temporarily give OFFICE a /24 mask, ping STUDIO, then restore the /26. The ping fails: explain why OFFICE tries to reach STUDIO directly with the /24. A Cisco router with proxy ARP turned on would answer for STUDIO and hide this mistake.
