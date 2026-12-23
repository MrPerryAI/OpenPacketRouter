#!/usr/bin/env python3
"""Run inside the client's network namespace: one real DNS query (UDP 53), printed as JSON.

    probe.py SERVER NAME TYPE
"""
import ipaddress, json, random, socket, struct, sys

TYPES = {"A": 1, "CNAME": 5, "PTR": 12, "MX": 15, "TXT": 16, "AAAA": 28}
NAMES = {v: k for k, v in TYPES.items()}
RCODES = {0: "NOERROR", 2: "SERVFAIL", 3: "NXDOMAIN", 5: "REFUSED"}


def read_name(d, at):
    """The name at offset `at`, following compression pointers: (name, offset after it)."""
    labels, end, jumps = [], None, 0
    while True:
        n = d[at]
        if n & 0xC0 == 0xC0:
            end = end or at + 2
            at = struct.unpack("!H", d[at:at + 2])[0] & 0x3FFF
            jumps += 1
            if jumps > 20: raise ValueError("compression loop")
            continue
        at += 1
        if not n: return ".".join(labels), end or at
        labels.append(d[at:at + n].decode()); at += n


def ask(server, name, type):
    ident = random.randint(1, 0xffff)
    q = b"".join(bytes([len(p)]) + p.encode() for p in name.rstrip(".").split(".")) + b"\0"
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.settimeout(2.0)
    s.sendto(struct.pack("!HHHHHH", ident, 0x0100, 1, 0, 0, 0) + q + struct.pack("!HH", TYPES[type], 1), (server, 53))
    try: d, a = s.recvfrom(4096)
    except OSError as e: return {"ok": False, "error": str(e)}
    _, flags, questions, answers, _, _ = struct.unpack("!HHHHHH", d[:12])
    at = 12
    for _ in range(questions): at = read_name(d, at)[1] + 4
    records = []
    for _ in range(answers):
        owner, at = read_name(d, at)
        kind, _, _, size = struct.unpack("!HHIH", d[at:at + 10]); at += 10
        record = {"name": owner, "type": NAMES.get(kind, str(kind))}
        if kind in (1, 28): record["value"] = str(ipaddress.ip_address(d[at:at + size]))
        elif kind in (5, 12): record["value"] = read_name(d, at)[0]
        elif kind == 15: record["priority"] = struct.unpack("!H", d[at:at + 2])[0]; record["value"] = read_name(d, at + 2)[0]
        elif kind == 16:
            parts, i = [], at
            while i < at + size: parts.append(d[i + 1:i + 1 + d[i]].decode()); i += 1 + d[i]
            record["value"] = "".join(parts)
        records.append(record); at += size
    return {"ok": True, "from": a[0], "rcode": RCODES.get(flags & 15, str(flags & 15)), "records": records}


if __name__ == "__main__": print(json.dumps(ask(*sys.argv[1:4])))
