#!/usr/bin/env python3
"""IGMP snooping and the querier: the engine vs real Linux bridges (mcast_snooping, mcast_querier), frame for frame.

    sudo python3 validate/igmp/run_kernel_igmp.py      # on a Mac: inside a privileged Linux container

Each case is a network (hosts on a snooping bridge S, whose port pq leads to a second bridge Q, the querier) and a list of actions run on the
engine and on kernel bridges in network namespaces: a host joins or leaves a group (a process holding IP_ADD_MEMBERSHIP, killed to leave), a host
sends multicast datagrams, time passes. A switch with VLANs in the spec (the `vlans` case: two VLANs, a trunk between S and Q) is a bridge with
vlan_filtering and mcast_vlan_snooping, its settings set per VLAN (`bridge vlan global set`; needs Linux 5.15 and a matching iproute2). The kernel's tunables are pinned to the values the spec gives (centiseconds: mcast_query_interval,
mcast_query_response_interval, mcast_membership_interval, mcast_querier_interval, mcast_last_member_interval, mcast_last_member_count,
mcast_startup_query_count, mcast_startup_query_interval), and the hosts to IGMPv2 with a 1 ms unsolicited report interval
(force_igmp_version=2, igmpv2_unsolicited_report_interval=1). The querier does not report 224.0.0.106 itself
(igmp_link_local_mcast_reports=0): it would race with S for the one answer.

Compared: the frames sent on every cable direction in every action, and S's multicast database (group -> member ports) and router ports, per VLAN, at each
`igmpSnooping` step, exactly. The first action of every case (a wait while the bridges start up and the querier is found) is not compared: the
bridges' own reports for 224.0.0.106 leave after a random delay. Not compared: the timing of a frame inside an action, and who answers a
general query when several hosts could (the kernel picks a random delay).
"""
import json, os, re, shlex, shutil, subprocess, sys, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT / "validate" / "l3"))
import run_kernel_l3 as l3  # noqa: E402

CASES = ["igmp", "two", "noquerier", "query", "vlans", "stp"]
TABLES_ONLY = {"stp"}   # spanning tree: BPDUs leave on their own timers, so only the snooping tables are compared, not the frames
SETTLE = 0.5   # seconds the kernel gets after a join, leave or send: the engine stops when nothing but the bridges' own timers is left, so
               # the window must be long enough for a host's answer and short enough to end before a timer a second away (the query after a leave)
TUNABLES = {"queryInterval": ("mcast_query_interval", 100), "queryResponseInterval": ("mcast_query_response_interval", 100), "membershipInterval": ("mcast_membership_interval", 100),
            "querierInterval": ("mcast_querier_interval", 100), "lastMemberInterval": ("mcast_last_member_interval", 100), "lastMemberCount": ("mcast_last_member_count", 1),
            "startupQueryCount": ("mcast_startup_query_count", 1), "startupQueryInterval": ("mcast_startup_query_interval", 100)}


RENDER = os.environ.get("IGMP_RENDER") == "cli"   # the bridges (and hosts) are configured only from `opr-cli SPEC DEVICE --render linux --lab-parity`
CLI = ROOT / "cli" / "bin" / "opr-cli.mjs"


