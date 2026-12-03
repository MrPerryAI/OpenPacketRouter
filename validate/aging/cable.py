#!/usr/bin/env python3
"""Print one line per frame an interface SENDS: "data", the kind of spanning-tree BPDU
(config, config+tc, config+tca, config+tc+tca, tcn) or of LACPDU (lacp-<actor state>-<partner state>), the time this program saw it (CLOCK_MONOTONIC) and the time the kernel sent it
(the packet's kernel timestamp, moved to CLOCK_MONOTONIC, taken as the frame left the interface: unaffected by this program running late).
The validators count these per cable direction."""
import socket, struct, sys, time
SO_TIMESTAMPNS = 35   # Linux: ask for each packet's kernel timestamp as a struct timespec
s = socket.socket(socket.AF_PACKET, socket.SOCK_RAW, socket.htons(3)); s.bind((sys.argv[1], 0)); s.setsockopt(socket.SOL_SOCKET, SO_TIMESTAMPNS, 1)
out = open(sys.argv[2], "a", buffering=1)
while True:
    try: d, anc, _, addr = s.recvmsg(4096, socket.CMSG_SPACE(16))
    except OSError: continue   # ENETDOWN is reported once to a packet socket when its interface goes down; it listens again when the interface comes back
    if addr[2] != socket.PACKET_OUTGOING: continue
    kts = next((a + b / 1e9 for lv, ty, data in anc if lv == socket.SOL_SOCKET and ty == SO_TIMESTAMPNS for a, b in [struct.unpack("qq", data[:16])]), None)
    kts = "none" if kts is None else f"{kts - (time.time() - time.monotonic()):.6f}"   # on CLOCK_MONOTONIC, like the validator's schedule (no timestamp: "none", and the validator stops rather than guess)
    if d[0:6] == bytes.fromhex("0180c2000002") and d[12:14] == b"\x88\x09": out.write(f"lacp-{d[32]}-{d[52]} {time.monotonic():.2f} {kts}\n")   # a LACPDU: actor and partner state bytes
    elif d[0:6] == bytes.fromhex("0180c2000000") and len(d) >= 21:
        if d[20] == 0x80: out.write(f"tcn {time.monotonic():.2f} {kts}\n")   # a TCN BPDU is only 4 bytes after the LLC header: no flags byte
        else: out.write("config" + ("+tc" if d[21] & 1 else "") + ("+tca" if d[21] & 0x80 else "") + f" {time.monotonic():.2f} {kts}\n")
    else: out.write(f"data {time.monotonic():.2f} {kts}\n")
