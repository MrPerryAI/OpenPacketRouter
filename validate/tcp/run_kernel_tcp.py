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

SPECS = ["tcp-lan", "tcp-loss", "tcp-http", "tcp-http-big", "tcp-window", "tcp-close", "tcp-fastrx", "tcp-dialog", "tcp-synack", "tcp-idle"]
WINDOW_CASES = ["tcp-cwnd", "tcp-cwndcut", "tcp-cwndrto", "tcp-slowlink", "tcp-twoloss"]
SPECS.extend(WINDOW_CASES)
WINDOW_NAMES = ("TCP congestion window", "TCP window cut on loss", "TCP window after a timeout", "TCP on a slow link", "TCP after two losses")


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
        if spec["name"] in WINDOW_NAMES:
            for a, b, delay_ms in spec["links"]:
                if delay_ms:
                    for ref in (a, b):
                        node, ifn = ref.split(":")
                        l3.sh("tc", "-n", self.ns[node], "qdisc", "replace", "dev", ifn, "root", "netem", "delay", f"{delay_ms}ms")
            # Linux's default CUBIC grows by wall-clock time; the engine models Reno (RFC 5681), so pin it
            for ns in self.ns.values():
                l3.nsx(ns, "sh", "-c", "echo reno > /proc/sys/net/ipv4/tcp_congestion_control")
                # GRO would merge the segments of a burst into one before TCP sees them, so Linux would acknowledge fewer
                # segments than the engine's one-ACK-per-segment model; pin it off like the other receive offloads
                l3.nsx(ns, "sh", "-c", "for i in $(ls /sys/class/net); do ethtool -K $i gro off lro off tso off gso off 2>/dev/null; done; true")
        if spec["name"] in ("TCP fast retransmit", *WINDOW_NAMES[1:]):
            # Linux recovers losses with SACK and RACK; the engine models the classic duplicate-ACK rule (RFC 5681) that works without them
            for ns in self.ns.values():
                l3.nsx(ns, "sh", "-c", "echo 0 > /proc/sys/net/ipv4/tcp_sack; echo 0 > /proc/sys/net/ipv4/tcp_recovery")
        if spec["name"] == "TCP half-open connection":
            # Nothing comes back from the client here, so both sides check its ARP entry again and again over the 70 s. How often depends on
            # the reachable time, which Linux draws at random (15 to 45 s; the engine uses 30). Both get the same long delay before that check;
            # validate/aging compares the checks themselves.
            for ns in self.ns.values():
                l3.nsx(ns, "sh", "-c", 'for f in /proc/sys/net/ipv4/neigh/*/delay_first_probe_time; do echo 600 > "$f"; done')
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
        if a["do"] == "dropSynAck":      # lose every SYN+ACK after it crossed the cable, as dropOnce does for one data segment
            node, ifn = a["cable"].split(":"); peer_node, peer_if = self.ifmap[(node, ifn)].split(":")
            rule = (f'table netdev dropSynAck {{ chain c {{ type filter hook ingress device "{peer_if}" priority 0; policy accept; '
                    f'meta protocol ip ip protocol tcp tcp flags & (syn | ack) == (syn | ack) drop; }}; }}')
            subprocess.run(["ip", "netns", "exec", self.ns[peer_node], "nft", "-f", "-"], input=rule, text=True, check=True)
            return {"cable": a["cable"], "armed": True}
        if a["do"] == "dropOnce":
            # Lose the Nth payload-carrying TCP segment after it crossed the cable: an nft ingress rule on the far end's device.
            # `ip length > 52` is a segment with payload (20 IP + 32 TCP with timestamps). A SYN is 60 bytes long because of its
            # options, so it is left out by its flag. numgen counts only packets that matched
            # everything before it, so the retransmission (a later count) passes.
            node, ifn = a["cable"].split(":"); peer_node, peer_if = self.ifmap[(node, ifn)].split(":")
            rule = (f'table netdev dropOnce {{ chain c {{ type filter hook ingress device "{peer_if}" priority 0; policy accept; '
                    f'meta protocol ip ip protocol tcp tcp flags & syn == 0 ip length > 52 numgen inc mod 1000 == {a["dataSegment"] - 1} drop; }}; }}')
            subprocess.run(["ip", "netns", "exec", self.ns[peer_node], "nft", "-f", "-"], input=rule, text=True, check=True)
            return {"cable": a["cable"], "dataSegment": a["dataSegment"], "armed": True}
        if a["do"] != "tcp":
            return super().act(a)
        node = next(n for n in self.spec["nodes"] if n["name"] == a["src"])
        ifn = next(iter(node["ifaces"]))
        env = os.environ.copy()
        if "http" in a: env["OPR_HTTP_PATH"] = a["http"]
        if "dialog" in a: env["OPR_DIALOG"] = json.dumps(a["dialog"])
        if a.get("flights"): env["OPR_FLIGHTS"] = "1"
        if a.get("size2"): env.update(OPR_SIZE2=str(a["size2"]), OPR_GAP=str(a.get("gap", 0.5)))
        if a.get("cwnd"): env["OPR_CWND"] = "1"
        p = subprocess.run(["ip", "netns", "exec", self.ns[a["src"]], sys.executable, str(HERE / "tcp_probe.py"), ifn, a["dst"], str(a["port"]),
                            str(a.get("size", 100)), str(a.get("timeout", 5)), "1" if a.get("discard") else "0", str(a.get("pause", 0))],
                           capture_output=True, text=True, timeout=60, env=env)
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
    results = {}
    for name in SPECS:
        if name not in WINDOW_CASES: results[name] = kernel_run(name)
    # One CPU for every process of the kernel side. veth delivers a burst of segments in the sender's softirq; if the receiving
    # application runs on another CPU at that moment it owns the socket, the segments queue in the backlog and are coalesced, and the
    # receiver sends fewer ACKs than `quickack 1` asks for (measured: 27 ACKs for 70 segments unpinned, 74 pinned).
    if hasattr(os, "sched_setaffinity"): os.sched_setaffinity(0, {sorted(os.sched_getaffinity(0))[0]})
    for name in WINDOW_CASES: results[name] = kernel_run(name)
    print(json.dumps(results))


