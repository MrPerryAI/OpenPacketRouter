#!/usr/bin/env python3
"""Run inside a host's namespace: send COUNT UDP datagrams of SIZE payload bytes to the multicast GROUP:PORT out the interface with address IP (TTL 1, the default)."""
import json, socket, sys

group, port, count, size, ip = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4]), sys.argv[5]
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(ip))
for _ in range(count): s.sendto(b"x" * size, (group, port))
print(json.dumps({"sent": count}))
