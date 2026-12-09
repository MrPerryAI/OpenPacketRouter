| Network | Action | Engine result (same in Linux?) | Frames (engine = Linux, cable by cable?) | Match |
|---|---|---|---|---|
| firewall-lab | ping IN → 203.0.113.50 | ok from 203.0.113.50 | 8 frames on 4 cable directions, 1 rule matches so far | ✓ |
| firewall-lab | ping OUT → 10.1.0.10 | timeout | 3 frames on 2 cable directions, 1 rule matches so far | ✓ |
| firewall-lab | ping IN → 10.2.0.10 | ok from 10.2.0.10 | 8 frames on 4 cable directions, 2 rule matches so far | ✓ |
| firewall-lab | ping OUT → 10.2.0.10 | ok from 10.2.0.10 | 8 frames on 4 cable directions, 3 rule matches so far | ✓ |
| firewall-lab | ping WEB → 203.0.113.50 | ok from 203.0.113.50 | 8 frames on 4 cable directions, 4 rule matches so far | ✓ |
| firewall-lab | ping WEB → 10.1.0.10 | timeout | 3 frames on 2 cable directions, 4 rule matches so far | ✓ |
| firewall-lab | tcp IN → 203.0.113.50 port 443 | ok from 203.0.113.50 | 24 frames on 4 cable directions, 5 rule matches so far | ✓ |
| firewall-lab | tcp OUT → 10.2.0.10 port 80 | ok from 10.2.0.10 | 24 frames on 4 cable directions, 6 rule matches so far | ✓ |
| firewall-lab | tcp OUT → 10.2.0.10 port 22 | timeout | 4 frames on 2 cable directions, 6 rule matches so far | ✓ |
| firewall-lab | tcp IN → 10.2.0.10 port 22 | ok from 10.2.0.10 | 24 frames on 4 cable directions, 7 rule matches so far | ✓ |
| firewall-lab | tcp IN → 10.2.0.10 port 23 | refused from 10.2.0.10 | 8 frames on 4 cable directions, 8 rule matches so far | ✓ |
| firewall-lab | tcp IN → 10.2.0.10 port 8080 | timeout | 4 frames on 2 cable directions, 8 rule matches so far | ✓ |
| firewall-lab | tcp WEB → 203.0.113.50 port 80 | timeout | 4 frames on 2 cable directions, 8 rule matches so far | ✓ |
| firewall-lab | udp IN → 203.0.113.50 port 5000 | port unreachable from 203.0.113.50 | 8 frames on 4 cable directions, 9 rule matches so far | ✓ |
| firewall-lab | scan OUT → 10.2.0.10 ports 20-25,80,443 | open [80], closed 0, filtered 7 | 26 frames on 4 cable directions, 10 rule matches so far | ✓ |
| firewall-lab | scan IN → 10.2.0.10 ports 20-25,80,443 | open [22, 80], closed 5, filtered 1 | 42 frames on 4 cable directions, 17 rule matches so far | ✓ |
| firewall-stateless-lab | ping IN → 203.0.113.50 | ok from 203.0.113.50 | 8 frames on 4 cable directions, 2 rule matches so far | ✓ |
| firewall-stateless-lab | ping OUT → 10.1.0.10 | timeout | 3 frames on 2 cable directions, 2 rule matches so far | ✓ |
| firewall-stateless-lab | ping IN → 10.2.0.10 | ok from 10.2.0.10 | 8 frames on 4 cable directions, 4 rule matches so far | ✓ |
| firewall-stateless-lab | ping OUT → 10.2.0.10 | ok from 10.2.0.10 | 8 frames on 4 cable directions, 6 rule matches so far | ✓ |
| firewall-stateless-lab | ping WEB → 203.0.113.50 | timeout | 7 frames on 4 cable directions, 7 rule matches so far | ✓ |
| firewall-stateless-lab | ping WEB → 10.1.0.10 | timeout | 3 frames on 2 cable directions, 7 rule matches so far | ✓ |
| firewall-stateless-lab | tcp IN → 203.0.113.50 port 443 | ok from 203.0.113.50 | 24 frames on 4 cable directions, 17 rule matches so far | ✓ |
| firewall-stateless-lab | tcp OUT → 10.2.0.10 port 80 | ok from 10.2.0.10 | 24 frames on 4 cable directions, 27 rule matches so far | ✓ |
| firewall-stateless-lab | tcp OUT → 10.2.0.10 port 22 | timeout | 4 frames on 2 cable directions, 27 rule matches so far | ✓ |
| firewall-stateless-lab | tcp IN → 10.2.0.10 port 22 | ok from 10.2.0.10 | 24 frames on 4 cable directions, 37 rule matches so far | ✓ |
| firewall-stateless-lab | tcp IN → 10.2.0.10 port 23 | refused from 10.2.0.10 | 8 frames on 4 cable directions, 39 rule matches so far | ✓ |
| firewall-stateless-lab | tcp IN → 10.2.0.10 port 8080 | timeout | 4 frames on 2 cable directions, 39 rule matches so far | ✓ |
| firewall-stateless-lab | tcp WEB → 203.0.113.50 port 80 | timeout | 4 frames on 2 cable directions, 39 rule matches so far | ✓ |
| firewall-stateless-lab | udp IN → 203.0.113.50 port 5000 | timeout | 7 frames on 4 cable directions, 40 rule matches so far | ✓ |
| firewall-stateless-lab | scan OUT → 10.2.0.10 ports 20-25,80,443 | open [80], closed 0, filtered 7 | 26 frames on 4 cable directions, 44 rule matches so far | ✓ |
| firewall-stateless-lab | scan IN → 10.2.0.10 ports 20-25,80,443 | open [22, 80], closed 5, filtered 1 | 42 frames on 4 cable directions, 62 rule matches so far | ✓ |
