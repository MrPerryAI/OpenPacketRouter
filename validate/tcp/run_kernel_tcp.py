#!/usr/bin/env python3
"""TCP: the engine vs the real Linux TCP stack (python sockets), frame for frame.

    sudo python3 validate/tcp/run_kernel_tcp.py        # on a Mac: validate/docker/run.sh tcp

Builds each spec from network namespaces like validate/l3 (it reuses that harness). A node with
services.tcp = {"7": "echo"} runs an echo server on those ports. The `tcp` action connects from the
client (tcp_probe.py), sends SIZE bytes, reads the echo and closes. Compared: the result, the TCP
segments seen on the client's cable (in order, with flags and payload length), and the frames on every
cable direction.
"""
import json, os, shutil, subprocess, sys, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT / "validate" / "l3"))
import run_kernel_l3 as l3  # noqa: E402

SPECS = ["tcp-lan", "tcp-loss", "tcp-http", "tcp-http-big", "tcp-window", "tcp-close", "tcp-fastrx", "tcp-cwnd", "tcp-cwndcut"]


class TcpNet(l3.KernelNet):
    def __init__(self, spec):
        super().__init__(spec)
        # Linux >= 6.7 retransmits the first 4 SYNs on a linear 1 s timer (tcp_syn_linear_timeouts, default 4).
        # Pin the classic exponential backoff (1, 2, 4 s) that the engine models; older kernels have no such knob.
        for ns in self.ns.values():
            l3.nsx(ns, "sh", "-c", "[ -e /proc/sys/net/ipv4/tcp_syn_linear_timeouts ] && echo 0 > /proc/sys/net/ipv4/tcp_syn_linear_timeouts || true")
        for ns in self.ns.values():
            # no tail loss probes (they would only move the retransmission earlier); one skb per segment, as the engine models
            l3.nsx(ns, "sh", "-c", "echo 0 > /proc/sys/net/ipv4/tcp_early_retrans", check=False)
            for ifn in l3.nsx(ns, "sh", "-c", "ls /sys/class/net", check=False).split():
                if ifn != "lo": l3.nsx(ns, "ip", "link", "set", ifn, "gso_max_segs", "1", check=False)
        for a, b, *rest in spec["links"]:                 # token buckets, as validate/links does
            for ref, key in ((a, "shape"), (b, "shapeBack")):
                if rest[1:] and key in rest[1]:
                    node, ifn = ref.split(":"); sh = rest[1][key]
                    l3.sh("ip", "-n", self.ns[node], "link", "set", ifn, "txqueuelen", "1000")
                    l3.sh("tc", "-n", self.ns[node], "qdisc", "replace", "dev", ifn, "root", "tbf",
                          "rate", str(sh["rate"]), "burst", str(sh["burst"]), "limit", str(sh["limit"]))
        for a, b, *rest in spec["links"]:                 # a link delay (ms, third element) is netem delay on both ends
            if rest and rest[0] and not (rest[1:] and "shape" in rest[1]):
                for ref in (a, b):
                    node, ifn = ref.split(":"); l3.sh("tc", "-n", self.ns[node], "qdisc", "replace", "dev", ifn, "root", "netem", "delay", f"{rest[0]}ms")
        if spec["name"] in ("TCP congestion window", "TCP window cut on loss"):
            # Linux's default CUBIC grows by wall-clock time; the engine models Reno (RFC 5681), so pin it
            for ns in self.ns.values():
                l3.nsx(ns, "sh", "-c", "echo reno > /proc/sys/net/ipv4/tcp_congestion_control; echo 0 > /proc/sys/net/ipv4/tcp_slow_start_after_idle")   # no window restart after the idle gap between writes (the engine has none)
                # GRO would merge the segments of a burst into one before TCP sees them, so Linux would acknowledge fewer
                # segments than the engine's one-ACK-per-two-segments model; pin it off like the other receive offloads
                l3.nsx(ns, "sh", "-c", "for i in $(ls /sys/class/net); do ethtool -K $i gro off lro off tso off gso off 2>/dev/null; done; true")
        if spec["name"] in ("TCP fast retransmit", "TCP window cut on loss"):
            # Linux recovers losses with SACK and RACK; the engine models the classic duplicate-ACK rule (RFC 5681) that works without them
            for ns in self.ns.values():
                l3.nsx(ns, "sh", "-c", "echo 0 > /proc/sys/net/ipv4/tcp_sack; echo 0 > /proc/sys/net/ipv4/tcp_recovery")
        for n in spec["nodes"]:
            ports = (n.get("services") or {}).get("tcp")
            if ports and "quickack" in ports.values():
                # A quickack service: the kernel acknowledges every segment at once when the route to the peer carries `quickack 1`
                # (tcp_in_quickack_mode checks RTAX_QUICKACK; the TCP_QUICKACK socket option only lasts until the next ACK and does not do this)
                ifn = next(iter(n["ifaces"]))
                for o in spec["nodes"]:
                    for oip in ((o.get("ifaces") or {}).values() if o is not n else []):
                        l3.nsx(self.ns[n["name"]], "ip", "route", "replace", oip.split("/")[0] + "/32", "dev", ifn, "quickack", "1")
            if ports:
                env = {**os.environ, "OPR_KINDS": json.dumps(ports), "OPR_PAGES": json.dumps((n.get("services") or {}).get("http") or {})}
                self.procs.append(subprocess.Popen(["ip", "netns", "exec", self.ns[n["name"]], sys.executable, str(HERE / "tcp_server.py"), *ports.keys()], env=env))
        time.sleep(0.5)

    def act(self, a):
        if a["do"] == "dropOnce":
            # Lose the Nth payload-carrying TCP segment after it crossed the cable: an nft ingress rule on the far end's device.
            # `ip length > 52` is a segment with payload (20 IP + 32 TCP with timestamps); numgen counts only packets that matched
            # everything before it, so the retransmission (a later count) passes.
            node, ifn = a["cable"].split(":"); peer_node, peer_if = self.ifmap[(node, ifn)].split(":")
            rule = (f'table netdev dropOnce {{ chain c {{ type filter hook ingress device "{peer_if}" priority 0; policy accept; '
                    f'meta protocol ip ip protocol tcp ip length > 52 numgen inc mod 1000 == {a["dataSegment"] - 1} drop; }}; }}')
            subprocess.run(["ip", "netns", "exec", self.ns[peer_node], "nft", "-f", "-"], input=rule, text=True, check=True)
            return {"cable": a["cable"], "dataSegment": a["dataSegment"], "armed": True}
        if a["do"] != "tcp":
            return super().act(a)
        node = next(n for n in self.spec["nodes"] if n["name"] == a["src"])
        ifn = next(iter(node["ifaces"]))
        p = subprocess.run(["ip", "netns", "exec", self.ns[a["src"]], sys.executable, str(HERE / "tcp_probe.py"), ifn, a["dst"], str(a["port"]),
                            str(a.get("size", 100)), str(a.get("timeout", 5)), "1" if a.get("discard") else "0", str(a.get("pause", 0))],
                           capture_output=True, text=True, timeout=60, env={**os.environ, **({"OPR_HTTP_PATH": a["http"]} if "http" in a else {}), **({"OPR_FLIGHTS": "1"} if a.get("flights") else {}), **({"OPR_SIZE2": str(a["size2"]), "OPR_GAP": str(a.get("gap", 0.5))} if a.get("size2") else {}), **({"OPR_CWND": "1"} if a.get("cwnd") else {})})
        return json.loads(p.stdout)


