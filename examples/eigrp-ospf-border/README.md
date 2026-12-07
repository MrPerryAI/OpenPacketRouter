# Redistribution between EIGRP and OSPF

H1 - R1 - R2 - R3 - R4 - H4. R1, R2 and R3 run EIGRP AS 10, R3 and R4 run OSPF. R3 redistributes in both directions.

```bash
node engine/bin/openpacketrouter.mjs run examples/eigrp-ospf-border/spec.json examples/eigrp-ospf-border/actions.json --text
```

| Step | What to see |
|---|---|
| after 90 s | `eigrpTopology` on R1 lists 172.16.4.0/24 as an external route learned from R2. Both pings work. |

Not compared with a real daemon: FRRouting's eigrpd has no redistribution that matches Cisco's, see [validate/eigrp/README.md](../../validate/eigrp/README.md).
