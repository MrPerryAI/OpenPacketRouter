# EIGRP feasible successor

H1 - R1 - {R2, R3} - R4 - H4. R1 reaches R4's LAN over R2 (successor) and over R3 (feasible successor, slower because R1's link to R3 is set to 10 Mbit/s). The R1-R2 cable is cut and restored.

```bash
node engine/bin/openpacketrouter.mjs run examples/eigrp-failover/spec.json examples/eigrp-failover/actions.json --text
```

| Step | What to see |
|---|---|
| after 20 s | `eigrpTopology` on R1: 10.4.0.0/24 FD 33280 via R2 (successor), via R3 263680/30720 (feasible: 30720 < 33280). The ping works. |
| R1-R2 cable cut | R1 switches to R3 at once: FD 263680, no query. The ping works. |
| cable restored | R2 is the successor again, R3 the feasible successor. |

Not compared with a real daemon: see [validate/eigrp/README.md](../../validate/eigrp/README.md).
