# Redistribution between EIGRP and OSPF

**What it shows:** How a border router carries routes between two routing protocols, so hosts on both sides can reach each other.

**The network:** H1 - R1 - R2 - R3 - R4 - H4. R1, R2 and R3 run EIGRP (AS 10). R3 and R4 run OSPF. R3 is the border router: it has `redistribute ospf` under `router eigrp 10` and `redistribute eigrp` under `router ospf`.

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

Advance the clock about 90 seconds before checking routes: OSPF needs time to elect and exchange its database.

On **R3**:

```console
R3> enable
R3# show running-config
R3# show ip route
```

- `show running-config`: Under `router eigrp 10` a `redistribute ospf 1 metric ...` line gives the routes taken from OSPF a starting metric; under `router ospf` a `redistribute eigrp` line does the same the other way.
- `show ip route`: R3's own OSPF route to 172.16.4.0/24, and the EIGRP routes it learned from R2.

On **R1**:

```console
R1> enable
R1# show ip route
R1# show ip eigrp topology
```

- `show ip route`: 172.16.4.0/24 and 172.16.34.0/24 as `D EX`, external EIGRP routes (distance 170 instead of 90). The second is the subnet between R3 and R4: R3 is connected to it and runs OSPF there, so it is redistributed too.
- `show ip eigrp topology`: the same prefix with its metric, learned from R2.

On **R4**:

```console
R4> enable
R4# show ip route
```

- `show ip route`: 10.1.0.0/24, 10.12.0.0/24 and 10.23.0.0/24 learned through OSPF as external routes.

## What to expect

- H1 and H4 reach each other. The routes cross the border router in both directions.
- A route that is redistributed is only as good as its starting metric: EIGRP needs one (`metric` on the redistribute line or `default-metric`), OSPF defaults to 20.

## Change something

On R3, enter `router eigrp 10` and `no redistribute ospf 1`. After a few seconds R1 loses the routes to 172.16.4.0/24 and 172.16.34.0/24 and the ping from H1 to H4 stops.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/eigrp-ospf-border/spec.json examples/eigrp-ospf-border/actions.json --text
```

`--text` prints a readable report of what every device did. Without it you get JSON with the frames on each cable.

This is a teaching model of redistribution at a single border router. The details and what is compared with real daemons are in [the validation notes](../../validate/eigrp/README.md).

Developer notes are in [the lab's own README](../../examples/eigrp-ospf-border/README.md).

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/eigrp-ospf-border/spec.json DEVICE
```
