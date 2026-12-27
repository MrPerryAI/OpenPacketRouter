#!/usr/bin/env python3
"""Echo servers: tcp_server.py PORT [PORT...] — echo everything back, close when the client closes.
PORT 9 is a discard service: read and never answer (same close behavior)."""
import json, os, select, socket, sys, threading, time

KINDS = json.loads(os.environ.get("OPR_KINDS", "{}"))      # port -> "echo" | "discard" | "http"
PAGES = json.loads(os.environ.get("OPR_PAGES", "{}"))      # path -> page text, for "http" ports


def http(c):
    """The same bytes as engine/src/tcp.js httpResponse: HTTP/1.0, then close."""
    rx = b""
    while b"\r\n\r\n" not in rx:
        d = c.recv(65535)
        if not d: c.close(); return
        rx += d
    path = rx.decode().split(" ")[1]
    text = PAGES[path] if path in PAGES else "not found\n"
    status = "200 OK" if path in PAGES else "404 Not Found"
    c.sendall(f"HTTP/1.0 {status}\r\nContent-Type: text/plain\r\nContent-Length: {len(text)}\r\n\r\n{text}".encode())
    c.close()


def dialog(c):
    """The same bytes as engine/src/stream.js dialogServer: a banner, "+OK n" for each line, "+OK bye" and close for QUIT."""
    c.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    c.sendall(b"+OK ready\r\n"); n = 0; rx = b""
    while True:
        d = c.recv(65535)
        if not d: break
        c.setsockopt(socket.IPPROTO_TCP, socket.TCP_QUICKACK, 1)
        rx += d
        while b"\r\n" in rx:
            line, rx = rx.split(b"\r\n", 1)
            if line.split(b" ", 1)[0].upper() == b"QUIT":
                c.sendall(b"+OK bye\r\n")
                c.close()
                return
            n += 1; c.sendall(f"+OK {n}\r\n".encode())
    c.close()


def serve(c, discard=False, delay=0):
    time.sleep(delay)      # "slow": a reader that reads nothing for one second (small receive buffer)
    size = max(65535, c.getsockopt(socket.SOL_SOCKET, socket.SO_RCVLOWAT))   # recv() waits for min(SO_RCVLOWAT, size) bytes
    while True:
        d = c.recv(size)
        if not d: break
        if not discard: c.sendall(d)
    c.close()


def listen(port):
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    if KINDS.get(str(port)) == "slow": s.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4096)
    # quickack: the reader sleeps until the FIN (below), so the buffer must hold everything the client sends: 4 MB (FORCE, because the
    # normal limit is 212 KB; a full buffer wakes the reader and costs an extra ACK). The advertised window stays at Linux's usual first
    # window, 65160 bytes, which is what the engine assumes of a peer: it is larger than any burst here, and Linux sets PSH by half of it.
    if KINDS.get(str(port)) == "quickack":
        s.setsockopt(socket.SOL_SOCKET, 33, 4 << 20)                       # SO_RCVBUFFORCE
        s.setsockopt(socket.IPPROTO_TCP, socket.TCP_WINDOW_CLAMP, 65160)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_RCVLOWAT, 1 << 22)       # accepted sockets inherit it (see below)
    s.bind(("0.0.0.0", port)); s.listen(16)
    while True:
        # quickack: the server must not touch the socket while segments arrive. A system call on it owns the socket for a moment; the softirq
        # then queues arriving segments in the backlog, and Linux coalesces them or sends one ACK for the whole queue (tcp_backlog_ack_defer)
        # instead of the one per segment that `quickack 1` asks for (a race: 38 to 74 ACKs for 70 segments with a reader inside recv(); one ACK
        # for the first burst of ten when accept() and recv() met it). So: accept only when the first write is over (its bursts end at most
        # 0.5 s after the handshake, over tcp-slowlink's cable; after a loss single resends may come later, one segment and so one ACK
        # each; the second write starts after 1 s; the kernel acknowledges without the application), and with SO_RCVLOWAT above
        # everything the client sends, recv() sleeps until the FIN.
        if KINDS.get(str(port)) == "quickack": select.select([s], [], []); time.sleep(0.75)
        c, _ = s.accept()
        if KINDS.get(str(port)) == "dialog": threading.Thread(target=dialog, args=(c,), daemon=True).start(); continue
        threading.Thread(target=http if KINDS.get(str(port)) == "http" else serve, args=(c,) if KINDS.get(str(port)) == "http" else (c, port == 9 or KINDS.get(str(port)) in ("discard", "slow", "quickack"), 1.0 if KINDS.get(str(port)) == "slow" else 0), daemon=True).start()


for p in sys.argv[1:]: threading.Thread(target=listen, args=(int(p),), daemon=True).start()
threading.Event().wait()
