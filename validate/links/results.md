| Network | Action | Frames (engine = Linux, cable by cable?) | Queue drops (engine = Linux?) | Match |
|---|---|---|---|---|
| tbf-host | udpBurst A → 10.0.0.2 ×20 of 1000 B | 28 frames on 4 cable directions | A:eth0 14 | ✓ |
| tbf-host | udpBurst A → 10.0.0.2 ×3 of 1000 B | 16 frames on 4 cable directions | none | ✓ |
| tbf-host | udpBurst A → 10.0.0.2 ×40 of 200 B | 124 frames on 4 cable directions | A:eth0 10 | ✓ |
| tbf-host | ping A → 10.0.0.2 | 8 frames on 4 cable directions | none | ✓ |
| tbf-switch | udpBurst A → 10.0.0.2 ×25 of 1000 B | 44 frames on 4 cable directions | SW:p2 20 | ✓ |
| tbf-switch | udpBurst A → 10.0.0.2 ×6 of 500 B | 28 frames on 4 cable directions | none | ✓ |
| tbf-stp-fit | wait 7 s | 3 frames on 1 cable directions | none | ✓ |
| tbf-stp-fit | wait 4 s | 2 frames on 1 cable directions | none | ✓ |
| tbf-stp-drop | wait 7 s | 0 frames on 0 cable directions | S1:p1 3 | ✓ |
| tbf-stp-drop | wait 4 s | 0 frames on 0 cable directions | S1:p1 2 | ✓ |
| qos-prio | ping A → 10.0.2.2 | 8 frames on 4 cable directions | none | ✓ |
| qos-prio | udpMix A → 10.0.2.2 of 19, 19 arrived in the same order | 80 frames on 4 cable directions | none | ✓ |
| qos-prio | udpMix A → 10.0.2.2 of 30, 25 arrived in the same order | 109 frames on 4 cable directions | R:eth1 5 | ✓ |
| qos-drr | ping A → 10.0.2.2 | 8 frames on 4 cable directions | none | ✓ |
| qos-drr | udpMix A → 10.0.2.2 of 19, 19 arrived in the same order | 80 frames on 4 cable directions | none | ✓ |
| qos-drr | udpMix A → 10.0.2.2 of 24, 24 arrived in the same order | 100 frames on 4 cable directions | none | ✓ |
| qos-drr | udpMix A → 10.0.2.2 of 36, 33 arrived in the same order | 139 frames on 4 cable directions | R:eth1 3 | ✓ |
| qos-police | ping A → 10.0.2.2 | 8 frames on 4 cable directions | none | ✓ |
| qos-police | udpMix A → 10.0.2.2 of 22, 9 arrived in the same order | 53 frames on 4 cable directions | none | ✓ |
| qos-police | udpMix A → 10.0.2.2 of 15, 9 arrived in the same order | 46 frames on 4 cable directions | none | ✓ |
