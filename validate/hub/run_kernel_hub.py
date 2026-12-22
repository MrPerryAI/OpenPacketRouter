#!/usr/bin/env python3
"""Hub validation: the engine's hub vs a Linux bridge that forgets every address at once.

    sudo python3 validate/hub/run_kernel_hub.py        (inside a privileged Linux container on a Mac)

A bridge with ageing_time 0 floods every frame, which is what a hub does, so ping results and the
number of frames on each cable direction are compared, exactly like validate/l3. The ports of the
hub are given to the kernel as ordinary full-duplex veth ports: Linux has no half duplex or
collisions here, so those are NOT compared. Each ping runs alone, so the engine has none.
"""
import json, os, shutil, subprocess, sys, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT / "validate" / "l2"))
from run_kernel_l2 import Net, sh, comparable, l3  # noqa: E402

NAMES = ["hub-lab"]


def kernel(name):
    spec = json.loads((HERE / f"{name}.json").read_text()); acts = json.loads((HERE / f"{name}.actions.json").read_text())
    spec["nodes"] = [{"name": n["name"], "kind": "switch", "agingTime": 0} if n["kind"] == "hub" else n for n in spec["nodes"]]
    spec["links"] = [[end.replace("/", "-") for end in l] for l in spec["links"]]   # Linux allows no "/" in an interface name
    k = Net(spec); out = []
    try:
        for a in acts:
            k.flush(); before = k.counters(); r = k.ping(a["src"], a["dst"], a.get("timeout", 2)); time.sleep(a.get("settle", 1)); after = k.counters()
            out.append({"result": r, "frames": {x.replace("-", "/"): after[x] - before.get(x, 0) for x in after if after[x] - before.get(x, 0)}})
    finally: k.close()
    return out


def inner():
    sh("mount", "-t", "tmpfs", "none", "/run")
    print(json.dumps({n: kernel(n) for n in NAMES}))


def main():
    if os.geteuid() != 0 or not shutil.which("unshare") or not shutil.which("ip") or not shutil.which("bridge"):
        print("Needs root, `unshare`, iproute2 (ip, bridge). Skipping."); return 0
    proc = subprocess.run(["unshare", "-n", "-m", sys.executable, __file__, "--inner"], capture_output=True, text=True, timeout=600)
    if proc.returncode:
        print("kernel side failed:\n" + proc.stderr[-3000:]); l3.gh_note("error", "Hub kernel side failed", proc.stderr[-6000:]); return 1
    kern = json.loads(proc.stdout)
    md = ["| Network | Check | Result | Match |", "|---|---|---|---|"]; ok_all = True; detail = {}
    for name in NAMES:
        eng = json.loads(sh("node", str(ROOT / "engine/tools/run_spec.mjs"), str(HERE / f"{name}.json"), str(HERE / f"{name}.actions.json")))
        for e, k in zip(eng, kern[name]):
            a = e["action"]; keys = set(e["frames"]) | set(k["frames"])
            diffs = {x: (e["frames"].get(x, 0), k["frames"].get(x, 0)) for x in keys if e["frames"].get(x, 0) != k["frames"].get(x, 0)}
            ok = comparable(e["result"]) == comparable(k["result"]) and not diffs; ok_all &= ok
            md.append(f'| {name} | ping {a["src"]} → {a["dst"]} | {"ok" if e["result"].get("ok") else "no reply"} · {sum(e["frames"].values())} frames on {len(e["frames"])} cable directions | {"✓" if ok else "✗"} |')
            if not ok: detail[f'{name}: {a}'] = {"engine": e, "kernel": k, "frame_diffs": diffs}
    (HERE / "results.md").write_text("\n".join(md) + "\n"); (HERE / "mismatches.json").write_text(json.dumps(detail, indent=1))
    print("\n".join(md))
    if detail: print(json.dumps(detail, indent=1)[:6000]); l3.gh_note("error", "Hub engine vs Linux mismatch", json.dumps(detail))
    return 0 if ok_all else 1


if __name__ == "__main__":
    if sys.argv[1:] == ["--inner"]: inner()
    else: sys.exit(main())
