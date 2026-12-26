#!/usr/bin/env python3
"""OSPFv3: the engine vs FRRouting ospf6d in Linux namespaces.

    sudo python3 validate/ospf6/run_kernel_ospf6.py        # on a Mac: validate/docker/run.sh ospf6

Built like validate/ripng: the network is the one validate/ipv6 builds, every router with an `ospf6` key runs zebra + ospf6d configured
from the spec (per interface: area 0.0.0.0, hello, dead, cost, passive; `ospf6 router-id`), tcpdump records every OSPF packet (IP next
header 89) sent out of every interface, and the same steps (waits, cable cuts, pings) run in the engine (engine/tools/run_ospf6.mjs).

Link-local addresses come from MACs and interface IDs from the kernel's interface numbers, which are not the engine's, so every fe80::
address becomes "node:iface" and every interface ID becomes "router:iface" on both sides before comparing. Compared at every snapshot:
the neighbors of every router (state, the neighbor's role, our interface's state), every interface's state, DR and BDR, the link state
database (every LSA that is not MaxAge: its contents, not its sequence number or age), the routes ospf6d puts in the kernel (prefix, next
hop, interface, metric), which OSPF packet types crossed each cable since the previous snapshot, the last Hello of every router on every cable
(fields, neighbor list), and ping results. Not compared: exact send times, sequence numbers and ages, how many packets of a type.

Pins: Linux is pinned like validate/ripng (no duplicate address detection, router solicitations or MLD chatter), `cost 10` on every interface,
and `keep_addr_on_down` so a pulled cable keeps its addresses, as it does in the engine. FRR starts ospf6d on the routers one after the
other; the engine starts its routers 0.03 s apart in node order (which decides who is DR when both wait out the same interval).
"""
import ipaddress, json, os, re, shutil, struct, subprocess, sys, tempfile, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT / "validate" / "l3")); sys.path.insert(0, str(ROOT / "validate" / "ipv6"))
import run_kernel_l3 as l3  # noqa: E402
import run_kernel_ipv6 as v6  # noqa: E402

SPECS = ["ospf6-chain", "ospf6-default"]
FRR = "/usr/lib/frr"
TYPES = {1: "hello", 2: "dbdesc", 3: "lsreq", 4: "lsupd", 5: "lsack"}


def ip6(b): return ipaddress.IPv6Address(bytes(b)).compressed
def rid(b): return ".".join(str(x) for x in b)


