#!/usr/bin/env python3
"""Network address translation: the engine vs Linux netfilter (nftables), frame for frame.

    sudo python3 validate/nat/run_kernel_nat.py        # on a Mac: validate/docker/run.sh nat

Each network is built from namespaces like validate/l3 (it reuses that harness). Every router with a `nat` key gets an
nftables nat table translated from the spec: static entries -> dnat in prerouting (outside interface, outside address) and
snat in postrouting (inside -> outside); overload -> masquerade in postrouting; secondary addresses on the outside interface for the static
outside addresses (so Linux answers ARP for them). The same actions run in the engine (engine/tools/run_spec.mjs); results and the frame count on every cable
direction are compared.
"""
import json, os, shutil, subprocess, sys, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT / "validate" / "l3"))
import run_kernel_l3 as l3  # noqa: E402
sys.path.insert(0, str(ROOT / "validate" / "tcp"))
import run_kernel_tcp as tcpv  # noqa: E402

SPECS = ["nat-lab", "nat-pool-lab", "nat-further-lab"]


def names(xs):
    return "{ " + ", ".join(f'"{x}"' for x in xs) + " }"


def addrs(pool):
    """Every address of a pool {start, end, prefix}."""
    a, b = (int.from_bytes(bytes(map(int, pool[k].split("."))), "big") for k in ("start", "end"))
    return [".".join(str(x) for x in n.to_bytes(4, "big")) for n in range(a, b + 1)]


def ruleset(nat):
    """nft translation of a spec's nat key: dnat in prerouting, snat/masquerade in postrouting (forwarded packets only)."""
    if not nat["inside"] or not nat["outside"]: return ""
    ins, outs = names(nat["inside"]), names(nat["outside"])
    pre, post = [], []
    for s in nat.get("static", []):
        if "proto" in s:
            pre.append(f'iifname {outs} ip daddr {s["outside"]} {s["proto"]} dport {s["outsidePort"]} dnat to {s["inside"]}:{s["insidePort"]}')
        else:
            pre.append(f'iifname {outs} ip daddr {s["outside"]} dnat to {s["inside"]}')
            post.append(f'iifname {ins} oifname {outs} ip saddr {s["inside"]} snat to {s["outside"]}')
    for d in nat.get("dynamic", []):
        # dynamic NAT with a pool: `snat to FIRST-LAST`. Linux spreads source addresses over the range (and has no per-host allocation or exhaustion),
        # so only overload rules are compared; the engine's pool address is abstracted in the comparison (see norm()).
        assert d.get("overload"), "validate/nat compares overload pools only: a pool without overload has no Linux equivalent"
        pool = nat["pools"][d["pool"]]
        srcs = [r["src"] for r in nat["_acl"]["lists"][d["acl"]] if r["action"] == "permit"]
        post.append(f'iifname {ins} oifname {outs} ' + (f'ip saddr {names(srcs)} '.replace('"', "") if srcs and all(srcs) else "") + f'snat to {pool["start"]}-{pool["end"]}')
    ov = nat.get("overload")
    if ov:
        src = ov.get("src") if isinstance(ov, dict) else None
        post.append(f'iifname {ins} oifname {outs} ' + (f'ip saddr {src} ' if src and src != "any" else "") + "masquerade")
    lines = ["table ip opr_nat {", "  chain pre { type nat hook prerouting priority -100; policy accept;"]
    lines += [f"    {x}" for x in pre] + ["  }", "  chain post { type nat hook postrouting priority 100; policy accept;"]
    lines += [f"    {x}" for x in post] + ["  }", "}"]
    return "\n".join(lines) + "\n"


