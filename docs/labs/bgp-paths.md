# BGP: the shorter AS path wins

**What it shows:** How routers in different autonomous systems (AS) exchange prefixes with eBGP, how a router picks the shortest AS path, and how it falls back when a cable fails.

**The network:** Five routers, each in its own AS. H1 is behind R1 (AS 65001) and H4 behind R4 (AS 65004). R4 reaches H1's LAN through R2 (AS path 65002 65001) or through R5 and R3 (AS path 65005 65003 65001).

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

Advance the clock about 25 seconds before checking the sessions: BGP neighbors connect, exchange their tables and then choose their best paths.

On **R4**:

```console
R4> enable
R4> show running-config
R4> show ip bgp summary
R4> show ip bgp
R4> show ip bgp neighbors
R4> show ip route
```

- `show running-config`: The `router bgp 65004` block: router ID, neighbors with their AS numbers, and the network R4 originates.
- `show ip bgp summary`: One line per neighbor: its AS, session state and how many prefixes it sent.
- `show ip bgp`: Every path R4 knows. `>` marks the best path to each prefix; the AS path column is what decides here.
- `show ip bgp neighbors`: Each neighbor in more detail: link type, uptime, timers, prefixes received and advertised.
- `show ip route`: The best BGP paths as `B` routes.

## What to expect

- For 10.1.0.0/24 R4 has two paths. The one through R2 (65002 65001) has the shorter AS path and wins. The ping from H4 to H1 works.
- Cut the R2-R4 cable. That eBGP session ends at once, R4 removes the path through R2 and uses 65005 65003 65001. The ping still works.
- Restore the cable. The session returns after a few seconds and the short path wins again.

## Change something

On R4, enter `clear ip bgp *` and then `wait 20`: every session ends and comes back, and the table is rebuilt. Compare `show ip bgp summary` just after the clear and after the wait.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/bgp-paths/spec.json examples/bgp-paths/actions.json --text
```

`--text` prints a readable report of what every device did. Without it you get JSON with the frames on each cable.

The engine runs BGP over its own TCP connections and is compared with FRRouting's `bgpd` on sessions, tables, kernel routes and messages ([validate/bgp/README.md](../../validate/bgp/README.md)).

Developer notes are in [the lab's own README](../../examples/bgp-paths/README.md).

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/bgp-paths/spec.json DEVICE
```