class IgmpNet(l3.KernelNet):
    def __init__(self, spec, spec_file):
        if RENDER: self._cabled(spec, spec_file)
        else: super().__init__(spec)
        self.members = {}
        for n in spec["nodes"]:
            ns = self.ns[n["name"]]
            if n["kind"] != "switch":
                for ifn in (n.get("ifaces") or {}):
                    for k, v in (("force_igmp_version", 2), ("igmpv2_unsolicited_report_interval", 1)):
                        l3.sysctl(ns, f"net.ipv4.conf.all.{k}", v); l3.sysctl(ns, f"net.ipv4.conf.{ifn}.{k}", v)
                continue
            # S and Q both answer a general query for 224.0.0.106 after a random delay, and the first report cancels the other. Q's own stack
            # stays out of it, so that S always answers, as in the engine.
            if (n.get("igmp") or {}).get("querier"): l3.sysctl(ns, "net.ipv4.igmp_link_local_mcast_reports", 0)
            if RENDER: continue
            g = n.get("igmp"); vids = self.vids(n)
            l3.sh("ip", "-n", ns, "link", "set", "br0", "down")   # configure while down, so the startup queries use the settings (the bridge starts its querier when it comes up)
            br = lambda *kv: l3.sh("ip", "-n", ns, "link", "set", "br0", "type", "bridge", *map(str, kv))
            words = [] if not g else ["mcast_querier", 1 if g.get("querier") else 0] + [x for key, (attr, scale) in TUNABLES.items() if key in g for x in (attr, int(round(g[key] * scale)))]
            if n.get("stp"): br("stp_state", 1, "forward_delay", int(round(n["stp"].get("forwardDelay", 15) * 100)))
            br("mcast_snooping", 1 if g else 0)
            if vids:
                br("vlan_filtering", 1, *(["mcast_vlan_snooping", 1] if g else []))
                l3.sh("bridge", "-n", ns, "vlan", "del", "dev", "br0", "vid", "1", "self")   # the switch has no interface in any VLAN
                for port, v in n["vlans"].items():
                    l3.sh("bridge", "-n", ns, "vlan", "del", "dev", port, "vid", "1")
                    for vid in v.get("trunk", []): l3.sh("bridge", "-n", ns, "vlan", "add", "dev", port, "vid", str(vid))
                    if "access" in v: l3.sh("bridge", "-n", ns, "vlan", "add", "dev", port, "vid", str(v["access"]), "pvid", "untagged")
                for vid in (vids if g else []):
                    on = vid not in g.get("vlansOff", [])
                    l3.sh("bridge", "-n", ns, "vlan", "global", "set", "dev", "br0", "vid", str(vid), "mcast_snooping", "1" if on else "0", *map(str, words if on else []))
            elif words:
                br(*words)
            l3.sh("ip", "-n", ns, "link", "set", "br0", "up")
        time.sleep(0.2)

    def _cabled(self, spec, spec_file):
        """IGMP_RENDER=cli: veth cabling from the spec, every device's configuration only from the CLI's Linux rendering."""
        self.spec = spec; self.procs = []; self.ifmap = {}
        os.makedirs("/run/netns", exist_ok=True)
        l3.no_ipv6()
        self.ns = {n["name"]: "n-" + n["name"] for n in spec["nodes"]}
        for n in spec["nodes"]:
            ns = self.ns[n["name"]]; l3.sh("ip", "netns", "add", ns); l3.sh("ip", "-n", ns, "link", "set", "lo", "up")
        for k, (a, b, *_rest) in enumerate(spec["links"]):
            ta, tb = f"va{k}", f"vb{k}"
            l3.sh("ip", "link", "add", ta, "type", "veth", "peer", "name", tb)
            for tmp, ref in ((ta, a), (tb, b)):
                node, ifn = ref.split(":"); l3.sh("ip", "link", "set", tmp, "netns", self.ns[node], "name", ifn)
            self.ifmap[tuple(a.split(":"))] = b; self.ifmap[tuple(b.split(":"))] = a
        for n in spec["nodes"]:
            ns = self.ns[n["name"]]
            cmds = [l for l in l3.sh("node", str(CLI), str(spec_file), n["name"], "--render", "linux", "--lab-parity").splitlines() if l.strip()]
            for c in cmds:
                r = subprocess.run(["ip", "netns", "exec", ns, *shlex.split(c)], capture_output=True, text=True)
                if r.returncode != 0: raise RuntimeError(f"{n['name']}: `{c}` failed: {r.stderr.strip()}")

    @staticmethod
    def vids(n):
        """The VLANs a switch's ports carry; none for a VLAN-unaware switch."""
        return sorted({vid for v in (n.get("vlans") or {}).values() for vid in [*v.get("trunk", []), *([v["access"]] if "access" in v else [])]})

    def ip_of(self, host, iface=None):
        n = next(x for x in self.spec["nodes"] if x["name"] == host)
        ifn = iface or next(iter(n["ifaces"]))
        return n["ifaces"][ifn].split("/")[0]

    def bridge_info(self):
        """Diagnostic only (shown with a mismatch): each bridge's multicast settings as the kernel holds them."""
        out = {}
        for n in self.spec["nodes"]:
            if n["kind"] == "switch":
                d = json.loads(l3.sh("ip", "-n", self.ns[n["name"]], "-d", "-j", "link", "show", "br0"))[0]["linkinfo"]["info_data"]
                out[n["name"]] = {k: v for k, v in d.items() if k.startswith("mcast_") and not isinstance(v, dict)}
                if self.vids(n): out[n["name"]]["vlans"] = l3.nsx(self.ns[n["name"]], "bridge", "-d", "vlan", "global", "show")
        return out

    def mdb(self, sw):
        """Per VLAN (1 on a VLAN-unaware bridge): group -> member ports, and router ports; VLANs with neither are left out."""
        ports = {l["ifname"] for l in json.loads(l3.sh("ip", "-n", self.ns[sw], "-j", "link", "show")) if l["ifname"] not in ("lo", "br0")}
        raw = l3.nsx(self.ns[sw], "bridge", "-d", "-j", "mdb", "show")
        vlans = {}
        at = lambda vid: vlans.setdefault(vid or 1, {"groups": {}, "routers": set()})
        for block in json.loads(raw):
            for e in block.get("mdb", []):
                if e.get("port") in ports and not e["grp"].startswith("224.0.0."): at(e.get("vid"))["groups"].setdefault(e["grp"], []).append(e["port"])
            for entries in (block.get("router") or {}).values():
                for r in entries:
                    port, vid = (r, None) if isinstance(r, str) else (r["port"], r.get("vid"))
                    if port in ports: at(vid)["routers"].add(port)
        if self.vids(next(x for x in self.spec["nodes"] if x["name"] == sw)):
            # With per-VLAN snooping the router ports are per VLAN too, and `mdb show` does not list them: `vlan global show` does.
            shown = l3.nsx(self.ns[sw], "bridge", "-d", "-j", "vlan", "global", "show")
            raw += shown
            for block in json.loads(shown):
                for v in block.get("vlans", []):
                    for r in v.get("router_ports", []):
                        for vid in range(v["vlan"], v.get("vlanEnd", v["vlan"]) + 1):
                            if r["port"] in ports: at(vid)["routers"].add(r["port"])
        return {"vlans": [{"vlan": vid, "groups": {g: sorted(p) for g, p in sorted(v["groups"].items())}, "routers": sorted(v["routers"])} for vid, v in sorted(vlans.items())], "raw": raw}

    def act(self, a):
        d = a["do"]
        if d == "igmpJoin":
            p = subprocess.Popen(["ip", "netns", "exec", self.ns[a["src"]], sys.executable, str(HERE / "join.py"), a["group"], self.ip_of(a["src"], a.get("iface"))], stdout=subprocess.PIPE, text=True)
            p.stdout.readline(); self.members[(a["src"], a["group"])] = p
            return {"joined": True}
        if d == "igmpLeave":
            p = self.members.pop((a["src"], a["group"])); p.terminate(); p.wait()
            return {"left": True}
        if d == "multicast":
            return json.loads(l3.nsx(self.ns[a["src"]], sys.executable, str(HERE / "mcast.py"), a["group"], str(a["port"]), str(a.get("count", 1)), str(a.get("size", 20)), self.ip_of(a["src"], a.get("iface"))))
        if d == "igmpSnooping":
            return self.mdb(a["switch"])
        return super().act(a)

    def close(self):
        for p in self.members.values(): p.kill()
        super().close()


