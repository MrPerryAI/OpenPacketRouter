# OSPF external routes

**What it shows:** how routes from outside OSPF (a connected LAN, a static route) get into OSPF through a router called an ASBR, and how the two external metric types (E1 and E2) count cost differently.

**The network:** H1 - R1 - R2 - R3 - H3. All three routers are in area 0. R3 has a LAN (10.30.0.0/24) with H3 on it that is *not* in OSPF, and a static route to 10.99.0.0/24 through H3's address. R3 is told to redistribute both into OSPF: the connected LAN as type 1 with metric 5, the static route as type 2 with metric 20.

## Run it

```bash
node engine/bin/openpacketrouter.mjs run examples/ospf-external/spec.json examples/ospf-external/actions.json --text
```

`--text` prints what every router did. OSPF routes appear while the run's clock advances, so use the run command for routing results; the console shows configuration.

## Try it on a device console

Open a console with `node cli/bin/opr-cli.mjs examples/ospf-external/spec.json R3`, or use the Studio.

```console
R3> enable
R3> show running-config
```

- `redistribute connected metric 5 metric-type 1` and `redistribute static metric 20 metric-type 2` under `router ospf` are what turn R3 into an ASBR.
- Only `eth0` is in `network interface eth0`. The LAN on `eth1` never runs OSPF; it reaches the others only as an external route.
- `ip route 10.99.0.0/24 10.30.0.2` is the static route being redistributed.

## What to expect

In the run report:

- Right at the start: `R3 originate external LSA 10.30.0.0 ... metric 5 E1` and `... 10.99.0.0 ... metric 20 E2`. These are the type 5 LSAs. A few seconds later R2 and R1 each log `external LSA ... new`: the whole area learns them.
- Ping H1 to H3 works. The first router logs `OSPF route 10.30.0.0/24 via 10.12.0.2 (cost 20)`. That is **E1**: 5 (R1 to R2) + 10 (R2 to R3) + 5 (R3's own metric) = 20. The cost grows with the distance to the ASBR.
- The ping towards 10.99.0.1 gets no answer, but the report shows `OSPF route 10.99.0.0/24 via 10.12.0.2 (cost 20)` on R1 and `(cost 20)` again on R2. That is **E2**: the metric stays 20 no matter how far you are from R3. Only the ASBR's number counts.

## Change something

Make the static route type 1. On R3:

```text
enable
configure terminal
router ospf
redistribute static metric 20 metric-type 1
end
```

Edit `spec.json` the same way (set R3's static entry in `redistribute` to `"metricType": 1`) and run again. R1 now logs `OSPF route 10.99.0.0/24 via 10.12.0.2 (cost 35)`: 20 plus the 15 it costs to reach R3. The route is the same; only the way the cost is counted changed.
