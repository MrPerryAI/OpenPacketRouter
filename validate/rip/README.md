# RIPv2 vs FRRouting ripd

Checks the engine's RIP against real `ripd`, table by table and packet by packet.

## Run it

```
validate/docker/run.sh rip
RIP_RENDER=cli validate/docker/run.sh rip
```

CI step: **RIPv2 vs FRRouting ripd (tables and packets on every cable)**. It runs both forms. With `RIP_RENDER=cli` ripd's configuration comes only from the device CLI's FRR rendering instead of the script's own translation of the spec. The CI step also unloads the runner's AppArmor `ripd` profile first (it denies ripd's pid file in the per-router directories). The image has FRR (`validate/docker/Dockerfile`).

## How Linux is built

Namespaces as in `validate/l3`. Every router with a `rip` key runs its own `zebra` and `ripd`, configured with `network`, `passive-interface`, `timers basic` and the split-horizon mode per interface (simple, poisoned reverse, or off). tcpdump records every RIP packet on every interface. The steps (waits, cable cuts and restores, pings, snapshots) run in the engine with `engine/tools/run_rip.mjs`.

## Cases

All with 5 s updates, 15 s timeout, 10 s garbage timers:

| Spec | Steps |
|---|---|
| `rip-chain` | H1 – R1 – R2 – R3 – H3, poisoned reverse, passive host port. Converge, ping, cut R2–R3, routes go to metric 16, garbage collected, restore, ping |
| `rip-big` | 200 connected networks on 802.1Q subinterfaces, sent 25 routes to a packet |
| `rip-lan` | Three routers on a switch, R3 silenced by cutting its switch port: timeout, garbage collection, restore |
| `rip-nosplit` | Two routers with split horizon off; the host LAN is cut and the false routes bounce at metric 16 |

## Compared, at every snapshot

- The RIP table of every router (`show ip rip`: type, network, next hop, metric).
- The last periodic update from every router on every cable direction: source, destination, TTL, command, version and every route entry (network, mask, next hop, metric, tag), in order, and which cables carry updates.
- Since the previous snapshot: per cable direction which networks were newly advertised with metric 16 (carrier loss, timeouts), and which cables carried a Request. Poisoned-reverse entries repeated in every update do not count.
- Ping results at steps that ask for one.

## Not compared

- Exact send times. FRR moves every periodic update by up to ±update/4 at random and waits 1–5 s between triggered updates; the engine is exact. The number of updates per cable is listed, not compared.
- RIP authentication, route redistribution, RIPv1, offset lists.
- `examples/count-to-infinity` (the engine's `triggered: false` teaching knob) is not an FRR behaviour and is covered by engine tests only.

Output: `results.md` and `mismatches.json` here.
