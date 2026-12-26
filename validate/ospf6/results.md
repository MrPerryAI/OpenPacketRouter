| Network | Snapshot | What the engine shows | Checks | Match |
|---|---|---|---|---|
| ospf6-chain | converged | 4 adjacencies, 6 routes, 37 LSAs in all databases | neighbors ✓, interfaces ✓, database ✓, routes (zebra: cost, next hop, interface) ✓, kernel routes (prefix, next hop, interface) ✓, packet types per cable ✓, last Hello on every cable ✓ | ✓ |
| ospf6-chain | ping H1 → 2001:db8:3::10 at 15 s | ok from 2001:db8:3::10 | result | ✓ |
| ospf6-chain | R2-R3 cut | 2 adjacencies, 1 routes, 31 LSAs in all databases | neighbors ✓, interfaces ✓, database ✓, routes (zebra: cost, next hop, interface) ✓, kernel routes (prefix, next hop, interface) ✓, packet types per cable ✓, last Hello on every cable ✓ | ✓ |
| ospf6-chain | cable restored | 4 adjacencies, 6 routes, 37 LSAs in all databases | neighbors ✓, interfaces ✓, database ✓, routes (zebra: cost, next hop, interface) ✓, kernel routes (prefix, next hop, interface) ✓, packet types per cable ✓, last Hello on every cable ✓ | ✓ |
| ospf6-chain | ping H1 → 2001:db8:3::10 at 53 s | ok from 2001:db8:3::10 | result | ✓ |
| ospf6-default | default learned | 4 adjacencies, 8 routes, 40 LSAs in all databases | neighbors ✓, interfaces ✓, database ✓, routes (zebra: cost, next hop, interface) ✓, kernel routes (prefix, next hop, interface) ✓, packet types per cable ✓, last Hello on every cable ✓ | ✓ |
| ospf6-default | R1 LAN cut: default withdrawn | 4 adjacencies, 4 routes, 33 LSAs in all databases | neighbors ✓, interfaces ✓, database ✓, routes (zebra: cost, next hop, interface) ✓, kernel routes (prefix, next hop, interface) ✓, packet types per cable ✓, last Hello on every cable ✓ | ✓ |
| ospf6-default | default back | 4 adjacencies, 8 routes, 40 LSAs in all databases | neighbors ✓, interfaces ✓, database ✓, routes (zebra: cost, next hop, interface) ✓, kernel routes (prefix, next hop, interface) ✓, packet types per cable ✓, last Hello on every cable ✓ | ✓ |
| ospf6-default | ping H3 → 2001:db8:1::10 at 53 s | ok from 2001:db8:1::10 | result | ✓ |
