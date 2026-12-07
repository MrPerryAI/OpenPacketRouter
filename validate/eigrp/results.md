| Network | Snapshot | Engine (same in eigrpd?) | Checks | Match |
|---|---|---|---|---|
| eigrp-detour | converged: one successor per prefix | R1: 2 neighbors, 5 routes; R2: 2 neighbors, 6 routes; R3: 2 neighbors, 6 routes; R5: 2 neighbors, 6 routes; R4: 2 neighbors, 5 routes | neighbors ✓, topology ✓, routes ✓ | ✓ |
| eigrp-detour | ping H1 → 10.4.0.10 at 25 s | ok from 10.4.0.10 | result | ✓ |
| eigrp-detour | ping H4 → 10.1.0.10 at 25 s | ok from 10.1.0.10 | result | ✓ |
| eigrp-chain | converged across the chain | R1: 1 neighbors, 2 routes; R2: 2 neighbors, 2 routes; R3: 1 neighbors, 2 routes | neighbors ✓, topology ✓, routes ✓ | ✓ |
| eigrp-chain | ping H1 → 10.3.0.10 at 20 s | ok from 10.3.0.10 | result | ✓ |
| eigrp-chain | ping H3 → 10.1.0.10 at 20 s | ok from 10.1.0.10 | result | ✓ |
| eigrp-named | converged across the chain | R1: 1 neighbors, 2 routes; R2: 2 neighbors, 2 routes; R3: 1 neighbors, 2 routes | neighbors ✓, topology ✓, routes ✓ | ✓ |
| eigrp-named | ping H1 → 10.3.0.10 at 20 s | ok from 10.3.0.10 | result | ✓ |
| eigrp-named | ping H3 → 10.1.0.10 at 20 s | ok from 10.1.0.10 | result | ✓ |
