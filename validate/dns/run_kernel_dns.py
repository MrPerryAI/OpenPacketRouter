#!/usr/bin/env python3
"""The engine's DNS server vs a real dnsmasq, record type by record type.

    sudo python3 validate/dns/run_kernel_dns.py

The network is built from Linux network namespaces (as in validate/l3); the server node runs dnsmasq with the options
`opr-cli --render linux` writes for its records. Every query of dns.actions.json is sent by a real DNS client (probe.py)
and by the engine's `dns` action. Compared: the response code, the answer records in order and the number of frames on
every cable direction, with ARP caches and MAC tables flushed before each.
"""
import ipaddress, json, os, shutil, subprocess, sys, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT / "validate" / "l3"))
from run_kernel_l3 import KernelNet, sh, nsx, gh_note  # noqa: E402

SERVER = "SRV"
# dnsmasq is the authority for the lab's names and for reverse lookups, so a name it does not have is NXDOMAIN (with no
# upstream server it would otherwise answer REFUSED).
ZONES = ["lan", "in-addr.arpa", "ip6.arpa"]


def reverse(name):
    return ipaddress.ip_address(name).reverse_pointer


def options(services):
    out = [f"--host-record={n},{a}" for n, a in services["dns"].items()]
    for r in services.get("dnsRecords", []):
        n, v = r["name"], r["value"]
        out.append({"AAAA": f"--host-record={n},{v}", "CNAME": f"--cname={n},{v}", "MX": f"--mx-host={n},{v},{r.get('priority')}",
                    "PTR": f"--ptr-record={reverse(n) if r['type'] == 'PTR' else n},{v}", "TXT": f"--txt-record={n},{v}"}[r["type"]])
    return out


def kernel_run(spec, actions):
    services = next(n for n in spec["nodes"] if n["name"] == SERVER)["services"]
    plain = {**spec, "nodes": [{k: v for k, v in n.items() if k != "services"} for n in spec["nodes"]]}
    k = KernelNet(plain); out = []
    try:
        server = subprocess.Popen(["ip", "netns", "exec", k.ns[SERVER], "dnsmasq", "--keep-in-foreground", "--user=root", "--conf-file=/dev/null",
                                   "--no-resolv", "--no-hosts", *[f"--local=/{z}/" for z in ZONES], *options(services)])
        k.procs.append(server); time.sleep(0.5)
        if server.poll() is not None: raise RuntimeError("dnsmasq did not start")
        for a in actions:
            k.flush(); before = k.counters()
            r = json.loads(nsx(k.ns[a["src"]], sys.executable, str(HERE / "probe.py"), a["server"], a["name"], a["type"]))
            time.sleep(a.get("settle", 1)); after = k.counters()
            out.append({"result": r, "frames": {key: after[key] - before.get(key, 0) for key in after if after[key] - before.get(key, 0)}})
    finally:
        k.close()
    return out


def comparable(result):
    """Names compare without case (a server echoes the question's capitals), addresses in their short form. Time to live is not compared."""
    def value(r):
        if r["type"] == "AAAA": return str(ipaddress.ip_address(r["value"]))
        return r["value"] if r["type"] == "TXT" else r["value"].lower().rstrip(".")
    return {"ok": result.get("ok"), "from": result.get("from"), "rcode": result.get("rcode"),
            "records": [[r["name"].lower().rstrip("."), r["type"], value(r), r.get("priority")] for r in result.get("records", [])]}


def inner():
    sh("mount", "-t", "tmpfs", "none", "/run")
    print(json.dumps(kernel_run(json.loads((HERE / "dns.json").read_text()), json.loads((HERE / "dns.actions.json").read_text()))))


def main():
    if os.geteuid() != 0 or not all(shutil.which(c) for c in ("unshare", "ip", "dnsmasq")):
        print("Needs root, `unshare`, iproute2 and dnsmasq. Skipping."); return 0
    kern = json.loads(subprocess.run(["unshare", "-n", "-m", sys.executable, __file__, "--inner"], check=True, capture_output=True, text=True, timeout=600).stdout)
    eng = json.loads(sh("node", str(ROOT / "engine" / "tools" / "run_spec.mjs"), str(HERE / "dns.json"), str(HERE / "dns.actions.json")))
    rows, detail = [], {}
    for e, k in zip(eng, kern):
        a = e["action"]; what = f'{a["type"]} {a["name"]}'
        mine, theirs = comparable(e["result"]), comparable(k["result"])
        diffs = {key: (e["frames"].get(key, 0), k["frames"].get(key, 0)) for key in sorted(set(e["frames"]) | set(k["frames"])) if e["frames"].get(key, 0) != k["frames"].get(key, 0)}
        ok = mine == theirs and not diffs
        said = f'{mine["rcode"]}: ' + ("; ".join(f'{r[1]} {r[2]}' for r in mine["records"]) or "no records")
        rows.append((what, said, f'{sum(e["frames"].values())} frames', "✓" if ok else "✗"))
        if not ok: detail[what] = {"engine": mine, "kernel": theirs, "frame_diffs": diffs}
    md = ["| Query | Engine answer (same from dnsmasq?) | Frames (same, cable by cable?) | Match |", "|---|---|---|---|"]
    md += [f"| {a} | {b} | {c} | {d} |" for a, b, c, d in rows]
    (HERE / "results.md").write_text("\n".join(md) + "\n")
    (HERE / "mismatches.json").write_text(json.dumps(detail, indent=1))
    print("\n".join(md))
    if detail: print(json.dumps(detail, indent=1)[:6000]); gh_note("error", "DNS engine vs dnsmasq mismatch", json.dumps(detail))
    return 0 if rows and len(eng) == len(kern) and not detail else 1


if __name__ == "__main__":
    if sys.argv[1:] == ["--inner"]: inner()
    else: sys.exit(main())