class NatNet(tcpv.TcpNet):
    def __init__(self, spec):
        super().__init__(spec)
        for n in spec["nodes"]:
            if n.get("nat") and ruleset({**n["nat"], "_acl": n.get("acl", {})}):
                ns = self.ns[n["name"]]
                subprocess.run(["ip", "netns", "exec", ns, "nft", "-f", "-"], input=ruleset({**n["nat"], "_acl": n.get("acl", {})}), text=True, check=True)
                own = set(i.split("/")[0] for i in n["ifaces"].values())
                # The engine answers ARP for static outside addresses (as Cisco does). On Linux that takes a secondary address on the
                # outside interface (`ip neigh add proxy` is not enough: the kernel only proxies for addresses it would route elsewhere).
                oif = n["nat"]["outside"][0]; plen = n["ifaces"][oif].split("/")[1]
                pool_ips = {ip for d in n["nat"].get("dynamic", []) for ip in addrs(n["nat"]["pools"][d["pool"]])}   # the engine answers ARP for pool addresses too
                for ip in sorted(({s["outside"] for s in n["nat"].get("static", [])} | pool_ips) - own):
                    subprocess.run(["ip", "netns", "exec", ns, "ip", "addr", "add", f"{ip}/{plen}", "dev", oif], check=True)
        time.sleep(0.2)


def read_conntrack(text):
    """`conntrack -L` output -> [{proto, orig, reply}] for translated flows only (reply != reverse of orig)."""
    rows = []
    for line in text.splitlines():
        f = line.split()
        proto = next((w for w in f[:4] if w in ("tcp", "udp", "icmp")), None)   # `conntrack -L` starts with the protocol name, the /proc form with "ipv4 2"
        if proto is None: continue
        f = [None, None, proto, None] + f[next(i for i, w in enumerate(f) if w == proto) + 1:]   # fields after the protocol name
        groups, cur = [], None
        for w in f[4:]:
            if "=" not in w: continue
            k, v = w.split("=", 1)
            if k == "src":
                cur = {}; groups.append(cur)
            if cur is not None and k in ("src", "dst", "sport", "dport", "id"): cur[k] = v if k in ("src", "dst") else int(v)
        if len(groups) < 2: continue
        t = []
        for g in groups[:2]:
            sp, dp = (g["id"], g["id"]) if f[2] == "icmp" else (g["sport"], g["dport"])
            t.append({"proto": f[2], "src": g["src"], "sport": sp, "dst": g["dst"], "dport": dp})
        o, r = t
        if (r["src"], r["sport"], r["dst"], r["dport"]) != (o["dst"], o["dport"], o["src"], o["sport"]):
            rows.append({"proto": f[2], "orig": o, "reply": r})
    return rows


def kernel_run(name):
    spec = json.loads((HERE / f"{name}.json").read_text()); actions = json.loads((HERE / f"{name}.actions.json").read_text())
    k = NatNet(spec); out = []
    try:
        for a in actions:
            k.flush(); before = k.counters(); r = k.act(a); time.sleep(a.get("settle", 1)); after = k.counters()
            nat = {n["name"]: read_conntrack(l3.nsx(k.ns[n["name"]], "conntrack", "-L", check=False)) for n in spec["nodes"] if n.get("nat")}
            out.append({"action": a, "result": r, "frames": {key: after[key] - before.get(key, 0) for key in after if after[key] - before.get(key, 0)}, "nat": nat})
    finally:
        k.close()
    return out


def inner():
    l3.sh("mount", "-t", "tmpfs", "none", "/run")
    print(json.dumps({name: kernel_run(name) for name in SPECS}))


comparable = tcpv.comparable
EPH = 30000   # ports at or above this are ephemeral (the kernel picks its own); only their relations are compared


def rawkey(c):
    o = c["orig"]; return (c["proto"], o["src"], o["sport"], o["dst"], o["dport"])


POOLS = {}   # router -> set of pool addresses (filled in main): they are abstracted as POOL


def norm(c, router=None):
    """A tracking entry without the ephemeral port numbers (and ICMP ids): addresses and service ports only. Which port the kernel
    picks for a flow is its own business (it keeps the client's port unless taken, then picks at random), so only the rest is compared."""
    o, r = c["orig"], c["reply"]
    eph = lambda p: "*" if p >= EPH or c["proto"] == "icmp" else p
    ip = lambda a: "POOL" if a in POOLS.get(router, ()) else a   # which pool address the kernel picks is its own business (hash of the source)
    return {"proto": c["proto"], "orig": [ip(o["src"]), eph(o["sport"]), ip(o["dst"]), eph(o["dport"])],
            "reply": [ip(r["src"]), eph(r["sport"]), ip(r["dst"]), eph(r["dport"])]}


