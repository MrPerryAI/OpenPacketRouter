#!/usr/bin/env python3
"""The firewall device: the engine vs Linux netfilter (nftables with conntrack), frame for frame.

    sudo python3 validate/firewall/run_kernel_firewall.py        # on a Mac: validate/docker/run.sh firewall

Each network is built from namespaces like validate/l3 (it reuses that harness). The router with a `firewall` key gets one nftables
table translated from the spec, in the forward chain (the engine judges forwarded packets after the route lookup, as netfilter's forward hook does):
  zones     -> one interface set per zone (`iifname @z_inside`), the same-zone traffic accepted;
  stateful  -> `ct state established,related accept`, `ct state invalid drop`, and a TCP segment that is not an opening SYN and has no
               conntrack entry dropped (Linux picks such segments up mid-stream by default; the engine drops them);
  policy    -> one rule per spec rule, `accept` or `drop`, carrying a counter and a comment `FROM>TO:SEQ`;
  default   -> chain policy drop: a packet between zones that no rule permits, or on an interface in no zone, is dropped silently.
A stateless firewall has none of the ct rules. After each action the packet counts of every rule are compared with the engine's per-rule
match counts. The same actions run in the engine (engine/tools/run_spec.mjs); results (including the port scan, done by scan_probe.py
with Linux sockets) and the frame count on every cable direction are compared.
Not compared: the intrusion detector (Linux has no equivalent: unit tests cover it), the engine's connection table beyond its effect.
"""
import json, os, shutil, subprocess, sys, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT / "validate" / "l3"))
import run_kernel_l3 as l3  # noqa: E402
sys.path.insert(0, str(ROOT / "validate" / "tcp"))
import run_kernel_tcp as tcpv  # noqa: E402
sys.path.insert(0, str(ROOT / "validate" / "acl"))
import run_kernel_acl as aclv  # noqa: E402

SPECS = ["firewall-lab", "firewall-stateless-lab"]
ident = lambda zone: "z_" + zone.replace("-", "_")


def ruleset(fw):
    zones = fw.get("zones", {})
    names = list(dict.fromkeys(zones.values()))
    out = ["table inet opr_fw {"]
    for z in names:
        members = ", ".join(json.dumps(i) for i, zz in zones.items() if zz == z)
        out.append(f"  set {ident(z)} {{ type ifname; elements = {{ {members} }} }}")
    out += ["  chain forward { type filter hook forward priority 0; policy drop;"]
    if fw.get("stateful", True):
        out += ["    ct state established,related accept", "    ct state invalid drop",
                "    meta l4proto tcp tcp flags & (syn | ack) != syn ct state new drop"]
    for z in names:
        out.append(f"    iifname @{ident(z)} oifname @{ident(z)} accept")
    for g in fw.get("policy", []):
        prev = 0
        for r in g["rules"]:
            seq = prev + 10; prev = seq   # the engine numbers the rules of a policy 10, 20, ...
            out.append(f'    iifname @{ident(g["from"])} oifname @{ident(g["to"])} {aclv.match(r)} counter {"accept" if r["action"] == "permit" else "drop"} comment "{g["from"]}>{g["to"]}:{seq}"')
    out += ["  }", "}"]
    return "\n".join(out) + "\n"


class FwNet(tcpv.TcpNet):
    def __init__(self, spec):
        super().__init__(spec)
        # a real cable takes longer than a syscall: give every cable the delay the spec declares (see validate/acl)
        for a, b, *rest in spec["links"]:
            for ref in (a, b):
                node, ifn = ref.split(":")
                l3.sh("tc", "-n", self.ns[node], "qdisc", "replace", "dev", ifn, "root", "netem", "delay", f"{rest[0] if rest else 1}ms")
        for n in spec["nodes"]:
            if n.get("firewall"):
                subprocess.run(["ip", "netns", "exec", self.ns[n["name"]], "nft", "-f", "-"], input=ruleset(n["firewall"]), text=True, check=True)

    def act(self, a):
        if a["do"] != "scan":
            return super().act(a)
        p = subprocess.run(["ip", "netns", "exec", self.ns[a["src"]], sys.executable, str(HERE / "scan_probe.py"), a["dst"], a.get("ports", "1-1024"), str(a.get("timeout", 3))],
                           capture_output=True, text=True, timeout=120)
        return json.loads(p.stdout)


def kernel_counters(k, spec):
    """{router: {pair: {seq: packets}}}, non-zero only (the same shape as `engine_counters`)."""
    out = {}
    for n in spec["nodes"]:
        if not n.get("firewall"): continue
        j = json.loads(subprocess.run(["ip", "netns", "exec", k.ns[n["name"]], "nft", "-j", "list", "table", "inet", "opr_fw"], capture_output=True, text=True, check=True).stdout)
        pairs = {}
        for item in j["nftables"]:
            r = item.get("rule")
            if not r or not r.get("comment"): continue
            pair, seq = r["comment"].rsplit(":", 1)
            pk = sum(e["counter"]["packets"] for e in r["expr"] if "counter" in e)
            if pk: pairs.setdefault(pair, {})[seq] = pk
        out[n["name"]] = pairs
    return out


