| Network | Action | Engine result (same in Linux?) | Frames and ICMPv6 types (engine = Linux, cable by cable?) | Match |
|---|---|---|---|---|
| ipv6-lab | wait 4 s (interfaces come up, addresses are probed, hosts autoconfigure) |  | 22 frames on 8 cable directions, types checked | ✓ |
| ipv6-lab | ping A → 2001:db8:1::b | ok from 2001:db8:1::b | 9 frames on 5 cable directions, types checked | ✓ |
| ipv6-lab | ping B → 2001:db8:1::a | ok from 2001:db8:1::a | 9 frames on 5 cable directions, types checked | ✓ |
| ipv6-lab | ping A → 2001:db8:2::c | ok from 2001:db8:2::c | 15 frames on 7 cable directions, types checked | ✓ |
| ipv6-lab | ping C → 2001:db8:1::a | ok from 2001:db8:1::a | 18 frames on 7 cable directions, types checked | ✓ |
| ipv6-lab | ping A → 2001:db8:2::c (hop limit 1) | time exceeded from 2001:db8:1::1 | 9 frames on 5 cable directions, types checked | ✓ |
| ipv6-lab | ping A → 2001:db8:1::99 | timeout | 9 frames on 3 cable directions, types checked | ✓ |
| ipv6-lab | ping A → 2001:db8:2::99 | timeout | 12 frames on 6 cable directions, types checked | ✓ |
| ipv6-lab | ping C → 2001:db8:3::1 | no route | 0 frames on 0 cable directions, types checked | ✓ |
| ipv6-lab | ping A → 2001:db8:3::1 | no route from 2001:db8:1::1 | 9 frames on 5 cable directions, types checked | ✓ |
| ipv6-ra | wait 10 s (interfaces come up, addresses are probed, hosts autoconfigure) | A: 2001:db8:1::ff:fe00:1 via fe80::ff:fe00:3; B: 2001:db8:1::ff:fe00:2 via fe80::ff:fe00:3 | 24 frames on 7 cable directions, types checked | ✓ |
| ipv6-ra | ping A → 2001:db8:1::1 | ok from 2001:db8:1::1 | 9 frames on 5 cable directions, types checked | ✓ |
| ipv6-ra | wait 62 s (interfaces come up, addresses are probed, hosts autoconfigure) | A: 2001:db8:1::ff:fe00:1 via fe80::ff:fe00:3; B: 2001:db8:1::ff:fe00:2 via fe80::ff:fe00:3 | 0 frames on 0 cable directions, types checked | ✓ |
| ipv6-ra | ping A → 2001:db8:2::c | ok from 2001:db8:2::c | 22 frames on 7 cable directions, types checked | ✓ |
| ipv6-ra | ping C → 2001:db8:1::ff:fe00:1 | ok from 2001:db8:1::ff:fe00:1 | 13 frames on 7 cable directions, types checked | ✓ |
| ipv6-ra | ping B → 2001:db8:1::ff:fe00:1 | ok from 2001:db8:1::ff:fe00:1 | 9 frames on 5 cable directions, types checked | ✓ |
| ipv6-ra | ping A → 2001:db8:3::1 | no route from 2001:db8:1::1 | 9 frames on 5 cable directions, types checked | ✓ |
| ipv6-dad | wait 4 s (interfaces come up, addresses are probed, hosts autoconfigure) |  | 18 frames on 6 cable directions, types checked | ✓ |
| ipv6-dad | ping A → 2001:db8:1::b | ok from 2001:db8:1::b | 9 frames on 5 cable directions, types checked | ✓ |
| ipv6-dad | B adds 2001:db8:1::a/64 on eth0 | added: yes | 6 frames on 5 cable directions, types checked | ✓ |
| ipv6-dad | ping C → 2001:db8:1::a | ok from 2001:db8:1::a | 9 frames on 5 cable directions, types checked | ✓ |
| ipv6-dad | ping C → 2001:db8:1::b | ok from 2001:db8:1::b | 9 frames on 5 cable directions, types checked | ✓ |
