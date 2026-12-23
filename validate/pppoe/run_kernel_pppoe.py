#!/usr/bin/env python3
"""The engine's PPPoE client and server against Linux pppd and rp-pppoe's pppoe-server (run as root in validate/docker).

Two network namespaces joined by a veth pair. For CHAP, PAP and a wrong password it compares: the discovery frames and their
order; which LCP, authentication and IPCP messages each side sends; the address the client gets; the 1492-byte MTU and the
largest packet that passes with "don't fragment". Each CHAP response Linux sends is also recomputed by the engine's own MD5.
"""
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
CODES = {0x09: "PADI", 0x07: "PADO", 0x19: "PADR", 0x65: "PADS", 0xa7: "PADT"}
CONTROL = {1: "Configure-Request", 2: "Configure-Ack", 3: "Configure-Nak", 5: "Terminate-Request", 6: "Terminate-Ack"}
AUTH = {"PAP": {1: "Authenticate-Request", 2: "Authenticate-Ack", 3: "Authenticate-Nak"}, "CHAP": {1: "Challenge", 2: "Response", 3: "Success", 4: "Failure"}}
PROTOCOLS = {0xc021: "LCP", 0xc023: "PAP", 0xc223: "CHAP", 0x8021: "IPCP"}


def sh(*args, check=True):
    return subprocess.run(args, check=check, capture_output=True, text=True)


def node(*args):
    return sh("node", str(HERE / "engine_side.mjs"), *args).stdout.strip()


def frames_of(path, client_mac):
    """The PPPoE frames of a capture file: [(who, name, packet)]."""
    data = Path(path).read_bytes()
    order = "little" if data[:4] in (b"\xd4\xc3\xb2\xa1", b"\x4d\x3c\xb2\xa1") else "big"
    at, out = 24, []
    while at + 16 <= len(data):
        size = int.from_bytes(data[at + 8:at + 12], order)
        frame = data[at + 16:at + 16 + size]
        at += 16 + size
        kind = int.from_bytes(frame[12:14], "big")
        who = "CL" if frame[6:12] == client_mac else "SV"
        if kind == 0x8863:
            out.append((who, CODES.get(frame[15], str(frame[15])), b""))
        elif kind == 0x8864:
            protocol = PROTOCOLS.get(int.from_bytes(frame[20:22], "big"))
            if protocol:
                body = frame[22:14 + 6 + int.from_bytes(frame[18:20], "big")]
                name = AUTH.get(protocol, CONTROL).get(body[0])
                if name:   # LCP echo, protocol-reject and the like are not modelled
                    out.append((who, f"{protocol} {name}", body))
    return out


