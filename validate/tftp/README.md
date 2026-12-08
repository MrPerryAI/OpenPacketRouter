# TFTP against Linux

Run `validate/docker/run.sh tftp`. The harness starts with a Linux client (`tftp-hpa`) and a Linux server (`in.tftpd`) connected by one Ethernet cable. It repeats each case with the simulated server and the real client, then with the simulated client and the real server. The adapter passes UDP payloads between the simulation and Linux sockets.

The cases cover a short file, a 512-byte file, a file spanning several blocks, a missing file and a binary upload. The harness requires the same ordered frames in each run, including ARP, both directions of UDP, port roles and the complete TFTP payload. It compares the bytes written by the receiver. Ephemeral port numbers are mapped by endpoint and first use. Capture timestamps, IPv4 identification and checksums are outside the comparison.

## Known difference

For a missing file, tftp-hpa's `tftp` program sends an ACK of block 1 after it receives the server's ERROR. The engine's client does not, so in that one case its trace is compared up to the ERROR. The engine's server is compared against the real client in full, including that ACK.
