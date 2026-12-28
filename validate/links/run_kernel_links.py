#!/usr/bin/env python3
"""Link capacity, queues and drops: the engine's token bucket vs Linux's `tbf` qdisc, frame for frame.

    sudo python3 validate/links/run_kernel_links.py      # on a Mac: validate/docker/run.sh links

Builds each spec from network namespaces exactly like validate/l3 (it reuses that harness), then puts
`tc qdisc add dev IF root tbf rate R burst B limit L` on every interface the spec shapes. Each action
starts with cold caches and full token buckets. Compared: the result, the frames sent on every cable
direction, and the frames each shaped interface dropped.

The qos-* networks give a router a policy (engine/src/qos.js). Linux gets the same from NAME.tc.json: `prio` and `drr`
under the tbf, `police` and `pedit` on the clsact hooks. For them the result is also the order the datagrams arrived in.
"""
import json, os, re, shutil, subprocess, sys, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT / "validate" / "l3"))
import run_kernel_l3 as l3  # noqa: E402

SPECS = ["tbf-host", "tbf-switch", "tbf-stp-fit", "tbf-stp-drop", "qos-prio", "qos-drr", "qos-police"]


class ShapedNet(l3.KernelNet):
    def __init__(self, spec):
        super().__init__(spec)
        self.stp_nodes = [n for n in spec["nodes"] if n["kind"] == "switch" and n.get("stp")]
        for n in self.stp_nodes:     # spanning-tree bridges, like validate/l2; the tree itself starts in start_stp()
            l3.sh("ip", "-n", self.ns[n["name"]], "link", "set", "br0", "address", n["stp"]["mac"])
        self.shaped = []
        for a, b, *rest in spec["links"]:
            opts = rest[1] if len(rest) > 1 else {}
            for ref, key in ((a, "shape"), (b, "shapeBack")):
                if key in opts:
                    node, ifn = ref.split(":"); s = opts[key]
                    l3.sh("ip", "-n", self.ns[node], "link", "set", ifn, "txqueuelen", "1000")
                    l3.sh("tc", "-n", self.ns[node], "qdisc", "replace", "dev", ifn, "root", "handle", "1:", "tbf",
                          "rate", str(s["rate"]), "burst", str(s["burst"]), "limit", str(s["limit"]))
                    self.shaped.append((node, ifn))

    def policies(self, name):
        """The queues, filters and policers of a qos-* network, after the tbf shapers are in place."""
        path = HERE / f"{name}.tc.json"
        for node, *args in json.loads(path.read_text()) if path.exists() else []:
            l3.sh("tc", "-n", self.ns[node], *args)

    def start_stp(self):
        """Turn spanning tree on: the bridges' clocks (hello timer) start now, as the engine's start at time 0."""
        for n in self.stp_nodes:
            st = n["stp"]
            l3.sh("ip", "-n", self.ns[n["name"]], "link", "set", "br0", "type", "bridge", "stp_state", "1", "priority", str(st.get("priority", 32768)),
                  "hello_time", str(int(st.get("hello", 2) * 100)), "max_age", str(int(st.get("maxAge", 20) * 100)), "forward_delay", str(int(st.get("forwardDelay", 15) * 100)))

    def drops(self):
        out = {}
        for node, ifn in self.shaped:
            q = json.loads(l3.sh("tc", "-n", self.ns[node], "-s", "-j", "qdisc", "show", "dev", ifn))
            out[f"{node}:{ifn}"] = sum(x.get("drops", 0) for x in q if x.get("kind") == "tbf")
        return out

    def act(self, a):
        if a["do"] == "wait":
            time.sleep(a["seconds"]); return {"waited": a["seconds"]}
        if a["do"] == "udpBurst":
            return json.loads(l3.nsx(self.ns[a["src"]], sys.executable, str(HERE / "burst.py"),
                                     a["dst"], str(a["port"]), str(a["count"]), str(a["size"])))
        if a["do"] == "udpMix":
            node = next(n for n in self.spec["nodes"] if any(c.split("/")[0] == a["dst"] for c in (n.get("ifaces") or {}).values()))
            ifn = next(i for i, c in node["ifaces"].items() if c.split("/")[0] == a["dst"])
            listen = subprocess.Popen(["ip", "netns", "exec", self.ns[node["name"]], sys.executable, str(HERE / "mix.py"), "listen", ifn, a["dst"]],
                                      stdout=subprocess.PIPE, text=True)
            try:
                listen.stdout.readline()
                sent = json.loads(l3.nsx(self.ns[a["src"]], sys.executable, str(HERE / "mix.py"), "send", a["dst"], json.dumps(a["sends"])))
                time.sleep(a.get("settle", 1))
                listen.terminate()
                return {**sent, "received": json.loads(listen.communicate(timeout=10)[0])}
            finally:
                if listen.poll() is None: listen.kill()
        return super().act(a)


def jiffies():
    t0 = time.monotonic(); n = int(re.search(r"^jiffies: (\d+)", Path("/proc/timer_list").read_text(), re.M)[1])
    return n, (t0 + time.monotonic()) / 2


def to_jiffy_second(phase):
    """Seconds from now until `phase` into a whole second of the kernel's jiffies."""
    (a, ta), _, (b, tb) = jiffies(), time.sleep(0.5), jiffies()
    hz = min((100, 250, 300, 1000), key=lambda h: abs(h - (b - a) / (tb - ta)))
    return (phase - b % hz / hz - (time.monotonic() - tb)) % 1


