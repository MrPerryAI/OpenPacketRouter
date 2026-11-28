# LLDP neighbors

R1, R2 and H are cabled in a line: R1 - R2 - H. All three run LLDP (advertise every 5 s, hold multiplier 2). Each learns only its direct neighbors, so R1 and H never see each other. Cutting the R1-R2 cable drops the neighbor on both ends at once (carrier lost); without carrier loss a neighbor would be dropped only when its hold time (10 s) ran out.

```bash
node engine/bin/openpacketrouter.mjs run examples/lldp-neighbors/spec.json examples/lldp-neighbors/actions.json --text
```

On a router or host: `show lldp` and `show lldp neighbors` (add `| json`).
