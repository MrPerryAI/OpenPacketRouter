# BGP basics: four paths between two ASes

**What it shows:** How BGP routers in different autonomous systems (ASes) form sessions, announce their networks, and pick one path when several exist. The shortest AS path wins, and when a cable is cut the network falls back to the longer path.

**The network:** R1 (AS 65001) has the network 10.1.0.0/24 with H1. R4 (AS 65004) has 10.4.0.0/24 with H4. Between them are two routes:

```
              R2 (AS 65002)
             /             \
 H1 - R1 (65001)           R4 (65004) - H4
             \             /
          R3 (65003) - R5 (65005)
```

- Short: R4 - R2 - R1 (AS path `65002 65001`, two ASes).
- Long: R4 - R5 - R3 - R1 (AS path `65005 65003 65001`, three ASes).

Every router sits in its own AS, so every session is eBGP. Timers are short (keepalive 1 s, hold 3 s) so the lab settles quickly.

## Run it

```bash
node engine/bin/openpacketrouter.mjs run examples/bgp-basics/spec.json examples/bgp-basics/actions.json --text
```

`--text` prints what every device did, in order. Without it you get JSON with the frames on each cable. You can also pick the lab in the Studio and press play.

## Try it on a device console

Open a console with `node cli/bin/opr-cli.mjs examples/bgp-basics/spec.json DEVICE`, or use the Studio. Type `?` at any point to see what is allowed. On **R4**:

```console
R4> enable
R4> show running-config
R4> show ip bgp
R4> show ip bgp summary
R4> show ip route
```

- `show running-config`: the `router bgp 65004` block with its neighbors and the network it announces.
- `show ip bgp`: R4 knows two paths to 10.1.0.0/24, marked `>` for the best one. The best is `65002 65001` (next hop 10.24.0.2, through R2); the other is `65005 65003 65001` (next hop 10.45.0.5).
- `show ip bgp summary`: both sessions are `Established`, one prefix received on each.
- `show ip route`: a `B` line, `10.1.0.0/24 via 10.24.0.2, out eth0`, the route BGP installed. The console starts from the network after it has settled, so you see the converged state.

## What the run does

1. Waits 25 seconds. Each router opens a TCP connection to its neighbor on port 179, they exchange `open` messages and the session goes `Idle → Connect → OpenSent → OpenConfirm → Established`.
2. Pings from H4 to H1 and runs a traceroute.
3. Cuts the R2-R4 cable, waits, and traces again.
4. Restores the cable, waits, and traces a third time.

## What to expect

- Within about three seconds of the start every session is `Established` and every router has a line `best paths: 10.1.0.0/24, 10.4.0.0/24` (R1 and R4 first list only their own network, then learn the other).
- The first traceroute from H4 goes `10.4.0.1 → 10.24.0.2 → 10.12.0.1 → 10.1.0.10`: through R2, the short path.
- After the R2-R4 cable is cut, the session between R2 and R4 goes down at once (`Established → Idle` on R2, `Established → Active` on R4). R4 switches to the long path: `10.4.0.1 → 10.45.0.5 → 10.35.0.3 → 10.13.0.1 → 10.1.0.10`.
- After the cable is restored the session comes back and the traceroute returns to the short path.

## Change something

- Give R4's neighbor R5 a higher local preference by adding `"localPref": 200` to that neighbor in `spec.json`. Local preference is checked before AS path length, so R4 now sends traffic to R5 (`10.4.0.1 → 10.45.0.5 → 10.35.0.3 → 10.12.0.1 → 10.1.0.10`) even while the short path is up. Compare with the first traceroute above. (Past R3 the packets can still take R1's other link, which BGP does not control here.)
- Remove `networks` from R1's `bgp` block. R1 stops announcing 10.1.0.0/24: the ping from H4 fails with `net unreachable` and the traceroute stops at R4.
