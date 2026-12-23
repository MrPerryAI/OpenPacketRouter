| Query | Engine answer (same from dnsmasq?) | Frames (same, cable by cable?) | Match |
|---|---|---|---|
| A web.lan | NOERROR: A 10.0.2.2 | 12 frames | ✓ |
| AAAA web.lan | NOERROR: AAAA 2001:db8::2 | 12 frames | ✓ |
| AAAA v6.lan | NOERROR: AAAA 2001:db8::10 | 12 frames | ✓ |
| A www.lan | NOERROR: CNAME alias.lan; CNAME web.lan; A 10.0.2.2 | 12 frames | ✓ |
| AAAA www.lan | NOERROR: CNAME alias.lan; CNAME web.lan; AAAA 2001:db8::2 | 12 frames | ✓ |
| A alias.lan | NOERROR: CNAME web.lan; A 10.0.2.2 | 12 frames | ✓ |
| CNAME www.lan | NOERROR: CNAME alias.lan | 12 frames | ✓ |
| MX www.lan | NOERROR: CNAME alias.lan; CNAME web.lan | 12 frames | ✓ |
| MX lan | NOERROR: MX mail.lan; MX backup.lan | 12 frames | ✓ |
| PTR 9.2.0.10.in-addr.arpa | NOERROR: PTR printer.lan | 12 frames | ✓ |
| PTR 2.2.0.10.in-addr.arpa | NOERROR: PTR web.lan | 12 frames | ✓ |
| PTR 2.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa | NOERROR: PTR web.lan | 12 frames | ✓ |
| PTR 0.1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa | NOERROR: PTR v6.lan | 12 frames | ✓ |
| TXT info.lan | NOERROR: TXT room 12; printer on the left | 12 frames | ✓ |
| AAAA v4only.lan | NOERROR: no records | 12 frames | ✓ |
| A v6.lan | NOERROR: no records | 12 frames | ✓ |
| MX web.lan | NOERROR: no records | 12 frames | ✓ |
| TXT web.lan | NOERROR: no records | 12 frames | ✓ |
| A info.lan | NOERROR: no records | 12 frames | ✓ |
| AAAA info.lan | NOERROR: no records | 12 frames | ✓ |
| A lan | NOERROR: no records | 12 frames | ✓ |
| TXT 9.2.0.10.in-addr.arpa | NOERROR: no records | 12 frames | ✓ |
| TXT 2.2.0.10.in-addr.arpa | NXDOMAIN: no records | 12 frames | ✓ |
| A nothing.lan | NXDOMAIN: no records | 12 frames | ✓ |
| AAAA nothing.lan | NXDOMAIN: no records | 12 frames | ✓ |
| MX nothing.lan | NXDOMAIN: no records | 12 frames | ✓ |
| PTR 99.2.0.10.in-addr.arpa | NXDOMAIN: no records | 12 frames | ✓ |
| A WEB.Lan | NOERROR: A 10.0.2.2 | 12 frames | ✓ |
| A web.lan. | NOERROR: A 10.0.2.2 | 12 frames | ✓ |
| A WWW.LAN. | NOERROR: CNAME alias.lan; CNAME web.lan; A 10.0.2.2 | 12 frames | ✓ |
| MX LAN | NOERROR: MX mail.lan; MX backup.lan | 12 frames | ✓ |
| PTR 3.2.0.10.in-addr.arpa | NOERROR: PTR mail.lan | 12 frames | ✓ |
| PTR 4.2.0.10.in-addr.arpa | NOERROR: PTR named.lan | 12 frames | ✓ |
| PTR 5.2.0.10.in-addr.arpa | NOERROR: PTR v4only.lan | 12 frames | ✓ |
