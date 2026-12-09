#!/usr/bin/env python3
"""A TCP connect scan, the Linux side of engine/src/scan.js: scan_probe.py TARGET PORTS TIMEOUT -> JSON.
Every port gets a non-blocking connect at once. A connection that is accepted is reset at once (SO_LINGER 0, as nmap's connect scan does), a refused one is
"closed", and one that has not answered when TIMEOUT seconds are up is "filtered" (its socket is dropped without a word)."""
import errno, json, select, socket, struct, sys, time

target, ports_text, timeout = sys.argv[1], sys.argv[2], float(sys.argv[3])


def parse(text):
    out = set()
    for part in text.split(","):
        lo, _, hi = part.partition("-")
        out.update(range(int(lo), int(hi or lo) + 1))
    return sorted(out)


ports = parse(ports_text)
socks, state = {}, {}
for port in ports:
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.setblocking(False)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))   # close() of an established socket sends a reset
    err = s.connect_ex((target, port))
    if err not in (0, errno.EINPROGRESS):
        state[port] = "closed" if err == errno.ECONNREFUSED else "filtered"; s.close(); continue
    socks[s] = port
deadline = time.monotonic() + timeout
while socks and time.monotonic() < deadline:
    _, writable, _ = select.select([], list(socks), [], max(0.0, min(0.05, deadline - time.monotonic())))
    for s in writable:
        port = socks.pop(s); err = s.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR)
        state[port] = "open" if err == 0 else "closed" if err == errno.ECONNREFUSED else "filtered"
        s.close()
for s, port in socks.items():
    state[port] = "filtered"; s.close()
results = [{"port": p, "state": state[p]} for p in ports]
of = lambda w: [r["port"] for r in results if r["state"] == w]
print(json.dumps({"ok": True, "target": target, "scanned": len(ports), "open": of("open"), "closed": of("closed"), "filtered": of("filtered"), "results": results}))
