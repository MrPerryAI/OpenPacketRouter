#!/usr/bin/env python3
"""IPsec: the engine's ESP data plane vs Linux xfrm, packet for packet.

    sudo python3 validate/ipsec/run_kernel_ipsec.py        # on a Mac: validate/docker/run.sh ipsec

H1 - R1 - ISP - R2 - H2, every device its own network namespace (validate/l3's KernelNet). Security associations are installed by hand on
both sides, with `ip xfrm state` and `ip xfrm policy` in Linux, so the comparison is of ESP itself: tunnel mode with three transform sets, and
transport mode around a GRE tunnel. Compared for each action: the result, the frame count on every cable direction, every ESP packet on the
ISP's cable to R1 (outer addresses and TTL, SPI, sequence number, length) and the MTU in the "fragmentation needed" answer.

Not compared: the negotiation (IKE has no counterpart in the kernel, and no IKE daemon is run), the encrypted bytes (the engine encrypts
nothing), the outer don't-fragment bit, and packets too large for the tunnel without don't-fragment set: routers cut them before
encrypting, Linux cuts the ESP packet afterwards.
"""
import json, os, shutil, struct, subprocess, sys, tempfile, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
for d in ("l3", "gre"): sys.path.insert(0, str(ROOT / "validate" / d))
from run_kernel_l3 import sh, nsx, sysctl, comparable, KernelNet  # noqa: E402
import run_kernel_l3 as l3  # noqa: E402
from run_kernel_gre import Capture, GreNet  # noqa: E402

SPECS = ["ipsec-aes", "ipsec-aes256", "ipsec-3des", "ipsec-gre"]
ENCRYPTION = {"aes": ("cbc(aes)", 16), "aes-256": ("cbc(aes)", 32), "3des": ("cbc(des3_ede)", 24)}
INTEGRITY = {"sha": ("hmac(sha1)", 20, 96), "sha256": ("hmac(sha256)", 32, 128), "md5": ("hmac(md5)", 16, 96)}
ENDS = {"R1": ("203.0.113.1", "198.51.100.1", 0x1001, 0x2002, "10.1.0.0/24", "10.2.0.0/24"),
        "R2": ("198.51.100.1", "203.0.113.1", 0x2002, 0x1001, "10.2.0.0/24", "10.1.0.0/24")}
ip4 = lambda b: ".".join(str(x) for x in b)


def line(p):
    ihl = (p[0] & 15) * 4
    spi, seq = struct.unpack(">II", p[ihl:ihl + 8])
    return f"{ip4(p[12:16])}>{ip4(p[16:20])} ttl={p[8]} esp spi={spi} seq={seq} len={struct.unpack('>H', p[2:4])[0]}"


def secure(ns, name, transform):
    """The two security associations and the policies of one router."""
    local, peer, spi_out, spi_in, mine, theirs = ENDS[name]
    mode = transform.get("mode", "tunnel")
    for src, dst, spi in ((local, peer, spi_out), (peer, local, spi_in)):
        enc, enc_len = ENCRYPTION[transform["encryption"]]; auth, auth_len, bits = INTEGRITY[transform["integrity"]]
        # test keys: both routers must hold the same ones for one direction, so they are derived from the SPI
        key = lambda n: "0x" + (spi.to_bytes(4, "big") * 8)[:n].hex()
        sh("ip", "-n", ns, "xfrm", "state", "add", "src", src, "dst", dst, "proto", "esp", "spi", str(spi), "mode", mode,
           "auth-trunc", auth, key(auth_len), str(bits), "enc", enc, key(enc_len))
    for direction, a, b, src, dst in (("out", mine, theirs, local, peer), ("in", theirs, mine, peer, local), ("fwd", theirs, mine, peer, local)):
        if mode == "transport":
            if direction == "fwd": continue
            what = ["src", f"{src}/32", "dst", f"{dst}/32", "proto", "gre"]; tmpl = ["proto", "esp", "mode", mode]
        else:
            what = ["src", a, "dst", b]; tmpl = ["src", src, "dst", dst, "proto", "esp", "mode", mode]
        sh("ip", "-n", ns, "xfrm", "policy", "add", *what, "dir", direction, "tmpl", *tmpl)


class IpsecNet(GreNet):
    def __init__(self, spec):
        super().__init__(spec)   # KernelNet, plus the gre devices of a spec that has tunnels
        for n in spec["nodes"]:
            if n["name"] in ENDS: secure(self.ns[n["name"]], n["name"], n["crypto"]["transformSets"]["TS"])
        self.wire.proc.terminate()
        self.wire = Capture(self.ns["ISP"], "eth0", f"{self.tmp}/esp.pcap", "ip proto 50")
        time.sleep(1.5)


def kernel_run(name):
    spec = json.loads((HERE / f"{name}.json").read_text()); actions = json.loads((HERE / f"{name}.actions.json").read_text())
    k = IpsecNet(spec); out = []
    try:
        for a in actions:
            k.flush(); k.wire.new(); k.near.new(); before = k.counters()
            r = k.ping(a); time.sleep(a.get("settle", 1)); after = k.counters()
            big = k.near.new()
            mtu = struct.unpack(">H", big[0][(big[0][0] & 15) * 4 + 6:][:2])[0] if big else None
            out.append({"result": r, "headers": [line(p) for p in k.wire.new()], "mtu": mtu,
                        "frames": {x: after[x] - before.get(x, 0) for x in after if after[x] - before.get(x, 0)}})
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
        print("kernel side failed:\n" + proc.stderr[-3000:]); l3.gh_note("error", "IPsec kernel side failed", proc.stderr[-6000:]); return 1
    kern = json.loads(proc.stdout)
    md = ["| Network | Action | Result | Frames and ESP packets (engine = Linux?) | Match |", "|---|---|---|---|---|"]; detail = {}
    for name in SPECS:
        eng = json.loads(sh("node", str(HERE / "engine_headers.mjs"), str(HERE / f"{name}.json"), str(HERE / f"{name}.actions.json")))
        actions = json.loads((HERE / f"{name}.actions.json").read_text())
        for a, e, k in zip(actions, eng, kern[name]):
            got = {"result": comparable(e["result"]), "frames": e["frames"], "headers": e["headers"], "mtu": e["mtu"]}
            want = {"result": comparable(k["result"]), "frames": k["frames"], "headers": k["headers"], "mtu": k["mtu"]}
            diffs = {x: {"engine": got[x], "linux": want[x]} for x in got if got[x] != want[x]}
            what = f'ping {a["src"]} → {a["dst"]} size {a["size"]}' + (" df" if a.get("df") else "")
            r = e["result"]
            md.append(f'| {name} | {what} | {"ok" if r.get("ok") else r.get("error", "?")} | {sum(e["frames"].values())} frames, {len(e["headers"])} ESP packets on the ISP cable | {"✓" if not diffs else "✗"} |')
            if diffs: detail[f"{name}: {what}"] = diffs
    (HERE / "results.md").write_text("\n".join(md) + "\n"); (HERE / "mismatches.json").write_text(json.dumps(detail, indent=1) + "\n")
    print("\n".join(md)); l3.gh_note("notice", "IPsec results.md", "\n".join(md))
    if detail: print(json.dumps(detail, indent=1)[:8000]); l3.gh_note("error", "IPsec engine vs Linux mismatch", json.dumps(detail))
    return 0 if not detail else 1


if __name__ == "__main__":
    if sys.argv[1:] == ["--inner"]: inner()
    else: sys.exit(main())
