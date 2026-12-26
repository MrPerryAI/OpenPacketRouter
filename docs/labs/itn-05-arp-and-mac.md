# Watch ARP and MAC addresses relearn

**Course:** ITN, Introduction to Networks. **Topic:** Ethernet and ARP. **Time:** about 20 minutes.

Use a peer's IPv4 address to find its MAC address on a PC and its learned port on a switch.

Task list:

- Identify address formats, including IPv6, IPv4, MAC.
- Explain, compare, and contrast the layers of the TCP/IP and OSI models.
- Categorize common LAN technology types and ethernet properties, e.g., CSMA/CD, broadcast, collision, bonding, speed, distance.

## The network

A repair bench has three PCs connected to SW1 on a single LAN. The technician uses the bench to see what the sender and the switch learn when two PCs exchange traffic.

| Device | Model | Role |
|---|---|---|
| SW1 | S8 | Bench switch |
| PC1 | PC | Sender |
| PC2 | PC | First peer |
| PC3 | PC | Second peer |

Cables:

- PC1:FastEthernet0 to SW1:FastEthernet0/1
- PC2:FastEthernet0 to SW1:FastEthernet0/2
- PC3:FastEthernet0 to SW1:FastEthernet0/3

Addressing plan:

| Device | Interface | IPv4 address |
|---|---|---|
| PC1 | FastEthernet0 | 192.168.50.11/24 |
| PC2 | FastEthernet0 | 192.168.50.12/24 |
| PC3 | FastEthernet0 | 192.168.50.13/24 |

## Start

In Studio, choose **Watch ARP and MAC addresses relearn** in the Lab list, or open `examples/itn-05-arp-and-mac/itn-05-arp-and-mac.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/itn-05-arp-and-mac/spec.json DEVICE
```

## Tasks

1. **Address the PCs.** Assign each PC its address and mask from the plan. Leave the default gateway unset because all three PCs share one subnet.
2. **Follow an address through both tables.** Give the switch ports 30 seconds in Realtime to start forwarding. From PC1, ping PC2. Use `show arp` on PC1 to find PC2's MAC address, then use `show mac address-table` on SW1 to find the port associated with that MAC. On PC1, the State column of `show arp` reads `reachable` when the address answered recently, `stale` when it has not (it is still used), and `delay` or `probe` while the PC is checking it.
3. **Clear and relearn.** Wait about 10 seconds after your last ping: a few seconds after talking, the PCs check each other's address once more, and that would put an entry straight back. Then, in privileged mode, clear PC1's ARP cache with `clear arp` and SW1's learned entries with `clear mac address-table dynamic`. Run both show commands before sending more traffic and check that PC2's entries are gone. Ping PC3 from PC1 and find the new entries for PC3 in both tables.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
PC1> enable
PC1> ping 192.168.50.12
```

You should see: PC2 answers PC1 on the local LAN.

```console
PC1> show arp
```

You should see: PC1 has an IPv4-to-MAC mapping for PC2.

```text
Address        MAC                Interface      State
192.168.50.12  02:00:00:00:00:0c  FastEthernet0  reachable
```

```console
SW1> enable
SW1> show mac address-table
```

You should see: SW1 has learned MAC addresses on the ports facing PC1 and PC2.

```text
VLAN  MAC                Port             Age (s)
1     02:00:00:00:00:0b  FastEthernet0/1  1
1     02:00:00:00:00:0c  FastEthernet0/2  1
2 entries
```

```console
PC1> ping 192.168.50.12
```

You should see: PC2 still answers. This gives the PCs' own address check time to finish before you clear.

```console
PC1> clear arp
```

You should see: PC1 clears its learned ARP entries.

```text
Cleared 1 neighbor entry.
```

```console
SW1> clear mac address-table dynamic
```

You should see: SW1 clears its dynamic MAC entries.

```text
Cleared 2 MAC address entries.
```

```console
PC1> ping 192.168.50.13
```

You should see: PC3 answers and provides new traffic for both tables.

```console
PC1> show arp
```

You should see: PC1 now has a mapping for PC3. The old mapping for PC2 is absent.

```text
Address        MAC                Interface      State
192.168.50.13  02:00:00:00:00:0d  FastEthernet0  reachable
```

```console
SW1> show mac address-table
```

You should see: SW1 has learned the MAC addresses on PC1's and PC3's ports. PC2's port has no learned MAC address.

```text
VLAN  MAC                Port             Age (s)
1     02:00:00:00:00:0b  FastEthernet0/1  1
1     02:00:00:00:00:0d  FastEthernet0/3  1
2 entries
```

## If a check fails

- If the ping fails, check that both PCs are up and have distinct addresses in 192.168.50.0/24.
- If the tables are empty after a clear, repeat the ping before checking them again.

## Go further

- After the checks, ping PC2 again and watch PC2's mappings return while PC3's entries are still present.