# Linux over a zero-latency veth pair sends the first segment of a write, then handles its ACK (softirq) before the
# rest of the write leaves; the engine sends the whole write at one instant. The segments and ACKs and their order
# within each direction are identical, so for these specs the two directions are compared separately.
PER_DIRECTION = {"tcp-twoloss", "tcp-slowlink", "tcp-cwndrto", "tcp-loss", "tcp-close", "tcp-fastrx", "tcp-http", "tcp-http-big", "tcp-window", "tcp-cwnd", "tcp-cwndcut", "tcp-dialog"}


def comparable(r, name=None):
    r = {k: v for k, v in r.items() if k not in ("rtt_ms", "times_s")}
    if name != "tcp-window": r.pop("win", None)   # advertised windows are compared where a receive buffer is pinned (SO_RCVBUF)
    if name in PER_DIRECTION and "wire" in r:
        r["wire"] = {d: [w for w in r["wire"] if w.startswith(d + " ")] for d in ("out", "in")}
    return r


def fin_ack_delta(e, k):
    """The one difference between the engine and Linux that is allowed: one bare ACK right before a host's own FIN.

    A host that closes right after it received data or a FIN either acknowledges at once (a bare ACK, then its FIN) or lets its delayed ACK
    ride on the FIN (RFC 1122 4.2.3.2: an ACK may be delayed, and a FIN carries one). Linux does either, depending on whether its receiver is in
    quick-ACK mode at that instant (credit left from earlier segments, or a gap longer than the RTO since the last data), which a few ms of
    scheduling decide; the engine always merges them (its ACK and FIN leave at the same instant).

    `e` and `k` are the comparable() results. Returns {"out": n, "in": n}, how many more such bare ACKs Linux sent than the engine in each direction
    (client to server, server to client), when the results are equal otherwise: the same segments in the same order, except that one side has one
    extra bare ACK directly before an FA. Returns None when they differ in anything else (that is a mismatch)."""
    if e == k: return {"out": 0, "in": 0}
    ew, kw = e.get("wire"), k.get("wire")
    if not isinstance(ew, dict) or not isinstance(kw, dict) or {**e, "wire": 0, "win": 0} != {**k, "wire": 0, "win": 0}: return None
    # "win" is the window every incoming segment advertised, one per "in" entry of the wire (tcp-window compares it): an extra incoming ACK is one more entry
    delta, win_e, win_k = {}, e.get("win"), k.get("win")
    for d in ("out", "in"):
        a, b = ew[d], kw[d]
        if a == b: delta[d] = 0; continue
        sign = 1 if len(b) == len(a) + 1 else -1 if len(a) == len(b) + 1 else 0
        if not sign: return None
        long, short = (b, a) if sign == 1 else (a, b)
        for i in range(len(long) - 1):
            j = i
            while j < len(long) - 1 and long[j] == f"{d} A": j += 1   # a run of bare ACKs: which of them is the extra one cannot be told, so any may be
            if long[i] == f"{d} A" and long[j] == f"{d} FA" and long[:i] + long[i + 1:] == short:
                if d == "in" and win_e is not None:
                    wl, ws = (win_k, win_e) if sign == 1 else (win_e, win_k)
                    if wl[:i] + wl[i + 1:] != ws: continue
                break
        else: return None
        delta[d] = sign
    if (delta["in"] == 0 or win_e is None) and win_e != win_k: return None
    return delta