def kernel_run(name):
    spec = json.loads((HERE / f"{name}.json").read_text()); actions = json.loads((HERE / f"{name}.actions.json").read_text())
    k = IgmpNet(spec, HERE / f"{name}.json"); out = []
    try:
        for a in actions:
            before = k.counters()
            if a["do"] == "wait": time.sleep(a["seconds"]); r = {"bridges": k.bridge_info()}
            else:
                r = k.act(a)
                if a["do"] != "igmpSnooping": time.sleep(SETTLE)
            after = k.counters()
            out.append({"action": a, "result": r, "frames": {key: after[key] - before.get(key, 0) for key in after if after[key] - before.get(key, 0)}})
    finally:
        k.close()
    return out


def inner():
    l3.sh("mount", "-t", "tmpfs", "none", "/run")
    print(json.dumps({name: kernel_run(name) for name in CASES}))


def snooped(r):
    return [{"vlan": v["vlan"], "groups": v["groups"], "routers": v["routers"]} for v in r["vlans"] if v["groups"] or v["routers"]]


def comparable(a, r):
    if a["do"] == "igmpSnooping": return snooped(r)
    return None if a["do"] == "wait" else r


def main():
    if os.geteuid() != 0 or not shutil.which("unshare") or not shutil.which("ip") or not shutil.which("bridge"):
        print("Needs root, `unshare`, iproute2 (ip, bridge)."); return 1 if os.environ.get("GITHUB_ACTIONS") else 0   # in CI a missing tool is an error, not a skip
    proc = subprocess.run(["unshare", "-n", "-m", sys.executable, __file__, "--inner"], capture_output=True, text=True, timeout=900)
    if proc.returncode:
        print("kernel side failed:\n" + proc.stderr[-3000:]); l3.gh_note("error", "IGMP kernel side failed", proc.stderr[-6000:]); return 1
    kern = json.loads(proc.stdout)
    rows, detail = [], {}
    for name in CASES:
        eng = json.loads(l3.sh("node", str(ROOT / "engine" / "tools" / "run_spec.mjs"), str(HERE / f"{name}.json"), str(HERE / f"{name}.actions.json")))
        if len(eng) != len(kern[name]): detail[f"{name}: step count"] = {"engine": len(eng), "kernel": len(kern[name])}
        for i, (e, k) in enumerate(zip(eng, kern[name])):
            a = e["action"]
            if i == 0: continue   # start-up: see the module comment
            same = comparable(a, e["result"]) == comparable(a, k["result"])
            keys = sorted(set(e["frames"]) | set(k["frames"]))
            if name in TABLES_ONLY: keys = []
            fd = {key: (e["frames"].get(key, 0), k["frames"].get(key, 0)) for key in keys if e["frames"].get(key, 0) != k["frames"].get(key, 0)}
            ok = same and not fd
            if name in TABLES_ONLY and ok and a["do"] != "igmpSnooping": continue   # no table and no frames compared here: not a row to count as a match
            what = {"wait": lambda: f'wait {a["seconds"]} s', "igmpJoin": lambda: f'{a["src"]} joins {a["group"]}', "igmpLeave": lambda: f'{a["src"]} leaves {a["group"]}',
                    "link": lambda: f'{a["end"]} {"up" if a["up"] else "down"}',
                    "multicast": lambda: f'{a["src"]} sends {a.get("count", 1)} to {a["group"]}', "igmpSnooping": lambda: f'{a["switch"]} groups and router ports'}[a["do"]]()
            res = "; ".join(f'VLAN {v["vlan"]}: {json.dumps(v["groups"])} routers {",".join(v["routers"])}' for v in snooped(e["result"])) if a["do"] == "igmpSnooping" else "frames not compared" if name in TABLES_ONLY else f'{sum(e["frames"].values())} frames on {len(e["frames"])} cable directions'
            rows.append((name, f"{i}. {what}", res, "✓" if ok else "✗"))
            if not ok: detail[f"{name} step {i}: {what}"] = {"engine": comparable(a, e["result"]), "kernel": comparable(a, k["result"]), "kernel_bridges": k["result"].get("bridges"), "kernel_mdb": k["result"].get("raw"), "frame_diffs (engine, kernel)": fd}
    md = ["| Case | Step | Result (engine = Linux) | Match |", "|---|---|---|---|"] + [f"| {a} | {b} | {c} | {d} |" for a, b, c, d in rows]
    suffix = "-cli" if RENDER else ""
    (HERE / f"results{suffix}.md").write_text("\n".join(md) + "\n"); (HERE / f"mismatches{suffix}.json").write_text(json.dumps(detail, indent=1))
    print("\n".join(md)); l3.gh_note("notice", "IGMP snooping results", "\n".join(md))
    if detail: print(json.dumps(detail, indent=1)[:6000]); l3.gh_note("error", "IGMP snooping engine vs Linux mismatch", json.dumps(detail)[:3500])
    return 0 if not detail else 1


if __name__ == "__main__":
    if sys.argv[1:] == ["--inner"]: inner()
    else: sys.exit(main())
