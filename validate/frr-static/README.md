# IPv4 static routes: the CLI's FRR rendering in real FRR

`run_frr_static.py` builds the `validate/l3/fti-routed.json` network in Linux namespaces, but gives no router its static routes or default
gateway through `ip route`. Instead every router runs zebra and staticd, and loads the `ip route ...` lines of `opr-cli SPEC DEVICE --render frr`.
Then `ip route` of every host and router is compared with `engine/tools/dump_routes.mjs`: destination, next hop and interface, exactly.
Then the cable R-ZME:to-eld is taken down on both ends (administratively), zebra's withdrawal is awaited, and the tables are compared again (the routes behind the
cable are gone: R-ELD keeps only its connected route, R-ZME loses 172.16.20.0/24); the cable comes back and they are compared a third time (staticd reinstalls the
routes). The engine's side is its state after `setLink` (`dump_routes.mjs SPEC CABLE`).
The routes FRR installed must carry zebra's static protocol, so a route placed by anything else cannot make the comparison pass.

A second network, `static-floating.json`, adds routes with a next hop and an exit interface (`ip route PREFIX NEXTHOP IFNAME`) and floating routes (distance 150, `ip route PREFIX NEXTHOP IFNAME 150`) through a third router. The cable R1-R2 is cut and restored: the primary routes go away with their interface, the floating ones take over, and then they swap back.

Run it with `validate/docker/run.sh frrstatic` (CI step "Static routes from the CLI's FRR rendering"). `results.md` and `mismatches.json`
are written by the run; in CI a mismatch is also printed and annotated.
