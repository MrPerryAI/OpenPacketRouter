#!/usr/bin/env python3
"""BGP-4: the engine vs FRRouting bgpd in Linux namespaces: sessions, best paths, routes in the kernel and the messages on every cable.

    sudo python3 validate/bgp/run_kernel_bgp.py        # on a Mac: validate/docker/run.sh bgp

Builds each spec from network namespaces like validate/l3 (it reuses that harness). Every router with a `bgp` key runs
its own zebra + bgpd (FRRouting), configured from the spec: AS number, router ID, neighbors (remote AS, next-hop-self,
a local preference of 200 on what the neighbor sends, timers), `network` statements. tcpdump records every BGP message
sent out of every interface. The same steps (waits, cable cuts, pings) run in the engine (engine/tools/run_bgp.mjs).

Compared at every snapshot, for every router:
  - the sessions: neighbor address, remote AS, whether Established and the neighbor's router ID;
  - the BGP table: for every prefix every path with where it came from, whether it is valid and best, next hop, AS path,
    origin and local preference;
  - the routes bgpd put in the kernel: prefix, next hop, interface;
  - what every router has told every neighbor: per cable direction the prefixes announced (their AS path, next hop and
    origin as last sent) and not withdrawn since;
  - which message types crossed each cable direction, and exact message counts since the previous snapshot;
  - ping results at the steps that ask for one.
Packet timestamps set the snapshot boundaries. Route-table MED is compared in the BGP table.
"""
import json, os, re, shutil, struct, subprocess, sys, tempfile, time
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT / "validate" / "l3"))
import run_kernel_l3 as l3  # noqa: E402

SPECS = ["bgp-chain", "bgp-ibgp", "bgp-paths", "bgp-localpref", "bgp-med", "bgp-multihop"]
FRR = "/usr/lib/frr"
MSG = {1: "open", 2: "update", 3: "notification", 4: "keepalive"}
ORIGINS = {1: "igp", 2: "egp", 3: "incomplete", 0: "igp"}


def netfile(name): return HERE / f"{name}.net"      # .net, not .json: the CLI round-trip test reads every *.json spec
def ip4(b): return ".".join(str(x) for x in b)
def ip2int(s): return struct.unpack("!I", bytes(int(x) for x in s.split(".")))[0]


STAGGER = 0.1   # minimum time between router activations

