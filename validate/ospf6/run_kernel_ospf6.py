#!/usr/bin/env python3
"""OSPFv3: the engine vs FRRouting ospf6d in Linux namespaces.

    sudo python3 validate/ospf6/run_kernel_ospf6.py        # on a Mac: validate/docker/run.sh ospf6

Built like validate/ripng: the network is the one validate/ipv6 builds, every router with an `ospf6` key runs zebra + ospf6d
configured from the spec, tcpdump records every OSPF packet (IP protocol 89) sent out of every interface.

This first version only RECORDS what ospf6d does (packets decoded, `show ipv6 ospf6 ...`, kernel routes) so the engine can be
written against facts. It compares nothing yet.
"""
import ipaddress, json, os, re, shutil, struct, subprocess, sys, tempfile, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT / "validate" / "l3")); sys.path.insert(0, str(ROOT / "validate" / "ipv6"))
import run_kernel_l3 as l3  # noqa: E402
import run_kernel_ipv6 as v6  # noqa: E402

SPECS = ["ospf6-chain"]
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
        for n in routers: self.frr[n["name"]] = self.write_conf(n)
        for n in routers:
            d = self.frr[n["name"]]; c = self.conf_dir(n["name"])
            self.procs.append(subprocess.Popen(["ip", "netns", "exec", self.ns[n["name"]], f"{FRR}/zebra", "-f", f"{c}/zebra.conf", "-i", f"{d}/zebra.pid",
                                                "-z", f"{d}/zserv.api", "--vty_socket", d, "-P", "0"],
                                               stdout=open(f"{self.tmp2}/zebra-{n['name']}.log", "w"), stderr=subprocess.STDOUT))
        time.sleep(2)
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
        for ifn, c in o.get("interfaces", {}).items():
            conf += [f"interface {ifn}", " ipv6 ospf6 area 0.0.0.0", f" ipv6 ospf6 hello-interval {o.get('hello', 10)}", f" ipv6 ospf6 dead-interval {o.get('dead', 40)}"]
            if c.get("passive"): conf += [" ipv6 ospf6 passive"]
            conf += ["!"]
        conf += ["router ospf6", f" ospf6 router-id {o['routerId']}", "!"]
        Path(f"{d}/ospf6d.conf").write_text("\n".join(conf) + "\n")
        Path(f"{d}/zebra.conf").write_text(f"hostname {n['name']}\n")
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
    spec = json.loads((HERE / f"{name}.json").read_text()); steps = json.loads((HERE / f"{name}.steps.json").read_text())
    k = Ospf6Net(spec); out = []; clock = 0.0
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
                snap = {"t": time.time() - k.t0, "snapshot": s["snapshot"], "vty": {}, "kernel": {}}
                for r in k.frr:
                    snap["vty"][r] = {c: k.vty(r, c) for c in ("show ipv6 ospf6 neighbor", "show ipv6 ospf6 interface", "show ipv6 ospf6 database", "show ipv6 ospf6 database detail", "show ipv6 ospf6 route", "show ipv6 route")}
                    snap["kernel"][r] = l3.nsx(k.ns[r], "ip", "-6", "route", "show")
                out.append(snap)
        packets = k.packets(); ll = k.ll
    finally:
        k.close()
    return {"steps": out, "packets": packets, "ll": ll}


def inner():
    l3.sh("mount", "-t", "tmpfs", "none", "/run")
    print(json.dumps({name: kernel_run(name) for name in sys.argv[2:] or SPECS}))


def main():
    need = ["unshare", "ip", "tcpdump", "nft", "vtysh", f"{FRR}/ospf6d", f"{FRR}/zebra"]
    if os.geteuid() != 0 or not all(shutil.which(x) or os.path.exists(x) for x in need):
        print("Needs root, unshare, iproute2, tcpdump, nftables and FRRouting (zebra, ospf6d, vtysh).")
        if os.environ.get("GITHUB_ACTIONS"): print("This check is required in CI: failing instead of skipping."); return 1
        print("Skipping."); return 0
    names = sys.argv[1:] or SPECS
    kern = json.loads(subprocess.run(["unshare", "-n", "-m", sys.executable, __file__, "--inner", *names], check=True,
                                     capture_output=True, text=True, timeout=1200).stdout)
    for name in names:
        kr = kern[name]; ll = kr["ll"]; f = lambda a: ll.get(a, a)
        print(f"===== {name}: ospf6d packets =====")
        for p in kr["packets"]:
            q = {k: v for k, v in p.items() if k not in ("t", "cable", "src", "dst")}
            print(f'{p["t"]:7.2f} {p["cable"]:14} {f(p["src"])} -> {f(p["dst"])} {json.dumps(q)}')
        for s in kr["steps"]:
            print(f'===== snapshot {s.get("snapshot", s.get("ping"))} at {s["t"]:.1f}s =====')
            for r, cmds in s.get("vty", {}).items():
                for c, o in cmds.items(): print(f"--- {r}: {c}\n{o}")
                print(f"--- {r}: kernel ip -6 route\n{s['kernel'][r]}")
            if "result" in s: print(json.dumps(s["result"])[:400])
    return 0


if __name__ == "__main__":
    if sys.argv[1:2] == ["--inner"]: inner()
    else: sys.exit(main())
