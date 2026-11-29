# BGP basics: four paths between two ASes

```
              R2 (AS 65002)
             /             \
 H1 - R1 (65001)           R4 (65004) - H4
             \             /
          R3 (65003) - R5 (65005)
```

R1 announces 10.1.0.0/24 and R4 announces 10.4.0.0/24. R4 reaches R1 either through R2 (AS path `65002 65001`) or through R5 and R3 (`65005 65003 65001`). The shorter AS path wins. R2-R4 is cut and restored.

```bash
node engine/bin/openpacketrouter.mjs run examples/bgp-basics/spec.json examples/bgp-basics/actions.json --text
```

The full guide is in [docs/labs/bgp-basics.md](../../docs/labs/bgp-basics.md).
