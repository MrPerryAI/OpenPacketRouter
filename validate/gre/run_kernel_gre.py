#!/usr/bin/env python3
"""GRE tunnels: the engine vs Linux `ip link add type gre`, packet for packet.

    sudo python3 validate/gre/run_kernel_gre.py        # on a Mac: validate/docker/run.sh gre

H1 - R1 - ISP - R2 - H2, every device its own network namespace (validate/l3's KernelNet); R1 and R2 add a GRE device called Tunnel0 with
TTL 255. The same actions run in the engine and in Linux. Compared for each: the result, the frame count on every cable direction, and every
GRE packet on the ISP's cable to R1 (outer addresses and TTL, GRE protocol type and key, the packet inside, lengths, and the fragments of a
packet larger than the tunnel MTU), plus the MTU in the "fragmentation needed" answer.

Keepalives: Linux cannot send them, so the validator sends from R1 the bytes the engine sends and compares what crosses the ISP's cable,
including the reply coming back from a Linux R2 that has nothing configured for it beyond accepting its own source address (accept_local).

Not compared: the outer don't-fragment bit (Linux sets it when a TTL is fixed; the engine does not model path MTU discovery), IP
identification and type of service, the length of an ICMP error carried in the tunnel (the engine quotes less of the packet that caused it
than Linux does, tunnel or not), and the up/down rules of real routers (no routing protocol or keepalive state exists in Linux's device).
"""
import json, os, re, shutil, struct, subprocess, sys, tempfile, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT / "validate" / "l3"))
from run_kernel_l3 import sh, nsx, sysctl, comparable, KernelNet  # noqa: E402
import run_kernel_l3 as l3  # noqa: E402

SPECS = ["gre-plain", "gre-key", "gre-mismatch", "gre-nofar"]
ip4 = lambda b: ".".join(str(x) for x in b)


def line(p):
    """One IPv4 packet in the words of engine_headers.mjs."""
    ihl = (p[0] & 15) * 4; length, frag = struct.unpack(">H", p[2:4])[0], struct.unpack(">H", p[6:8])[0]
    ttl, proto = p[8], p[9]; head = f"{ip4(p[12:16])}>{ip4(p[16:20])} ttl={ttl}"
    body = p[ihl:length]
    if frag & 0x3fff:   # an offset, or more fragments to come
        return f"{head} fragment offset={(frag & 0x1fff) * 8} more={'true' if frag & 0x2000 else 'false'} len={length}"
    if proto == 47:
        flags, kind = struct.unpack(">HH", body[:4]); at = 4; key = ""
        if flags & 0x2000: key = f" key={struct.unpack('>I', body[at:at + 4])[0]}"; at += 4
        if flags & ~0x2000: key += f" flags={flags:#06x}"
        inner = body[at:]
        error = len(inner) > 20 and inner[9] == 1 and inner[(inner[0] & 15) * 4] in (3, 11)
        return f"{head} gre 0x{kind:04x}{key}" + ("" if error else f" len={length}") + (f" | {line(inner)}" if inner else "")
    if proto == 1:
        return f"{head} icmp {body[0]}" + (f" len={length}" if body[0] in (0, 8) else "")
    return f"{head} proto {proto}"


