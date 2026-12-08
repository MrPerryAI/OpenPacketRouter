| Network | Snapshot | Engine neighbors (same in ospfd?) | Checks | Match |
|---|---|---|---|---|
| ospf-p2p | converged | R1: eth0: 2.2.2.2 Full/-, eth1: 3.3.3.3 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/-; R3: eth0: 1.1.1.1 Full/-, eth1: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 138 (Linux 138) | ✓ |
| ospf-p2p | R1-R2 cut: R1 uses the direct link | R1: eth1: 3.3.3.3 Full/-; R2: eth1: 3.3.3.3 Full/-; R3: eth0: 1.1.1.1 Full/-, eth1: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 100 (Linux 100) | ✓ |
| ospf-p2p | cable restored | R1: eth0: 2.2.2.2 Full/-, eth1: 3.3.3.3 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/-; R3: eth0: 1.1.1.1 Full/-, eth1: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 156 (Linux 154) | ✓ |
| ospf-p2p | ping H1 → 10.3.0.10 at 22 s | ok from 10.3.0.10 | result | ✓ |
| ospf-p2p | ping H1 → 10.3.0.10 at 48 s | ok from 10.3.0.10 | result | ✓ |
| ospf-p2p | ping H1 → 10.3.0.10 at 73 s | ok from 10.3.0.10 | result | ✓ |
| ospf-p2p | (whole run) | - | MaxAge remover passes: 0 in ospfd, engine's own 60 s rule | ✓ |
| ospf-timers | converged: R1-R2 are not neighbors (dead interval 4 vs 8) | R1: eth1: 3.3.3.3 Full/-; R2: eth1: 3.3.3.3 Full/-; R3: eth0: 1.1.1.1 Full/-, eth1: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 116 (Linux 110) | ✓ |
| ospf-timers | R2-R3 cut: R2 has no neighbors | R1: eth1: 3.3.3.3 Full/-; R2: no neighbors; R3: eth0: 1.1.1.1 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 100 (Linux 106) | ✓ |
| ospf-timers | R2-R3 restored (hello 2 s / dead 8 s) | R1: eth1: 3.3.3.3 Full/-; R2: eth1: 3.3.3.3 Full/-; R3: eth0: 1.1.1.1 Full/-, eth1: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 130 (Linux 126) | ✓ |
| ospf-timers | ping H1 → 10.3.0.10 at 22 s | ok from 10.3.0.10 | result | ✓ |
| ospf-timers | ping H1 → 10.3.0.10 at 48 s | ok from 10.3.0.10 | result | ✓ |
| ospf-timers | ping H1 → 10.3.0.10 at 73 s | ok from 10.3.0.10 | result | ✓ |
| ospf-timers | (whole run) | - | MaxAge remover passes: 0 in ospfd, engine's own 60 s rule | ✓ |
| ospf-lan | converged: R3 is DR, R2 BDR | R1: eth0: 2.2.2.2 Full/Backup, eth0: 3.3.3.3 Full/DR; R2: eth0: 1.1.1.1 Full/DROther, eth0: 3.3.3.3 Full/DR; R3: eth0: 1.1.1.1 Full/DROther, eth0: 2.2.2.2 Full/Backup | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 253 (Linux 252) | ✓ |
| ospf-lan | R3 cut: R2 is DR, R1 BDR | R1: eth0: 2.2.2.2 Full/DR; R2: eth0: 1.1.1.1 Full/Backup; R3: no neighbors | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 150 (Linux 151) | ✓ |
| ospf-lan | R3 back as DROther (no preemption) | R1: eth0: 2.2.2.2 Full/DR, eth0: 3.3.3.3 Full/DROther; R2: eth0: 1.1.1.1 Full/Backup, eth0: 3.3.3.3 Full/DROther; R3: eth0: 1.1.1.1 Full/Backup, eth0: 2.2.2.2 Full/DR | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 282 (Linux 281) | ✓ |
| ospf-lan | ping H1 → 10.3.0.10 at 22 s | ok from 10.3.0.10 | result | ✓ |
| ospf-lan | ping H1 → 10.3.0.10 at 48 s | net unreachable from 10.1.0.1 | result | ✓ |
| ospf-lan | ping H1 → 10.3.0.10 at 73 s | ok from 10.3.0.10 | result | ✓ |
| ospf-lan | (whole run) | - | MaxAge remover passes: 0 in ospfd, engine's own 60 s rule | ✓ |
| ospf-priority | converged: R1 is DR, R2 BDR | R1: eth0: 2.2.2.2 Full/Backup, eth0: 3.3.3.3 Full/DROther; R2: eth0: 1.1.1.1 Full/DR, eth0: 3.3.3.3 Full/DROther; R3: eth0: 1.1.1.1 Full/DR, eth0: 2.2.2.2 Full/Backup | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 201 (Linux 204) | ✓ |
| ospf-priority | R1 cut: R2 is DR, no BDR | R1: no neighbors; R2: eth0: 3.3.3.3 Full/DROther; R3: eth0: 2.2.2.2 Full/DR | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 106 (Linux 100) | ✓ |
| ospf-priority | R1 back as DROther | R1: eth0: 2.2.2.2 Full/DR, eth0: 3.3.3.3 Full/DROther; R2: eth0: 1.1.1.1 Full/Backup, eth0: 3.3.3.3 Full/DROther; R3: eth0: 1.1.1.1 Full/Backup, eth0: 2.2.2.2 Full/DR | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 232 (Linux 229) | ✓ |
| ospf-priority | ping H1 → 10.3.0.10 at 22 s | ok from 10.3.0.10 | result | ✓ |
| ospf-priority | ping H3 → 10.1.0.10 at 48 s | net unreachable from 10.3.0.1 | result | ✓ |
| ospf-priority | ping H1 → 10.3.0.10 at 73 s | ok from 10.3.0.10 | result | ✓ |
| ospf-priority | (whole run) | - | MaxAge remover passes: 0 in ospfd, engine's own 60 s rule | ✓ |
| ospf-mixed | converged: R3 DR, R4 BDR | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/DR, eth1: 4.4.4.4 Full/Backup; R3: eth0: 2.2.2.2 Full/DROther, eth0: 4.4.4.4 Full/Backup; R4: eth0: 2.2.2.2 Full/DROther, eth0: 3.3.3.3 Full/DR, eth1: 5.5.5.5 Full/-; R5: eth0: 4.4.4.4 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 299 (Linux 298) | ✓ |
| ospf-mixed | R2 cut from the LAN | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-; R3: eth0: 4.4.4.4 Full/Backup; R4: eth0: 3.3.3.3 Full/DR, eth1: 5.5.5.5 Full/-; R5: eth0: 4.4.4.4 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 200 (Linux 204) | ✓ |
| ospf-mixed | R2 back as DROther | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/DR, eth1: 4.4.4.4 Full/Backup; R3: eth0: 2.2.2.2 Full/DROther, eth0: 4.4.4.4 Full/Backup; R4: eth0: 2.2.2.2 Full/DROther, eth0: 3.3.3.3 Full/DR, eth1: 5.5.5.5 Full/-; R5: eth0: 4.4.4.4 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 336 (Linux 333) | ✓ |
| ospf-mixed | ping H1 → 10.5.0.10 at 22 s | ok from 10.5.0.10 | result | ✓ |
| ospf-mixed | ping H1 → 10.5.0.10 at 48 s | net unreachable from 10.1.0.1 | result | ✓ |
| ospf-mixed | ping H1 → 10.5.0.10 at 74 s | ok from 10.5.0.10 | result | ✓ |
| ospf-mixed | (whole run) | - | MaxAge remover passes: 0 in ospfd, engine's own 60 s rule | ✓ |
| ospf-areas | converged: R2 and R4 are ABRs | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/DR, eth1: 4.4.4.4 Full/Backup; R3: eth0: 2.2.2.2 Full/DROther, eth0: 4.4.4.4 Full/Backup; R4: eth0: 2.2.2.2 Full/DROther, eth0: 3.3.3.3 Full/DR, eth1: 5.5.5.5 Full/-; R5: eth0: 4.4.4.4 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 338 (Linux 337) | ✓ |
| ospf-areas | area 1 cut off at R1-R2 | R1: no neighbors; R2: eth1: 3.3.3.3 Full/DR, eth1: 4.4.4.4 Full/Backup; R3: eth0: 2.2.2.2 Full/DROther, eth0: 4.4.4.4 Full/Backup; R4: eth0: 2.2.2.2 Full/DROther, eth0: 3.3.3.3 Full/DR, eth1: 5.5.5.5 Full/-; R5: eth0: 4.4.4.4 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 275 (Linux 278) | ✓ |
| ospf-areas | R1-R2 restored | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/DR, eth1: 4.4.4.4 Full/Backup; R3: eth0: 2.2.2.2 Full/DROther, eth0: 4.4.4.4 Full/Backup; R4: eth0: 2.2.2.2 Full/DROther, eth0: 3.3.3.3 Full/DR, eth1: 5.5.5.5 Full/-; R5: eth0: 4.4.4.4 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 338 (Linux 336) | ✓ |
| ospf-areas | R4 cut off the backbone | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/DR; R3: eth0: 2.2.2.2 Full/Backup; R4: eth1: 5.5.5.5 Full/-; R5: eth0: 4.4.4.4 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 211 (Linux 205) | ✓ |
| ospf-areas | R4 back | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/DR, eth1: 4.4.4.4 Full/DROther; R3: eth0: 2.2.2.2 Full/Backup, eth0: 4.4.4.4 Full/DROther; R4: eth0: 2.2.2.2 Full/Backup, eth0: 3.3.3.3 Full/DR, eth1: 5.5.5.5 Full/-; R5: eth0: 4.4.4.4 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 326 (Linux 323) | ✓ |
| ospf-areas | ping H1 → 10.5.0.10 at 25 s | ok from 10.5.0.10 | result | ✓ |
| ospf-areas | ping H3 → 10.1.0.10 at 25 s | ok from 10.1.0.10 | result | ✓ |
| ospf-areas | ping H3 → 10.5.0.10 at 51 s | ok from 10.5.0.10 | result | ✓ |
| ospf-areas | ping H1 → 10.5.0.10 at 128 s | ok from 10.5.0.10 | result | ✓ |
| ospf-areas | (whole run) | - | MaxAge remover passes: 5 in ospfd, engine's own 60 s rule | ✓ |
| ospf-redist | converged: R3 and R4 redistribute | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/-, eth2: 4.4.4.4 Full/-; R3: eth0: 2.2.2.2 Full/-; R4: eth0: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 156 (Linux 155) | ✓ |
| ospf-redist | R3's LAN cut: its redistributed routes are withdrawn | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/-, eth2: 4.4.4.4 Full/-; R3: eth0: 2.2.2.2 Full/-; R4: eth0: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 150 (Linux 151) | ✓ |
| ospf-redist | R3's LAN restored | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/-, eth2: 4.4.4.4 Full/-; R3: eth0: 2.2.2.2 Full/-; R4: eth0: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 156 (Linux 150) | ✓ |
| ospf-redist | R4 unreachable: R3's route to 10.99.0.0/24 wins | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/-; R3: eth0: 2.2.2.2 Full/-; R4: no neighbors | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 100 (Linux 102) | ✓ |
| ospf-redist | R4 back | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/-, eth2: 4.4.4.4 Full/-; R3: eth0: 2.2.2.2 Full/-; R4: eth0: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 152 (Linux 150) | ✓ |
| ospf-redist | ping H1 → 10.30.0.2 at 25 s | ok from 10.30.0.2 | result | ✓ |
| ospf-redist | ping H1 → 10.40.0.2 at 25 s | ok from 10.40.0.2 | result | ✓ |
| ospf-redist | ping H1 → 10.40.0.2 at 127 s | ok from 10.40.0.2 | result | ✓ |
| ospf-redist | (whole run) | - | MaxAge remover passes: 4 in ospfd, engine's own 60 s rule | ✓ |
| ospf-ranges | converged: R3 sees one summary for 10.1.0.0/16 | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/-; R3: eth0: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 104 (Linux 103) | ✓ |
| ospf-ranges | 10.1.2.0/24 cut: the range stays at the cost of the one route left | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/-; R3: eth0: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 100 (Linux 101) | ✓ |
| ospf-ranges | area 1 cut off: the range is withdrawn | R1: no neighbors; R2: eth1: 3.3.3.3 Full/-; R3: eth0: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 54 (Linux 52) | ✓ |
| ospf-ranges | restored | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/-; R3: eth0: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 102 (Linux 100) | ✓ |
| ospf-ranges | ping H3 → 10.1.1.10 at 25 s | ok from 10.1.1.10 | result | ✓ |
| ospf-ranges | ping H3 → 10.1.2.10 at 25 s | ok from 10.1.2.10 | result | ✓ |
| ospf-ranges | ping H3 → 10.1.1.10 at 101 s | ok from 10.1.1.10 | result | ✓ |
| ospf-ranges | (whole run) | - | MaxAge remover passes: 0 in ospfd, engine's own 60 s rule | ✓ |
