#!/usr/bin/env python3
"""Run inside a host's namespace.

    mix.py send DST JSON    send the lots of datagrams back to back: [{"port", "count", "size", "dscp"?}], all from one socket
    mix.py listen IFACE DST print "ready", then, once told to stop (SIGTERM), the datagrams for DST that arrived, in order, as port/size/dscp
"""
import json, signal, socket, struct, sys

if sys.argv[1] == "send":
    dst, lots = sys.argv[2], json.loads(sys.argv[3])
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.setsockopt(socket.SOL_SOCKET, 32, 8 << 20)  # SO_SNDBUFFORCE (root), as burst.py
    sent = 0
    for x in lots:
        s.setsockopt(socket.IPPROTO_IP, socket.IP_TOS, x.get("dscp", 0) << 2)
        for _ in range(x["count"]):
            s.sendto(b"x" * x["size"], (dst, x["port"])); sent += 1
    print(json.dumps({"sent": sent}))
else:
    iface, dst = sys.argv[2], socket.inet_aton(sys.argv[3])
    s = socket.socket(socket.AF_PACKET, socket.SOCK_DGRAM, socket.htons(0x0800))
    s.setsockopt(socket.SOL_SOCKET, 33, 8 << 20)  # SO_RCVBUFFORCE
    s.bind((iface, 0x0800)); s.settimeout(0.1)
    stop = []
    signal.signal(signal.SIGTERM, lambda *_: stop.append(1))
    print("ready", flush=True)
    got = []
    while True:
        try: packet = s.recv(65535)
        except socket.timeout:
            if stop: break
            continue
        header = (packet[0] & 15) * 4
        if packet[9] != 17 or packet[16:20] != dst: continue
        port, length = struct.unpack("!HH", packet[header + 2:header + 6])
        got.append(f"{port}/{length - 8}/{packet[1] >> 2}")
    print(json.dumps(got))