class BgpNet(l3.KernelNet):
    def __init__(self, spec):
        super().__init__(spec)
        self.tmp = tempfile.mkdtemp(); os.chmod(self.tmp, 0o755); self.caps = []; self.frr = {}
        for (node, ifn), peer in sorted(self.ifmap.items()):
            f = f"{self.tmp}/{node}-{ifn}.pcap"
            p = subprocess.Popen(["ip", "netns", "exec", self.ns[node], "tcpdump", "-i", ifn, "-Q", "out", "-U", "-n", "-s", "0",
                                  "-Z", "root", "-w", f, "tcp port 179"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            self.caps.append((f"{node}:{ifn}>{peer}", f, p))
        time.sleep(1.5)
        routers = [n for n in spec["nodes"] if n.get("bgp")]
        for n in routers: self.frr[n["name"]] = self.write_conf(n)
        for n in routers:
            d = self.frr[n["name"]]; c = self.conf_dir(n["name"])
            self.procs.append(subprocess.Popen(["ip", "netns", "exec", self.ns[n["name"]], f"{FRR}/zebra", "-f", f"{c}/zebra.conf", "-i", f"{d}/zebra.pid",
                                                "-z", f"{d}/zserv.api", "--vty_socket", d, "-P", "0"],
                                               stdout=open(f"{self.tmp}/zebra-{n['name']}.log", "w"), stderr=subprocess.STDOUT))
        time.sleep(2)
        for n in routers:
            d = self.frr[n["name"]]
            self.procs.append(subprocess.Popen(["ip", "netns", "exec", self.ns[n["name"]], f"{FRR}/bgpd", "-i", f"{d}/bgpd.pid",
                                                "-z", f"{d}/zserv.api", "--vty_socket", d, "-P", "0"],
                                               stdout=open(f"{self.tmp}/bgpd-{n['name']}.log", "w"), stderr=subprocess.STDOUT))
        time.sleep(1)
        # Finish loading policies and prefixes with peers disabled, then enable the
        # passive side of each pair before its dialing side. bgpd logs the
        # activation commands at receipt, independently of vtysh's runtime.
        for n in routers:
            self.vtysh(n["name"], "-f", f"{self.conf_dir(n['name'])}/bgpd.conf")
        time.sleep(2)   # bgpd holds every peer for about a second after its config is read ("released from config-pending hold" in its log); activate only after that
        self.epoch = time.time()
        self.t0 = time.monotonic()
        for i, n in enumerate(reversed(routers)):
            if i:
                time.sleep(STAGGER)
            commands = ["configure terminal", f"router bgp {n['bgp']['asn']}"]
            commands += [f"no neighbor {peer['ip']} shutdown" for peer in n["bgp"]["neighbors"]]
            self.vtysh(n["name"], *[arg for cmd in commands for arg in ("-c", cmd)])
            self.wait_activated(n)

    def wait_activated(self, n):
        """Return once bgpd has taken every peer of router `n` out of Idle ("Idle to Connect" in its log). vtysh returns when the command is
        accepted, but bgpd leaves Idle for each peer on its own timer, a few ms to a second or more later (longer on a loaded machine). The
        engine is told these log times, and the next router is the one that dials the routers enabled before it: if it were enabled while a
        passive neighbor was still in Idle, that neighbor would close the connection or accept it depending on a race of a few milliseconds
        that the log times cannot show. Waiting for the log makes every router that accepts a connection ready before anyone dials it."""
        peers = {peer["ip"] for peer in n["bgp"]["neighbors"]}
        deadline = time.monotonic() + 15
        while True:
            try:
                activation_times(Path(self.frr[n["name"]]) / "commands.log", peers, self.epoch); return
            except (RuntimeError, FileNotFoundError):
                if time.monotonic() > deadline: raise RuntimeError(f"{n['name']}: bgpd did not take {sorted(peers)} out of Idle within 15 s")
                time.sleep(0.05)

    def elapsed(self):
        return time.monotonic() - self.t0

    def conf_dir(self, name): return f"{self.tmp}/frr-{name}"

    def starts(self):
        starts = {}
        for n in self.spec["nodes"]:
            if n.get("bgp"):
                name = n["name"]
                peers = {peer["ip"] for peer in n["bgp"]["neighbors"]}
                starts[name] = activation_times(Path(self.frr[name]) / "commands.log", peers, self.epoch)
        print(f"BGP activation times: {starts}", file=sys.stderr, flush=True)
        return starts

    def write_conf(self, n):
        """Config files go in a temp dir; every runtime path goes in a per-router dir under /run/frr (see validate/ospf). Returns the latter."""
        d = self.conf_dir(n["name"]); os.makedirs(d)
        rd = f"/run/frr/opr-{os.path.basename(self.tmp)}-{n['name']}"
        b = n["bgp"]; t = b.get("timers") or {}
        conf = [f"hostname {n['name']}", "!"]
        for v in sorted({x["localPref"] for x in b["neighbors"] if x.get("localPref") is not None}):   # route maps first: defining one later makes bgpd re-evaluate its sessions
            conf += [f"route-map LP{v} permit 10", f" set local-preference {v}", "!"]
        for v in sorted({x["med"] for x in b["neighbors"] if x.get("med") is not None}):
            conf += [f"route-map MED{v} permit 10", f" set metric {v}", "!"]
        conf += ["router bgp %d" % b["asn"]]
        if b.get("routerId"): conf += [f" bgp router-id {b['routerId']}"]
        conf += [" no bgp ebgp-requires-policy"]
        if t.get("keepalive") or t.get("hold"):
            hold = t.get("hold", 180); conf += [f" timers bgp {t.get('keepalive', hold // 3)} {hold}"]
        for x in b["neighbors"]:
            ip = x["ip"]; nt = {**t, **(x.get("timers") or {})}
            conf += [f" neighbor {ip} remote-as {x['remoteAs']}"]
            if nt.get("keepalive") or nt.get("hold"):
                hold = nt.get("hold", 180); conf += [f" neighbor {ip} timers {nt.get('keepalive', hold // 3)} {hold}"]
            conf += [f" neighbor {ip} timers connect {nt.get('connect', 120)}"]
            if x.get("ebgpMultihop"): conf += [f" neighbor {ip} ebgp-multihop {x['ebgpMultihop']}"]
            if x.get("updateSource"): conf += [f" neighbor {ip} update-source {x['updateSource']}"]
            if x.get("passive"): conf += [f" neighbor {ip} passive"]
        conf += [" !", " address-family ipv4 unicast"]
        conf += [f"  network {x}" for x in b.get("networks", [])]
        for x in b["neighbors"]:
            if x.get("nextHopSelf"): conf += [f"  neighbor {x['ip']} next-hop-self"]
            if x.get("localPref") is not None: conf += [f"  neighbor {x['ip']} route-map LP{x['localPref']} in"]
            if x.get("med") is not None: conf += [f"  neighbor {x['ip']} route-map MED{x['med']} out"]
        conf += [" exit-address-family", "!"]
        if os.environ.get("BGP_RENDER") == "cli":   # bgpd's config comes only from the device CLI: the model -> FRR rendering
            sf = f"{self.tmp}/spec.json"; Path(sf).write_text(json.dumps(self.spec))
            out = subprocess.run(["node", str(ROOT / "cli/bin/opr-cli.mjs"), sf, n["name"], "--render", "frr"], capture_output=True, text=True, check=True).stdout
            # addresses, routes and "end" belong to the namespace setup, not to bgpd's own config
            conf = [l for l in out.splitlines() if not l.strip().startswith(("ip address", "ipv6 address", "ip route", "ipv6 route", "end", "shutdown")) and l.strip()]
            assert any(l.strip() == f"router bgp {b['asn']}" for l in conf), f"{n['name']}: the rendering has no router bgp:\n{out}"
        process = conf.index(next(line for line in conf if line.strip() == f"router bgp {b['asn']}"))
        last = max(i for i, line in enumerate(conf) if i > process and line.startswith(" neighbor "))
        conf[last + 1:last + 1] = [f" neighbor {x['ip']} shutdown" for x in b["neighbors"]]
        conf[:0] = [f"log file {rd}/commands.log debugging", "log timestamp precision 6", "log commands", "debug bgp neighbor-events", "!"]
        Path(f"{d}/bgpd.conf").write_text("\n".join(conf) + "\n")
        Path(f"{d}/zebra.conf").write_text(f"hostname {n['name']}\n")
        shutil.chown(d, "frr", "frr")
        for f in os.listdir(d): shutil.chown(f"{d}/{f}", "frr", "frr"); os.chmod(f"{d}/{f}", 0o666)
        os.chmod(d, 0o777)
        os.makedirs("/run/frr", exist_ok=True); shutil.chown("/run/frr", "frr", "frr"); os.chmod("/run/frr", 0o775)
        os.makedirs(rd, exist_ok=True)
        shutil.chown(rd, "frr", "frr"); os.chmod(rd, 0o775)
        return rd

    def vtysh(self, name, *args):
        r = subprocess.run(["ip", "netns", "exec", self.ns[name], "vtysh", "--vty_socket", self.frr[name], *args], capture_output=True, text=True)
        if r.returncode:
            logs = "".join(f"\n--- {f}\n" + Path(f"{self.tmp}/{f}").read_text()[-1500:] for f in sorted(os.listdir(self.tmp)) if f.endswith(".log"))
            raise RuntimeError(f"vtysh {args!r} failed ({r.returncode}) on {name}: {r.stderr[-1500:]}{r.stdout[-500:]}\n{logs}")
        return r.stdout

    def state(self, name):
        """What bgpd says, in the engine's terms."""
        raw = os.environ.get("BGP_RAW")   # a file to append the raw vtysh JSON to (for developing the parsers)
        nb = json.loads(self.vtysh(name, "-c", "show bgp neighbors json") or "{}")
        tb = json.loads(self.vtysh(name, "-c", "show bgp ipv4 unicast json") or "{}")
        if raw: print(f"=== {name} neighbors", json.dumps(nb, indent=1), f"=== {name} table", json.dumps(tb, indent=1), file=open(raw, "a"))
        return {"neighbors": parse_neighbors(nb), "routes": parse_table(tb), "fib": self.fib(name)}

    def fib(self, name):
        out = []
        for r in json.loads(l3.nsx(self.ns[name], "ip", "-j", "route", "show")):
            if r.get("protocol") not in ("bgp", "186"): continue
            via = r.get("nexthops") or [r]
            out.append({"network": r["dst"], "gw": via[0].get("gateway"), "iface": via[0].get("dev")})
        return sorted(out, key=lambda r: (ip2int(r["network"].split("/")[0]), r["network"]))

    def link(self, ref, up):
        node, ifn = ref.split(":")
        l3.sh("ip", "-n", self.ns[node], "link", "set", ifn, "up" if up else "down")

    def close(self):
        for _, _, p in self.caps: p.kill()
        super().close()
        for d in self.frr.values(): shutil.rmtree(d, ignore_errors=True)

    def packets(self):
        for _, _, p in self.caps: p.terminate()
        for _, _, p in self.caps: p.wait()
        out = []
        for cable, f, _ in self.caps: out += [{**pkt, "cable": cable, "t": pkt["t"] - self.epoch} for pkt in read_pcap(f)]
        return sorted(out, key=lambda p: p["t"])


def parse_neighbors(js):
    out = []
    for ip, v in js.items():
        up = v.get("bgpState") == "Established"
        out.append({"ip": ip, "remoteAs": v.get("remoteAs"), "up": up, "routerId": v.get("remoteRouterId") if up else None})
    return sorted(out, key=lambda n: ip2int(n["ip"]))


def activation_times(path, peers, epoch):
    starts = {}
    for line in path.read_text().splitlines():
        match = re.match(r"^(\d{4}/\d\d/\d\d \d\d:\d\d:\d\d\.\d+).* (\S+) went from Idle to Connect\s*$", line)
        if match:
            timestamp, ip = match.groups()
            if ip in starts: continue   # later Idle to Connect transitions are retries after a session ended
            starts[ip] = datetime.strptime(timestamp, "%Y/%m/%d %H:%M:%S.%f").timestamp() - epoch
    if starts.keys() != peers or any(t < 0 for t in starts.values()):
        raise RuntimeError(f"{path}: expected activation times for {sorted(peers)}, got {starts}")
    return starts


def parse_table(js):
    out = []
    for prefix, paths in (js.get("routes") or {}).items():
        for p in paths:
            best = p.get("bestpath"); best = best.get("overall", False) if isinstance(best, dict) else bool(best)
            nh = (p.get("nexthops") or [{}])[0].get("ip", "0.0.0.0")
            path = p.get("path", ""); path = " ".join(str(x) for x in path) if isinstance(path, list) else str(path)
            out.append({"prefix": prefix, "from": (lambda q: "local" if q in (None, "", "(unspec)") else q)(p.get("peerId")),   # bgpd names a locally originated path "(unspec)"
                         "best": best, "valid": bool(p.get("valid", False)), "nextHop": nh,
                        "asPath": path, "origin": str(p.get("origin", "IGP")).lower().replace("incomplete", "incomplete"), "localPref": p.get("locPrf", 100), "med": p.get("metric", 0)})
    return sorted(out, key=lambda r: (ip2int(r["prefix"].split("/")[0]), r["prefix"], r["from"]))


def read_pcap(path):
    data = Path(path).read_bytes() if Path(path).exists() else b""
    if len(data) < 24: return []
    magic = struct.unpack("<I", data[:4])[0]
    e, scale = ("<", 1e-6) if magic in (0xa1b2c3d4, 0xa1b23c4d) else (">", 1e-6)
    if magic in (0xa1b23c4d, 0x4d3cb2a1): scale = 1e-9
    off, out = 24, []
    while off + 16 <= len(data):
        sec, frac, incl, _ = struct.unpack(e + "IIII", data[off:off + 16]); off += 16
        frame = data[off:off + incl]; off += incl
        if len(frame) < 14 or frame[12:14] != b"\x08\x00": continue
        ip = frame[14:]; ihl = (ip[0] & 15) * 4
        if ip[9] != 6: continue
        tcp = ip[ihl:]; payload = tcp[(tcp[12] >> 4) * 4:]
        t = sec + frac * scale; src, dst = ip4(ip[12:16]), ip4(ip[16:20])
        while len(payload) >= 19 and payload[:16] == b"\xff" * 16:
            ln = struct.unpack("!H", payload[16:18])[0]
            if ln < 19 or ln > len(payload): break
            body, typ = payload[19:ln], MSG.get(payload[18], payload[18])
            pk = {"t": t, "src": src, "dst": dst, "type": typ}
            if typ == "open": pk.update({"as": struct.unpack("!H", body[1:3])[0], "hold": struct.unpack("!H", body[3:5])[0], "routerId": ip4(body[5:9])})
            if typ == "update": pk.update(parse_update(body))
            if typ == "notification" and len(body) >= 2: pk.update({"code": body[0], "sub": body[1]})
            out.append(pk); payload = payload[ln:]
    return out


def prefixes(b):
    out = []
    while b:
        n = b[0]; k = (n + 7) // 8; out.append(ip4((b[1:1 + k] + b"\0" * 4)[:4]) + f"/{n}"); b = b[1 + k:]
    return out


def parse_update(b):
    wl = struct.unpack("!H", b[:2])[0]; wd = prefixes(b[2:2 + wl]); b = b[2 + wl:]
    al = struct.unpack("!H", b[:2])[0]; attrs, nlri = b[2:2 + al], prefixes(b[2 + al:])
    pk = {"withdrawn": sorted(wd), "nlri": sorted(nlri)}
    while attrs:
        fl, code = attrs[0], attrs[1]
        if fl & 0x10: ln = struct.unpack("!H", attrs[2:4])[0]; v = attrs[4:4 + ln]; attrs = attrs[4 + ln:]
        else: ln = attrs[2]; v = attrs[3:3 + ln]; attrs = attrs[3 + ln:]
        if code == 1: pk["origin"] = ORIGINS.get(v[0], v[0])
        elif code == 2:
            asp = []
            while v:
                cnt = v[1]; w = 4 if len(v) - 2 >= 4 * cnt else 2      # 4-byte AS numbers when negotiated (bgpd offers them), else 2-byte
                asp += [int.from_bytes(v[2 + w * i:2 + w * (i + 1)], "big") for i in range(cnt)]; v = v[2 + w * cnt:]
            pk["asPath"] = " ".join(map(str, asp))
        elif code == 3: pk["nextHop"] = ip4(v)
        elif code == 5: pk["localPref"] = int.from_bytes(v[:4], "big")   # only on iBGP sessions
    return pk


def kernel_run(name):
    spec = json.loads(netfile(name).read_text()); steps = json.loads((HERE / f"{name}.steps.json").read_text())
    k = BgpNet(spec); out = []; clock = 0.0
    try:
        for s in steps:
            if "wait" in s:
                clock += s["wait"]; time.sleep(max(0.0, clock - k.elapsed()))
            elif "linkDown" in s or "linkUp" in s:
                up = "linkUp" in s
                link = s["linkUp" if up else "linkDown"]
                k.link(link, up)
                out.append({"t": k.elapsed(), "link": link})
                clock = out[-1]["t"]
            elif "ping" in s:
                k.flush()
                start = k.elapsed()
                r = k.act({"do": "ping", "src": s["ping"][0], "dst": s["ping"][1], "timeout": 2})
                clock = k.elapsed()
                out.append({"t": clock, "start": start, "ping": s["ping"], "result": r})
            elif "snapshot" in s:
                out.append({"t": k.elapsed(), "snapshot": s["snapshot"], "routers": {n["name"]: k.state(n["name"]) for n in spec["nodes"] if n.get("bgp")}})
        packets = k.packets()
        starts = k.starts()
        if os.environ.get("BGP_RAW"): print(f"=== {name} packets", json.dumps([p for p in packets if p["type"] != "keepalive"]), file=open(os.environ["BGP_RAW"], "a"))
    finally:
        k.close()
    return {"steps": out, "packets": packets, "starts": starts}


def inner():
    l3.sh("mount", "-t", "tmpfs", "none", "/run")
    print(json.dumps({name: kernel_run(name) for name in sys.argv[2:] or SPECS}))


def phases(run):
    """Per snapshot: (snapshot, packets since the previous snapshot, packets before it and at it)."""
    snaps = [s for s in run["steps"] if "snapshot" in s]
    out, prev, pk = [], 0, run["packets"]
    for s in snaps:
        n = s["packets"] if "packets" in s else sum(1 for p in pk if p["t"] <= s["t"])
        out.append((s, pk[prev:n], pk[:n])); prev = n
    return out


def told(pkts):
    """What every router has told every neighbor, as the neighbor sees it: per cable direction, prefix -> (AS path, next hop, origin, LOCAL_PREF on iBGP) of the last announcement not withdrawn since."""
    t = {}
    for p in pkts:
        if p["type"] != "update": continue
        d = t.setdefault(p["cable"], {})
        for x in p["withdrawn"]: d.pop(x, None)
        for x in p["nlri"]: d[x] = [p.get("asPath"), p.get("nextHop"), p.get("origin"), p.get("localPref")]
    return {c: v for c, v in sorted(t.items()) if v}


def opens(pkts):
    last = {}
    for p in pkts:
        if p["type"] == "open": last[p["cable"]] = [p["as"], p["hold"], p["routerId"]]
    return last


def kinds(win):
    t = {}
    for p in win:
        if p["type"] != "keepalive": t.setdefault(p["cable"], set()).add(p["type"])   # KEEPALIVE is checked by keepalive_problems()
    return {c: sorted(v, key=str) for c, v in sorted(t.items())}


def counts(win):
    """How many OPEN and NOTIFICATION messages crossed each cable direction (one per session event, so exact)."""
    t = {}
    for p in win:
        if p["type"] in ("open", "notification"): c = t.setdefault(p["cable"], {}); c[p["type"]] = c.get(p["type"], 0) + 1
    return {c: v for c, v in sorted(t.items())}


def updates(win):
    """UPDATEs per cable direction: how many there are, how many End-of-RIB markers (the empty UPDATE), and for every prefix the sequence
    of its announcements (AS path, next hop, origin, LOCAL_PREF) and withdrawals. The order of UPDATEs for different prefixes is not
    compared: it is the order in which bgpd, a router away, processed two announcements that its timers (50 ms work queue, 1 s start
    delay) put a few milliseconds apart, a race that is not part of the protocol. What each prefix went through, in order, is."""
    t = {}
    for p in win:
        if p["type"] != "update": continue
        d = t.setdefault(p["cable"], {"updates": 0, "end of RIB": 0, "prefixes": {}})
        d["updates"] += 1
        if not p["nlri"] and not p["withdrawn"]: d["end of RIB"] += 1
        for x in p["withdrawn"]: d["prefixes"].setdefault(x, []).append("withdrawn")
        for x in p["nlri"]: d["prefixes"].setdefault(x, []).append([p.get("asPath"), p.get("nextHop"), p.get("origin"), p.get("localPref")])
    return {c: v for c, v in sorted(t.items())}


def timers_of(spec):
    """Per router, the keepalive interval and hold time it is configured with (a neighbor's own timers win over the router's)."""
    out = {}
    for n in spec["nodes"]:
        b = n.get("bgp")
        if not b: continue
        base = {"keepalive": None, "hold": 180, **b.get("timers", {})}
        ts = [{**base, **x.get("timers", {})} for x in b["neighbors"]]
        out[n["name"]] = [(t["keepalive"] if t["keepalive"] is not None else t["hold"] // 3, t["hold"]) for t in ts]
    return out


def keepalive_problems(win, side, timers, link_times, allowed=()):
    """KEEPALIVE is not compared by count: bgpd's keepalive thread wakes a few milliseconds off its deadline under Docker, so counts in a window differ by one at the edges.
    What is checked per cable direction in this window: no hold-timer-expired NOTIFICATION (except `allowed` packets); on the engine side every gap between
    consecutive KEEPALIVEs equals the configured keepalive interval; on the Linux side every gap is shorter than the hold time. Gaps that span a cable cut or
    restore, or a session start (an OPEN or NOTIFICATION on the cable pair), are not gaps of an up session and are skipped."""
    bad = []
    for p in win:
        if p["type"] == "notification" and p.get("code") == 4 and p not in allowed: bad.append(["hold timer expired", p["cable"], round(p["t"], 3)])
    last, skip = {}, {}
    for p in win:
        a, _, b = p["cable"].partition(">")
        if p["type"] in ("open", "notification"):
            for c in (p["cable"], f"{b}>{a}"): last.pop(c, None); skip[c] = 2   # the first KEEPALIVE after a session start answers the OPEN, and the gap to the second starts a timer: neither gap is measured
            continue
        if p["type"] != "keepalive": continue
        c = p["cable"]
        if skip.get(c): skip[c] -= 1; last[c] = p.get("sent", p["t"]); continue
        if c in last and not any(last[c] < t <= p["t"] for t in link_times(a, b)):
            gap = p.get("sent", p["t"]) - last[c]
            sender = timers.get(a.split(":")[0]) or set().union(*timers.values())   # a router that only forwards a multihop session: any session's timers
            ks = sorted({k for k, _ in sender}); hs = sorted({h for _, h in sender})
            if side == "engine" and round(gap, 3) not in ks: bad.append(["keepalive gap", c, round(last[c], 3), round(gap, 3), ks])
            if side == "linux" and gap >= min(hs): bad.append(["keepalive gap not below hold", c, round(last[c], 3), round(gap, 3), hs])
        last[c] = p.get("sent", p["t"])
    return bad


def up_text(r): return ", ".join(f'{n["ip"]} {"Established" if n["up"] else "down"}' for n in r["neighbors"]) or "no neighbors"


def compare(name, eng, kr):
    rows, detail = [], {}
    # the engine and Linux must have run the same steps: zip() alone would hide a missing snapshot or ping
    for what, e, k in (("snapshots", [s for s in eng["steps"] if "snapshot" in s], [s for s in kr["steps"] if "snapshot" in s]),
                       ("pings", [s for s in eng["steps"] if "ping" in s], [s for s in kr["steps"] if "ping" in s])):
        if len(e) != len(k):
            rows.append((name, what, f"engine {len(e)}, Linux {len(k)}", "same number of steps", "✗")); detail[f"{name}: {what}"] = {"engine": len(e), "linux": len(k)}
    if detail: return rows, detail
    tm = timers_of(json.loads(netfile(name).read_text())); prev_t = 0.0
    for (es, ewin, eupto), (ks, kwin, kupto) in zip(phases(eng), phases(kr)):
        cuts = lambda a, b: [x["t"] for x in kr["steps"] if x.get("link") in (a, b)]
        allowed = []
        if name == "bgp-ibgp" and ks["snapshot"] == "cable restored":
            # bgpd may send one hold-expired NOTIFICATION that was queued during the cut when the cable returns (kernel TCP timing decides); the engine sends none
            ups = [x["t"] for x in kr["steps"] if x.get("link") and x["t"] > prev_t and x["t"] <= ks["t"]]
            allowed = [p for p in kwin if p["type"] == "notification" and (p.get("code"), p.get("sub")) == (4, 0) and ups and abs(p["t"] - ups[0]) < 0.5
                       and any(x.get("link") in p["cable"].split(">") for x in kr["steps"])]
            if len(allowed) != 1: allowed = []
        kwin_cmp = [p for p in kwin if p not in allowed]; prev_t = ks["t"]
        kproblems = keepalive_problems(ewin, "engine", tm, cuts) + keepalive_problems(kwin, "linux", tm, cuts, allowed)
        checks = {}
        for part in ("neighbors", "routes", "fib"): checks[part] = all(es["routers"][r][part] == ks["routers"][r][part] for r in es["routers"])
        checks["announced to every neighbor"] = told(eupto) == told(kupto)
        checks["OPEN on every cable"] = opens(eupto) == opens(kupto)
        checks["message types on every cable"] = kinds(ewin) == kinds(kwin_cmp)
        checks["OPEN and NOTIFICATION counts"] = counts(ewin) == counts(kwin_cmp)
        checks["UPDATEs and End-of-RIB per prefix on every cable"] = updates(ewin) == updates(kwin_cmp)
        checks["KEEPALIVE timing"] = not kproblems
        ok = all(v is not False for v in checks.values())
        rows.append((name, es["snapshot"], "; ".join(f"{r}: {up_text(v)}" for r, v in es["routers"].items()),
                     ", ".join(f'{c} {"–" if v is None else "✓" if v else "✗"}' for c, v in checks.items()), "✓" if ok else "✗"))
        if not ok:
            d = {}
            for part in ("neighbors", "routes", "fib"):
                if not checks[part]: d[part] = {r: {"engine": es["routers"][r][part], "linux": ks["routers"][r][part]} for r in es["routers"] if es["routers"][r][part] != ks["routers"][r][part]}
            if not checks["announced to every neighbor"]:
                et, kt = told(eupto), told(kupto)
                d["announced"] = {c: {"engine": et.get(c), "linux": kt.get(c)} for c in sorted(set(et) | set(kt)) if et.get(c) != kt.get(c)}
            if not checks["OPEN on every cable"]:
                eo, ko = opens(eupto), opens(kupto)
                d["open"] = {c: {"engine": eo.get(c), "linux": ko.get(c)} for c in sorted(set(eo) | set(ko)) if eo.get(c) != ko.get(c)}
            if not checks["message types on every cable"]:
                et, kt = kinds(ewin), kinds(kwin_cmp)
                trace = lambda win, c: [[round(p["t"] - win[0]["t"], 1), p["type"], p.get("nlri"), p.get("withdrawn"), p.get("code"), p.get("sub")] for p in win if p["cable"] == c and p["type"] != "keepalive"][:10]
                d["message types"] = {c: {"engine": et.get(c), "linux": kt.get(c), "engine trace": trace(ewin, c), "linux trace": trace(kwin, c)} for c in sorted(set(et) | set(kt)) if et.get(c) != kt.get(c)}
            if not checks["OPEN and NOTIFICATION counts"] or not checks["UPDATEs and End-of-RIB per prefix on every cable"]:
                ec_, kc_ = counts(ewin), counts(kwin_cmp)
                d["counts"] = {c: {"engine": ec_.get(c), "linux": kc_.get(c)} for c in sorted(set(ec_) | set(kc_)) if ec_.get(c) != kc_.get(c)}
                # both directions of the cable pair, every message but KEEPALIVE, with its time in the window: shows who opened which TCP connection first
                tr = lambda win: sorted([[round(q["t"] - win[0]["t"], 3), q["cable"], q["type"], q.get("code"), q.get("sub")] for q in win if q["type"] != "keepalive"], key=str)[:30]
                d["counts trace"] = {"engine": tr(ewin), "linux": tr(kwin)}
            if not checks["UPDATEs and End-of-RIB per prefix on every cable"]:
                # every UPDATE with its time, to see the hop-by-hop timing of a path (diagnostic only; the comparison above is unchanged)
                hops = lambda win: [[round(q["t"] - win[0]["t"], 3), q["cable"], q.get("nlri"), q.get("withdrawn"), q.get("asPath")] for q in win if q["type"] == "update" and (q.get("nlri") or q.get("withdrawn"))][:80]
                d["update hops"] = {"engine": hops(ewin), "linux": hops(kwin)}
                eu, ku = updates(ewin), updates(kwin_cmp)
                d["updates"] = {c: {"engine": eu.get(c), "linux": ku.get(c)} for c in sorted(set(eu) | set(ku)) if eu.get(c) != ku.get(c)}
            if not checks["KEEPALIVE timing"]:
                d["keepalive problems"] = kproblems
            detail[f'{name}: {es["snapshot"]}'] = d
    for ep_, kp_ in zip([s for s in eng["steps"] if "ping" in s], [s for s in kr["steps"] if "ping" in s]):
        e, k = l3.comparable(ep_["result"]), l3.comparable(kp_["result"]); ok = e == k
        what = f'ping {ep_["ping"][0]} → {ep_["ping"][1]} at {ep_["t"]:.0f} s'
        rows.append((name, what, ("ok" if e.get("ok") else e.get("error", "?")) + (f' from {e["from"]}' if e.get("from") else ""), "result", "✓" if ok else "✗"))
        if not ok: detail[f"{name}: {what}"] = {"engine": e, "linux": k}
    return rows, detail


def update_order(run):
    """Diagnostic only (never compared): per snapshot and cable, the prefixes of the UPDATEs in the order they were sent."""
    out = {}
    for sn, win, _ in phases(run):
        for c in sorted({p["cable"] for p in win if p["type"] == "update"}):
            out.setdefault(sn["snapshot"], {})[c] = [" ".join(p["nlri"]) or ("withdraw " + " ".join(p["withdrawn"]) if p["withdrawn"] else "End-of-RIB") for p in win if p["type"] == "update" and p["cable"] == c]
    return out


def main():
    need = ["unshare", "ip", "tcpdump", "vtysh", f"{FRR}/bgpd", f"{FRR}/zebra"]
    if os.geteuid() != 0 or not all(shutil.which(x) or os.path.exists(x) for x in need):
        msg = "Needs root, unshare, iproute2, tcpdump and FRRouting (zebra, bgpd, vtysh)."
        if os.environ.get("GITHUB_ACTIONS"): print(msg + " Missing on the runner: failing.", file=sys.stderr); return 1
        print(msg + " Skipping."); return 0
    names = sys.argv[1:] or SPECS
    res = subprocess.run(["unshare", "-n", "-m", sys.executable, __file__, "--inner", *names], capture_output=True, text=True, timeout=1800)
    for ln in res.stderr.splitlines():
        if ln.startswith("BGP activation times:"): print(ln)
    try: kern = json.loads(res.stdout)
    except ValueError:
        print(f"inner run exit {res.returncode}, stdout {len(res.stdout)} bytes; stderr (last 4000):\n{res.stderr[-4000:]}", file=sys.stderr); return 1
    rows, detail = [], {}
    for name in names:
        kr = kern[name]
        replay = {"starts": kr["starts"], "steps": [
            {key: step[key] for key in ("t", "start", "snapshot", "ping", "link") if key in step}
            for step in kr["steps"]
        ]}
        with tempfile.NamedTemporaryFile(mode="w", suffix=".json") as replay_file:
            json.dump(replay, replay_file)
            replay_file.flush()
            eng = json.loads(l3.sh("node", str(ROOT / "engine" / "tools" / "run_bgp.mjs"),
                                   str(netfile(name)), str(HERE / f"{name}.steps.json"), replay_file.name))
        nrows, ndetail = compare(name, eng, kern[name])
        print(f"UPDATE order {name} (diagnostic, not compared): " + json.dumps({"linux": update_order(kern[name]), "engine": update_order(eng)}, separators=(",", ":")))
        rows += nrows; detail.update(ndetail)
    md = ["| Network | Snapshot | Engine sessions (same in bgpd?) | Checks | Match |", "|---|---|---|---|---|"]
    md += [f"| {a} | {b} | {c} | {d} | {e} |" for a, b, c, d, e in rows]
    (HERE / "results.md").write_text("\n".join(md) + "\n")
    (HERE / "mismatches.json").write_text(json.dumps(detail, indent=1))
    print("\n".join(md))
    chunk, part = [], 0
    for row in md + [None]:
        if row is None or sum(len(x) + 1 for x in chunk) + len(row) > 3000:
            if chunk: part += 1; l3.gh_note("notice", f"BGP results {part}", "\n".join(chunk))
            chunk = []
        if row is not None: chunk.append(row)
    if detail: print(json.dumps(detail, separators=(",", ":"))[:200000]); l3.gh_note("error", "BGP engine vs bgpd mismatch", json.dumps(detail))
    return 0 if not detail else 1


if __name__ == "__main__":
    if sys.argv[1:2] == ["--inner"]: inner()
    else:
        try: sys.exit(main())
        except (subprocess.CalledProcessError, RuntimeError) as e:
            l3.gh_note("error", "BGP validation crashed", f"{e}\nstdout: {(getattr(e, 'stdout', '') or '')[-3000:]}\nstderr: {(getattr(e, 'stderr', '') or '')[-6000:]}")
            print((getattr(e, 'stderr', '') or str(e))[-6000:], file=sys.stderr)
            raise
