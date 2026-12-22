| Network | Snapshot | Engine neighbors (same in ospfd?) | Checks | Match |
|---|---|---|---|---|
| ospf-p2p | converged | R1: eth0: 2.2.2.2 Full/-, eth1: 3.3.3.3 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/-; R3: eth0: 1.1.1.1 Full/-, eth1: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 138 (Linux 132) | ✓ |
| ospf-p2p | R1-R2 cut: R1 uses the direct link | R1: eth1: 3.3.3.3 Full/-; R2: eth1: 3.3.3.3 Full/-; R3: eth0: 1.1.1.1 Full/-, eth1: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 106 (Linux 112) | ✓ |
| ospf-p2p | cable restored | R1: eth0: 2.2.2.2 Full/-, eth1: 3.3.3.3 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/-; R3: eth0: 1.1.1.1 Full/-, eth1: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 164 (Linux 158) | ✓ |
| ospf-p2p | ping H1 → 10.3.0.10 at 22 s | ok from 10.3.0.10 | result | ✓ |
| ospf-p2p | ping H1 → 10.3.0.10 at 49 s | ok from 10.3.0.10 | result | ✓ |
| ospf-p2p | ping H1 → 10.3.0.10 at 76 s | ok from 10.3.0.10 | result | ✓ |
| ospf-p2p | (whole run) | - | MaxAge remover passes: 0 in ospfd, engine's own 60 s rule | ✓ |
| ospf-defaultcost | converged | R1: eth0: 2.2.2.2 Full/-, eth1: 3.3.3.3 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/-; R3: eth0: 1.1.1.1 Full/-, eth1: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 138 (Linux 132) | ✓ |
| ospf-defaultcost | R1-R2 cut: R1 uses the direct link | R1: eth1: 3.3.3.3 Full/-; R2: eth1: 3.3.3.3 Full/-; R3: eth0: 1.1.1.1 Full/-, eth1: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 106 (Linux 106) | ✓ |
| ospf-defaultcost | cable restored | R1: eth0: 2.2.2.2 Full/-, eth1: 3.3.3.3 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/-; R3: eth0: 1.1.1.1 Full/-, eth1: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 160 (Linux 154) | ✓ |
| ospf-defaultcost | ping H1 → 10.3.0.10 at 22 s | ok from 10.3.0.10 | result | ✓ |
| ospf-defaultcost | ping H1 → 10.3.0.10 at 48 s | ok from 10.3.0.10 | result | ✓ |
| ospf-defaultcost | ping H1 → 10.3.0.10 at 75 s | ok from 10.3.0.10 | result | ✓ |
| ospf-defaultcost | (whole run) | - | MaxAge remover passes: 0 in ospfd, engine's own 60 s rule | ✓ |
| ospf-timers | converged: R1-R2 are not neighbors (dead interval 4 vs 8) | R1: eth1: 3.3.3.3 Full/-; R2: eth1: 3.3.3.3 Full/-; R3: eth0: 1.1.1.1 Full/-, eth1: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 116 (Linux 110) | ✓ |
| ospf-timers | R2-R3 cut: R2 has no neighbors | R1: eth1: 3.3.3.3 Full/-; R2: no neighbors; R3: eth0: 1.1.1.1 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 104 (Linux 106) | ✓ |
| ospf-timers | R2-R3 restored (hello 2 s / dead 8 s) | R1: eth1: 3.3.3.3 Full/-; R2: eth1: 3.3.3.3 Full/-; R3: eth0: 1.1.1.1 Full/-, eth1: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 134 (Linux 130) | ✓ |
| ospf-timers | ping H1 → 10.3.0.10 at 22 s | ok from 10.3.0.10 | result | ✓ |
| ospf-timers | ping H1 → 10.3.0.10 at 49 s | ok from 10.3.0.10 | result | ✓ |
| ospf-timers | ping H1 → 10.3.0.10 at 75 s | ok from 10.3.0.10 | result | ✓ |
| ospf-timers | (whole run) | - | MaxAge remover passes: 0 in ospfd, engine's own 60 s rule | ✓ |
| ospf-lan | converged: R3 is DR, R2 BDR | R1: eth0: 2.2.2.2 Full/Backup, eth0: 3.3.3.3 Full/DR; R2: eth0: 1.1.1.1 Full/DROther, eth0: 3.3.3.3 Full/DR; R3: eth0: 1.1.1.1 Full/DROther, eth0: 2.2.2.2 Full/Backup | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 253 (Linux 242) | ✓ |
| ospf-lan | R3 cut: R2 is DR, R1 BDR | R1: eth0: 2.2.2.2 Full/DR; R2: eth0: 1.1.1.1 Full/Backup; R3: no neighbors | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 172 (Linux 166) | ✓ |
| ospf-lan | R3 back as DROther (no preemption) | R1: eth0: 2.2.2.2 Full/DR, eth0: 3.3.3.3 Full/DROther; R2: eth0: 1.1.1.1 Full/Backup, eth0: 3.3.3.3 Full/DROther; R3: eth0: 1.1.1.1 Full/Backup, eth0: 2.2.2.2 Full/DR | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 282 (Linux 279) | ✓ |
| ospf-lan | ping H1 → 10.3.0.10 at 22 s | ok from 10.3.0.10 | result | ✓ |
| ospf-lan | ping H1 → 10.3.0.10 at 49 s | net unreachable from 10.1.0.1 | result | ✓ |
| ospf-lan | ping H1 → 10.3.0.10 at 76 s | ok from 10.3.0.10 | result | ✓ |
| ospf-lan | (whole run) | - | MaxAge remover passes: 0 in ospfd, engine's own 60 s rule | ✓ |
| ospf-priority | converged: R1 is DR, R2 BDR | R1: eth0: 2.2.2.2 Full/Backup, eth0: 3.3.3.3 Full/DROther; R2: eth0: 1.1.1.1 Full/DR, eth0: 3.3.3.3 Full/DROther; R3: eth0: 1.1.1.1 Full/DR, eth0: 2.2.2.2 Full/Backup | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 207 (Linux 195) | ✓ |
| ospf-priority | R1 cut: R2 is DR, no BDR | R1: no neighbors; R2: eth0: 3.3.3.3 Full/DROther; R3: eth0: 2.2.2.2 Full/DR | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 100 (Linux 105) | ✓ |
| ospf-priority | R1 back as DROther | R1: eth0: 2.2.2.2 Full/DR, eth0: 3.3.3.3 Full/DROther; R2: eth0: 1.1.1.1 Full/Backup, eth0: 3.3.3.3 Full/DROther; R3: eth0: 1.1.1.1 Full/Backup, eth0: 2.2.2.2 Full/DR | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 236 (Linux 231) | ✓ |
| ospf-priority | ping H1 → 10.3.0.10 at 22 s | ok from 10.3.0.10 | result | ✓ |
| ospf-priority | ping H3 → 10.1.0.10 at 48 s | net unreachable from 10.3.0.1 | result | ✓ |
| ospf-priority | ping H1 → 10.3.0.10 at 75 s | ok from 10.3.0.10 | result | ✓ |
| ospf-priority | (whole run) | - | MaxAge remover passes: 0 in ospfd, engine's own 60 s rule | ✓ |
| ospf-mixed | converged: R3 DR, R4 BDR | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/DR, eth1: 4.4.4.4 Full/Backup; R3: eth0: 2.2.2.2 Full/DROther, eth0: 4.4.4.4 Full/Backup; R4: eth0: 2.2.2.2 Full/DROther, eth0: 3.3.3.3 Full/DR, eth1: 5.5.5.5 Full/-; R5: eth0: 4.4.4.4 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 299 (Linux 286) | ✓ |
| ospf-mixed | R2 cut from the LAN | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-; R3: eth0: 4.4.4.4 Full/Backup; R4: eth0: 3.3.3.3 Full/DR, eth1: 5.5.5.5 Full/-; R5: eth0: 4.4.4.4 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 226 (Linux 220) | ✓ |
| ospf-mixed | R2 back as DROther | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/DR, eth1: 4.4.4.4 Full/Backup; R3: eth0: 2.2.2.2 Full/DROther, eth0: 4.4.4.4 Full/Backup; R4: eth0: 2.2.2.2 Full/DROther, eth0: 3.3.3.3 Full/DR, eth1: 5.5.5.5 Full/-; R5: eth0: 4.4.4.4 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 342 (Linux 339) | ✓ |
| ospf-mixed | ping H1 → 10.5.0.10 at 22 s | ok from 10.5.0.10 | result | ✓ |
| ospf-mixed | ping H1 → 10.5.0.10 at 49 s | net unreachable from 10.1.0.1 | result | ✓ |
| ospf-mixed | ping H1 → 10.5.0.10 at 77 s | ok from 10.5.0.10 | result | ✓ |
| ospf-mixed | (whole run) | - | MaxAge remover passes: 0 in ospfd, engine's own 60 s rule | ✓ |
| ospf-areas | converged: R2 and R4 are ABRs | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/DR, eth1: 4.4.4.4 Full/Backup; R3: eth0: 2.2.2.2 Full/DROther, eth0: 4.4.4.4 Full/Backup; R4: eth0: 2.2.2.2 Full/DROther, eth0: 3.3.3.3 Full/DR, eth1: 5.5.5.5 Full/-; R5: eth0: 4.4.4.4 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 338 (Linux 325) | ✓ |
| ospf-areas | area 1 cut off at R1-R2 | R1: no neighbors; R2: eth1: 3.3.3.3 Full/DR, eth1: 4.4.4.4 Full/Backup; R3: eth0: 2.2.2.2 Full/DROther, eth0: 4.4.4.4 Full/Backup; R4: eth0: 2.2.2.2 Full/DROther, eth0: 3.3.3.3 Full/DR, eth1: 5.5.5.5 Full/-; R5: eth0: 4.4.4.4 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 288 (Linux 290) | ✓ |
| ospf-areas | R1-R2 restored | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/DR, eth1: 4.4.4.4 Full/Backup; R3: eth0: 2.2.2.2 Full/DROther, eth0: 4.4.4.4 Full/Backup; R4: eth0: 2.2.2.2 Full/DROther, eth0: 3.3.3.3 Full/DR, eth1: 5.5.5.5 Full/-; R5: eth0: 4.4.4.4 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 349 (Linux 347) | ✓ |
| ospf-areas | R4 cut off the backbone | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/DR; R3: eth0: 2.2.2.2 Full/Backup; R4: eth1: 5.5.5.5 Full/-; R5: eth0: 4.4.4.4 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 237 (Linux 213) | ✓ |
| ospf-areas | R4 back | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/DR, eth1: 4.4.4.4 Full/DROther; R3: eth0: 2.2.2.2 Full/Backup, eth0: 4.4.4.4 Full/DROther; R4: eth0: 2.2.2.2 Full/Backup, eth0: 3.3.3.3 Full/DR, eth1: 5.5.5.5 Full/-; R5: eth0: 4.4.4.4 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 326 (Linux 303) | ✓ |
| ospf-areas | ping H1 → 10.5.0.10 at 25 s | ok from 10.5.0.10 | result | ✓ |
| ospf-areas | ping H3 → 10.1.0.10 at 25 s | ok from 10.1.0.10 | result | ✓ |
| ospf-areas | ping H3 → 10.5.0.10 at 52 s | ok from 10.5.0.10 | result | ✓ |
| ospf-areas | ping H1 → 10.5.0.10 at 132 s | ok from 10.5.0.10 | result | ✓ |
| ospf-areas | (whole run) | - | MaxAge remover passes: 5 in ospfd, engine's own 60 s rule | ✓ |
| ospf-redist | converged: R3 and R4 redistribute | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/-, eth2: 4.4.4.4 Full/-; R3: eth0: 2.2.2.2 Full/-; R4: eth0: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 156 (Linux 150) | ✓ |
| ospf-redist | R3's LAN cut: its redistributed routes are withdrawn | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/-, eth2: 4.4.4.4 Full/-; R3: eth0: 2.2.2.2 Full/-; R4: eth0: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 156 (Linux 153) | ✓ |
| ospf-redist | R3's LAN restored | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/-, eth2: 4.4.4.4 Full/-; R3: eth0: 2.2.2.2 Full/-; R4: eth0: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 162 (Linux 145) | ✓ |
| ospf-redist | R4 unreachable: R3's route to 10.99.0.0/24 wins | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/-; R3: eth0: 2.2.2.2 Full/-; R4: no neighbors | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 100 (Linux 103) | ✓ |
| ospf-redist | R4 back | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/-, eth2: 4.4.4.4 Full/-; R3: eth0: 2.2.2.2 Full/-; R4: eth0: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 152 (Linux 144) | ✓ |
| ospf-redist | ping H1 → 10.30.0.2 at 25 s | ok from 10.30.0.2 | result | ✓ |
| ospf-redist | ping H1 → 10.40.0.2 at 25 s | ok from 10.40.0.2 | result | ✓ |
| ospf-redist | ping H1 → 10.40.0.2 at 129 s | ok from 10.40.0.2 | result | ✓ |
| ospf-redist | (whole run) | - | MaxAge remover passes: 4 in ospfd, engine's own 60 s rule | ✓ |
| ospf-ranges | converged: R3 sees one summary for 10.1.0.0/16 | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/-; R3: eth0: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 104 (Linux 100) | ✓ |
| ospf-ranges | 10.1.2.0/24 cut: the range stays at the cost of the one route left | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/-; R3: eth0: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 104 (Linux 104) | ✓ |
| ospf-ranges | area 1 cut off: the range is withdrawn | R1: no neighbors; R2: eth1: 3.3.3.3 Full/-; R3: eth0: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 58 (Linux 55) | ✓ |
| ospf-ranges | restored | R1: eth0: 2.2.2.2 Full/-; R2: eth0: 1.1.1.1 Full/-, eth1: 3.3.3.3 Full/-; R3: eth0: 2.2.2.2 Full/- | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓ · hellos 102 (Linux 94) | ✓ |
| ospf-ranges | ping H3 → 10.1.1.10 at 25 s | ok from 10.1.1.10 | result | ✓ |
| ospf-ranges | ping H3 → 10.1.2.10 at 25 s | ok from 10.1.2.10 | result | ✓ |
| ospf-ranges | ping H3 → 10.1.1.10 at 104 s | ok from 10.1.1.10 | result | ✓ |
| ospf-ranges | (whole run) | - | MaxAge remover passes: 0 in ospfd, engine's own 60 s rule | ✓ |
| ospf-svi | converged | SW: vlan20: 2.2.2.2 Full/DR; R1: eth0: 1.1.1.1 Full/Backup | neighbors ✓, interfaces ✓, routes ✓, database ✓, last hello on every cable ✓, packet types on every cable ✓, every LSA acknowledged ✓ · hellos 92 (Linux 92) | ✓ |
| ospf-svi | ping H1 → 10.2.0.10 at 22 s | ok from 10.2.0.10 | result | ✓ |
| ospf-svi | ping H2 → 10.1.0.10 at 22 s | ok from 10.1.0.10 | result | ✓ |
| ospf-svi | (whole run) | - | MaxAge remover passes: 0 in ospfd, engine's own 60 s rule | ✓ |
