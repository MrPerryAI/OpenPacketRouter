| Network | Action | Engine result and client-side segments (same in Linux?) | Frames (engine = Linux, cable by cable?) | Match |
|---|---|---|---|---|
| tcp-lan | tcp C → 10.2.0.10:7 (100 bytes) | echo of 100 bytes · >S <SA >A >PA 100 <A <PA 100 >A >FA <FA >A | 49 frames on 9 cable directions | ✓ |
| tcp-lan | tcp C → 10.2.0.10:7 (1 bytes) | echo of 1 bytes · >S <SA >A >PA 1 <A <PA 1 >A >FA <FA >A | 49 frames on 9 cable directions | ✓ |
| tcp-lan | tcp C → 10.2.0.10:8 | refused · >S <RA | 17 frames on 9 cable directions | ✓ |
| tcp-lan | tcp C → 10.2.0.20:7 | timeout · >S >S >S | 21 frames on 9 cable directions | ✓ |
| tcp-loss | tcp C → 10.0.0.2:9 (3000 bytes) | echo of 3000 bytes · >S <SA >A >A 1448 >A 1448 >PA 104 <A <A >PA 104 <A >FA <FA >A | 29 frames on 4 cable directions | ✓ |
| tcp-loss | tcp C → 10.0.0.2:9 (1000 bytes) | echo of 1000 bytes · >S <SA >A >PA 1000 <A >FA <FA >A | 20 frames on 4 cable directions | ✓ |
| tcp-http | tcp C → 10.0.0.2:80 (GET /) | HTTP 200, 13 body bytes · >S <SA >A >PA 34 <A <PA 78 <FA >A >FA <A | 24 frames on 4 cable directions | ✓ |
| tcp-http | tcp C → 10.0.0.2:80 (GET /about) | HTTP 200, 27 body bytes · >S <SA >A >PA 39 <A <PA 92 <FA >A >FA <A | 24 frames on 4 cable directions | ✓ |
| tcp-http | tcp C → 10.0.0.2:80 (GET /missing) | HTTP 404, 10 body bytes · >S <SA >A >PA 41 <A <PA 82 <FA >A >FA <A | 24 frames on 4 cable directions | ✓ |
| tcp-http | tcp C → 10.0.0.2:81 | refused · >S <RA | 8 frames on 4 cable directions | ✓ |
| tcp-http-big | tcp C → 10.0.0.2:80 (GET /big) | HTTP 200, 6400 body bytes · >S <SA >A >PA 37 <A <A 1448 <A 1448 <A 1448 <A 1448 <PA 675 <FA >A >A >A >A >A >FA <A | 40 frames on 4 cable directions | ✓ |
| tcp-window | tcp C → 10.0.0.2:10 (10000 bytes) | echo of 10000 bytes · >S <SA >A >A 1448 >PA 1448 <A >A 1448 <A >A <A >A <A >PA 1448 >A 1448 <A >PA 1448 <A >PA 1312 <A >FA <FA >A | 48 frames on 4 cable directions | ✓ |
| tcp-close | tcp C → 10.0.0.2:9 (2896 bytes) | echo of 2896 bytes · >S <SA >A >A 1448 >PA 1448 >FA <A <A >FA <FA >A | 25 frames on 4 cable directions | ✓ |
| tcp-fastrx | drop segment 2 on C:eth0 | armed | 0 frames | ✓ |
| tcp-fastrx | tcp C → 10.0.0.2:9 (7240 bytes) | echo of 7240 bytes · >S <SA >A >A 1448 >A 1448 >A 1448 >A 1448 >PA 1448 <A <A <A <A >A 1448 <A >FA <FA >A | 37 frames on 4 cable directions | ✓ |
| tcp-dialog | tcp C → 10.0.0.2:110 (100 bytes) | 4 answers · >S <SA >A <PA 11 >A >PA 8 <A <PA 7 >A >PA 8 <A <PA 7 >A >PA 6 <A <PA 9 <FA >A >FA <A | 44 frames on 4 cable directions | ✓ |
| tcp-dialog | tcp C → 10.0.0.2:110 (100 bytes) | 9 answers · >S <SA >A <PA 11 >A >PA 8 <A <PA 7 >A >PA 8 <A <PA 7 >A >PA 6 <A <PA 7 >A >PA 8 <A <PA 7 >A >PA 8 <A <PA 7 >A >PA 6 <A <PA 7 >A >PA 6 <A <PA 7 >A >PA 6 <A <PA 9 <FA >A >FA <A | 84 frames on 4 cable directions | ✓ |
| tcp-dialog | tcp C → 10.0.0.2:110 (100 bytes) | 2 answers · >S <SA >A <PA 11 >A >PA 6 <A <PA 9 <FA >A >FA <A | 28 frames on 4 cable directions | ✓ |
| tcp-synack | drop every SYN+ACK on S:eth0 | armed | 0 frames | ✓ |
| tcp-synack | tcp C → 10.0.0.2:7 | timeout · >S | 12 frames on 4 cable directions | ✓ |