def new_entries(runs):
    """Per action, the tracking entries that did not exist after the previous one, normalised and sorted (per router)."""
    seen, out = {}, []
    for step in runs:
        cur = {}
        for router, rows in step.get("nat", {}).items():
            fresh = [c for c in rows if rawkey(c) not in seen.get(router, set())]
            seen.setdefault(router, set()).update(rawkey(c) for c in rows)
            cur[router] = sorted((json.dumps(norm(c, router), sort_keys=True) for c in fresh))
        out.append(cur)
    return out


def main():
    if os.geteuid() != 0 or not all(shutil.which(x) for x in ("unshare", "ip", "nft", "conntrack")):
        print("Needs root, unshare, iproute2, nftables and conntrack-tools.")
        if os.environ.get("GITHUB_ACTIONS"): print("This check is required in CI: failing instead of skipping."); return 1   # run.sh passes GITHUB_ACTIONS into the container
        print("Skipping."); return 0
    child = subprocess.run(["unshare", "-n", "-m", sys.executable, __file__, "--inner"], capture_output=True, text=True, timeout=600)
    if child.returncode:
        print(child.stderr[-3000:]); print("inner run failed"); return 1   # keep the child's traceback visible in CI
    kern = json.loads(child.stdout)
    rows, detail = [], {}
    for name in SPECS:
        spec_nodes = json.loads((HERE / f"{name}.json").read_text())["nodes"]
        POOLS.clear(); POOLS.update({n["name"]: {ip for p in n["nat"].get("pools", {}).values() for ip in addrs(p)} for n in spec_nodes if n.get("nat")})
        eng = json.loads(l3.sh("node", str(ROOT / "engine" / "tools" / "run_spec.mjs"), str(HERE / f"{name}.json"), str(HERE / f"{name}.actions.json")))
        engnew, kernnew = new_entries(eng), new_entries(kern[name])
        for e, k, en, kn in zip(eng, kern[name], engnew, kernnew):
            a = e["action"]; same = comparable(e["result"]) == comparable(k["result"])
            keys = sorted(set(e["frames"]) | set(k["frames"]))
            diffs = {key: (e["frames"].get(key, 0), k["frames"].get(key, 0)) for key in keys if e["frames"].get(key, 0) != k["frames"].get(key, 0)}
            table = en == kn   # the same flows were translated the same way (addresses, service ports, port kept or changed)
            ok = same and not diffs and table
            what = f'{a["do"]} {a["src"]} → {a.get("dst", a.get("server"))}' + (f' ({a["name"]})' if "name" in a else "") + (f' port {a["port"]}' if "port" in a else "")
            res = e["result"]
            summary = ("reached" if res.get("reached") else "not reached") + " · " + " → ".join(h["from"] or "*" for h in res["hops"]) if "hops" in res else \
                ("ok" if res.get("ok") else res.get("error", "?")) + (f' from {res["from"]}' if res.get("from") else "")
            flows = sum(len(v) for v in en.values())
            rows.append((name, what, summary, f'{sum(e["frames"].values())} frames on {len(e["frames"])} cable directions; {flows} new tracked flow{"" if flows == 1 else "s"}', "✓" if ok else "✗"))
            if not ok: detail[f"{name}: {what}"] = {"engine": comparable(e["result"]), "linux": comparable(k["result"]), "frame_diffs": diffs, "new_flows_engine": en, "new_flows_linux": kn}
    md = ["| Network | Action | Engine result (same in Linux?) | Frames (engine = Linux, cable by cable?) and translation table | Match |", "|---|---|---|---|---|"]
    md += [f"| {a} | {b} | {c} | {d} | {e} |" for a, b, c, d, e in rows]
    (HERE / "results.md").write_text("\n".join(md) + "\n"); (HERE / "mismatches.json").write_text(json.dumps(detail, indent=1))
    print("\n".join(md)); l3.gh_note("notice", "NAT results.md", "\n".join(md)); l3.gh_note("notice", "NAT mismatches.json", json.dumps(detail, indent=1))
    if detail: print(json.dumps(detail, indent=1)[:5000]); l3.gh_note("error", "NAT engine vs Linux mismatch", json.dumps(detail))
    return 0 if not detail else 1


if __name__ == "__main__":
    if sys.argv[1:] == ["--inner"]: inner()
    else: sys.exit(main())