def kernel_run(name):
    spec = json.loads((HERE / f"{name}.json").read_text()); actions = json.loads((HERE / f"{name}.actions.json").read_text())
    k = TcpNet(spec); out = []
    try:
        time.sleep(1)                                      # let every bucket fill
        for a in actions:
            k.flush(); before = k.counters(); r = k.act(a); time.sleep(a.get("settle", 1)); after = k.counters()
            out.append({"action": a, "result": r, "frames": {key: after[key] - before.get(key, 0) for key in after if after[key] - before.get(key, 0)}})
    finally:
        k.close()
    return out


def inner():
    l3.sh("mount", "-t", "tmpfs", "none", "/run")
    # One CPU for every process of the kernel side. veth delivers a burst of segments in the sender's softirq; if the receiving
    # application runs on another CPU at that moment it owns the socket, the segments queue in the backlog and are coalesced, and the
    # receiver sends fewer ACKs than `quickack 1` asks for (measured: 27 ACKs for 70 segments unpinned, 74 pinned).
    if hasattr(os, "sched_setaffinity"): os.sched_setaffinity(0, {sorted(os.sched_getaffinity(0))[0]})
    print(json.dumps({name: kernel_run(name) for name in SPECS}))


# Linux over a zero-latency veth pair sends the first segment of a write, then handles its ACK (softirq) before the
# rest of the write leaves; the engine sends the whole write at one instant. The segments and ACKs and their order
# within each direction are identical, so for these specs the two directions are compared separately.
PER_DIRECTION = {"tcp-cwnd", "tcp-cwndcut", "tcp-loss", "tcp-close", "tcp-fastrx", "tcp-http", "tcp-http-big", "tcp-window"}


