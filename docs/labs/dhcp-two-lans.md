# A router as DHCP server for two LANs

**What it shows:** A router that is the gateway of two LANs and also their DHCP server, with one pool per LAN, each with its own gateway and lease time. The pool is chosen by the interface the request came in on.

**The network:** R1 has `lan-a` (192.168.10.0/24, switch SW-A, PCA1 and PCA2) and `lan-b` (192.168.20.0/24, switch SW-B, PCB1 and PCB2). All four PCs are in DHCP mode.

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

The PCs ask for their addresses by themselves when the network comes up, so the consoles already show leases.

On **R1**:

```console
R1> enable
R1> show ip dhcp pool
R1> show ip dhcp binding
R1> show running-config
```

- `enable`: Privileged mode.
- `show ip dhcp pool`: Two pools, STAFF on `lan-a` and LAB on `lan-b`, with their ranges, gateways, lease times and how many addresses are leased.
- `show ip dhcp binding`: Each PC's address, MAC, pool, lease and time left (STAFF leases are 3600 s, LAB leases 600 s).
- `show running-config`: The two `ip dhcp pool` blocks, each with its name and `lease`.

On **PCB1**:

```console
PCB1> ipconfig /all
PCB1> nslookup gateway.school.lan
```

- `ipconfig /all`: The LAB address, 192.168.20.1 as gateway and DNS server, the DHCP server and the 600 s lease timers.
- `nslookup gateway.school.lan`: R1 also runs a DNS service; the PC asks the DNS server DHCP told it about.

## What to expect

- Each PC's DISCOVER is a broadcast that reaches only its own LAN. R1 answers from the pool whose network matches the interface it arrived on.
- PCA1 and PCA2 get 192.168.10.100 and .101; PCB1 and PCB2 get 192.168.20.100 and .101.
- PCA1 can ping PCB1 across R1, because DHCP gave each PC its LAN's gateway.

## Change something

Make R1 relay LAB's requests to a server elsewhere instead: delete the second pool and add `ip helper-address ...` on `lan-b` (a relay applies only to the interface it is set on, so `lan-a` keeps being served by R1). Or give LAB a one-address range: the second PC on that LAN gets nothing.

The relay case is [DHCP through a relay](dhcp-relay.md).

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/dhcp-two-lans/spec.json examples/dhcp-two-lans/actions.json --text
```

`--text` prints a readable report of what every device did. Without it you get JSON with the frames on each cable.

Developer notes are in [the lab's own README](../../examples/dhcp-two-lans/README.md).

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/dhcp-two-lans/spec.json DEVICE
```