class Ospf6Net(v6.Net6):
    def __init__(self, spec):
        super().__init__(spec)
        self.tmp2 = tempfile.mkdtemp(); os.chmod(self.tmp2, 0o755); self.rcaps = []; self.frr = {}
        for (node, ifn) in self.ifmap: l3.sysctl(self.ns[node], f"net.ipv6.conf.{ifn}.keep_addr_on_down", 1)
        for (node, ifn), peer in sorted(self.ifmap.items()):
            f = f"{self.tmp2}/{node}-{ifn}.pcap"
            p = subprocess.Popen(["ip", "netns", "exec", self.ns[node], "tcpdump", "-i", ifn, "-Q", "out", "-U", "-n", "-s", "0",
                                  "-Z", "root", "-w", f, "ip6 proto 89"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            self.rcaps.append((f"{node}:{ifn}>{peer}", f, p))
        time.sleep(1.5)
        routers = [n for n in spec["nodes"] if n.get("ospf6")]
        for n in routers:   # a router keeps a configured route while its port is down; the kernel drops one added with `ip route` for good
            if n.get("gw6"): l3.sh("ip", "-n", self.ns[n["name"]], "-6", "route", "del", "default")
        for n in routers: self.frr[n["name"]] = self.write_conf(n)
        for n in routers:
            d = self.frr[n["name"]]; c = self.conf_dir(n["name"])
            self.procs.append(subprocess.Popen(["ip", "netns", "exec", self.ns[n["name"]], f"{FRR}/zebra", "-f", f"{c}/zebra.conf", "-i", f"{d}/zebra.pid",
                                                "-z", f"{d}/zserv.api", "--vty_socket", d, "-P", "0"],
                                               stdout=open(f"{self.tmp2}/zebra-{n['name']}.log", "w"), stderr=subprocess.STDOUT))
        time.sleep(2)
        static = [n for n in routers if n.get("gw6")]
        for n in static:
            d = self.frr[n["name"]]
            self.procs.append(subprocess.Popen(["ip", "netns", "exec", self.ns[n["name"]], f"{FRR}/staticd", "-i", f"{d}/staticd.pid",
                                                "-z", f"{d}/zserv.api", "--vty_socket", d, "-P", "0"],
                                               stdout=open(f"{self.tmp2}/staticd-{n['name']}.log", "w"), stderr=subprocess.STDOUT))
        if static: time.sleep(1)
        for n, p in zip(static, self.procs[-len(static):] if static else []):   # a host AppArmor profile can stop it: then there is no route to announce
            if p.poll() is not None: raise RuntimeError(f"staticd stopped on {n['name']}: " + open(f"{self.tmp2}/staticd-{n['name']}.log").read()[-800:])
        for n in static:
            r = subprocess.run(["ip", "netns", "exec", self.ns[n["name"]], "vtysh", "--vty_socket", self.frr[n["name"]], "-f", f"{self.conf_dir(n['name'])}/staticd.conf"], capture_output=True, text=True)
            if r.returncode: raise RuntimeError(f"vtysh -f failed on {n['name']}: {r.stdout[-800:]}{r.stderr[-800:]}")
        for n in routers:
            d = self.frr[n["name"]]
            self.procs.append(subprocess.Popen(["ip", "netns", "exec", self.ns[n["name"]], f"{FRR}/ospf6d", "-i", f"{d}/ospf6d.pid",
                                                "-z", f"{d}/zserv.api", "--vty_socket", d, "-P", "0"],
                                               stdout=open(f"{self.tmp2}/ospf6d-{n['name']}.log", "w"), stderr=subprocess.STDOUT))
        time.sleep(1)
        for n in routers:
            d = self.frr[n["name"]]; c = self.conf_dir(n["name"])
            r = subprocess.run(["ip", "netns", "exec", self.ns[n["name"]], "vtysh", "--vty_socket", d, "-f", f"{c}/ospf6d.conf"], capture_output=True, text=True)
            if r.returncode: raise RuntimeError(f"vtysh -f failed on {n['name']}: {r.stdout[-800:]}{r.stderr[-800:]}")
        self.t0 = time.time()
        self.ll = self.link_locals()

    def link_locals(self):
        out = {}
        for (node, ifn) in self.ifmap:
            if next(n for n in self.spec["nodes"] if n["name"] == node)["kind"] == "switch": continue
            for a in json.loads(l3.nsx(self.ns[node], "ip", "-j", "-6", "addr", "show", "dev", ifn, "scope", "link") or "[]"):
                for i in a.get("addr_info", []):
                    addr = i.get("local") or i.get("address")
                    if addr and addr.lower().startswith("fe80"): out[ipaddress.IPv6Address(addr).compressed] = f"{node}:{ifn}"
        return out

    def conf_dir(self, name): return f"{self.tmp2}/frr-{name}"

    def write_conf(self, n):
        d = self.conf_dir(n["name"]); os.makedirs(d)
        o = n["ospf6"]
        conf = [f"hostname {n['name']}"]
        for ifn, c in o["interfaces"].items():
            h = c.get("hello", 10)
            conf += [f"interface {ifn}", " ipv6 ospf6 area 0.0.0.0", f" ipv6 ospf6 hello-interval {h}", f" ipv6 ospf6 dead-interval {c.get('dead', 4 * h)}",
                     f" ipv6 ospf6 cost {c.get('cost', 10)}", f" ipv6 ospf6 priority {c.get('priority', 1)}", f" ipv6 ospf6 retransmit-interval {c.get('retransmit', 5)}"]
            if c.get("passive"): conf += [" ipv6 ospf6 passive"]
            conf += ["!"]
        default = o.get("defaultOriginate")
        conf += ["router ospf6", f" ospf6 router-id {o['routerId']}"]
        if default: conf += [" default-information originate" + (" always" if default == "always" else "")]
        conf += ["!"]
        Path(f"{d}/ospf6d.conf").write_text("\n".join(conf) + "\n")
        Path(f"{d}/zebra.conf").write_text(f"hostname {n['name']}\n")
        if n.get("gw6"): Path(f"{d}/staticd.conf").write_text(f"hostname {n['name']}\nipv6 route ::/0 {n['gw6']}\n")
        shutil.chown(d, "frr", "frr")
        for f in os.listdir(d): shutil.chown(f"{d}/{f}", "frr", "frr"); os.chmod(f"{d}/{f}", 0o666)
        os.chmod(d, 0o777)
        os.makedirs("/run/frr", exist_ok=True); shutil.chown("/run/frr", "frr", "frr"); os.chmod("/run/frr", 0o775)
        rd = f"/run/frr/opr-{os.path.basename(self.tmp2)}-{n['name']}"; os.makedirs(rd, exist_ok=True)
        shutil.chown(rd, "frr", "frr"); os.chmod(rd, 0o775)
        return rd

    def vty(self, name, cmd):
        r = subprocess.run(["ip", "netns", "exec", self.ns[name], "vtysh", "--vty_socket", self.frr[name], "-c", cmd], capture_output=True, text=True)
        return r.stdout + r.stderr

    def link(self, ref, up):
        node, ifn = ref.split(":")
        l3.sh("ip", "-n", self.ns[node], "link", "set", ifn, "up" if up else "down")

    def close(self):
        for _, _, p in self.rcaps: p.kill()
        super().close()
        for d in self.frr.values(): shutil.rmtree(d, ignore_errors=True)

    def packets(self):
        for _, _, p in self.rcaps: p.terminate()
        for _, _, p in self.rcaps: p.wait()
        out = []
        for cable, f, _ in self.rcaps: out += [{**pkt, "cable": cable, "t": pkt["t"] - self.t0} for pkt in read_pcap(f)]
        return sorted(out, key=lambda p: p["t"])


def lsa_header(b):
    age, typ, lsid, adv, seq, ck, ln = struct.unpack("!HHI4sIHH", b[:20])
    return {"age": age, "type": f"0x{typ:04x}", "id": lsid, "adv": rid(adv), "seq": f"0x{seq:08x}", "len": ln}


def parse_ospf(o):
    ver, typ, ln = o[0], o[1], struct.unpack("!H", o[2:4])[0]
    d = {"ver": ver, "type": TYPES.get(typ, typ), "rid": rid(o[4:8]), "area": rid(o[8:12]), "instance": o[14], "len": ln}
    b = o[16:ln]
    if typ == 1:
        ifid, pri_opt, hello, dead, dr, bdr = struct.unpack("!IIHH4s4s", b[:20])
        d.update(ifid=ifid, pri=pri_opt >> 24, options=f"0x{pri_opt & 0xffffff:06x}", hello=hello, dead=dead, dr=rid(dr), bdr=rid(bdr),
                 neighbors=[rid(b[k:k + 4]) for k in range(20, len(b) - 3, 4)])
    elif typ == 2:
        opt, mtu, _, flags, seq = struct.unpack("!IHBBI", b[:12])
        d.update(options=f"0x{opt & 0xffffff:06x}", mtu=mtu, flags=f"0x{flags:02x}", ddseq=seq, lsas=[lsa_header(b[k:k + 20]) for k in range(12, len(b) - 19, 20)])
    elif typ == 3:
        d["reqs"] = [{"type": f"0x{struct.unpack('!H', b[k + 2:k + 4])[0]:04x}", "id": struct.unpack("!I", b[k + 4:k + 8])[0], "adv": rid(b[k + 8:k + 12])} for k in range(0, len(b) - 11, 12)]
    elif typ == 4:
        n = struct.unpack("!I", b[:4])[0]; k = 4; lsas = []
        for _ in range(n):
            h = lsa_header(b[k:k + 20]); h["body"] = b[k + 20:k + h["len"]].hex(); lsas.append(h); k += h["len"]
        d["lsas"] = lsas
    elif typ == 5:
        d["lsas"] = [lsa_header(b[k:k + 20]) for k in range(0, len(b) - 19, 20)]
    return d


def read_pcap(path):
    data = Path(path).read_bytes() if Path(path).exists() else b""
    if len(data) < 24: return []
    magic = struct.unpack("<I", data[:4])[0]
    e = "<" if magic in (0xa1b2c3d4, 0xa1b23c4d) else ">"
    scale = 1e-9 if magic in (0xa1b23c4d, 0x4d3cb2a1) else 1e-6
    off, out = 24, []
    while off + 16 <= len(data):
        sec, frac, incl, _ = struct.unpack(e + "IIII", data[off:off + 16]); off += 16
        frame = data[off:off + incl]; off += incl
        if len(frame) < 58 or frame[12:14] != b"\x86\xdd" or frame[20] != 89: continue
        ip = frame[14:]
        try: p = parse_ospf(ip[40:])
        except Exception as ex: p = {"error": str(ex), "raw": ip[40:].hex()}
        out.append({"t": sec + frac * scale, "src": ip6(ip[8:24]), "dst": ip6(ip[24:40]), "hl": ip[7], "dmac": frame[0:6].hex(":"), **p})
    return out


def kernel_run(name):
    spec = json.loads((HERE / f"{name}.net").read_text()); steps = json.loads((HERE / f"{name}.steps.json").read_text())
    k = Ospf6Net(spec); out = []; clock = 0.0
    try:
        for s in steps:
            if "wait" in s:
                clock += s["wait"]; time.sleep(max(0.0, k.t0 + clock - time.time()))
            elif "until" in s:   # an absolute time: the steps after a ping must not drift by how long the ping took
                clock = max(clock, s["until"]); time.sleep(max(0.0, k.t0 + clock - time.time()))
            elif "linkDown" in s: k.link(s["linkDown"], False)
            elif "linkUp" in s: k.link(s["linkUp"], True)
            elif "ping" in s:
                k.flush(); r = k.act({"do": "ping", "src": s["ping"][0], "dst": s["ping"][1], "timeout": 2})
                out.append({"t": time.time() - k.t0, "ping": s["ping"], "result": r}); clock = max(clock, time.time() - k.t0)
            elif "snapshot" in s:
                snap = {"t": time.time() - k.t0, "snapshot": s["snapshot"], "vty": {}, "kernel": {}}
                for r in k.frr:
                    snap["vty"][r] = {c: k.vty(r, c) for c in ("show ipv6 ospf6 neighbor", "show ipv6 ospf6 interface", "show ipv6 ospf6 database detail", "show ipv6 route ospf6")}
                    snap["kernel"][r] = l3.nsx(k.ns[r], "ip", "-6", "route", "show")
                out.append(snap)
        packets = k.packets(); ll = k.ll
    finally:
        k.close()
    return {"steps": out, "packets": packets, "ll": ll}


def inner():
    l3.sh("mount", "-t", "tmpfs", "none", "/run")
    print(json.dumps({name: kernel_run(name) for name in sys.argv[2:] or SPECS}))


# ----- parsing what ospf6d prints -----
def parse_neighbors(t):
    out = []
    for l in t.splitlines():
        m = re.match(r"^(\d+\.\d+\.\d+\.\d+)\s+\d+\s+\S+\s+(\w+)/(\S+)\s+\S+\s+(\S+)\[(\S+)\]", l)
        if m: out.append({"routerId": m[1], "state": m[2], "role": m[3], "iface": m[4], "ifState": m[5]})
    return sorted(out, key=lambda x: (x["iface"], x["routerId"]))


def parse_interfaces(t):
    """-> ({iface: {state, dr, bdr}}, {interface ID: iface})"""
    out, ids, cur = {}, {}, None
    for l in t.splitlines():
        m = re.match(r"^(\S+) is (up|down)", l)
        if m: cur = m[1]; out[cur] = {}; continue
        if cur is None: continue
        if "OSPF not enabled" in l: out.pop(cur, None); continue
        m = re.match(r"\s+Interface ID: (\d+)", l)
        if m: ids[int(m[1])] = cur
        m = re.match(r"\s+State (\w+),", l)
        if m and cur in out: out[cur]["state"] = m[1]
        m = re.match(r"\s+DR: (\S+) BDR: (\S+)", l)
        if m and cur in out: out[cur]["dr"] = m[1]; out[cur]["bdr"] = m[2]
    return {k: v for k, v in out.items() if v}, ids


def parse_database(t):
    """-> [LSA dicts as engine/src/ospf6.js database() gives them, but with Linux's interface IDs and addresses] (MaxAge entries left out)"""
    out, scope, cur = [], None, None
    num = lambda x: int(x.split(".")[-1])
    for l in t.splitlines():
        m = re.match(r"\s+I/F Scoped Link State Database \(I/F (\S+) in Area", l)
        if m: scope = m[1]; continue
        if "Area Scoped" in l or "AS Scoped" in l: scope = None; continue
        m = re.match(r"^Age:\s+(\d+) Type: (\S+)", l)
        if m:
            cur = {"age": int(m[1]), "type": {"Router": "router", "Network": "network", "Link": "link", "Intra-Prefix": "intra-area-prefix", "AS-External": "as-external"}.get(m[2], m[2]), "scope": scope}
            out.append(cur); continue
        if cur is None: continue
        m = re.match(r"^Link State ID: (\S+)", l)
        if m: cur["id"] = num(m[1]); continue
        m = re.match(r"^Advertising Router: (\S+)", l)
        if m: cur["adv"] = m[1]; continue
        if cur["type"] == "router":
            m = re.match(r"\s+Type: (\S+) Metric: (\d+)", l)
            if m: cur.setdefault("links", []).append({"metric": int(m[2])}); continue
            m = re.match(r"\s+Interface ID: (\S+)", l)
            if m: cur["links"][-1]["ifid"] = num(m[1]); continue
            m = re.match(r"\s+Neighbor Interface ID: (\S+)", l)
            if m: cur["links"][-1]["nIfid"] = num(m[1]); continue
            m = re.match(r"\s+Neighbor Router ID: (\S+)", l)
            if m: cur["links"][-1]["nRid"] = m[1]; continue
        elif cur["type"] == "network":
            m = re.match(r"\s+Attached Router: (\S+)", l)
            if m: cur.setdefault("attached", []).append(m[1])
        elif cur["type"] == "link":
            m = re.match(r"\s+LinkLocal Address: (\S+)", l)
            if m: cur["ll"] = ipaddress.IPv6Address(m[1]).compressed; cur["iface"] = scope; continue
            m = re.match(r"\s+Prefix: (\S+)", l)
            if m: cur.setdefault("prefixes", []).append({"prefix": str(ipaddress.IPv6Network(m[1]))})
        elif cur["type"] == "as-external":
            m = re.match(r"\s+Metric:\s+(\d+)", l)
            if m: cur["metric"] = int(m[1])
            m = re.match(r"\s+Prefix: (\S+)", l)
            if m: cur["prefix"] = str(ipaddress.IPv6Network(m[1] if "/" in m[1] else m[1] + "/0"))   # ospf6d leaves out a length of 0
        elif cur["type"] == "intra-area-prefix":
            m = re.match(r"\s+Reference: (Router|Network) Id: (\S+) Adv: (\S+)", l)
            if m: cur["ref"] = {"type": m[1].lower(), "id": num(m[2]), "adv": m[3]}; continue
            m = re.match(r"\s+Prefix: (\S+)", l)
            if m: cur.setdefault("prefixes", []).append({"prefix": str(ipaddress.IPv6Network(m[1]))}); continue
            m = re.match(r"\s+Metric: (\d+)", l)
            if m and cur.get("prefixes"): cur["prefixes"][-1]["metric"] = int(m[1])
    for l in out:
        l.setdefault("links", []) if l["type"] == "router" else None
        if l["type"] == "network": l.setdefault("attached", [])
        if l["type"] in ("link", "intra-area-prefix"): l.setdefault("prefixes", [])
    return [l for l in out if l["age"] < 3600]


def parse_zebra(t):
    """The OSPFv3 routes zebra holds (selected and installed): cost, next hop, interface. A route to a directly connected prefix is not a learned one."""
    out = []
    for l in t.splitlines():
        m = re.match(r"^O>\*\s+(\S+) \[110/(\d+)\] via (\S+), (\S+),", l)
        if m: out.append({"network": str(ipaddress.IPv6Network(m[1])), "gw": ipaddress.IPv6Address(m[3]).compressed, "iface": m[4], "cost": int(m[2])})
    return sorted(out, key=lambda x: x["network"])


def parse_kernel(t):
    out = []
    for l in t.splitlines():
        m = re.match(r"^(\S+) .*?via (\S+) dev (\S+) proto ospf", l)
        if m: out.append({"network": str(ipaddress.IPv6Network("::/0" if m[1] == "default" else m[1])), "gw": ipaddress.IPv6Address(m[2]).compressed, "iface": m[3]})   # `ip` prints ::/0 as "default"
    return sorted(out, key=lambda x: x["network"])


# ----- normalization -----
def canon_db(db, idmap, ll, rid2name):
    """Interface IDs -> "router:iface" (the advertising router's own numbering), addresses -> node:iface, sorted, without sequence numbers and ages."""
    nm = lambda rid, n: f'{rid2name.get(rid, rid)}:{idmap.get(rid2name.get(rid, rid), {}).get(n, n)}'
    out = []
    for l in db:
        a = l["adv"]; c = {"type": l["type"], "adv": a}
        if l["type"] == "router":
            c["id"] = l["id"]; c["links"] = sorted(({"metric": x["metric"], "ifid": nm(a, x["ifid"]), "neighbor": nm(x["nRid"], x["nIfid"]), "nRid": x["nRid"]} for x in l["links"]), key=json.dumps)
        elif l["type"] == "network": c["id"] = nm(a, l["id"]); c["attached"] = sorted(l["attached"])
        elif l["type"] == "as-external": c["prefix"] = l.get("prefix"); c["metric"] = l.get("metric")   # (link state IDs are a counter)
        elif l["type"] == "link": c["id"] = nm(a, l["id"]); c["ll"] = ll.get(l["ll"], l["ll"]); c["prefixes"] = sorted(p["prefix"] for p in l["prefixes"])
        else:
            r = l["ref"]; c["id"] = l["id"] if r["type"] == "router" else nm(a, l["id"])
            c["ref"] = {"type": r["type"], "id": r["id"] if r["type"] == "router" else nm(r["adv"], r["id"]), "adv": r["adv"]}
            c["prefixes"] = sorted((p["prefix"], p.get("metric")) for p in l["prefixes"])
        out.append(c)
    return sorted(out, key=json.dumps)


KIND = {"hello": "hello", "dbdesc": "dd", "lsreq": "lsr", "lsupd": "lsu", "lsack": "ack", "dd": "dd", "lsr": "lsr", "lsu": "lsu", "ack": "ack"}


def pk_line(p):
    lsas = p.get("lsas") or p.get("reqs") or []
    return f'{p["t"]:.2f} {p["cable"]} {KIND.get(p["type"], p["type"])} ' + ",".join(f'{x["type"]}/{x["id"]}/{x["adv"]}' + (f'#{x["seq"]}' if "seq" in x else "") for x in lsas)


def window(pkts, lo, hi):
    return pkts[lo:hi]


def kinds(pkts):
    out = {}
    for p in pkts: out.setdefault(p["cable"], set()).add(KIND.get(p["type"], p["type"]))
    return {c: sorted(v) for c, v in out.items()}


def last_hellos(pkts, ll, ids_by_router):
    """The last Hello per (cable); its fields. A zero neighbor is a router that was not yet configured when its first Hello went out (not compared)."""
    out = {}
    for p in pkts:
        if p["type"] != "hello" or p["rid"] == "0.0.0.0": continue
        out[p["cable"]] = {"src": ll.get(p["src"], p["src"]), "hl": p["hl"], "rid": p["rid"], "pri": p["pri"], "hello": p["hello"], "dead": p["dead"], "dr": p["dr"], "bdr": p["bdr"],
                           "neighbors": sorted(n for n in p["neighbors"] if n != "0.0.0.0"), "ifid": ids_by_router.get(p["cable"].split(":")[0], {}).get(p["ifid"], p["ifid"])}
    return out


def main():
    need = ["unshare", "ip", "tcpdump", "nft", "vtysh", f"{FRR}/ospf6d", f"{FRR}/zebra", f"{FRR}/staticd"]
    if os.geteuid() != 0 or not all(shutil.which(x) or os.path.exists(x) for x in need):
        print("Needs root, unshare, iproute2, tcpdump, nftables and FRRouting (zebra, ospf6d, vtysh).")
        if os.environ.get("GITHUB_ACTIONS"): print("This check is required in CI: failing instead of skipping."); return 1
        print("Skipping."); return 0
    names = sys.argv[1:] or SPECS
    kern = json.loads(subprocess.run(["unshare", "-n", "-m", sys.executable, __file__, "--inner", *names], check=True,
                                     capture_output=True, text=True, timeout=1200).stdout)
    if os.environ.get("OSPF6_DUMP"): Path(os.environ["OSPF6_DUMP"]).write_text(json.dumps(kern))
    rows, detail = [], {}
    for name in names:
        spec = json.loads((HERE / f"{name}.net").read_text())
        rid2name = {n["ospf6"]["routerId"]: n["name"] for n in spec["nodes"] if n.get("ospf6")}
        eng = json.loads(l3.sh("node", str(ROOT / "engine" / "tools" / "run_ospf6.mjs"), str(HERE / f"{name}.net"), str(HERE / f"{name}.steps.json")))
        kr = kern[name]
        assert len(eng["steps"]) == len(kr["steps"]), f"{name}: engine ran {len(eng['steps'])} steps, Linux {len(kr['steps'])}"
        e_prev = k_prev = 0
        for es, ks in zip(eng["steps"], kr["steps"]):
            if "ping" in es:
                e, k = l3.comparable(es["result"]), l3.comparable(ks["result"]); ok = e == k
                what = f'ping {es["ping"][0]} → {es["ping"][1]} at {es["t"]:.0f} s'
                rows.append((name, what, ("ok" if e.get("ok") else e.get("error", "?")) + (f' from {e["from"]}' if e.get("from") else ""), "result", "✓" if ok else "✗"))
                if not ok: detail[f"{name}: {what}"] = {"engine": e, "linux": k}
                continue
            # -- Linux side, parsed
            kn, ki, kdb, kk, kz, kids = {}, {}, {}, {}, {}, {}
            for r, cmds in ks["vty"].items():
                kn[r] = parse_neighbors(cmds["show ipv6 ospf6 neighbor"])
                ki[r], ids = parse_interfaces(cmds["show ipv6 ospf6 interface"]); kids[r] = ids
                kdb[r] = parse_database(cmds["show ipv6 ospf6 database detail"])
                kk[r] = parse_kernel(ks["kernel"][r]); kz[r] = parse_zebra(cmds["show ipv6 route ospf6"])
            eids = {r: {i["ifid"]: i["iface"] for i in x["interfaces"]} for r, x in es["routers"].items()}
            fl = lambda a: kr["ll"].get(a, a); fe = lambda a: eng["ll"].get(a, a)
            checks = {}
            checks["neighbors"] = {r: x["neighbors"] for r, x in es["routers"].items()} == kn
            checks["interfaces"] = {r: {i["iface"]: {"state": i["state"], "dr": i["dr"], "bdr": i["bdr"]} for i in x["interfaces"]} for r, x in es["routers"].items()} == ki
            edb = {r: canon_db(x["database"], eids, eng["ll"], rid2name) for r, x in es["routers"].items()}
            ldb = {r: canon_db(kdb[r], kids, kr["ll"], rid2name) for r in kdb}
            checks["database"] = edb == ldb
            ert = {r: sorted(({"network": v["network"], "gw": fe(v["via"][0]["gw"]), "iface": v["via"][0]["iface"], "cost": v["cost"]} for v in x["routes"]), key=lambda z: z["network"]) for r, x in es["routers"].items()}
            krt = {r: sorted(({**z, "gw": fl(z["gw"])} for z in kz[r]), key=lambda z: z["network"]) for r in kz}
            checks["routes (zebra: cost, next hop, interface)"] = ert == krt
            ekern = {r: [{k: z[k] for k in ("network", "gw", "iface")} for z in v] for r, v in ert.items()}
            kkern = {r: sorted(({**z, "gw": fl(z["gw"])} for z in kk[r]), key=lambda z: z["network"]) for r in kk}
            checks["kernel routes (prefix, next hop, interface)"] = ekern == kkern
            en = es["packets"]; kn_ = sum(1 for p in kr["packets"] if p["t"] <= ks["t"])
            ewin, kwin = eng["packets"][e_prev:en], kr["packets"][k_prev:kn_]
            ek, kk_ = kinds(ewin), kinds(kwin)
            checks["packet types per cable"] = ek == kk_
            eh = last_hellos([{**p, "src": fe(p["src"])} for p in eng["packets"][:en]], {}, {r: v for r, v in eids.items()})
            kh = last_hellos([{**p, "src": fl(p["src"])} for p in kr["packets"][:kn_]], {}, kids)
            checks["last Hello on every cable"] = eh == kh
            e_prev, k_prev = en, kn_
            ok = all(checks.values())
            nlsa = sum(len(v) for v in edb.values())
            rows.append((name, es["snapshot"], f"{sum(len(x['neighbors']) for x in es['routers'].values())} adjacencies, {sum(len(v) for v in ert.values())} routes, {nlsa} LSAs in all databases",
                         ", ".join(f'{c} {"✓" if v else "✗"}' for c, v in checks.items()), "✓" if ok else "✗"))
            if not ok:
                d = {}
                for c, v in checks.items():
                    if v: continue
                    if c == "neighbors": d[c] = {"engine": {r: x["neighbors"] for r, x in es["routers"].items()}, "linux": kn}
                    elif c == "interfaces": d[c] = {"engine": {r: x["interfaces"] for r, x in es["routers"].items()}, "linux": ki}
                    elif c == "database":
                        d[c] = {r: {"only engine": [x for x in edb[r] if x not in ldb[r]], "only Linux": [x for x in ldb[r] if x not in edb[r]]} for r in edb if edb[r] != ldb.get(r)}
                    elif c.startswith("routes"): d[c] = {"engine": ert, "linux": krt}
                    elif c.startswith("kernel"): d[c] = {"engine": ekern, "linux": kkern}
                    elif c == "packet types per cable": d[c] = {cb: {"engine": ek.get(cb), "linux": kk_.get(cb)} for cb in sorted(set(ek) | set(kk_)) if ek.get(cb) != kk_.get(cb)}
                    else: d[c] = {cb: {"engine": eh.get(cb), "linux": kh.get(cb)} for cb in sorted(set(eh) | set(kh)) if eh.get(cb) != kh.get(cb)}
                d["packets since the previous snapshot"] = {"engine": [pk_line(p) for p in ewin if p["type"] != "hello"][:80], "linux": [pk_line(p) for p in kwin if KIND.get(p["type"]) != "hello"][:80]}
                detail[f'{name}: {es["snapshot"]}'] = d
    md = ["| Network | Snapshot | What the engine shows | Checks | Match |", "|---|---|---|---|---|"]
    md += [f"| {a} | {b} | {c} | {d} | {e} |" for a, b, c, d, e in rows]
    (HERE / "results.md").write_text("\n".join(md) + "\n")
    (HERE / "mismatches.json").write_text(json.dumps(detail, indent=1))
    print("\n".join(md))
    if detail: print(json.dumps(detail, indent=1)[:12000]); l3.gh_note("error", "OSPFv3 engine vs FRR mismatch", json.dumps(detail))
    return 0 if not detail else 1


if __name__ == "__main__":
    if sys.argv[1:2] == ["--inner"]: inner()
    else:
        try: sys.exit(main())
        except (subprocess.CalledProcessError, RuntimeError) as e:
            l3.gh_note("error", "OSPFv3 validation crashed", f"{e}\nstdout: {(getattr(e, 'stdout', '') or '')[-3000:]}\nstderr: {(getattr(e, 'stderr', '') or '')[-6000:]}")
            print((getattr(e, 'stderr', '') or str(e))[-6000:], file=sys.stderr)
            raise
