| Network | Device | Engine routes (same in Linux with FRR staticd?) | Match |
|---|---|---|---|
| validate/l3/fti-routed.json | R-NOC | 4 static + 3 connected | ✓ |
| validate/l3/fti-routed.json | R-ZFW | 1 static + 2 connected | ✓ |
| validate/l3/fti-routed.json | R-ZME | 2 static + 3 connected | ✓ |
| validate/l3/fti-routed.json | R-ELD | 1 static + 2 connected | ✓ |
| validate/l3/fti-routed.json | DNS | 1 static + 1 connected | ✓ |
| validate/l3/fti-routed.json | NOC-MON | 1 static + 1 connected | ✓ |
| validate/l3/fti-routed.json | ZFW-VOICE | 1 static + 1 connected | ✓ |
| validate/l3/fti-routed.json | ZFW-RADAR | 1 static + 1 connected | ✓ |
| validate/l3/fti-routed.json | ZME-VOICE | 1 static + 1 connected | ✓ |
| validate/l3/fti-routed.json | ELD-RADIO | 1 static + 1 connected | ✓ |
| validate/l3/fti-routed.json | ping NOC-MON → 172.16.20.10 | ok from 172.16.20.10 (same in Linux with FRR staticd) | ✓ |
| validate/l3/fti-routed.json | ping ELD-RADIO → 10.0.0.5 | ok from 10.0.0.5 (same in Linux with FRR staticd) | ✓ |
| validate/l3/fti-routed.json | ping NOC-MON → 10.2.0.10 | ok from 10.2.0.10 (same in Linux with FRR staticd) | ✓ |
| validate/l3/fti-routed.json | R-NOC (cable R-ZME:to-eld cut) | 4 static + 3 connected | ✓ |
| validate/l3/fti-routed.json | R-ZFW (cable R-ZME:to-eld cut) | 1 static + 2 connected | ✓ |
| validate/l3/fti-routed.json | R-ZME (cable R-ZME:to-eld cut) | 1 static + 2 connected | ✓ |
| validate/l3/fti-routed.json | R-ELD (cable R-ZME:to-eld cut) | 0 static + 1 connected | ✓ |
| validate/l3/fti-routed.json | DNS (cable R-ZME:to-eld cut) | 1 static + 1 connected | ✓ |
| validate/l3/fti-routed.json | NOC-MON (cable R-ZME:to-eld cut) | 1 static + 1 connected | ✓ |
| validate/l3/fti-routed.json | ZFW-VOICE (cable R-ZME:to-eld cut) | 1 static + 1 connected | ✓ |
| validate/l3/fti-routed.json | ZFW-RADAR (cable R-ZME:to-eld cut) | 1 static + 1 connected | ✓ |
| validate/l3/fti-routed.json | ZME-VOICE (cable R-ZME:to-eld cut) | 1 static + 1 connected | ✓ |
| validate/l3/fti-routed.json | ELD-RADIO (cable R-ZME:to-eld cut) | 1 static + 1 connected | ✓ |
| validate/l3/fti-routed.json | ping NOC-MON → 172.16.20.10 (cable cut) | time exceeded from 10.255.2.2 (same in Linux with FRR staticd) | ✓ |
| validate/l3/fti-routed.json | ping ELD-RADIO → 10.0.0.5 (cable cut) | net unreachable from 172.16.20.1 (same in Linux with FRR staticd) | ✓ |
| validate/l3/fti-routed.json | ping NOC-MON → 10.2.0.10 (cable cut) | ok from 10.2.0.10 (same in Linux with FRR staticd) | ✓ |
| validate/l3/fti-routed.json | R-NOC (cable restored) | 4 static + 3 connected | ✓ |
| validate/l3/fti-routed.json | R-ZFW (cable restored) | 1 static + 2 connected | ✓ |
| validate/l3/fti-routed.json | R-ZME (cable restored) | 2 static + 3 connected | ✓ |
| validate/l3/fti-routed.json | R-ELD (cable restored) | 1 static + 2 connected | ✓ |
| validate/l3/fti-routed.json | DNS (cable restored) | 1 static + 1 connected | ✓ |
| validate/l3/fti-routed.json | NOC-MON (cable restored) | 1 static + 1 connected | ✓ |
| validate/l3/fti-routed.json | ZFW-VOICE (cable restored) | 1 static + 1 connected | ✓ |
| validate/l3/fti-routed.json | ZFW-RADAR (cable restored) | 1 static + 1 connected | ✓ |
| validate/l3/fti-routed.json | ZME-VOICE (cable restored) | 1 static + 1 connected | ✓ |
| validate/l3/fti-routed.json | ELD-RADIO (cable restored) | 1 static + 1 connected | ✓ |
| validate/l3/fti-routed.json | ping NOC-MON → 172.16.20.10 (cable restored) | ok from 172.16.20.10 (same in Linux with FRR staticd) | ✓ |
| validate/l3/fti-routed.json | ping ELD-RADIO → 10.0.0.5 (cable restored) | ok from 10.0.0.5 (same in Linux with FRR staticd) | ✓ |
| validate/l3/fti-routed.json | ping NOC-MON → 10.2.0.10 (cable restored) | ok from 10.2.0.10 (same in Linux with FRR staticd) | ✓ |
| validate/frr-static/static-floating.json | H1 | 1 static + 1 connected | ✓ |
| validate/frr-static/static-floating.json | H2 | 1 static + 1 connected | ✓ |
| validate/frr-static/static-floating.json | R1 | 1 static + 3 connected | ✓ |
| validate/frr-static/static-floating.json | R2 | 1 static + 3 connected | ✓ |
| validate/frr-static/static-floating.json | R3 | 2 static + 2 connected | ✓ |
| validate/frr-static/static-floating.json | ping H1 → 10.2.0.10 | ok from 10.2.0.10 (same in Linux with FRR staticd) | ✓ |
| validate/frr-static/static-floating.json | ping H2 → 10.1.0.10 | ok from 10.1.0.10 (same in Linux with FRR staticd) | ✓ |
| validate/frr-static/static-floating.json | H1 (cable R1:eth1 cut) | 1 static + 1 connected | ✓ |
| validate/frr-static/static-floating.json | H2 (cable R1:eth1 cut) | 1 static + 1 connected | ✓ |
| validate/frr-static/static-floating.json | R1 (cable R1:eth1 cut) | 1 static + 2 connected | ✓ |
| validate/frr-static/static-floating.json | R2 (cable R1:eth1 cut) | 1 static + 2 connected | ✓ |
| validate/frr-static/static-floating.json | R3 (cable R1:eth1 cut) | 2 static + 2 connected | ✓ |
| validate/frr-static/static-floating.json | ping H1 → 10.2.0.10 (cable cut) | ok from 10.2.0.10 (same in Linux with FRR staticd) | ✓ |
| validate/frr-static/static-floating.json | ping H2 → 10.1.0.10 (cable cut) | ok from 10.1.0.10 (same in Linux with FRR staticd) | ✓ |
| validate/frr-static/static-floating.json | H1 (cable restored) | 1 static + 1 connected | ✓ |
| validate/frr-static/static-floating.json | H2 (cable restored) | 1 static + 1 connected | ✓ |
| validate/frr-static/static-floating.json | R1 (cable restored) | 1 static + 3 connected | ✓ |
| validate/frr-static/static-floating.json | R2 (cable restored) | 1 static + 3 connected | ✓ |
| validate/frr-static/static-floating.json | R3 (cable restored) | 2 static + 2 connected | ✓ |
| validate/frr-static/static-floating.json | ping H1 → 10.2.0.10 (cable restored) | ok from 10.2.0.10 (same in Linux with FRR staticd) | ✓ |
| validate/frr-static/static-floating.json | ping H2 → 10.1.0.10 (cable restored) | ok from 10.1.0.10 (same in Linux with FRR staticd) | ✓ |