class Capture:
    def __init__(self, ns, iface, path, what):
        self.path = path
        self.proc = subprocess.Popen(["ip", "netns", "exec", ns, "tcpdump", "--immediate-mode", "-i", iface, "-U", "-n", "-s", "0", "-Z", "root", "-w", path, what],
                                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.seen = 0

    def new(self):
        """The IPv4 packets captured since the last call."""
        try: data = open(self.path, "rb").read()
        except OSError: return []
        if len(data) < 24: return []
        end = "<" if data[:4] == b"\xd4\xc3\xb2\xa1" else ">"
        pos, out = 24, []
        while pos + 16 <= len(data):
            incl = struct.unpack(end + "I", data[pos + 8:pos + 12])[0]
            if pos + 16 + incl > len(data): break
            out.append(data[pos + 16 + 14:pos + 16 + incl]); pos += 16 + incl
        fresh, self.seen = out[self.seen:], len(out)
        return fresh


class GreNet(KernelNet):
    def __init__(self, spec):
        tunnels = {n["name"]: n.get("tunnels") or {} for n in spec["nodes"]}
        plain = json.loads(json.dumps(spec)); later = []
        for n in plain["nodes"]:
            names = tunnels[n["name"]]
            if not names: continue
            addresses = {t: n["ifaces"].pop(t) for t in names}
            over = [r for r in n.get("routes", []) if r[1].startswith("172.16.")]
            n["routes"] = [r for r in n.get("routes", []) if r not in over]
            later.append((n["name"], addresses, over))
        super().__init__(plain)
        for node, addresses, routes in later:
            ns = self.ns[node]
            for name, cfg in tunnels[node].items():
                local = cfg["source"] if cfg["source"][0].isdigit() else next(n for n in spec["nodes"] if n["name"] == node)["ifaces"][cfg["source"]].split("/")[0]
                key = ["key", str(cfg["key"])] if "key" in cfg else []
                sh("ip", "-n", ns, "link", "add", name, "type", "gre", "local", local, "remote", cfg["destination"], "ttl", "255", *key)
                sh("ip", "-n", ns, "addr", "add", addresses[name], "dev", name)
                sh("ip", "-n", ns, "link", "set", name, "up")
                sysctl(ns, f"net.ipv4.conf.{name}.send_redirects", 0); sysctl(ns, f"net.ipv4.conf.{name}.rp_filter", 0)
            for dst, via in routes: sh("ip", "-n", ns, "route", "add", dst, "via", via)
        self.tmp = tempfile.mkdtemp()
        self.wire = Capture(self.ns["ISP"], "eth0", f"{self.tmp}/isp.pcap", "ip proto 47")
        self.near = Capture(self.ns["H1"], "eth0", f"{self.tmp}/h1.pcap", "icmp[0] == 3 and icmp[1] == 4")
        time.sleep(1.5)

    def flush(self):
        super().flush()
        for n in self.spec["nodes"]: sh("ip", "-n", self.ns[n["name"]], "route", "flush", "cache")   # a learned path MTU would change the next ping

    def ping(self, a):
        if "size" not in a: return self.act(a)
        cmd = ["ping", "-n", "-c", "1", "-W", "2", "-s", str(a["size"]), "-M", "do" if a.get("df") else "dont", a["dst"]]
        out = nsx(self.ns[a["src"]], *cmd, check=False)
        ok = re.search(r"bytes from ([\d.]+):", out)
        if ok: return {"ok": True, "from": ok[1]}
        big = re.search(r"From ([\d.]+).*Frag needed", out)
        if big: return {"ok": False, "from": big[1], "error": "fragmentation needed"}
        other = re.search(r"From ([\d.]+) icmp_seq=\d+ (.*)", out)
        return {"ok": False, "from": other[1], "error": other[2]} if other else {"ok": False, "error": "timeout"}

    def keepalive(self):
        """From R1, the packet the engine's R1 sends as a keepalive; what crosses the ISP's cable is what matters."""
        def ip_header(src, dst, ttl, payload):
            h = struct.pack(">BBHHHBBH4s4s", 0x45, 0, 20 + len(payload), 1, 0, ttl, 47, 0, bytes(map(int, src.split("."))), bytes(map(int, dst.split("."))))
            s = sum(struct.unpack(">10H", h)); s = (s >> 16) + (s & 0xffff); s += s >> 16
            return h[:10] + struct.pack(">H", ~s & 0xffff) + h[12:] + payload
        reply = ip_header("198.51.100.1", "203.0.113.1", 255, struct.pack(">HH", 0, 0))
        outer = ip_header("203.0.113.1", "198.51.100.1", 255, struct.pack(">HH", 0, 0x0800) + reply)
        sysctl(self.ns["R2"], "net.ipv4.conf.all.accept_local", 1)
        self.flush(); self.wire.new()
        nsx(self.ns["R1"], sys.executable, "-c",
            "import socket,sys; s=socket.socket(socket.AF_INET,socket.SOCK_RAW,socket.IPPROTO_RAW); s.sendto(bytes.fromhex(sys.argv[1]),('198.51.100.1',0))", outer.hex())
        time.sleep(1.5)
        return [line(p) for p in self.wire.new()]

    def close(self):
        self.wire.proc.terminate(); self.near.proc.terminate()
        super().close()


def kernel_run(name):
    spec = json.loads((HERE / f"{name}.json").read_text()); actions = json.loads((HERE / f"{name}.actions.json").read_text())
    k = GreNet(spec); out = []
    try:
        for a in actions:
            k.flush(); k.wire.new(); k.near.new(); before = k.counters()
            r = k.ping(a); time.sleep(a.get("settle", 1)); after = k.counters()
            big = k.near.new()
            mtu = struct.unpack(">H", big[0][(big[0][0] & 15) * 4 + 6:][:2])[0] if big else None
            out.append({"result": r, "headers": [line(p) for p in k.wire.new()], "mtu": mtu,
                        "frames": {x: after[x] - before.get(x, 0) for x in after if after[x] - before.get(x, 0)}})
        if name == "gre-plain": out.append({"keepalive": k.keepalive()})
    finally: k.close()
    return out


def inner():
    sh("mount", "-t", "tmpfs", "none", "/run")
    print(json.dumps({n: kernel_run(n) for n in SPECS}))


def main():
    if os.geteuid() != 0 or not shutil.which("unshare") or not shutil.which("ip") or not shutil.which("tcpdump"):
        print("Needs root, `unshare`, iproute2 and tcpdump.")
        if os.environ.get("GITHUB_ACTIONS"): print("This check is required in CI: failing instead of skipping."); return 1
        print("Skipping."); return 0
    proc = subprocess.run(["unshare", "-n", "-m", sys.executable, __file__, "--inner"], capture_output=True, text=True, timeout=600)
    if proc.returncode:
        print("kernel side failed:\n" + proc.stderr[-3000:]); l3.gh_note("error", "GRE kernel side failed", proc.stderr[-6000:]); return 1
    kern = json.loads(proc.stdout)
    md = ["| Network | Action | Result | Frames and GRE packets (engine = Linux?) | Match |", "|---|---|---|---|---|"]; detail = {}
    for name in SPECS:
        spec, acts = str(HERE / f"{name}.json"), str(HERE / f"{name}.actions.json")
        eng = json.loads(sh("node", str(ROOT / "engine/tools/run_spec.mjs"), spec, acts))
        wire = json.loads(sh("node", str(HERE / "engine_headers.mjs"), spec, acts))
        for e, w, k in zip(eng, wire, kern[name]):
            a = e["action"]
            got = {"result": comparable(e["result"]), "frames": e["frames"], "headers": w["headers"], "mtu": w["mtu"]}
            want = {"result": comparable(k["result"]), "frames": k["frames"], "headers": k["headers"], "mtu": k["mtu"]}
            diffs = {x: {"engine": got[x], "linux": want[x]} for x in got if got[x] != want[x]}
            what = a["do"] + f' {a["src"]} → {a["dst"]}' + (f' size {a["size"]}' if "size" in a else "") + (" df" if a.get("df") else "")
            r = e["result"]
            said = " → ".join(h["from"] or "*" for h in r["hops"]) if "hops" in r else "ok" if r.get("ok") else r.get("error", "?")
            md.append(f'| {name} | {what} | {said} | {sum(e["frames"].values())} frames, {len(w["headers"])} GRE packets on the ISP cable | {"✓" if not diffs else "✗"} |')
            if diffs: detail[f"{name}: {what}"] = diffs
        if name == "gre-plain":
            got, want = wire[len(eng)]["keepalive"], kern[name][len(eng)]["keepalive"]
            md.append(f'| {name} | keepalive from R1 | {"comes back" if len(want) == 2 else "no reply"} | {len(got)} GRE packets on the ISP cable | {"✓" if got == want else "✗"} |')
            if got != want: detail[f"{name}: keepalive"] = {"engine": got, "linux": want}
    (HERE / "results.md").write_text("\n".join(md) + "\n"); (HERE / "mismatches.json").write_text(json.dumps(detail, indent=1) + "\n")
    print("\n".join(md)); l3.gh_note("notice", "GRE results.md", "\n".join(md))
    if detail: print(json.dumps(detail, indent=1)[:8000]); l3.gh_note("error", "GRE engine vs Linux mismatch", json.dumps(detail))
    return 0 if not detail else 1


if __name__ == "__main__":
    if sys.argv[1:] == ["--inner"]: inner()
    else: sys.exit(main())