def main():
    if os.geteuid() != 0 or not shutil.which("unshare") or not shutil.which("ip"):
        print("Needs root, `unshare` and iproute2."); return 1
    proc = subprocess.run(["unshare", "-n", "-m", sys.executable, __file__, "--inner"], capture_output=True, text=True, timeout=600)
    if proc.returncode:
        print("kernel side failed:\n" + proc.stderr[-3000:]); l3.gh_note("error", "TCP kernel side failed", proc.stderr[-6000:]); return 1
    kern = json.loads(proc.stdout)
    rows, detail = [], {}
    specs = {name: json.loads((HERE / f"{name}.json").read_text()) for name in SPECS}
    for name in SPECS:
        pin = ["env", "OPR_DELAY_FIRST_PROBE=600"] if name == "tcp-synack" else []   # as TcpNet does on the Linux side
        eng = json.loads(l3.sh(*pin, "node", str(ROOT / "engine" / "tools" / "run_spec.mjs"), str(HERE / f"{name}.json"), str(HERE / f"{name}.actions.json")))
        for e, k in zip(eng, kern[name], strict=True):
            a = e["action"]
            left, right = comparable(e["result"], name), comparable(k["result"], name)
            # The quickack receiver always ACKs the FIN separately.
            if name in WINDOW_CASES:
                delta, same = None, left == right
            else:
                delta = fin_ack_delta(left, right)
                same = delta is not None
            keys = sorted(set(e["frames"]) | set(k["frames"]))
            fd = {key: (e["frames"].get(key, 0), k["frames"].get(key, 0)) for key in keys if e["frames"].get(key, 0) != k["frames"].get(key, 0)}
            if delta and any(delta.values()):
                # the extra or missing bare ACK is also one frame more or less on each cable that carries that direction (C and S are the end hosts, SW between them)
                client = a["src"]; ends = {n["name"] for n in specs[name]["nodes"] if n["kind"] != "switch"} - {client}
                def direction(key):
                    x, y = (n.split(":")[0] for n in key.split(">"))
                    return "out" if x == client or y in ends else "in"
                fd = {key: v for key, v in fd.items() if v[1] - v[0] != delta[direction(key)]}
            ok = same and not fd
            res = e["result"]
            if a["do"] in ("dropOnce", "dropSynAck"):      # not a TCP action: arms lost segments (see act)
                what = f'drop segment {a["dataSegment"]} on {a["cable"]}' if a["do"] == "dropOnce" else f'drop every SYN+ACK on {a["cable"]}'
                rows.append((name, what, "armed", "0 frames", "✓" if ok else "✗"))
                if not ok: detail[f"{name}: {a['do']}"] = {"engine": e["result"], "kernel": k["result"], "frame_diffs": fd}
                continue
            what = f'tcp {a["src"]} → {a["dst"]}:{a["port"]}' + (f' (GET {a["http"]})' if "http" in a and res.get("ok") else f' ({a.get("size", 100)} bytes)' if res.get("ok") else "")
            summary = ((f'HTTP {res["status"]}, {res["bytes"]} body bytes' if "status" in res else f'{len(res["replies"])} answers' if "replies" in res else f'echo of {res["bytes"]} bytes') if res.get("ok") else res.get("error")) + " · " + " ".join(w.replace("out ", ">").replace("in ", "<") for w in res["wire"])
            rows.append((name, what, summary, f'{sum(e["frames"].values())} frames on {len(e["frames"])} cable directions', "✓" if ok else "✗"))
            if not ok: detail[f"{name} #{sum(1 for k in detail if k.startswith(name))}: {what}"] = {"engine": comparable(e["result"], name), "kernel": comparable(k["result"], name), "kernel_times_s": k["result"].get("times_s"), "frame_diffs": fd}
    md = ["| Network | Action | Engine result and client-side segments (same in Linux?) | Frames (engine = Linux, cable by cable?) | Match |", "|---|---|---|---|---|"]
    md += [f"| {a} | {b} | {c} | {d} | {e} |" for a, b, c, d, e in rows]
    (HERE / "results.md").write_text("\n".join(md) + "\n")
    (HERE / "mismatches.json").write_text(json.dumps(detail, indent=1))
    print("\n".join(md))
    if detail: print(json.dumps(detail, indent=1)[:6000]); l3.gh_note("error", "TCP engine vs Linux mismatch", json.dumps(detail))
    return 0 if not detail else 1


if __name__ == "__main__":
    if sys.argv[1:] == ["--inner"]: inner()
    else: sys.exit(main())
