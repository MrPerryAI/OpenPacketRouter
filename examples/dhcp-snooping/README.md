# DHCP snooping

SW has `ip dhcp snooping` on and trusts only port `p1`, where the real DHCP server SRV is plugged in. A rogue DHCP server ROGUE sits on `p3`, and PC1 and PC2 are DHCP clients on `p2` and `p4`.

```bash
node engine/bin/openpacketrouter.mjs run examples/dhcp-snooping/spec.json examples/dhcp-snooping/actions.json --text
```

| Step | What happens | Why |
|---|---|---|
| PC1 asks for an address | PC1 gets 10.0.0.100 from SRV | ROGUE answers the broadcast too, but its OFFER arrives on untrusted `p3` and SW drops it. SW also adds DHCP option 82 (circuit ID = VLAN 1 and port, remote ID = SW's MAC) to PC1's DISCOVER and REQUEST, and removes it from SRV's replies before they reach PC1 |
| the switch's counters | `p3` shows 1 dropped server message | only DHCP server messages (UDP port 67 to 68) are dropped; everything else on `p3` passes |
| PC2 asks next | no offer: SRV's one-address pool is empty | ROGUE would hand out an address, but every one of its offers is dropped (4 in total) |

Option 82 is on because a real switch inserts it by default once snooping is on (`no ip dhcp snooping information option` turns that off). Nothing else changes for the clients: SRV is a plain `server` node, which accepts option 82 and echoes it back (RFC 3046), so every address it hands out is the same as without it. On real gear with a Cisco router as the DHCP server you would also have to tell the router to accept it: `ip dhcp relay information trusted` on its interface (or `ip dhcp relay information trust-all` globally), because a router drops client messages that carry option 82 with relay address 0.0.0.0. A client message that already carries option 82 arriving on an untrusted port is dropped by SW unless `ip dhcp snooping information option allow-untrusted` is set (in this lab nothing sends one). Option 82 is a teaching model: it follows RFC 3046 and Cisco's documented behaviour, not compared with real equipment.

Linux has no DHCP snooping feature; the engine's filtering is validated against nftables bridge rules that drop `udp sport 67 udp dport 68` on untrusted ports (`validate/dhcp-snooping/`). The option 82 handling, the binding table, dynamic ARP inspection and IP source guard are teaching models (see the option 82 paragraph above); only the drop of server messages is compared against Linux.
