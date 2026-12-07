# BGP path selection

R1 - R2 - R4 and R1 - R3 - R5 - R4, one AS per router. R4 learns H1's LAN over both paths and picks the shorter AS path. The R2-R4 cable is cut and restored.

```bash
node engine/bin/openpacketrouter.mjs run examples/bgp-paths/spec.json examples/bgp-paths/actions.json --text
```

| Step | What to see |
|---|---|
| after 25 s | `bgpTable` on R4: both neighbors up, 10.1.0.0/24 via 10.24.0.2, AS path 65002 65001. The ping works. |
| R2-R4 cable cut | R4 has one neighbor left and uses 65005 65003 65001. The ping works. |
| cable restored | The short path is best again. |

Compared with FRRouting bgpd: [validate/bgp/README.md](../../validate/bgp/README.md). The spec is a copy of `validate/bgp/bgp-paths.net`.