def comparable(r, name=None):
    r = {k: v for k, v in r.items() if k not in ("rtt_ms", "times_s", "ack_log")}
    if name != "tcp-window": r.pop("win", None)   # advertised windows are compared where a receive buffer is pinned (SO_RCVBUF)
    if name in PER_DIRECTION and "wire" in r:
        r["wire"] = {d: [w for w in r["wire"] if w.startswith(d + " ")] for d in ("out", "in")}
    return r


def main():
    if os.geteuid() != 0 or not shutil.which("unshare") or not shutil.which("ip"):
        print("Needs root, `unshare` and iproute2. Skipping."); return 0
    proc = subprocess.run(["unshare", "-n", "-m", sys.executable, __file__, "--inner"], capture_output=True, text=True, timeout=600)
    if proc.returncode:
        print("kernel side failed:\n" + proc.stderr[-3000:]); l3.gh_note("error", "TCP kernel side failed", proc.stderr[-6000:]); return 1
    kern = json.loads(proc.stdout)
    rows, detail = [], {}
    for name in SPECS:
        eng = json.loads(l3.sh("node", str(ROOT / "engine" / "tools" / "run_spec.mjs"), str(HERE / f"{name}.json"), str(HERE / f"{name}.actions.json")))
        for e, k in zip(eng, kern[name]):
            a = e["action"]; same = comparable(e["result"], name) == comparable(k["result"], name)
            keys = sorted(set(e["frames"]) | set(k["frames"]))
            fd = {key: (e["frames"].get(key, 0), k["frames"].get(key, 0)) for key in keys if e["frames"].get(key, 0) != k["frames"].get(key, 0)}
            ok = same and not fd
            res = e["result"]
            if a["do"] == "dropOnce":      # not a TCP action: arms one lost segment (see act)
                rows.append((name, f'drop segment {a["dataSegment"]} on {a["cable"]}', "armed", "0 frames", "✓" if ok else "✗"))
                if not ok: detail[f"{name}: dropOnce"] = {"engine": e["result"], "kernel": k["result"], "frame_diffs": fd}
                continue
            what = f'tcp {a["src"]} → {a["dst"]}:{a["port"]}' + (f' (GET {a["http"]})' if "http" in a and res.get("ok") else f' ({a.get("size", 100)} bytes)' if res.get("ok") else "")
            summary = ((f'HTTP {res["status"]}, {res["bytes"]} body bytes' if "status" in res else f'echo of {res["bytes"]} bytes') if res.get("ok") else res.get("error")) + " · " + " ".join(w.replace("out ", ">").replace("in ", "<") for w in res["wire"])
            rows.append((name, what, summary, f'{sum(e["frames"].values())} frames on {len(e["frames"])} cable directions', "✓" if ok else "✗"))
            if not ok: detail[f"{name}: {what}"] = {"engine": comparable(e["result"], name), "kernel": comparable(k["result"], name), "kernel_times_s": k["result"].get("times_s"), "kernel_ack_log": k["result"].get("ack_log"), "frame_diffs": fd}
    md = ["| Network | Action | Engine result and client-side segments (same in Linux?) | Frames (engine = Linux, cable by cable?) | Match |", "|---|---|---|---|---|"]
    md += [f"| {a} | {b} | {c} | {d} | {e} |" for a, b, c, d, e in rows]
    (HERE / "results.md").write_text("\n".join(md) + "\n")
    (HERE / "mismatches.json").write_text(json.dumps(detail, indent=1))
    print("\n".join(md))
    for key, d in detail.items():      # a short summary first: the full dump below is cut off in the log
        e, k = d.get("engine"), d.get("kernel")
        if not isinstance(e, dict) or not isinstance(k, dict): continue
        print(f"MISMATCH {key}")
        for f in sorted(set(e) | set(k)):
            if f != "wire" and e.get(f) != k.get(f): print(f"  {f}: engine {str(e.get(f))[:200]} | linux {str(k.get(f))[:200]}")
        for side in ("out", "in"):
            a, b = (e.get("wire") or {}).get(side, []), (k.get("wire") or {}).get(side, [])
            i = next((n for n, (x, y) in enumerate(zip(a, b)) if x != y), min(len(a), len(b)))
            if a != b: print(f"  wire {side}: engine {len(a)} frames, linux {len(b)}; first difference at {i}: engine {a[max(0, i - 2):i + 3]} | linux {b[max(0, i - 2):i + 3]}")
    if detail: print(json.dumps(detail, indent=1)[:6000]); l3.gh_note("error", "TCP engine vs Linux mismatch", json.dumps(detail))
    return 0 if not detail else 1


if __name__ == "__main__":
    if sys.argv[1:] == ["--inner"]: inner()
    else: sys.exit(main())