def engine_counters(entry):
    return {r: {pair: {str(x["seq"]): x["matches"] for x in rules if x["matches"]} for pair, rules in pairs.items() if any(x["matches"] for x in rules)}
            for r, pairs in entry.get("firewallCounters", {}).items()}


def kernel_run(name):
    spec = json.loads((HERE / f"{name}.json").read_text()); actions = json.loads((HERE / f"{name}.actions.json").read_text())
    k = FwNet(spec); out = []
    try:
        for a in actions:
            k.flush(); before = k.counters(); r = k.act(a); time.sleep(a.get("settle", 1)); after = k.counters()
            out.append({"action": a, "result": r, "frames": {key: after[key] - before.get(key, 0) for key in after if after[key] - before.get(key, 0)}, "firewall": kernel_counters(k, spec)})
    finally:
        k.close()
    return out


def inner():
    l3.sh("mount", "-t", "tmpfs", "none", "/run")
    print(json.dumps({name: kernel_run(name) for name in SPECS}))


comparable = tcpv.comparable


def main():
    if os.geteuid() != 0 or not all(shutil.which(x) for x in ("unshare", "ip", "nft")):
        print("Needs root, unshare, iproute2 and nftables.")
        if os.environ.get("GITHUB_ACTIONS"): print("This check is required in CI: failing instead of skipping."); return 1   # run.sh passes GITHUB_ACTIONS into the container
        print("Skipping."); return 0
    kern = json.loads(subprocess.run(["unshare", "-n", "-m", sys.executable, __file__, "--inner"], check=True, capture_output=True, text=True, timeout=900).stdout)
    rows, detail = [], {}
    for name in SPECS:
        eng = json.loads(l3.sh("node", str(ROOT / "engine" / "tools" / "run_spec.mjs"), str(HERE / f"{name}.json"), str(HERE / f"{name}.actions.json")))
        for e, k in zip(eng, kern[name]):
            a = e["action"]; same = comparable(e["result"]) == comparable(k["result"])
            keys = sorted(set(e["frames"]) | set(k["frames"]))
            diffs = {key: (e["frames"].get(key, 0), k["frames"].get(key, 0)) for key in keys if e["frames"].get(key, 0) != k["frames"].get(key, 0)}
            ec = engine_counters(e); kc = k["firewall"]
            for rname in set(ec) | set(kc):
                for pair in set(ec.get(rname, {})) | set(kc.get(rname, {})):
                    for seq in set(ec.get(rname, {}).get(pair, {})) | set(kc.get(rname, {}).get(pair, {})):
                        x, y = ec.get(rname, {}).get(pair, {}).get(seq, 0), kc.get(rname, {}).get(pair, {}).get(seq, 0)
                        if x != y: diffs[f"counter {rname} {pair} rule {seq}"] = (x, y)
            ok = same and not diffs
            what = f'{a["do"]} {a["src"]} → {a.get("dst")}' + (f' port {a["port"]}' if "port" in a else "") + (f' ports {a["ports"]}' if "ports" in a else "")
            res = e["result"]
            summary = (f'open {res["open"]}, closed {len(res["closed"])}, filtered {len(res["filtered"])}' if a["do"] == "scan" else
                       ("ok" if res.get("ok") else res.get("error", "?")) + (f' from {res["from"]}' if res.get("from") else ""))
            rows.append((name, what, summary, f'{sum(e["frames"].values())} frames on {len(e["frames"])} cable directions, {sum(v for r in ec.values() for p in r.values() for v in p.values())} rule matches so far', "✓" if ok else "✗"))
            if not ok: detail[f"{name}: {what}"] = {"engine": comparable(e["result"]), "linux": comparable(k["result"]), "frame_diffs": diffs}
    md = ["| Network | Action | Engine result (same in Linux?) | Frames (engine = Linux, cable by cable?) | Match |", "|---|---|---|---|---|"]
    md += [f"| {a} | {b} | {c} | {d} | {e} |" for a, b, c, d, e in rows]
    (HERE / "results.md").write_text("\n".join(md) + "\n"); (HERE / "mismatches.json").write_text(json.dumps(detail, indent=1))
    print("\n".join(md))
    if detail: print(json.dumps(detail, indent=1)[:5000]); l3.gh_note("error", "Firewall engine vs Linux mismatch", json.dumps(detail))
    return 0 if not detail else 1


if __name__ == "__main__":
    if sys.argv[1:] == ["--inner"]: inner()
    else: sys.exit(main())
