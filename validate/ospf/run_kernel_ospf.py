#!/usr/bin/env python3
"""OSPFv2: the engine vs FRRouting ospfd in Linux namespaces: neighbor states, DR/BDR, routing tables and packets.

    sudo python3 validate/ospf/run_kernel_ospf.py        # on a Mac: validate/docker/run.sh ospf

Builds each spec from network namespaces like validate/l3 (it reuses that harness). Every router with an `ospf`
key runs its own zebra + ospfd (FRRouting), configured from the spec: router ID, `network … area 0`, and per
interface the network type, cost, hello and dead interval and priority (the engine's defaults, written out, when the
spec says nothing). tcpdump records every OSPF packet sent out of every interface. The same steps (waits, cable
cuts, pings) run in the engine (engine/tools/run_ospf.mjs).

Compared at every snapshot, for every router:
  - the neighbors: router ID, address, interface, state and role (`Full/DR`, `2-Way/DROther`, `Full/-`);
  - the interfaces: state, DR and BDR address, cost, priority;
  - the routes ospfd put in the kernel: prefix, next hop, interface and metric (= the OSPF cost);
  - the link state database: which LSAs exist (type, ID, advertising router) and what the router and network LSAs say
    (links with type, ID, data and metric; attached routers), not sequence numbers, ages or checksums;
  - the last Hello from every router on every cable: source, destination, TTL, router ID, mask, intervals, options,
    priority, DR, BDR and neighbor list;
  - which packet types crossed every cable direction since the previous snapshot (Hello, Database Description, Link
    State Request/Update/Acknowledgment), and how many Hellos;
  - ping results at the steps that ask for one.
Not compared: exact times and the counts of every type but Hello (FRR delays acknowledgments and LSA origination
by timers that are only roughly the engine's); LSA sequence numbers, ages and checksums.
"""
import json, os, re, shutil, struct, subprocess, sys, tempfile, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT / "validate" / "l3"))
import run_kernel_l3 as l3  # noqa: E402

SPECS = ["ospf-equal", "ospf-stub", "ospf-p2p", "ospf-defaultcost", "ospf-timers", "ospf-lan", "ospf-priority", "ospf-mixed", "ospf-areas", "ospf-redist", "ospf-ranges", "ospf-svi", "ospf-big", "ospf-loopback"]
FRR = "/usr/lib/frr"
DEFAULTS = {"type": "broadcast", "priority": 1, "cost": 10, "hello": 10, "retransmit": 5}
PTYPES = {1: "hello", 2: "dd", 3: "lsr", 4: "lsu", 5: "ack"}


def netfile(name): return HERE / f"{name}.net"      # .net, not .json: see README (the CLI round-trip test reads every *.json spec)


