#!/usr/bin/env python3
"""EIGRP: the engine vs FRRouting eigrpd in Linux namespaces, table by table.

    sudo python3 validate/eigrp/run_kernel_eigrp.py        # on a Mac: validate/docker/run.sh eigrp

Builds each spec from network namespaces like validate/l3 (it reuses that harness). Every router with an `eigrp` key runs its own
zebra + eigrpd (FRRouting), configured from the spec: `router eigrp`, `network`, `passive-interface`, `eigrp router-id`, `metric weights`,
`variance` and `maximum-paths`. eigrpd's interfaces keep its defaults (100 Mbit/s, 100 microseconds), which are FastEthernet's,
so the specs give every port `ethernet` speed 100; its `bandwidth` command had no effect on the metrics in FRR 8.4. The same steps (waits, cable cuts, pings) run in the engine (engine/tools/run_eigrp.mjs).

Compared at every snapshot, router by router:
  - the neighbors (addresses);
  - the topology table: for every prefix, its state, its feasible distance, and every path with its metric and the neighbor's reported distance;
  - the EIGRP routes in the kernel's routing table (network, next hop, interface);
  - ping results at the steps that ask for one.
Not compared: EIGRP packets, apart from one thing in `eigrp-big`: the size of the largest update on every cable where eigrpd sends routes,
and no update over 1500 bytes. eigrpd's packet formats, sequencing and
timing differ from Cisco's in ways the engine does not copy (see README.md).
"""
import json, os, re, shutil, struct, subprocess, sys, tempfile, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT / "validate" / "l3"))
import run_kernel_l3 as l3  # noqa: E402

SPECS = ["eigrp-detour", "eigrp-chain", "eigrp-named", "eigrp-big"]
FRR = "/usr/lib/frr"


