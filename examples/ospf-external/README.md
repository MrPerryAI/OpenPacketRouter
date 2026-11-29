# OSPF external routes

H1 - R1 - R2 - R3 - H3, all in OSPF area 0. R3 also hands two routes that did not come from OSPF to the others: its connected LAN 10.30.0.0/24 (`redistribute connected metric 5 metric-type 1`) and a static route to 10.99.0.0/24 (`redistribute static metric 20 metric-type 2`). That makes R3 an ASBR, and it floods both routes as external (type 5) LSAs.

The actions wait for the routers to converge, ping and traceroute H1 to H3, then send a ping towards 10.99.0.1 (nobody answers there, but the route and its cost show in the report).

```bash
node engine/bin/openpacketrouter.mjs run examples/ospf-external/spec.json examples/ospf-external/actions.json --text
node cli/bin/opr-cli.mjs examples/ospf-external/spec.json R3     # then: show running-config
```

The student guide is [docs/labs/ospf-external.md](../../docs/labs/ospf-external.md). The engine's external routes are validated against FRRouting's `ospfd` in `validate/ospf` (case `ospf-redist`).
