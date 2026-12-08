| Network | Action | Stored by the receiver (same in Linux?) | Frames (engine = Linux, cable by cable?) | Match |
|---|---|---|---|---|
| syslog-lan | syslog A → 10.0.0.10: link up on eth0 | <13> user: link up on eth0 | 8 frames on 6 cable directions | ✓ |
| syslog-lan | syslog B → 10.0.0.10: disk 92% full | <164> monitor: disk 92% full | 8 frames on 6 cable directions | ✓ |
| syslog-lan | syslog A → 10.0.0.10: two words and a colon: here | <78> cron: two words and a colon: here | 8 frames on 6 cable directions | ✓ |
| syslog-lan | syslog A → 10.0.0.20: nobody is listening | (nothing stored) | 10 frames on 6 cable directions | ✓ |
| ntp-lan | ntp A → 10.0.0.10 | vn=4 mode=3 len=48 | 10 frames on 6 cable directions | ✓ |
| ntp-lan | ntp B → 10.0.0.10 | vn=4 mode=3 len=48 | 10 frames on 6 cable directions | ✓ |
| ntp-lan | ntp A → 10.0.0.10 | vn=4 mode=3 len=48 | 10 frames on 6 cable directions | ✓ |
