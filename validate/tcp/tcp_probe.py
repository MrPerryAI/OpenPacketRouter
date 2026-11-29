#!/usr/bin/env python3
"""Run inside a client's namespace: connect, send SIZE bytes, read the echo, close, print JSON.
usage: tcp_probe.py IFACE DST PORT SIZE TIMEOUT [DISCARD PAUSE]
DISCARD=1: the server never answers; write, wait PAUSE seconds, close.
Also records every TCP segment on IFACE (AF_PACKET) as "out FLAGS [LEN]" / "in FLAGS [LEN]"."""
import json, os, select, socket, struct, sys, threading, time

iface, dst, port, size, timeout = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), float(sys.argv[5])
discard, pause = (sys.argv[6] == "1", float(sys.argv[7])) if len(sys.argv) > 7 else (False, 0)
wire, times, ftimes, wins, acks, stop = [], [], [], [], [], threading.Event()
t0 = time.time()


def flag_name(fl, plen):
    syn, ack, fin, rst, psh = fl & 2, fl & 16, fl & 1, fl & 4, fl & 8
    if rst: return "RA" if ack else "R"
    if syn: return "SA" if ack else "S"
    if fin: return "FA"
    if psh: return "PA"
    return "A"


def sniff(s):
    while not stop.is_set():
        if not select.select([s], [], [], 0.05)[0]: continue
        d, (_, _, pkttype, _, _) = s.recvfrom(65535)
        if d[12:14] != b"\x08\x00" or d[23] != 6: continue
        ihl = (d[14] & 15) * 4; total = struct.unpack("!H", d[16:18])[0]; t = 14 + ihl
        plen = total - ihl - (d[t + 12] >> 4) * 4
        wire.append(("out " if pkttype == 4 else "in ") + flag_name(d[t + 13], plen) + (f" {plen}" if plen else "")); times.append(round(time.time() - t0, 2)); ftimes.append(time.time()); wins.append(struct.unpack("!H", d[t + 14:t + 16])[0]); acks.append(struct.unpack("!I", d[t + 8:t + 12])[0] if pkttype != 4 else None)


s = socket.socket(socket.AF_PACKET, socket.SOCK_RAW, socket.htons(3)); s.bind((iface, 0))
th = threading.Thread(target=sniff, args=(s,), daemon=True); th.start(); time.sleep(0.1)
c = socket.socket(); c.settimeout(timeout)
try:
    if os.environ.get("OPR_FLIGHTS"): c.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 4194304)   # the whole write is queued at once, as the engine does
    c.connect((dst, port)); got = b""
    path = os.environ.get("OPR_HTTP_PATH")
    c.sendall(f"GET {path} HTTP/1.0\r\nHost: {dst}\r\n\r\n".encode() if path else b"x" * size)
    size2 = int(os.environ.get("OPR_SIZE2", "0"))
    if size2: time.sleep(float(os.environ.get("OPR_GAP", "0.5"))); c.sendall(b"x" * size2); size += size2     # a second write on the same connection
    if discard: time.sleep(pause)
    while path and True:             # HTTP: read until the server closes
        d = c.recv(65535)
        if not d: break
        got += d
    while not path and not discard and len(got) < size:
        d = c.recv(65535)
        if not d: break
        got += d
    if discard:     # nothing comes back: what the kernel says about the data it sent (struct tcp_info)
        ti = c.getsockopt(socket.IPPROTO_TCP, socket.TCP_INFO, 192)
        unacked, total_retrans = struct.unpack_from("I", ti, 8 + 4 * 4)[0], struct.unpack_from("I", ti, 8 + 23 * 4)[0]
        c.close(); out = {"ok": True, "from": dst, "bytes": size, "retransmits": total_retrans}
        if os.environ.get("OPR_CWND"): out["cwnd"], out["ssthresh"] = struct.unpack_from("I", ti, 80)[0], struct.unpack_from("I", ti, 76)[0]   # tcpi_snd_cwnd, tcpi_snd_ssthresh
        if pause > 0: out["unacked"] = unacked   # right after the write the ACKs race the read: not comparable at pause 0
    elif path:
        c.close(); head, _, body = got.partition(b"\r\n\r\n"); out = {"ok": True, "from": dst, "status": int(head.split(b" ")[1]), "bytes": len(body)}
    else:
        c.close(); out = {"ok": True, "from": dst, "bytes": len(got)}
except ConnectionRefusedError: out = {"ok": False, "error": "refused", "from": dst}
except (socket.timeout, TimeoutError): out = {"ok": False, "error": "timeout"}
except OSError as e: out = {"ok": False, "error": f"os error {e.errno}"}
time.sleep(0.8); stop.set(); th.join()
if os.environ.get("OPR_FLIGHTS"):    # data segments leaving the client, grouped into flights: a gap over 10 ms starts a new one (engine FLIGHT_GAP)
    fl, last = [], None
    for w, x in zip(wire, ftimes):
        if not w.startswith("out ") or len(w.split()) < 3: continue
        if last is not None and x - last <= 0.01: fl[-1] += 1
        else: fl.append(1)
        last = x
    out["flights"] = fl
base = next((a for a in acks if a), 0)
out["ack_log"] = [[tm, (a - base) // 1448] for a, tm, w in zip(acks, times, wire) if w.startswith("in ")]   # informational
out["wire"] = wire; out["times_s"] = times; out["win"] = [w for w, x in zip(wins, wire) if x.startswith("in ")]   # timing is informational, not compared
print(json.dumps(out))