class OspfNet(l3.KernelNet):
    # ospfd treats a dummy as a LAN port. For Loopback0 the namespace's own lo is renamed instead: it keeps the IFF_LOOPBACK flag,
    # so ospfd gives it the type and state of a loopback, as a router does.
    true_loopback = True

    def __init__(self, spec, later=()):
        super().__init__(spec)
        # `later`: "node:Loopback0" references that a step gives an address while ospfd runs; lo is renamed before ospfd starts
        for name in sorted({r.split(":")[0] for r in later}): self.rename_lo(name)
        self.tmp = tempfile.mkdtemp(); os.chmod(self.tmp, 0o755); self.caps = []; self.frr = {}
        for (node, ifn), peer in sorted(self.ifmap.items()):
            f = f"{self.tmp}/{node}-{ifn}.pcap"
            p = subprocess.Popen(["ip", "netns", "exec", self.ns[node], "tcpdump", "--immediate-mode", "-i", ifn, "-Q", "out", "-U", "-n", "-s", "0",
                                  "-Z", "root", "-w", f, "ip proto 89"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            self.caps.append((f"{node}:{ifn}>{peer}", f, p))
        time.sleep(1.5)
        routers = [n for n in spec["nodes"] if n.get("ospf")]
        for n in routers: self.frr[n["name"]] = self.write_conf(n)
        for n in routers:
            d = self.frr[n["name"]]; c = self.conf_dir(n["name"])
            self.procs.append(subprocess.Popen(["ip", "netns", "exec", self.ns[n["name"]], f"{FRR}/zebra", "-f", f"{c}/zebra.conf", "-i", f"{d}/zebra.pid",
                                                "-z", f"{d}/zserv.api", "--vty_socket", d, "-P", "0"],
                                               stdout=open(f"{self.tmp}/zebra-{n['name']}.log", "w"), stderr=subprocess.STDOUT))
        time.sleep(2)
        for n in routers:
            d = self.frr[n["name"]]
            self.procs.append(subprocess.Popen(["ip", "netns", "exec", self.ns[n["name"]], f"{FRR}/ospfd", "-i", f"{d}/ospfd.pid",
                                                "-z", f"{d}/zserv.api", "--vty_socket", d, "-P", "0"],
                                               stdout=open(f"{self.tmp}/ospfd-{n['name']}.log", "w"), stderr=subprocess.STDOUT))
        time.sleep(1)
        for n in routers:   # load the config through vtysh (ospfd has no -f in newer FRR)
            d = self.frr[n["name"]]; c = self.conf_dir(n["name"])
            r = subprocess.run(["ip", "netns", "exec", self.ns[n["name"]], "vtysh", "--vty_socket", d, "-f", f"{c}/ospfd.conf"], capture_output=True, text=True)
            if r.returncode: raise RuntimeError(f"vtysh -f failed on {n['name']}: {r.stdout[-800:]}{r.stderr[-800:]}")
        for n in routers:   # diagnostics only: timestamped LSA debug log of each ospfd (read at the end, never compared); a failure here is ignored
            try:
                subprocess.run(["ip", "netns", "exec", self.ns[n["name"]], "vtysh", "--vty_socket", self.frr[n["name"]], "-c", "configure terminal",
                                "-c", f"log file {self.frr[n['name']]}/ospfd-debug.log debugging", "-c", "log timestamp precision 3",
                                "-c", "debug ospf lsa generate", "-c", "debug ospf lsa flooding", "-c", "debug ospf lsa refresh", "-c", "debug ospf ism events", "-c", "debug ospf nsm events", "-c", "debug ospf event", "-c", "debug ospf lsa install", "-c", "debug ospf packet ls-update send detail", "-c", "debug ospf packet ls-update recv detail", "-c", "debug ospf packet ls-ack send detail", "-c", "debug ospf packet ls-ack recv detail"], capture_output=True, text=True, timeout=20)
            except Exception: pass
        self.t0 = time.time()

    def debug_log(self, name):
        """The ospfd LSA debug lines about origination and MaxAge/flush/removal, with the time in seconds after t0 (diagnostics only)."""
        out = []
        try:
            for ln in Path(f"{self.frr[name]}/ospfd-debug.log").read_text(errors="replace").splitlines():
                m = re.match(r"(\d{4})/(\d\d)/(\d\d) (\d\d):(\d\d):(\d\d)(?:\.(\d+))?", ln)
                if not m or not re.search(r"max.?age|flush|remov|originat|generat|refresh|delete|ISM|NSM|ABR task|self-originated|schedul|install|ls.?upd|ls.?ack|LS Update|LS Ack|Link State|Type: 3|summary", ln, re.I) or re.search(r"refresh_walker|initial seqence|refresher_register|added to index|HelloReceived|2-WayReceived", ln): continue
                t = time.mktime(tuple(int(x) for x in m.groups()[:6]) + (0, 0, -1)) + float("0." + (m.group(7) or "0")) - self.t0
                out.append(f"{t:.3f} {ln[m.end():].strip()}")
        except Exception as e: out.append(f"(no debug log: {e!r})")
        return out[:6000]

    def conf_dir(self, name): return f"{self.tmp}/frr-{name}"

    def write_conf(self, n):
        """Config files go in a temp dir; every runtime path (pid files, zserv.api, vty sockets) goes in a per-router dir
        under /run/frr, the only place a host AppArmor profile confining the FRR daemons lets them write. Returns the latter."""
        d = self.conf_dir(n["name"]); os.makedirs(d)
        if os.environ.get("OSPF_RENDER") == "cli":   # ospfd's config comes only from the device CLI: the model -> FRR rendering
            sf = f"{self.tmp}/spec.json"; Path(sf).write_text(json.dumps(self.spec))
            out = subprocess.run(["node", str(Path(__file__).resolve().parents[2] / "cli/bin/opr-cli.mjs"), sf, n["name"], "--render", "frr"], capture_output=True, text=True, check=True).stdout
            # addresses, routes and "end" belong to zebra/the namespace setup, not to ospfd's own config
            keep = [l for l in out.splitlines() if not l.strip().startswith(("ip address", "ip route", "bandwidth", "end", "shutdown")) and l.strip()]
            zebra = [f"hostname {n['name']}"]
            for line in out.splitlines():
                if line.startswith("interface "): interface = line
                elif line.startswith(" bandwidth "): zebra.extend([interface, line, "!"])
            # the CLI says `redistribute static`; here the static routes are `ip route` kernel routes to zebra (as in the direct config below)
            keep = [l.replace("redistribute static", "redistribute kernel") for l in keep]
            Path(f"{d}/ospfd.conf").write_text("\n".join(keep) + "\n")
            Path(f"{d}/zebra.conf").write_text("\n".join(zebra) + "\n")
            return self._finish_conf(n, d)
        o = n["ospf"]; ifc = o.get("interfaces") or {}
        conf = [f"hostname {n['name']}"]; zebra = list(conf)
        for ifn in n["ifaces"]:
            # a loopback keeps what ospfd gives it, unless the spec sets its type
            if re.fullmatch(r"Loopback[0-9]+", ifn) and ifn not in ifc: continue
            c = {**DEFAULTS, **({"cost": 1} if re.fullmatch(r"Loopback[0-9]+", ifn) else {}), **ifc.get(ifn, {})}
            hello = c["hello"]; dead = c.get("dead", hello * 4)
            conf += [f"interface {ifn}", f" ip ospf network {'point-to-point' if c['type'] == 'point-to-point' else 'broadcast'}",
                     f" ip ospf hello-interval {hello}", f" ip ospf dead-interval {dead}",
                     f" ip ospf priority {c['priority']}", f" ip ospf retransmit-interval {c['retransmit']}"]
            if not o.get("referenceBandwidth", 100) or "cost" in ifc.get(ifn, {}) or re.fullmatch(r"Loopback[0-9]+", ifn):   # absent: the 100 Mb/s default; 0: a fixed cost
                conf.append(f" ip ospf cost {c['cost']}")
            else:
                bandwidth = n.get("ethernet", {}).get(ifn, {}).get("speed", 1000)
                zebra += [f"interface {ifn}", f" bandwidth {bandwidth}", "!"]
            if c.get("authentication") == "simple":
                conf += [" ip ospf authentication", " ip ospf authentication-key " + c["authenticationKey"]]
            for key, value in c.get("messageDigestKeys", {}).items():
                conf.append(f" ip ospf message-digest-key {key} md5 {value}")
            conf.append("!")
        conf += ["router ospf"]
        if "maximumPaths" in o: conf.append(f" maximum-paths {o['maximumPaths']}")
        for area, settings in o.get("areas", {}).items():
            if settings.get("type") == "stub":
                conf.append(f" area {area} stub" + (" no-summary" if settings.get("noSummary") else ""))
            if settings.get("authentication") == "md5":
                conf.append(f" area {area} authentication message-digest")
        if o.get("referenceBandwidth", 100): conf.append(f" auto-cost reference-bandwidth {o.get('referenceBandwidth', 100)}")
        if o.get("defaultOriginate"):
            conf.append(" default-information originate" + (" always" if o["defaultOriginate"] == "always" else ""))
        if o.get("routerId"): conf += [f" ospf router-id {o['routerId']}"]
        for r in o.get("redistribute", []):   # routes added with `ip route` are "kernel" routes to zebra, which is what the engine calls static
            conf += [f" redistribute {'kernel' if r['source'] == 'static' else r['source']} metric {r.get('metric', 20)} metric-type {r.get('metricType', 2)}"]
        conf += [f" passive-interface {x}" for x in o.get("passive", [])]
        for x in o["networks"]:
            area = "0.0.0.0"
            if isinstance(x, dict): area = area_id(x.get("area", 0)); x = x["network"]
            if "/" not in x and not n["ifaces"].get(x): continue   # named before it has an address
            if "/" not in x: x = str(__import__("ipaddress").ip_interface(n["ifaces"][x]).network)
            conf += [f" network {x} area {area}"]
        for x in o.get("ranges", []):
            conf += [f" area {area_id(x['area'])} range {x['network']}" + (" not-advertise" if x.get("notAdvertise") else "")]
        conf += ["!"]
        Path(f"{d}/ospfd.conf").write_text("\n".join(conf) + "\n")
        Path(f"{d}/zebra.conf").write_text("\n".join(zebra) + "\n")
        return self._finish_conf(n, d)

    def _finish_conf(self, n, d):
        shutil.chown(d, "frr", "frr")   # the daemons run as their usual user "frr"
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
            raise RuntimeError(f"vtysh {cmd!r} failed ({r.returncode}) on {name}: {r.stderr[-1500:]}{r.stdout[-500:]}\n{subprocess.run(['ps', 'aux'], capture_output=True, text=True).stdout[-1500:]}{logs}")
        return r.stdout

    def state(self, name):
        """What ospfd says, in the engine's terms."""
        raw = os.environ.get("OSPF_RAW")   # a file to append the raw vtysh JSON to (for developing the parsers)
        nb = json.loads(self.vty(name, "show ip ospf neighbor json") or "{}")
        ifs = json.loads(self.vty(name, "show ip ospf interface json") or "{}")
        db = {k: json.loads(self.vty(name, f"show ip ospf database {k} json") or "{}") for k in ("router", "network", "summary", "asbr-summary", "external")}
        if raw: print(f"=== {name} neighbor", json.dumps(nb, indent=1), f"=== {name} interface", json.dumps(ifs, indent=1), f"=== {name} database", json.dumps(db, indent=1), file=open(raw, "a"))
        dbg = {"kernel": [f'{r.get("dst")} via {r.get("gateway")} dev {r.get("dev")} proto {r.get("protocol")}' for r in json.loads(l3.nsx(self.ns[name], "ip", "-j", "route", "show"))],
               "zebra": {pfx: [f'{r.get("protocol")}{" selected" if r.get("selected") else ""} {[(n.get("ip"), n.get("interfaceName"), "active" if n.get("active") else "inactive") for n in r.get("nexthops", [])]}' for r in rs]
                         for pfx, rs in json.loads(self.vty(name, "show ip route json") or "{}").items()}}   # not compared: what zebra and the kernel hold, for reading a mismatch
        ext = db["external"].get("asExternalLinkStates", []); ext = ext.get("lsas", []) if isinstance(ext, dict) else ext
        dbg["external"] = [[x.get("linkStateId"), x.get("advertisingRouter"), x.get("lsaAge"), x.get("lsaSeqNumber"), x.get("metric")] for x in ext]   # age and sequence number: is it a leftover?
        def aged(x, kind=""):   # every flushed (MaxAge) LSA ospfd still holds: not compared, for reading a mismatch
            if isinstance(x, dict):
                if x.get("lsaAge", 0) >= 3600: yield f'{kind}:{x.get("linkStateId")}/{x.get("advertisingRouter")}#{x.get("lsaSeqNumber")}'
                for k, v in x.items(): yield from aged(v, k if k in db else kind)
            elif isinstance(x, list):
                for v in x: yield from aged(v, kind)
        dbg["maxage"] = sorted(set(aged(db)))
        def lsas(x, kind=""):   # every LSA with its age and sequence number: origination time = snapshot time - age (diagnostics only)
            if isinstance(x, dict):
                if "lsaAge" in x: yield [kind, x.get("linkStateId"), x.get("advertisingRouter"), x.get("lsaAge"), x.get("lsaSeqNumber")]
                for k, v in x.items(): yield from lsas(v, k if k in db else kind)
            elif isinstance(x, list):
                for v in x: yield from lsas(v, kind)
        dbg["lsas"] = sorted({tuple(v) for v in lsas(db)}, key=str)   # not compared
        return {"neighbors": parse_neighbors(nb), "interfaces": parse_interfaces(ifs), "routes": self.routes(name), "database": parse_database(db), "debug": dbg}

    def routes(self, name):
        """The routes ospfd got into the kernel (`ip route`: next hops) with their OSPF cost (zebra's table: the kernel metric is not the cost)."""
        z = json.loads(self.vty(name, "show ip route ospf json") or "{}")
        if os.environ.get("OSPF_RAW"): print(f"=== {name} zebra", json.dumps(z, indent=1), file=open(os.environ["OSPF_RAW"], "a"))
        cost = {pfx: min(r["metric"] for r in rs if r.get("protocol") == "ospf") for pfx, rs in z.items() if any(r.get("protocol") == "ospf" for r in rs)}
        out = []
        for r in json.loads(l3.nsx(self.ns[name], "ip", "-j", "route", "show")):
            if r.get("protocol") not in ("ospf", "188"): continue
            via = r.get("nexthops") or [r]
            prefix = "0.0.0.0/0" if r["dst"] == "default" else r["dst"] if "/" in r["dst"] else r["dst"] + "/32"   # `ip route` leaves /32 out
            if cost.get(prefix) is None: raise RuntimeError(f"{name}: no OSPF cost in zebra's table for the kernel route {prefix}")
            out.append({"network": prefix, "cost": cost.get(prefix), "via": sorted([{"gw": v.get("gateway"), "iface": v.get("dev")} for v in via], key=lambda v: (v["gw"] or "", v["iface"]))})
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
        for cable, f, _ in self.caps: out += [{**pkt, "cable": cable, "t": pkt["t"] - self.t0} for pkt in read_pcap(f)]
        return sorted(out, key=lambda p: p["t"])


def area_id(a):
    """An area as dotted decimal: 1 -> 0.0.0.1 (the spec takes either)."""
    if isinstance(a, int) or str(a).isdigit(): a = int(a); return ".".join(str((a >> k) & 255) for k in (24, 16, 8, 0))
    return str(a)


def ip2int(s): return struct.unpack("!I", bytes(int(x) for x in s.split(".")))[0]
def ip4(b): return ".".join(str(x) for x in b)


LINK_TYPES = {"another Router (point-to-point)": "p2p", "Stub Network": "stub", "a Transit Network": "transit"}


def parse_neighbors(js):
    out = []
    for rid, lst in js.get("neighbors", js).items():
        for n in (lst if isinstance(lst, list) else [lst]):
            state, _, role = n["nbrState"].partition("/")
            out.append({"routerId": rid, "address": n["address"], "iface": n["ifaceName"].split(":")[0], "state": state, "role": role or "-"})
    return sorted(out, key=lambda n: (n["iface"], ip2int(n["routerId"])))


def parse_interfaces(js):
    out = []
    for name, i in js.get("interfaces", js).items():
        if not i.get("ospfEnabled") or not i.get("ifUp"): continue
        out.append({"iface": name, "state": i["state"], "type": {"POINTOPOINT": "point-to-point", "LOOPBACK": "loopback"}.get(i["networkType"], "broadcast"),
                    "cost": i["cost"], "priority": i["priority"], "dr": i.get("drAddress", "0.0.0.0"), "bdr": i.get("bdrAddress", "0.0.0.0"), "passive": bool(i.get("timerPassiveIface"))})
    return sorted(out, key=lambda i: i["iface"])


def parse_database(js):
    """[{type, area, id, adv, links | maskLen, attached | maskLen, metric}] like the engine's database(): routers by ID, networks by DR address, summaries by prefix."""
    out = []
    for area, lsas in (js["router"].get("routerLinkStates", {}).get("areas", {}) or {}).items():
        for l in lsas or []:
            links = []
            for k in sorted(l["routerLinks"], key=lambda k: int(k[4:])):
                x = l["routerLinks"][k]; t = LINK_TYPES[x["linkType"]]
                links.append({"type": t, "id": {"p2p": x.get("neighborRouterId"), "stub": x.get("networkAddress"), "transit": x.get("designatedRouterAddress")}[t],
                              "data": {"p2p": x.get("routerInterfaceAddress"), "stub": x.get("networkMask"), "transit": x.get("routerInterfaceAddress")}[t], "metric": x["tos0Metric"]})
            if l["lsaAge"] >= 3600: continue   # flushed (MaxAge), waiting for ospfd's 30 s sweep to drop it; the engine drops it at once
            out.append({"type": "router", "area": area, "id": l["linkStateId"], "adv": l["advertisingRouter"], "links": links})
    for area, lsas in (js["network"].get("networkLinkStates", {}).get("areas", {}) or {}).items():
        for l in lsas or []:
            if l["lsaAge"] >= 3600: continue
            out.append({"type": "network", "area": area, "id": l["linkStateId"], "adv": l["advertisingRouter"], "maskLen": ml(l["networkMask"]), "attached": sorted(l["attchedRouters"], key=ip2int)})
    for area, lsas in (js["summary"].get("summaryLinkStates", {}).get("areas", {}) or {}).items():
        for l in lsas or []:
            if l["lsaAge"] >= 3600: continue
            out.append({"type": "summary", "area": area, "id": l["linkStateId"], "adv": l["advertisingRouter"], "maskLen": ml(l["networkMask"]), "metric": l.get("metric", l.get("tos0Metric"))})
    for area, lsas in (js["asbr-summary"].get("asbrSummaryLinkStates", {}).get("areas", {}) or {}).items():
        for l in lsas or []:
            if l["lsaAge"] >= 3600: continue
            out.append({"type": "asbr-summary", "area": area, "id": l["linkStateId"], "adv": l["advertisingRouter"], "maskLen": ml(l["networkMask"]), "metric": l.get("metric", l.get("tos0Metric"))})
    ext = js["external"].get("asExternalLinkStates", [])
    for l in (ext.get("lsas", []) if isinstance(ext, dict) else ext):
        if l["lsaAge"] >= 3600: continue
        mt = str(l.get("metricType", "")); et = 1 if mt.startswith("E1") else 2
        out.append({"type": "external", "area": "-", "id": l["linkStateId"], "adv": l["advertisingRouter"], "maskLen": ml(l["networkMask"]), "metric": l.get("metric"), "eType": et, "fwd": l.get("forwardAddress", "0.0.0.0")})
    return sorted(out, key=db_key)


TYPE_ORDER = {"router": 0, "network": 1, "summary": 2, "asbr-summary": 3, "external": 4}
def db_key(l): return (ip2int(l["area"]) if "." in l["area"] else -1, TYPE_ORDER[l["type"]], ip2int(l["id"]), ip2int(l["adv"]))
def ml(v): return v if isinstance(v, int) else mask_len(v)
def mask_len(m): return sum(bin(int(o)).count("1") for o in m.split("."))


def engine_database(db):
    out = []
    for l in db:
        e = {"type": l["type"], "area": l["area"], "id": l["id"], "adv": l["adv"]}
        if l["type"] == "router": e["links"] = l["links"]
        elif l["type"] == "network": e.update(maskLen=mask_len(l["mask"]), attached=sorted(l["attached"], key=ip2int))
        elif l["type"] == "external": e.update(area="-", maskLen=mask_len(l["mask"]), metric=l["metric"], eType=l["eType"], fwd=l["fwd"])
        else: e.update(maskLen=mask_len(l["mask"]), metric=l["metric"])
        out.append(e)
    return sorted(out, key=db_key)


def canon_router(r, kernel):
    """The comparable form of one router's state: sorted lists, links as sets, no sequence numbers."""
    db = r["database"] if kernel else engine_database(r["database"])
    for l in db:
        if "links" in l: l["links"] = sorted(l["links"], key=lambda x: (x["type"], ip2int(x["id"]), x["data"], x["metric"]))
    return {"neighbors": r["neighbors"], "interfaces": [{k: i[k] for k in ("iface", "state", "type", "cost", "priority", "dr", "bdr", "passive")} for i in sorted(r["interfaces"], key=lambda i: i["iface"])],   # the two sides sort names differently
            "routes": [{"network": x["network"], "cost": x["cost"], "via": x["via"]} for x in r["routes"]], "database": db}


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
        if ip[9] != 89: continue
        o = ip[ihl:]; typ = PTYPES.get(o[1], o[1])
        pk = {"t": sec + frac * scale, "src": ip4(ip[12:16]), "dst": ip4(ip[16:20]), "ttl": ip[8], "type": typ, "routerId": ip4(o[4:8])}
        # The MD5 trailer follows the OSPF packet. It is not a list of
        # neighbors or LSA headers. Check its length and compare the key ID.
        auth_type = struct.unpack("!H", o[14:16])[0]
        if auth_type == 2:
            length = struct.unpack("!H", o[2:4])[0]
            if o[19] != 16 or len(o) != length + 16:
                raise ValueError("Invalid OSPF MD5 trailer length")
            o = o[:length]
        if typ == "hello":
            pk.update(authType=auth_type, keyId=o[18] if auth_type == 2 else None)
            b = o[24:]
            pk.update({"mask": ip4(b[0:4]), "helloInterval": struct.unpack("!H", b[4:6])[0], "options": b[6], "priority": b[7],
                       "deadInterval": struct.unpack("!I", b[8:12])[0], "dr": ip4(b[12:16]), "bdr": ip4(b[16:20]),
                       "neighbors": sorted(ip4(b[k:k + 4]) for k in range(20, len(b) - 3, 4))})
        if typ in ("lsu", "ack", "dd"):   # LSA headers (for debugging a mismatch; only `type` is compared)
            b = o[24:]; hs = []
            if typ == "lsu": cnt = struct.unpack("!I", b[:4])[0]; b = b[4:]
            if typ == "dd": b = b[8:]
            while len(b) >= 20 and (typ != "lsu" or len(hs) < cnt):
                ln = struct.unpack("!H", b[18:20])[0] if typ == "lsu" else 20
                hs.append(f"{b[3]}:{ip4(b[4:8])}/{ip4(b[8:12])}#{struct.unpack('!I', b[12:16])[0] & 0xff:x}"); b = b[ln:]
            pk["lsas"] = hs
        out.append(pk)
    return out


REMOVER_DELAY = 60.0       # ospfd runs its MaxAge remover this long after it armed the timer (first MaxAge LSA)
REMOVER_TOL = 1.0          # s: a pass armed by a dead timer follows the Hello phase, which differs between ospfd and the engine


def remover_starts(ls):
    """The times of ospfd's MaxAge remover passes, from its "remover Start" debug lines (None when the router has no usable debug log).

    A pass that runs past ospfd's time slice (wall-clock, so a stalled VM can trip it) yields and re-arms itself with no delay, which logs a second
    "remover Start" a few milliseconds later. That is the same pass carrying on, not a new one: ospfd has a single remover timer, and the only other way it is
    armed is with the full REMOVER_DELAY, which cannot fire sooner than REMOVER_DELAY after the previous start. So a start less than REMOVER_DELAY after the
    one before it is folded into that pass. The engine has no time slice, so it never splits a pass."""
    if not ls or ls[0].startswith("(no debug log"): return None
    out, prev = [], None
    for t in (float(ln.split(" ")[0]) for ln in ls if "remover Start" in ln):
        if prev is None or t - prev >= REMOVER_DELAY: out.append(t)
        prev = t
    return out


def remover_phase(kr):
    """What the engine run needs to know about the start-up race of ospfd's MaxAge remover: per router, the time (seconds after the start) at which ospfd armed
    the timer during start-up (the first pass minus 60 s, when that is well before the first cable event), else None. Every later pass is the engine's own rule."""
    links = kr.get("links") or []; first = links[0] if links else float("inf"); out = {}
    for r, ls in (kr.get("ospfd_debug_log") or {}).items():
        starts = remover_starts(ls)
        if starts is None: continue   # no log for this router: the engine keeps its own timer
        arm = starts[0] - REMOVER_DELAY if starts else None
        out[r] = arm if arm is not None and arm < first - 1.0 else None
    return out


def replay_times(kr):
    """The seconds after the start at which the ospfd run really changed each cable, took each snapshot and asked each router for its state. Its pings take real time (and longer on a
    loaded machine), so these come later than the steps' own times; the engine does the same events at the same seconds, so a timer ospfd armed at
    start-up (the MaxAge remover) is as far from each cable event in the engine as in ospfd."""
    snaps = [x for x in kr["steps"] if "snapshot" in x]
    starts = {}   # when each router's ospfd was configured (before the clock starts, so below 0), by router ID: its first Hello, sent at once
    for p in kr.get("packets") or []:
        if p["type"] == "hello" and p["t"] < 0: starts.setdefault(p["routerId"], p["t"])
    # Only outgoing Hellos before the snapshot boundary can seed the next window.
    # The periodic timer drifts slightly over a long run. Ignore mirrored switch traffic.
    hello_starts = []
    for snap in snaps:
        last = {}
        for p in kr.get("packets") or []:
            if p["type"] == "hello" and p["t"] < snap["t"]:
                port = p["cable"].split(">")[0]
                last[port] = max(last.get(port, p["t"]), p["t"])
        hello_starts.append(last)
    return {"starts": starts, "helloStarts": hello_starts, "links": kr.get("links") or [], "snapshots": [x["t"] for x in snaps], "reads": [x.get("read") or {} for x in snaps]}


def remover_check(eng, kr):
    """The engine's own remover passes against ospfd's "remover Start" times. Each pass is turned back into the moment the timer was armed (60 s before it) and
    given as seconds after the last cable event before that moment (the start when none): the same number of passes, armed after the same cable event, within
    REMOVER_TOL. (The cable events themselves are not at the same second in both runs: ospfd's run is stretched by the pings.) Only passes up to the last
    snapshot. Returns (number of ospfd passes, mismatch or None)."""
    ek = [x["t"] for x in eng["steps"] if "snapshot" in x]; kk = [x["t"] for x in kr["steps"] if "snapshot" in x]
    elinks, klinks = eng.get("linkTimes") or [], kr.get("links") or []
    def rel(times, links, end):
        out = []
        for t in times:
            if t > end: continue
            arm = t - REMOVER_DELAY; a = max([i for i, x in enumerate(links) if x <= arm + 0.5] or [-1]); out.append([a, round(arm - (links[a] if a >= 0 else 0.0), 3)])
        return out
    bad, n = {}, 0
    for r, ls in (kr.get("ospfd_debug_log") or {}).items():
        starts = remover_starts(ls)
        if starts is None or r not in (eng.get("removerPasses") or {}): continue
        e, k = rel(eng["removerPasses"][r], elinks, ek[-1]), rel(starts, klinks, kk[-1]); n += len(k)
        if len(e) != len(k) or any(x[0] != y[0] or abs(x[1] - y[1]) > REMOVER_TOL for x, y in zip(e, k)): bad[r] = {"engine": e, "ospfd": k}
    return n, (bad or None)


def kernel_run(name):
    spec = json.loads(netfile(name).read_text()); steps = json.loads((HERE / f"{name}.steps.json").read_text())
    k = OspfNet(spec, [s["addLoopback"] for s in steps if "addLoopback" in s]); out = []; clock = 0.0; links = []
    try:
        for s in steps:
            if "wait" in s:
                clock += s["wait"]; time.sleep(max(0.0, k.t0 + clock - time.time()))
            elif "linkDown" in s: k.link(s["linkDown"], False); links.append(time.time() - k.t0)
            elif "linkUp" in s: k.link(s["linkUp"], True); links.append(time.time() - k.t0)
            elif "shutdown" in s: k.link(s["shutdown"], False)
            elif "noShutdown" in s: k.link(s["noShutdown"], True)
            elif "addLoopback" in s:
                node, ifn = s["addLoopback"].split(":")
                l3.sh("ip", "-n", k.ns[node], "addr", "add", s["address"], "dev", ifn)
            elif "ping" in s:
                k.flush(); r = k.act({"do": "ping", "src": s["ping"][0], "dst": s["ping"][1], "timeout": 2})
                out.append({"t": time.time() - k.t0, "ping": s["ping"], "result": r}); clock = max(clock, time.time() - k.t0)
            elif "snapshot" in s:
                t, routers, read = time.time() - k.t0, {}, {}
                for n in [n["name"] for n in spec["nodes"] if n.get("ospf")]:
                    a = time.time(); routers[n] = k.state(n); read[n] = (a + time.time()) / 2 - k.t0   # asking takes a while: the middle of it
                out.append({"t": t, "snapshot": s["snapshot"], "routers": routers, "read": read})
        dbglogs = {n['name']: k.debug_log(n['name']) for n in spec['nodes'] if n.get('ospf')}
        packets = k.packets()
        if os.environ.get("OSPF_RAW"): print(f"=== {name} packets", json.dumps([p for p in packets if p["type"] != "hello"]), file=open(os.environ["OSPF_RAW"], "a"))
    finally:
        k.close()
    return {"steps": out, "packets": packets, "ospfd_debug_log": dbglogs, "links": links}


def inner():
    l3.sh("mount", "-t", "tmpfs", "none", "/run")
    print(json.dumps({name: kernel_run(name) for name in sys.argv[2:] or SPECS}))


HELLO_KEYS = ("authType", "keyId", "src", "dst", "ttl", "routerId", "mask", "helloInterval", "deadInterval", "options", "priority", "dr", "bdr", "neighbors")


def phases(run, steps_spec):
    """Per snapshot: (snapshot, packets since the previous snapshot, packets before it and at it)."""
    snaps = [s for s in run["steps"] if "snapshot" in s]
    out, prev, pk = [], 0, run["packets"]
    for s in snaps:
        n = s["packets"] if "packets" in s else sum(1 for p in pk if p["t"] <= s["t"])
        out.append((s, pk[prev:n], pk[:n])); prev = n
    return out


def last_hellos(pkts):
    last = {}
    for p in pkts:
        if p["type"] == "hello": last[f'{p["cable"]} from {p["src"]}'] = {k: p[k] for k in HELLO_KEYS}
    return last


def kinds(win, switches=()):
    """Which packet types other than Hello crossed every cable direction (when a Hello went out depends on when a ping or a
    cable cut happened, and the last Hello on every cable is compared separately), and how many Hellos.
    One exception: a Link State Request on a switched LAN is recorded for the switch, not for its cables. A router that
    rejoins a LAN is adjacent to several routers at once and asks only for the LSAs it is still missing when each one's
    Database Description arrives; which neighbor's LSUs arrive first is a race in real time (ospfd skips a request
    the other neighbor's updates already answered, and which one it skips changes between runs; measured under CPU load
    with three containers at once: ospf-lan 6 of 9 runs, ospf-mixed 2 of 12, ospf-priority too), so "an LS Request
    crossed this switch" is deterministic but "to this router" is not."""
    t, hello = {}, {}
    for p in win:
        if p["type"] == "lsr":
            sw = next((n for n in switches if f"{n}:" in p["cable"]), None)
            if sw: t.setdefault(f"{sw}:*", set()).add("lsr"); continue
        if p["type"] != "hello": t.setdefault(p["cable"], set()).add(p["type"])
        if p["type"] == "hello": hello[p["cable"]] = hello.get(p["cable"], 0) + 1
    # Acknowledgments on a cable between two routers: see ack_duty(). Where the other end sent Link State Updates in this window, an
    # explicit Link State Ack is one of two ways to satisfy the duty, so its presence is not compared there; the duty itself is checked
    # on both sides (compare(), "every LSA acknowledged"). Where nothing was sent to acknowledge, an Ack is still compared as before.
    for c in list(t):
        if "ack" in t[c] and any(p["type"] == "lsu" and p["cable"] == reverse(c) for p in win) and not any(f"{n}:" in c for n in switches):
            t[c].discard("ack")
            if not t[c]: del t[c]
    return {c: sorted(v) for c, v in t.items()}, hello


def reverse(cable):
    a, _, b = cable.partition(">")
    return f"{b}>{a}"


def ack_duty(win, switches=()):
    """RFC 2328 section 13.5: every LSA instance a router receives in a Link State Update is acknowledged, explicitly by a Link State
    Acknowledgment or implicitly (section 13, step 7a): the receiver sends that same LSA instance back in an Update of its own, which
    the sender takes as the acknowledgment. Which of the two a router uses depends on which copy of the LSA reached it first when
    the same LSA arrives by two paths (a triangle, as in ospf-p2p after R1-R2 comes back), so ospfd varies from run to run (see README). What does not vary
    is the duty. Returns, per cable direction between two routers, the LSAs sent in an Update in this window that the far end
    neither acknowledged nor sent back in an Update of its own in this window, itself or at a later sequence number (empty when every LSA was acknowledged)."""
    out = {}
    for p in win:
        if p["type"] != "lsu" or any(f"{n}:" in p["cable"] for n in switches): continue
        back = [q for q in win if q["cable"] == reverse(p["cable"]) and q["type"] in ("ack", "lsu")]
        # A router that already holds a newer instance does not need the older one acknowledged (it flooded the newer one, which is what the
        # sender needs to see), so the same LSA at a later sequence number counts too. Sequence numbers are the last byte of the number: enough here
        # because an LSA is reoriginated a handful of times in a window, not 256.
        seen = {}
        for q in back:
            for y in q.get("lsas") or []: seen[y.rsplit("#", 1)[0]] = max(seen.get(y.rsplit("#", 1)[0], -1), int(y.rsplit("#", 1)[1], 16))
        missing = [x for x in p.get("lsas") or [] if seen.get(x.rsplit("#", 1)[0], -1) < int(x.rsplit("#", 1)[1], 16)]
        if missing: out.setdefault(p["cable"], set()).update(missing)
    return {c: sorted(v) for c, v in sorted(out.items())}


def fullest(packets):
    """The most LSAs in one link state update, and the most headers in one database description, per cable."""
    out = {}
    for p in packets:
        if p["type"] in ("lsu", "dd"):
            k = f'{p["type"]} {p["cable"]}'; out[k] = max(out.get(k, 0), len(p.get("lsas") or []))
    return out


def nbr_text(r): return ", ".join(f'{n["iface"]}: {n["routerId"]} {n["state"]}/{n["role"]}' for n in r["neighbors"]) or "no neighbors"


def compare(name, eng, kr):
    """Engine run vs one ospfd run of the same network: (rows, detail); detail is empty when every row matches."""
    rows, detail = [], {}
    steps_spec = json.loads((HERE / f"{name}.steps.json").read_text())
    switches = [n["name"] for n in json.loads(netfile(name).read_text())["nodes"] if n.get("kind") == "switch" and not n.get("ospf")]
    wants = [s.get("lastHello", True) for s in steps_spec if "snapshot" in s]
    prev_ks = None
    for (es, ewin, eupto), (ks, kwin, kupto), want in zip(phases(eng, steps_spec), phases(kr, steps_spec), wants):
        ec = {r: canon_router(v, False) for r, v in es["routers"].items()}; kc = {r: canon_router(v, True) for r, v in ks["routers"].items()}
        checks = {}
        for part in ("neighbors", "interfaces", "routes", "database"): checks[part] = all(ec[r][part] == kc[r][part] for r in ec)
        if want: checks["last hello on every cable"] = last_hellos(eupto) == last_hellos(kupto)
        et, eh = kinds(ewin, switches); kt, kh = kinds(kwin, switches)
        checks["packet types on every cable"] = et == kt
        eduty, kduty = ack_duty(ewin, switches), ack_duty(kwin, switches)
        checks["every LSA acknowledged"] = not eduty and not kduty
        ok = all(checks.values())
        rows.append((name, es["snapshot"], "; ".join(f"{r}: {nbr_text(v)}" for r, v in es["routers"].items()),
                     ", ".join(f'{c} {"✓" if v else "✗"}' for c, v in checks.items()) + f' · hellos {sum(eh.values())} (Linux {sum(kh.values())})', "✓" if ok else "✗"))
        if not ok:
            d = {}
            for part in ("neighbors", "interfaces", "routes", "database"):
                if checks[part]: continue
                if part == "database":   # only the LSAs that differ (the annotation GitHub keeps is short)
                    jd = lambda l: json.dumps(l, sort_keys=True)
                    d[part] = {r: {"engine only": sorted(set(map(jd, ec[r][part])) - set(map(jd, kc[r][part]))), "linux only": sorted(set(map(jd, kc[r][part])) - set(map(jd, ec[r][part])))} for r in ec if ec[r][part] != kc[r][part]}
                else:
                    jd = lambda l: json.dumps(l, sort_keys=True)   # only the entries that differ
                    d[part] = {r: {"engine only": [x for x in ec[r][part] if jd(x) not in set(map(jd, kc[r][part]))], "linux only": [x for x in kc[r][part] if jd(x) not in set(map(jd, ec[r][part]))]} for r in ec if ec[r][part] != kc[r][part]}
            if not checks.get("last hello on every cable", True):
                el, kl = last_hellos(eupto), last_hellos(kupto)
                d["last hello"] = {c: {"engine": el.get(c), "linux": kl.get(c)} for c in sorted(set(el) | set(kl)) if el.get(c) != kl.get(c)}
            if not checks["every LSA acknowledged"]:
                d["unacknowledged LSAs (sent in an Update, neither acked nor sent back)"] = {"engine": eduty, "linux": kduty}
            if not checks["packet types on every cable"]:
                d["packet types"] = {c: {"engine": et.get(c), "linux": kt.get(c)} for c in sorted(set(et) | set(kt)) if et.get(c) != kt.get(c)}
                trace = lambda win, c: [[round(p["t"] - win[0]["t"], 1), p.get("dst"), p["type"], p.get("lsas")] for p in win if p["cable"] == c and p["type"] != "hello"][:40]   # what crossed, for finding the cause
                for c in d["packet types"]: d["packet types"][c].update({"engine trace": trace(ewin, c), "linux trace": trace(kwin, c)})
                d["linux MaxAge LSAs still held (this snapshot, previous snapshot)"] = {r: [v["debug"].get("maxage"), prev_ks["routers"][r]["debug"].get("maxage") if prev_ks else None] for r, v in ks["routers"].items() if v["debug"].get("maxage") or (prev_ks and prev_ks["routers"][r]["debug"].get("maxage"))}
                d["all cables (non-Hello, both sides)"] = {c: {"engine": trace(ewin, c), "linux": trace(kwin, c)} for c in sorted({p["cable"] for p in ewin + kwin}) if trace(ewin, c) or trace(kwin, c)}
            if not (checks["routes"] and checks["database"]):   # only the routers and prefixes that differ (the annotation GitHub keeps is short)
                pf = lambda r: {x["network"] for x in ec[r]["routes"] + kc[r]["routes"]} | {f'{x["id"]}/{x["maskLen"]}' for x in ec[r]["database"] + kc[r]["database"] if "maskLen" in x}
                d["linux debug (zebra RIB and kernel routes)"] = dict(sorted({r: {"zebra": {k: z for k, z in v["debug"]["zebra"].items() if k in pf(r)}, "kernel": [x for x in v["debug"]["kernel"] if x.split(" ")[0] in pf(r) or x.split(" ")[0] + "/32" in pf(r)], "external LSAs": [x for x in v["debug"].get("external", []) if x[0] + "/24" in pf(r)]}
                                                                   for r, v in ks["routers"].items() if ec[r]["routes"] != kc[r]["routes"] or ec[r]["database"] != kc[r]["database"]}.items(), key=lambda kv: ec[kv[0]]["routes"] == kc[kv[0]]["routes"])[:2])   # the routers whose routes differ first
            detail[f'{name}: {es["snapshot"]}'] = d
        prev_ks = ks
    for ep_, kp_ in zip([s for s in eng["steps"] if "ping" in s], [s for s in kr["steps"] if "ping" in s]):
        e, k = l3.comparable(ep_["result"]), l3.comparable(kp_["result"]); ok = e == k
        what = f'ping {ep_["ping"][0]} → {ep_["ping"][1]} at {ep_["t"]:.0f} s'
        rows.append((name, what, ("ok" if e.get("ok") else e.get("error", "?")) + (f' from {e["from"]}' if e.get("from") else ""), "result", "✓" if ok else "✗"))
        if not ok: detail[f"{name}: {what}"] = {"engine": e, "linux": k}
    if name.endswith("-big"):   # the database is more than a packet holds: both sides must cut it at the same size
        e, k = fullest(eng["packets"]), fullest(kr["packets"]); ok = e == k
        rows.append((name, "(whole run)", f"most LSAs in an update: {max(v for c, v in e.items() if c.startswith('lsu'))}", "fullest update and database description on every cable", "✓" if ok else "✗"))
        if not ok: detail[f"{name}: fullest packets"] = {"engine": e, "linux": k}
    return rows, detail


def write_diagnostics(kern, names):
    """Not compared, written every run (also uploaded as a CI artifact): for each snapshot and router, the summary, ASBR-summary and
    external LSAs ospfd holds with their origination time (snapshot time - LSA age) and the MaxAge LSAs still held, to read the
    timing of ospfd's MaxAge removal and of the ABR's summary origination when a run mismatches."""
    diag, lines = {}, []
    for name in names:
        snaps = [x for x in kern[name]["steps"] if "snapshot" in x]
        diag[name] = []
        for x in snaps:
            rt = {}
            for r, v in x["routers"].items():
                d = v["debug"]
                rt[r] = {"maxage": d.get("maxage", []),
                         "lsas": [{"type": k, "id": i, "adv": a, "age": age, "seq": q, "originated_at": round(x["t"] - age, 1)} for k, i, a, age, q in d.get("lsas", []) if k != "router" and k != "network"]}
                for e in rt[r]["lsas"]:
                    if e["type"] in ("summary", "asbr-summary"): lines.append(f'{name} @{x["t"]:.1f}s {r}: {e["type"]} {e["id"]} from {e["adv"]} seq {e["seq"]} originated at {e["originated_at"]}s')
                if rt[r]["maxage"]: lines.append(f'{name} @{x["t"]:.1f}s {r}: MaxAge LSAs still held: {", ".join(rt[r]["maxage"])}')
            diag[name].append({"snapshot": x["snapshot"], "t": round(x["t"], 1), "routers": rt})
    for name in names:
        if kern[name].get("ospfd_debug_log"):
            diag[name].append({"ospfd_debug_log": kern[name]["ospfd_debug_log"]})
            for r, ls in kern[name]["ospfd_debug_log"].items():
                for ln in [x for x in ls if re.search(r"max.?age|flush|remov", x, re.I)][:40]: lines.append(f"{name} ospfd log {r}: {ln[:200]}")
                if name == "ospf-areas":   # R4's interface and neighbor state changes after the first cable cut (who is DR, when): diagnosis only
                    for ln in [x for x in ls if re.search(r"ISM|NSM", x) and not re.search(r"HelloReceived|2-WayReceived", x) and float(x.split(" ")[0]) > 70][:80]: lines.append(f"{name} ospfd state {r}: {ln[:150]}")
                if name in ("ospf-p2p", "ospf-areas"):   # when ospfd originates its LSAs (router LSA, ABR summaries) after a cable comes back (diagnosis only): every origination line, with its time after t0
                    for ln in [x for x in ls if re.search(r"originat|generat|refresh|schedul|timer", x, re.I)][:150]: lines.append(f"{name} ospfd origination {r}: {ln[:160]}")
    (HERE / "diagnostics.json").write_text(json.dumps(diag, indent=1))
    chunk = ""
    for ln in lines + [None]:
        if ln is None or len(chunk) + len(ln) > 3000:
            if chunk: l3.gh_note("notice", "OSPF diagnostics (not compared)", chunk)
            chunk = ""
        if ln is not None: chunk += ln + "\n"


def main():
    need = ["unshare", "ip", "tcpdump", "vtysh", f"{FRR}/ospfd", f"{FRR}/zebra"]
    if os.geteuid() != 0 or not all(shutil.which(x) or os.path.exists(x) for x in need):
        msg = "Needs root, unshare, iproute2, tcpdump and FRRouting (zebra, ospfd, vtysh)."
        if os.environ.get("GITHUB_ACTIONS"): print(msg + " Missing on the runner: failing.", file=sys.stderr); return 1
        print(msg + " Skipping."); return 0
    names = sys.argv[1:] or SPECS
    kern = json.loads(subprocess.run(["unshare", "-n", "-m", sys.executable, __file__, "--inner", *names], check=True,
                                     capture_output=True, text=True, timeout=1800).stdout)
    (HERE / "kernel-run.json").write_text(json.dumps(kern))   # the whole ospfd run, so a mismatch can be replayed against the engine offline (diagnostics only)
    rows, detail = [], {}
    for name in names:
        switches = [n["name"] for n in json.loads(netfile(name).read_text())["nodes"] if n.get("kind") == "switch" and not n.get("ospf")]
        kr = kern[name]
        if True:
            phase_file = Path(tempfile.mkdtemp(prefix="ospf-phase-")) / "phase.json"; phase_file.write_text(json.dumps({**remover_phase(kr), "_replay": replay_times(kr)}))
            eng = json.loads(l3.sh("node", str(ROOT / "engine" / "tools" / "run_ospf.mjs"), str(netfile(name)), str(HERE / f"{name}.steps.json"), str(phase_file)))   # the start-up race of ospfd's remover is told to the engine, per ospfd run
            nrows, ndetail = compare(name, eng, kr)
            npass, rbad = remover_check(eng, kr)
            if rbad: ndetail[f"{name}: MaxAge remover passes (seconds after the last cable event; engine vs ospfd)"] = rbad
            nrows.append((name, "(whole run)", "-", f"MaxAge remover passes: {npass} in ospfd, engine's own 60 s rule", "✓" if not rbad else "✗"))
        rows += nrows; detail.update(ndetail)
    md = ["| Network | Snapshot | Engine neighbors (same in ospfd?) | Checks | Match |", "|---|---|---|---|---|"]
    md += [f"| {a} | {b} | {c} | {d} | {e} |" for a, b, c, d, e in rows]
    (HERE / "results.md").write_text("\n".join(md) + "\n")
    (HERE / "mismatches.json").write_text(json.dumps(detail, indent=1))
    try: write_diagnostics(kern, names)
    except Exception as e: print(f"diagnostics not written: {e!r}", file=sys.stderr)   # diagnostics must never fail the comparison
    print("\n".join(md))
    chunk, part = [], 0   # the same table as annotations (the raw log can't be fetched): results.md is committed from a green run's
    for row in md + [None]:
        if row is None or sum(len(x) + 1 for x in chunk) + len(row) > 3000:
            if chunk: part += 1; l3.gh_note("notice", f"OSPF results {part}", "\n".join(chunk))
            chunk = []
        if row is not None: chunk.append(row)
    if detail: print(json.dumps(detail, indent=1)[:60000]); l3.gh_note("error", "OSPF engine vs ospfd mismatch", json.dumps(detail))
    return 0 if not detail else 1


if __name__ == "__main__":
    if sys.argv[1:2] == ["--inner"]: inner()
    else:
        try: sys.exit(main())
        except (subprocess.CalledProcessError, RuntimeError) as e:
            l3.gh_note("error", "OSPF validation crashed", f"{e}\nstdout: {(getattr(e, 'stdout', '') or '')[-3000:]}\nstderr: {(getattr(e, 'stderr', '') or '')[-6000:]}")
            print((getattr(e, 'stderr', '') or str(e))[-6000:], file=sys.stderr)
            raise