def linux(mode, password, work):
    for ns in ("opr-cl", "opr-sv"):
        sh("ip", "netns", "del", ns, check=False)
        sh("ip", "netns", "add", ns)
        sh("ip", "-n", ns, "link", "set", "lo", "up")
    sh("ip", "link", "add", "vc", "netns", "opr-cl", "type", "veth", "peer", "name", "vs", "netns", "opr-sv")
    for ns, dev in (("opr-cl", "vc"), ("opr-sv", "vs")):
        sh("ip", "-n", ns, "link", "set", dev, "up")
    mac = bytes.fromhex(json.loads(sh("ip", "-n", "opr-cl", "-j", "link", "show", "vc").stdout)[0]["address"].replace(":", ""))
    for secrets in ("/etc/ppp/chap-secrets", "/etc/ppp/pap-secrets"):
        Path(secrets).write_text('"home" * "secret" *\n')
    options = work / "server-options"
    options.write_text(f"require-{mode}\nmtu 1492\nmru 1492\nnoccp\nnoipv6\nnodefaultroute\nlcp-echo-interval 0\n")
    capture = work / f"{mode}-{password}.pcap"
    procs = []
    log = open(work / f"{mode}-{password}.log", "w")
    start = lambda *a: procs.append(subprocess.Popen(a, stdout=log, stderr=subprocess.STDOUT))
    try:
        start("ip", "netns", "exec", "opr-sv", "tcpdump", "-U", "-i", "vs", "-w", str(capture))
        time.sleep(1)
        start("ip", "netns", "exec", "opr-sv", "pppoe-server", "-F", "-I", "vs", "-L", "203.0.113.1", "-R", "203.0.113.10", "-N", "1", "-O", str(options))
        time.sleep(1)
        start("ip", "netns", "exec", "opr-cl", "pppd", "pty", "pppoe -I vc", "noauth", "user", "home", "password", password, "mtu", "1492", "mru", "1492",
              "noipdefault", "noccp", "noipv6", "nodetach", "lcp-echo-interval", "0", "maxfail", "1", "nodefaultroute", *([] if mode == "chap" else ["refuse-chap"]))
        address, mtu = None, None
        for _ in range(100):
            time.sleep(0.2)
            links = json.loads(sh("ip", "-n", "opr-cl", "-j", "addr", "show").stdout)
            ppp = next((x for x in links if x["ifname"].startswith("ppp") and x.get("addr_info")), None)
            if ppp:
                address, mtu = ppp["addr_info"][0]["local"], ppp["mtu"]
                break
            if procs[-1].poll() is not None:
                break
        ping = lambda size: sh("ip", "netns", "exec", "opr-cl", "ping", "-M", "do", "-c", "1", "-W", "2", "-s", str(size), "203.0.113.1", check=False).returncode == 0
        fits, over = (ping(1464), ping(1465)) if address else (False, False)
        time.sleep(1)
    finally:
        for p in reversed(procs):
            p.terminate()
        for p in procs:
            try:
                p.wait(timeout=5)
            except subprocess.TimeoutExpired:
                p.kill()
        for ns in ("opr-cl", "opr-sv"):
            for pid in sh("ip", "netns", "pids", ns, check=False).stdout.split():
                sh("kill", "-9", pid, check=False)
            sh("ip", "netns", "del", ns, check=False)
        log.close()
    return {"frames": frames_of(capture, mac), "address": address, "mtu": mtu, "fits": fits, "over": over, "log": Path(log.name).read_text(errors="replace")}


def said(frames, discovery):
    """Discovery in order; the session as the set of messages each side sent (the two ends negotiate at once, so their order varies)."""
    if discovery:
        return [f"{who} {name}" for who, name, *_ in frames if name.startswith("PAD") and name != "PADT"]
    return sorted({f"{who} {name}" for who, name, *_ in frames if not name.startswith("PAD") and "Terminate" not in name})


def main():
    failures, checks = [], 0

    def same(label, engine, real):
        nonlocal checks
        checks += 1
        print(f"{'ok  ' if engine == real else 'DIFF'} {label}: engine {engine} / linux {real}")
        if engine != real:
            failures.append(label)

    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        for mode, password in (("chap", "secret"), ("pap", "secret"), ("chap", "wrong"), ("pap", "wrong")):
            engine, real = json.loads(node(mode, password)), linux(mode, password, work)
            ef = [(f["from"], f["name"]) for f in engine["frames"]]
            name = f"{mode} {password}"
            same(f"{name}: discovery", said(ef, True), said(real["frames"], True))
            same(f"{name}: messages", said(ef, False), said(real["frames"], False))
            same(f"{name}: up", engine["up"], real["address"] is not None)
            if engine["up"]:
                same(f"{name}: address", engine["address"], real["address"])
                same(f"{name}: MTU", engine["mtu"], real["mtu"])
                same(f"{name}: 1492-byte packet passes", engine["fits"], real["fits"])
                same(f"{name}: 1493-byte packet passes", engine["over"], real["over"])
            if mode == "chap":
                challenge = next((b for _, n, b in real["frames"] if n == "CHAP Challenge"), None)
                response = next((b for _, n, b in real["frames"] if n == "CHAP Response"), None)
                if challenge and response:
                    value = challenge[5:5 + challenge[4]].hex()
                    same(f"{name}: CHAP response to Linux's challenge", node("response", str(response[1]), password, value), response[5:5 + response[4]].hex())
                else:
                    same(f"{name}: a challenge and a response were captured", True, False)
            if failures:
                print(real["log"][-4000:])
    print(f"{checks - len(failures)}/{checks} comparisons agree")
    return 1 if failures else 0


if __name__ == "__main__":
    if os.geteuid():
        sys.exit("run as root, through validate/docker/run.sh pppoe")
    sys.exit(main())