class EigrpNet(l3.KernelNet):
    def __init__(self, spec, capture=False):
        super().__init__(spec)
        self.tmp = tempfile.mkdtemp(); os.chmod(self.tmp, 0o755); self.frr = {}; self.ecaps = []
        for (node, ifn), peer in sorted(self.ifmap.items()) if capture else []:
            f = f"{self.tmp}/{node}-{ifn}.pcap"
            p = subprocess.Popen(["ip", "netns", "exec", self.ns[node], "tcpdump", "--immediate-mode", "-i", ifn, "-Q", "out", "-U", "-n", "-s", "0",
                                  "-Z", "root", "-w", f, "ip proto 88"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            self.ecaps.append((f"{node}:{ifn}>{peer}", f, p))
        if capture: time.sleep(1.5)
        routers = [n for n in spec["nodes"] if n.get("eigrp")]
        for n in routers: self.frr[n["name"]] = self.write_conf(n)
        for n in routers:
            d = self.frr[n["name"]]; c = self.conf_dir(n["name"])
            self.procs.append(subprocess.Popen(["ip", "netns", "exec", self.ns[n["name"]], f"{FRR}/zebra", "-f", f"{c}/zebra.conf", "-i", f"{d}/zebra.pid",
                                                "-z", f"{d}/zserv.api", "--vty_socket", d, "-P", "0"],
                                               stdout=open(f"{self.tmp}/zebra-{n['name']}.log", "w"), stderr=subprocess.STDOUT))
        time.sleep(2)
        for n in routers:
            d = self.frr[n["name"]]
            self.procs.append(subprocess.Popen(["ip", "netns", "exec", self.ns[n["name"]], f"{FRR}/eigrpd", "-i", f"{d}/eigrpd.pid",
                                                "-z", f"{d}/zserv.api", "--vty_socket", d, "-P", "0"],
                                               stdout=open(f"{self.tmp}/eigrpd-{n['name']}.log", "w"), stderr=subprocess.STDOUT))
        time.sleep(1)
        self.t0 = time.time()
        for n in routers:   # load the config through vtysh
            d = self.frr[n["name"]]; c = self.conf_dir(n["name"])
            r = subprocess.run(["ip", "netns", "exec", self.ns[n["name"]], "vtysh", "--vty_socket", d, "-f", f"{c}/eigrpd.conf"], capture_output=True, text=True)
            if r.returncode: raise RuntimeError(f"vtysh -f failed on {n['name']}: {r.stdout[-800:]}{r.stderr[-800:]}")
        self.t0 = time.time()

    def conf_dir(self, name): return f"{self.tmp}/frr-{name}"

    def write_conf(self, n):
        d = self.conf_dir(n["name"]); os.makedirs(d)
        if os.environ.get("EIGRP_RENDER") == "cli":   # eigrpd's config comes only from the device CLI: the model -> FRR rendering
            sf = f"{self.tmp}/spec.json"; Path(sf).write_text(json.dumps(self.spec))
            out = subprocess.run(["node", str(ROOT / "cli/bin/opr-cli.mjs"), sf, n["name"], "--render", "frr"], capture_output=True, text=True, check=True).stdout
            keep = [l for l in out.splitlines() if not l.strip().startswith(("ip address", "ip route", "end", "shutdown")) and l.strip()]
            Path(f"{d}/eigrpd.conf").write_text("\n".join(keep) + "\n")
            Path(f"{d}/zebra.conf").write_text(f"hostname {n['name']}\n")
            return self._finish(d, n)
        e = n["eigrp"]; ifo = e.get("interfaces") or {}
        conf = [f"hostname {n['name']}"]
        conf += [f"router eigrp {e['asn']}"]
        if e.get("routerId"): conf.append(f" eigrp router-id {e['routerId']}")
        for x in e["networks"]:
            a = int(x["network"].split(".")[0])
            conf.append(f" network {x['network']}/" + (str(32 - (int.from_bytes(bytes(int(o) for o in x['wildcard'].split('.')), 'big') + 1).bit_length() + 1) if x.get("wildcard") else str(8 if a < 128 else 16 if a < 192 else 24)))
        conf += [f" passive-interface {x}" for x in e.get("passive", [])]
        if e.get("k"): conf.append(" metric weights 0 " + " ".join(str(k) for k in e["k"]))
        if e.get("variance"): conf.append(f" variance {e['variance']}")
        if e.get("maximumPaths"): conf.append(f" maximum-paths {e['maximumPaths']}")
        for r in e.get("redistribute", []): conf.append(f" redistribute {r['source']} metric " + " ".join(str(x) for x in r.get("metric") or e["defaultMetric"]))
        conf.append("!")
        Path(f"{d}/eigrpd.conf").write_text("\n".join(conf) + "\n")
        Path(f"{d}/zebra.conf").write_text(f"hostname {n['name']}\n")
        return self._finish(d, n)

    def _finish(self, d, n):
        shutil.chown(d, "frr", "frr")
        for f in os.listdir(d): shutil.chown(f"{d}/{f}", "frr", "frr"); os.chmod(f"{d}/{f}", 0o666)
        os.chmod(d, 0o777)
        os.makedirs("/run/frr", exist_ok=True); shutil.chown("/run/frr", "frr", "frr"); os.chmod("/run/frr", 0o775)
        rd = f"/run/frr/opr-{os.path.basename(self.tmp)}-{n['name']}"; os.makedirs(rd, exist_ok=True)
        shutil.chown(rd, "frr", "frr"); os.chmod(rd, 0o775)
        return rd

    def vty(self, name, cmd):
        r = subprocess.run(["ip", "netns", "exec", self.ns[name], "vtysh", "--vty_socket", self.frr[name], "-c", cmd], capture_output=True, text=True)
        if r.returncode:
            logs = "".join(f"\n--- {f}\n" + Path(f"{self.tmp}/{f}").read_text()[-1500:] for f in sorted(os.listdir(self.tmp)) if f.endswith(".log"))
            raise RuntimeError(f"vtysh failed ({r.returncode}) on {name}: {r.stderr[-1500:]}{r.stdout[-500:]}{logs}")
        return r.stdout

    def tables(self):
        out = {}
        for name in self.frr:
            topo = self.vty(name, "show ip eigrp topology"); nbr = self.vty(name, "show ip eigrp neighbors")
            if os.environ.get("EIGRP_RAW"): print(f"=== {name}\n{topo}\n{nbr}", file=sys.stderr)
            out[name] = {"neighbors": parse_neighbors(nbr), "topology": parse_topology(topo), "routes": self.routes(name)}
        return out

    def routes(self, name):
        """The EIGRP routes in the kernel: one row per next hop (eigrpd installs every equal-cost successor as a multipath route)."""
        rows, cur = [], None
        for line in l3.sh("ip", "-n", self.ns[name], "-4", "route", "show").splitlines():
            if "proto kernel" in line: continue
            m = re.match(r"^(\S+) ", line)
            if m and not line.startswith((" ", "\t")):
                cur = m[1]
                v = re.search(r"via (\S+) dev (\S+)", line)
                if v: rows.append({"network": cur, "via": v[1], "dev": v[2]})
            else:
                v = re.search(r"nexthop via (\S+) dev (\S+)", line)
                if v and cur: rows.append({"network": cur, "via": v[1], "dev": v[2]})
        return sorted(rows, key=lambda r: (r["network"], r["via"]))

    def link(self, ref, up):
        node, ifn = ref.split(":")
        l3.sh("ip", "-n", self.ns[node], "link", "set", ifn, "up" if up else "down")

    def largest_updates(self):
        """The largest update datagram on every cable that carried one, in bytes."""
        out = {}
        for cable, f, p in self.ecaps:
            p.terminate(); p.wait()
            size = largest_update(Path(f).read_bytes())
            if size: out[cable] = size
        return out

    def close(self):
        for _, _, p in self.ecaps: p.kill()
        super().close()
        for d in self.frr.values(): shutil.rmtree(d, ignore_errors=True)


def largest_update(pcap):
    """The IP length of the largest EIGRP update (opcode 1) in a capture of Ethernet frames."""
    if len(pcap) < 24: return 0
    e = "<" if struct.unpack("<I", pcap[:4])[0] in (0xa1b2c3d4, 0xa1b23c4d) else ">"
    off, most = 24, 0
    while off + 16 <= len(pcap):
        incl = struct.unpack(e + "I", pcap[off + 8:off + 12])[0]; frame = pcap[off + 16:off + 16 + incl]; off += 16 + incl
        ip = frame[14:]
        if frame[12:14] == b"\x08\x00" and ip[9] == 88 and ip[(ip[0] & 15) * 4 + 1] == 1: most = max(most, struct.unpack("!H", ip[2:4])[0])
    return most


def parse_neighbors(txt):
    return sorted(m[1] for m in (re.match(r"^\s*\d+\s+(\d+\.\d+\.\d+\.\d+)\s", l) for l in txt.splitlines()) if m)


def parse_topology(txt):
    rows = []
    for line in txt.splitlines():
        m = re.match(r"^([PA])\s+(\S+), (\d+) successors?, FD is (\d+)", line)
        if m: rows.append({"prefix": m[2], "state": m[1], "fd": int(m[4]), "paths": []}); continue
        m = re.match(r"^\s+via (\S+?)(?: \((\d+)/(\d+)\))?,", line)
        if m and rows:
            path = {"via": None if m[1] == "Connected" else m[1], "metric": int(m[2]) if m[2] else rows[-1]["fd"], "reported": int(m[3]) if m[3] else 0}
            if path not in rows[-1]["paths"]: rows[-1]["paths"].append(path)   # eigrpd 8.4 lists a connected network once per EIGRP interface it is on, and sometimes twice: one entry is kept
    return rows


def kernel_run(name):
    spec = json.loads((HERE / f"{name}.json").read_text()); steps = json.loads((HERE / f"{name}.steps.json").read_text())
    k = EigrpNet(spec, capture=name.endswith("-big")); out = []; clock = 0.0
    try:
        for s in steps:
            if "wait" in s:
                clock += s["wait"]; time.sleep(max(0.0, k.t0 + clock - time.time()))
            elif "linkDown" in s: k.link(s["linkDown"], False)
            elif "linkUp" in s: k.link(s["linkUp"], True)
            elif "ping" in s:
                k.flush(); r = k.act({"do": "ping", "src": s["ping"][0], "dst": s["ping"][1], "timeout": 2})
                out.append({"t": time.time() - k.t0, "ping": s["ping"], "result": r}); clock = max(clock, time.time() - k.t0)
            elif "snapshot" in s:
                out.append({"t": time.time() - k.t0, "snapshot": s["snapshot"], "routers": k.tables()})
        largest = k.largest_updates()
    finally:
        k.close()
    return {"steps": out, "largestUpdate": largest}


def inner():
    l3.sh("mount", "-t", "tmpfs", "none", "/run")
    print(json.dumps({name: kernel_run(name) for name in sys.argv[2:] or SPECS}))


# ----- comparison -----
def norm_topology(rows):
    return [{"prefix": r["prefix"], "state": r["state"], "fd": r["fd"], "paths": sorted(({"via": p["via"], "metric": p["metric"], "reported": p["reported"]} for p in r["paths"]), key=lambda p: (p["via"] or "", p["metric"]))}
            for r in sorted(rows, key=lambda r: r["prefix"])]


def main():
    need = ["unshare", "ip", "vtysh", f"{FRR}/eigrpd", f"{FRR}/zebra"]
    if os.geteuid() != 0 or not all(shutil.which(x) or os.path.exists(x) for x in need):
        print("Needs root, unshare, iproute2 and FRRouting (zebra, eigrpd, vtysh). Skipping."); return 0
    names = sys.argv[1:] or SPECS
    kern = json.loads(subprocess.run(["unshare", "-n", "-m", sys.executable, __file__, "--inner", *names], check=True,
                                     capture_output=True, text=True, timeout=1200).stdout)
    if os.environ.get("EIGRP_DUMP"): Path(os.environ["EIGRP_DUMP"]).write_text(json.dumps(kern))
    rows, detail = [], {}
    for name in names:
        eng = json.loads(l3.sh("node", str(ROOT / "engine" / "tools" / "run_eigrp.mjs"), str(HERE / f"{name}.json"), str(HERE / f"{name}.steps.json")))
        kr = kern[name]
        for es, ks in zip([s for s in eng["steps"] if "snapshot" in s], [s for s in kr["steps"] if "snapshot" in s]):
            checks, bad = {"neighbors": True, "topology": True, "routes": True}, {}
            for r in sorted(es["routers"]):
                e, k = es["routers"][r], ks["routers"][r]
                if e["neighbors"] != k["neighbors"]: checks["neighbors"] = False; bad.setdefault(r, {})["neighbors"] = {"engine": e["neighbors"], "linux": k["neighbors"]}
                et, kt = norm_topology(e["topology"]), norm_topology(k["topology"])
                if et != kt: checks["topology"] = False; bad.setdefault(r, {})["topology"] = {"engine": et, "linux": kt}
                if e["routes"] != k["routes"]: checks["routes"] = False; bad.setdefault(r, {})["routes"] = {"engine": e["routes"], "linux": k["routes"]}
            ok = all(checks.values())
            rows.append((name, es["snapshot"], "; ".join(f'{r}: {len(v["neighbors"])} neighbors, {len(v["routes"])} routes' for r, v in es["routers"].items()),
                         ", ".join(f'{c} {"✓" if v else "✗"}' for c, v in checks.items()), "✓" if ok else "✗"))
            if not ok: detail[f'{name}: {es["snapshot"]}'] = bad
        for ep_, kp_ in zip([s for s in eng["steps"] if "ping" in s], [s for s in kr["steps"] if "ping" in s]):
            e, k = l3.comparable(ep_["result"]), l3.comparable(kp_["result"]); ok = e == k
            what = f'ping {ep_["ping"][0]} → {ep_["ping"][1]} at {ep_["t"]:.0f} s'
            rows.append((name, what, ("ok" if e.get("ok") else e.get("error", "?")) + (f' from {e["from"]}' if e.get("from") else ""), "result", "✓" if ok else "✗"))
            if not ok: detail[f"{name}: {what}"] = {"engine": e, "linux": k}
        if name.endswith("-big"):   # more routes than one update holds: both sides must cut them at the same size
            e, k = eng["largestUpdate"], kr["largestUpdate"]
            # where eigrpd sends routes (40 bytes is an empty update): the same size; and nowhere over the MTU. The engine also poisons the routes back to
            # the router it learned them from, which eigrpd does not, so that direction is only held to the MTU.
            full = {c: v for c, v in k.items() if v > 40}
            ok = bool(full) and all(e.get(c) == v for c, v in full.items()) and max(e.values()) <= 1500
            rows.append((name, "(whole run)", f"largest update: {max(e.values(), default=0)} bytes", "largest update on every cable", "✓" if ok else "✗"))
            if not ok: detail[f"{name}: largest updates"] = {"engine": e, "linux": k}
    md = ["| Network | Snapshot | Engine (same in eigrpd?) | Checks | Match |", "|---|---|---|---|---|"]
    md += [f"| {a} | {b} | {c} | {d} | {e} |" for a, b, c, d, e in rows]
    (HERE / "results.md").write_text("\n".join(md) + "\n")
    (HERE / "mismatches.json").write_text(json.dumps(detail, indent=1))
    print("\n".join(md))
    if detail: print(json.dumps(detail, indent=1)[:8000]); l3.gh_note("error", "EIGRP engine vs FRR mismatch", json.dumps(detail))
    return 0 if not detail else 1


if __name__ == "__main__":
    if sys.argv[1:2] == ["--inner"]: inner()
    else:
        try: sys.exit(main())
        except (subprocess.CalledProcessError, RuntimeError) as e:
            l3.gh_note("error", "EIGRP validation crashed", f"{e}\nstdout: {(getattr(e, 'stdout', '') or '')[-3000:]}\nstderr: {(getattr(e, 'stderr', '') or '')[-6000:]}")
            print((getattr(e, 'stderr', '') or str(e))[-6000:], file=sys.stderr)
            raise