def kernel_run(name):
    spec = json.loads((HERE / f"{name}.json").read_text()); actions = json.loads((HERE / f"{name}.actions.json").read_text())
    k = ShapedNet(spec); out = []; stp = bool(k.stp_nodes); cum = 0.0
    try:
        k.policies(name)
        time.sleep(1)  # let every bucket fill
        # A spanning-tree window's hello count depends on the phase of the kernel's hello timer, so start the tree at a known
        # moment and keep every action on the engine's schedule: the engine's tree starts at time 0 with the first action, and
        # hellos then fall in the same windows on both sides. The first window begins before the tree starts, so it holds the
        # start-up BPDU too, as the engine's does. The kernel rounds its hello timer to whole seconds of jiffies
        # (round_jiffies), which have nothing to do with the wall clock. Started 0.1 s into such a second, hellos come near
        # 2, 4, 6, 8 and 10 s, about a full second from where the windows end (7 s and 11 s): 60 of 60 bridges counted
        # right, the closest hello 0.8 s from an edge. Started at other moments, up to 4 of 30 were a hello short.
        started = False
        for a in actions:
            if started: time.sleep(max(t_base + cum - time.time(), 0))
            k.flush(); before, dbefore = k.counters(), k.drops()
            if stp and not started: time.sleep(to_jiffy_second(0.1)); t_base = time.time(); k.start_stp(); started = True
            if stp and a["do"] == "wait":
                time.sleep(max(t_base + cum + a["seconds"] - time.time(), 0)); r = {"waited": a["seconds"]}
            else: r = k.act(a)
            if stp: cum += a.get("seconds", 0) + a.get("settle", 1)
            if a["do"] != "udpMix": time.sleep(a.get("settle", 1))   # (udpMix has waited, so as to hear everything)
            after, dafter = k.counters(), k.drops()
            out.append({"action": a, "result": r,
                        "frames": {key: after[key] - before.get(key, 0) for key in after if after[key] - before.get(key, 0)},
                        "drops": {key: dafter[key] - dbefore.get(key, 0) for key in dafter if dafter[key] - dbefore.get(key, 0)}})
    finally:
        k.close()
    return out


def inner():
    l3.sh("mount", "-t", "tmpfs", "none", "/run")
    print(json.dumps({name: kernel_run(name) for name in SPECS}))


def main():
    if os.geteuid() != 0 or not shutil.which("unshare") or not shutil.which("ip") or not shutil.which("tc"):
        print("Needs root, `unshare`, iproute2 and `tc`. Skipping."); return 0
    kern = json.loads(subprocess.run(["unshare", "-n", "-m", sys.executable, __file__, "--inner"], check=True,
                                     capture_output=True, text=True, timeout=600).stdout)
    rows, detail = [], {}
    for name in SPECS:
        eng = json.loads(l3.sh("node", str(ROOT / "engine" / "tools" / "run_spec.mjs"), str(HERE / f"{name}.json"), str(HERE / f"{name}.actions.json")))
        for e, k in zip(eng, kern[name]):
            a = e["action"]
            er = {x: v for x, v in e["result"].items() if x != "time"}    # the engine's clock reading is not a network behavior
            same = l3.comparable(er) == l3.comparable(k["result"])
            keys = sorted(set(e["frames"]) | set(k["frames"]))
            fd = {key: (e["frames"].get(key, 0), k["frames"].get(key, 0)) for key in keys if e["frames"].get(key, 0) != k["frames"].get(key, 0)}
            ed, kd = e.get("drops", {}), k["drops"]
            dd = {key: (ed.get(key, 0), kd.get(key, 0)) for key in sorted(set(ed) | set(kd)) if ed.get(key, 0) != kd.get(key, 0)}
            ok = same and not fd and not dd
            what = (f'{a["do"]} {a["src"]} → {a["dst"]}' if "src" in a else f'{a["do"]} {a["seconds"]} s') + (f' of {sum(x["count"] for x in a["sends"])}, {len(e["result"]["received"])} arrived in the same order' if "sends" in a and same else "") + (f' ×{a["count"]} of {a["size"]} B' if "count" in a else "")
            drops = ", ".join(f"{k_} {v}" for k_, v in ed.items()) or "none"
            rows.append((name, what, f'{sum(e["frames"].values())} frames on {len(e["frames"])} cable directions', drops, "✓" if ok else "✗"))
            if not ok: detail[f"{name}: {what}"] = {"engine": e["result"], "kernel": k["result"], "frame_diffs": fd, "drop_diffs": dd}
    md = ["| Network | Action | Frames (engine = Linux, cable by cable?) | Queue drops (engine = Linux?) | Match |", "|---|---|---|---|---|"]
    md += [f"| {a} | {b} | {c} | {d} | {e} |" for a, b, c, d, e in rows]
    (HERE / "results.md").write_text("\n".join(md) + "\n")
    (HERE / "mismatches.json").write_text(json.dumps(detail, indent=1))
    print("\n".join(md))
    if detail: print(json.dumps(detail, indent=1)[:4000]); l3.gh_note("error", "Links engine vs Linux mismatch", json.dumps(detail))
    return 0 if not detail else 1


if __name__ == "__main__":
    if sys.argv[1:] == ["--inner"]: inner()
    else: sys.exit(main())
