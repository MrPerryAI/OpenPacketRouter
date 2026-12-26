#!/usr/bin/env python3
"""Run inside a host's namespace: join GROUP on the interface with address IP (IP_ADD_MEMBERSHIP) and hold the membership until killed.
Killing the process closes the socket, and the kernel sends the leave."""
import socket, struct, sys, time

group, ip = sys.argv[1], sys.argv[2]
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
s.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, struct.pack("4s4s", socket.inet_aton(group), socket.inet_aton(ip)))
print("ready", flush=True)
time.sleep(3600)
