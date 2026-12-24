#!/usr/bin/env python3
"""IPv6 basics: the engine vs Linux, frame for frame (addresses, neighbor discovery, ICMPv6 echo, static routes).

    sudo python3 validate/ipv6/run_kernel_ipv6.py        # on a Mac: validate/docker/run.sh ipv6

The network is built from namespaces like validate/l3 (it reuses that harness with IPv6 left on for hosts and routers, off for
switches). Linux settings that change which frames appear are pinned to what the engine models: duplicate address detection
where the node has no `dad` key (nodad; with `dad` the probes are compared like any other frame: interfaces come up at the first action), no router solicitations or advertisements, ICMP rate limit off, no neighbor reachability re-probing, and an nftables rule
that drops the link's own chatter on output (MLD reports, router solicitations) so only neighbor
discovery and the echo traffic are counted. Hosts and routers use global addresses and static routes via global addresses
(link-local addresses are not modelled).
"""
import ipaddress, json, os, shlex, shutil, socket, struct, subprocess, sys, tempfile, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT / "validate" / "l3"))
import run_kernel_l3 as l3  # noqa: E402

SPECS = ["ipv6-lab", "ipv6-ra", "ipv6-connected", "ipv6-dad", "ipv6-ll", "ipv6-advert"]
# IPV6_RENDER=cli leaves out the networks whose SLAAC and duplicate detection the harness brings up in stages from the spec. `ipv6-advert` is in:
# its routers and switch come from the rendered commands, radvd.conf included; its autoconfiguring PCs are set up from the spec (the export has no
# commands for them).
if os.environ.get("IPV6_RENDER") == "cli": SPECS = [x for x in SPECS if x not in ("ipv6-ra", "ipv6-connected", "ipv6-dad")]

CHATTER = """table ip6 opr_quiet {
  chain out { type filter hook output priority 0; policy accept;
    icmpv6 type { nd-router-solicit, mld-listener-report, mld2-listener-report, mld-listener-done } drop
  }
}
"""


# Router advertisements: the host's own router solicitation is wanted here, so only MLD and DAD chatter is dropped.
CHATTER_RA = """table ip6 opr_quiet {
  chain out { type filter hook output priority 0; policy accept;
    icmpv6 type { mld-listener-report, mld2-listener-report, mld-listener-done } drop
  }
}
"""


def radvd_conf(n):
    """radvd.conf for a router's `ra` key. Linux needs MaxRtrAdvInterval >= 4 s and a default lifetime of 0 or at least that; the spec's interval
    is the maximum, the minimum is a third of it (radvd's default). The validator never waits as long as the minimum, so the jitter between them
    does not show; the start-up burst of unsolicited advertisements (up to three, at most 16 s apart) is waited out before the first action."""
    out = []
    settings = dict(n.get("ra", {}))
    if n.get("ipv6UnicastRouting"):
        # the connected prefix (none on a port with only a link-local address), and the one `ipv6 nd prefix` names beside it
        for port in {**n.get("ifaces6", {}), **n.get("linkLocal6", {})}:
            address = n.get("ifaces6", {}).get(port)
            own = [str(ipaddress.ip_interface(address).network)] if address and not ipaddress.ip_interface(address).is_link_local else []
            named = settings.get(port, {}).get("prefix")
            more = [named] if named and (not own or ipaddress.ip_network(named) != ipaddress.ip_network(own[0])) else []
            settings[port] = {"validLifetime": 2592000, "preferredLifetime": 604800, **settings.get(port, {}), "prefixes": own + more}
    for ifn, r in settings.items():
        if r.get("suppress"):
            continue
        mx = r.get("interval", 600); mn = max(3, int(mx / 3))
        prefixes = "".join(f"  prefix {p} {{\n    AdvOnLink on;\n    AdvAutonomous {'on' if r.get('autonomous', True) else 'off'};\n    AdvValidLifetime {r.get('validLifetime', 86400)};\n    AdvPreferredLifetime {r.get('preferredLifetime', 14400)};\n  }};\n"
                           for p in r.get("prefixes", [r["prefix"]] if "prefix" in r else []))
        out.append(f"interface {ifn} {{\n  AdvSendAdvert on;\n  MinRtrAdvInterval {mn};\n  MaxRtrAdvInterval {mx};\n  AdvDefaultLifetime {r.get('routerLifetime', 1800)};\n"
                   f"  AdvManagedFlag {'on' if r.get('managed') else 'off'};\n  AdvOtherConfigFlag {'on' if r.get('other') else 'off'};\n{prefixes}}};\n")
    return "\n".join(out)


def ra_content(pkt):
    """What one captured router advertisement (an Ethernet frame) says, in the form engine/tools/run_spec.mjs reports with OPR_RA_CONTENT."""
    ip = lambda b: socket.inet_ntop(socket.AF_INET6, b)
    o = 54   # ICMPv6 header
    out = {"src": ip(pkt[22:38]), "dst": ip(pkt[38:54]), "hopLimit": pkt[21], "curHopLimit": pkt[o + 4], "flags": pkt[o + 5],
           "routerLifetime": struct.unpack("!H", pkt[o + 6:o + 8])[0], "reachable": struct.unpack("!I", pkt[o + 8:o + 12])[0],
           "retrans": struct.unpack("!I", pkt[o + 12:o + 16])[0], "slla": None, "options": [], "prefixes": []}
    p = o + 16
    end = 54 + struct.unpack("!H", pkt[18:20])[0]
    while p + 2 <= end and pkt[p + 1]:
        kind, size = pkt[p], pkt[p + 1] * 8
        out["options"].append(kind)
        if kind == 1: out["slla"] = ":".join(f"{b:02x}" for b in pkt[p + 2:p + 8])
        if kind == 3:
            valid, preferred = struct.unpack("!II", pkt[p + 4:p + 12])
            out["prefixes"].append({"cidr": f"{ip(pkt[p + 16:p + 32])}/{pkt[p + 2]}", "flags": pkt[p + 3], "valid": valid, "preferred": preferred})
        p += size
    out["options"].sort()
    out["prefixes"].sort(key=lambda x: x["cidr"])
    return out


class Net6(l3.KernelNet):
    capture_filter = "icmp6"

    def __init__(self, spec):
        keep = l3.no_ipv6
        l3.no_ipv6 = lambda ns=None, iface=None: None     # leave IPv6 on; the switches are quieted below
        try:
            super().__init__(spec)
        finally:
            l3.no_ipv6 = keep
        self.commands = {}
        self.auto = any(n.get("slaac") or n.get("ra") or n.get("ipv6UnicastRouting") for n in spec["nodes"])
        self.pin = self.auto or any(n.get("dad") for n in spec["nodes"]) or any(len(r) == 4 for n in spec["nodes"] for r in n.get("routes6", []))   # engine MACs, and interfaces of `dad` nodes stay off until the first action
        self.tmp = tempfile.mkdtemp(); self.enabled = False
        if self.pin:
            # Addresses built from a MAC (link-local, SLAAC) must be the engine's: give every interface the engine's MAC. The kernel made the
            # link-local address from the old one, so IPv6 is switched off on the interface around the change and comes back with the new one.
            macs = json.loads(l3.sh("node", str(ROOT / "engine" / "tools" / "macs.mjs"), str(HERE / f"{spec['_file']}.json")))
            self.macs = macs
            for n in spec["nodes"]:
                if n["kind"] == "switch": continue
                for ifn in [i for (node, i) in self.ifmap if node == n["name"]]:
                    p = f"net.ipv6.conf.{ifn}.disable_ipv6"
                    l3.sysctl(self.ns[n["name"]], p, 1); l3.sh("ip", "-n", self.ns[n["name"]], "link", "set", ifn, "address", macs[f"{n['name']}:{ifn}"])
                    if ifn not in (n.get("slaac") or []) and not n.get("dad"): l3.sysctl(self.ns[n["name"]], p, 0)   # autoconfigured interfaces, and every interface of a `dad` node, stay off until the first action
        self.rendered_radvd = {}
        for n in spec["nodes"]:
            ns = self.ns[n["name"]]
            dadv = 1 if n.get("dad") else 0   # duplicate address detection: on for `dad` nodes (one probe, Linux's default), off (nodad) for the rest
            if os.environ.get("IPV6_RENDER") == "cli" and not n.get("slaac"):
                # IPV6_RENDER=cli: every device is configured only by the commands the device CLI renders for it (opr-cli --render linux --lab-parity),
                # not by the settings below. The comparison with the engine is unchanged.
                cmds = [c for c in l3.sh("node", str(ROOT / "cli" / "bin" / "opr-cli.mjs"), str(HERE / f"{spec['_file']}.json"), n["name"], "--render", "linux", "--lab-parity").splitlines() if c.strip()]
                self.commands[n["name"]] = cmds
                if n["kind"] == "switch": l3.sh("ip", "-n", ns, "link", "del", "br0")   # the base setup made br0; the rendered commands create it themselves
                elif n.get("ifaces"): l3.sh("ip", "-n", ns, "-4", "addr", "flush", "scope", "global")   # likewise the IPv4 addresses (and the routes with them)
                # A `dad` node's interfaces stay off until the first action: its addresses and routes (`ip -6 ...`) are applied then, by enable().
                self.later = getattr(self, "later", {})
                self.later[n["name"]] = [c for c in cmds if n.get("dad") and c.startswith("ip -6 ")]
                for c in cmds:
                    if c in self.later[n["name"]]: continue
                    if c.startswith("radvd "): continue   # radvd is started below, on the rendered file
                    words = shlex.split(c)
                    if words[0] == "printf" and words[-2:] == [">", "/etc/radvd.conf"]:
                        self.rendered_radvd[n["name"]] = "".join(line + "\n" for line in words[2:-2])
                        continue
                    self.run_cmd(n["name"], c)
                if n["kind"] == "switch": self.pin_bridge(n)
                continue
            if n["kind"] == "switch":
                self.configure_switch(n)
                continue
            for k, v in [("net.ipv6.conf.all.accept_dad", dadv), ("net.ipv6.conf.default.accept_dad", dadv), ("net.ipv6.conf.all.router_solicitations", 0),
                         ("net.ipv6.conf.default.router_solicitations", 0), ("net.ipv6.conf.all.accept_ra", 0), ("net.ipv6.conf.default.accept_ra", 0),
                         ("net.ipv6.conf.all.use_tempaddr", 0), ("net.ipv6.conf.default.use_tempaddr", 0), ("net.ipv6.conf.all.addr_gen_mode", 0), ("net.ipv6.conf.default.addr_gen_mode", 0),
                         ("net.ipv6.conf.all.accept_redirects", 0), ("net.ipv6.icmp.ratelimit", 0),
                         ("net.ipv6.conf.all.forwarding", 1 if n["kind"] == "router" else 0)]:
                l3.sysctl(ns, k, v)
            # Writing `all` does not reach interfaces that already exist (only `default` applies, to new ones): pin each interface that does not autoconfigure.
            for ifn in [i for (node, i) in self.ifmap if node == n["name"] and i not in (n.get("slaac") or [])]:
                for k, v in [("accept_ra", 0), ("router_solicitations", 0), ("accept_dad", dadv), ("router_solicitation_delay", 0), ("accept_redirects", 0)]:
                    l3.sysctl(ns, f"net.ipv6.conf.{ifn}.{k}", v)
            # The engine does not model reachability re-confirmation (NUD): pin Linux so a used entry is not probed again within a run.
            for ifn in n.get("slaac") or []:   # a host that autoconfigures: one solicitation, then the advertisement decides
                for k, v in [("accept_ra", 1), ("router_solicitations", 1), ("autoconf", 1), ("accept_ra_defrtr", 1), ("accept_ra_pinfo", 1), ("accept_dad", dadv), ("router_solicitation_delay", 0)]:
                    l3.sysctl(ns, f"net.ipv6.conf.{ifn}.{k}", v)
            for ifn in set(n.get("ifaces6") or {}) | set(n.get("linkLocal6") or {}) | set(n.get("slaac") or []):   # (an autoconfigured interface is switched off here, so its table may not exist yet: tolerated)
                l3.nsx(ns, "sh", "-c", f"echo 3600 > /proc/sys/net/ipv6/neigh/{ifn}/delay_first_probe_time || true; ls -d /proc/sys/net/ipv6/neigh/{ifn}/ 1>&2")
            subprocess.run(["ip", "netns", "exec", ns, "nft", "-f", "-"], input=CHATTER_RA if self.auto else CHATTER, text=True, check=True)
            if not n.get("dad"): self.configure(n)
        # tcpdump on every cable end, outgoing frames only: the ICMPv6 message type of each one, so a wrong solicitation or advertisement shows up
        self.caps = []; self.seen = {}
        for (node, ifn), peer in self.ifmap.items():
            f = f"{self.tmp}/{node}-{ifn}.pcap"
            p = subprocess.Popen(["ip", "netns", "exec", self.ns[node], "tcpdump", "--immediate-mode", "-i", ifn, "-Q", "out", "-U", "-n", "-s", "0", "-Z", "root", "-w", f, self.capture_filter],
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            self.procs.append(p); self.caps.append((f"{node}:{ifn}>{peer}", f))
        self.setup_services()
        self.radvd = []
        for n in spec["nodes"]:
            if not (n.get("ra") or n.get("ipv6UnicastRouting")): continue
            # IPV6_RENDER=cli: the file is the one the CLI rendered, so a router without one there sends nothing and the comparison fails
            text = self.rendered_radvd.get(n["name"], "") if os.environ.get("IPV6_RENDER") == "cli" else radvd_conf(n)
            if not text: continue
            conf = f"{self.tmp}/{n['name']}.radvd.conf"; open(conf, "w").write(text); os.chmod(conf, 0o644)
            log = open(f"{self.tmp}/{n['name']}.radvd.log", "w"); self.radvd.append(log.name)
            self.procs.append(subprocess.Popen(["ip", "netns", "exec", self.ns[n["name"]], "radvd", "-n", "-C", conf, "-p", f"{self.tmp}/{n['name']}.radvd.pid", "-u", "root", "-m", "stderr"],
                                               stdout=log, stderr=log))
        # radvd sends up to three unsolicited advertisements when it starts (at most 16 s apart): wait them out, so the first action sees only what a
        # solicitation causes. Its next unsolicited one is at least a third of the interval away. Otherwise just let the start-up chatter (MLD, DAD) pass.
        time.sleep(55 if self.radvd else 3)
        self.types()    # remember how much each capture holds now: only later packets belong to an action

    def setup_services(self):
        pass

    def configure_switch(self, node):
        ns = self.ns[node["name"]]
        if not (node.get("ifaces6") or node.get("linkLocal6")):
            l3.nsx(ns, "sysctl", "-qw", "net.ipv6.conf.all.disable_ipv6=1", "net.ipv6.conf.default.disable_ipv6=1")
            return
        # A Layer 3 switch: IPv6 on its VLAN interfaces only (not on the bridge or its ports), routed unless `no ip routing` comes without
        # `ipv6 unicast-routing`; `no ip routing` alone turns IPv4 forwarding off.
        for port in ["br0", *[i for (n, i) in self.ifmap if n == node["name"]]]: l3.sysctl(ns, f"net.ipv6.conf.{port}.disable_ipv6", 1)
        routed = node.get("ipRouting", True)
        l3.sysctl(ns, "net.ipv4.ip_forward", 1 if routed else 0)
        l3.sysctl(ns, "net.ipv6.conf.all.forwarding", 1 if routed or node.get("ipv6UnicastRouting") else 0)
        l3.sysctl(ns, "net.ipv6.icmp.ratelimit", 0)
        for ifn in {**node.get("ifaces6", {}), **node.get("linkLocal6", {})}:
            for k in ("accept_dad", "accept_ra", "router_solicitations", "accept_redirects"): l3.sysctl(ns, f"net.ipv6.conf.{ifn}.{k}", 0)
            l3.sysctl(ns, f"net.ipv6.neigh.{ifn}.delay_first_probe_time", 3600)
        subprocess.run(["ip", "netns", "exec", ns, "nft", "-f", "-"], input=CHATTER_RA, text=True, check=True)
        self.pin_bridge(node)
        self.configure(node)

    def pin_bridge(self, node):
        """The engine's bridge address on br0 and its VLAN interfaces, so neighbor entries and the advertisements' source option match."""
        ns, mac = self.ns[node["name"]], getattr(self, "macs", {}).get(f"{node['name']}:br0")
        if not mac: return
        for ifn in ["br0", *[i for i in node.get("ifaces") or {} if i.startswith("vlan")]]: l3.sh("ip", "-n", ns, "link", "set", ifn, "address", mac)

    def inspect_packet(self, key, packet):
        pass

    def run_cmd(self, name, c):
        r = subprocess.run(["ip", "netns", "exec", self.ns[name], *shlex.split(c)], capture_output=True, text=True)
        if r.returncode != 0: raise RuntimeError(f"{name}: `{c}` failed: {r.stderr.strip()}")

    def configure(self, n):
        """Addresses and routes of one node. A `dad` node gets them at the first action, so its probes are part of what is compared."""
        ns = self.ns[n["name"]]
        for ifn, cidr in (n.get("ifaces6") or {}).items(): l3.sh("ip", "-n", ns, "-6", "addr", "add", cidr, "dev", ifn, *([] if n.get("dad") else ["nodad"]))
        for ifn, address in (n.get("linkLocal6") or {}).items():   # a typed link-local address takes the place of the one made from the MAC
            l3.sysctl(ns, f"net.ipv6.conf.{ifn}.addr_gen_mode", 1)
            l3.sh("ip", "-n", ns, "-6", "addr", "flush", "dev", ifn, "scope", "link")
            l3.sh("ip", "-n", ns, "-6", "addr", "add", f"{address}/64", "dev", ifn, *([] if n.get("dad") else ["nodad"]))
        for dst, via, *options in n.get("routes6", []):
            distance, dev = (options + [None, None])[:2]
            l3.sh("ip", "-n", ns, "-6", "route", "add", "default" if dst == "::/0" else dst, "via", via, *(["dev", dev] if dev else []), *(["metric", str(distance)] if distance else []))
        if n.get("gw6"): l3.sh("ip", "-n", ns, "-6", "route", "add", "default", "via", n["gw6"])

    def enable(self):
        """First action: the interfaces of `dad` nodes come up with their addresses (each is probed once), autoconfigured ones one after another."""
        self.enabled = True
        for n in self.spec["nodes"]:
            if n["kind"] == "switch" or not n.get("dad"): continue
            for ifn in (n.get("ifaces6") or {}): l3.sysctl(self.ns[n["name"]], f"net.ipv6.conf.{ifn}.disable_ipv6", 0)
            if os.environ.get("IPV6_RENDER") == "cli":
                for c in self.later.get(n["name"], []): self.run_cmd(n["name"], c)
            else: self.configure(n)
        if self.auto: self.enable_slaac()

    def types(self):
        """ICMPv6 types sent per cable direction since the last call, in capture order (read from the pcap files)."""
        out = {}; self.trace = {}; self.adverts = {}
        for key, f in self.caps:
            try: data = open(f, "rb").read()
            except OSError: continue
            if len(data) < 24: continue
            end = "<" if data[:4] == b"\xd4\xc3\xb2\xa1" else ">"
            pos = 24; n = 0
            while pos + 16 <= len(data):
                incl = struct.unpack(end + "I", data[pos + 8:pos + 12])[0]
                if pos + 16 + incl > len(data): break
                pkt = data[pos + 16:pos + 16 + incl]; pos += 16 + incl; n += 1
                if n <= self.seen.get(key, 0): continue
                self.inspect_packet(key, pkt)
                if len(pkt) > 54 and pkt[12:14] == b"\x86\xdd" and pkt[20] == 58:
                    out.setdefault(key, []).append(pkt[54])
                    if pkt[54] == 134: self.adverts.setdefault(key, []).append(ra_content(pkt))
                    # a readable trace of what Linux sent (time since the capture started, type, addresses, neighbor target), printed with any mismatch
                    t = struct.unpack(end + "II", data[pos - 16 - incl:pos - 8 - incl]); ip = lambda b: socket.inet_ntop(socket.AF_INET6, b)
                    tgt = f" target {ip(pkt[62:78])}" if pkt[54] in (135, 136) and len(pkt) >= 78 else ""
                    self.trace.setdefault(key, []).append(f"{t[0] % 1000}.{t[1] // 1000:03d} type {pkt[54]} {ip(pkt[22:38])} > {ip(pkt[38:54])}{tgt}")
            self.seen[key] = n
        return out

    def enable_slaac(self):
        """The autoconfigured interfaces come up now (the engine's hosts send their router solicitation when the run starts)."""
        first = True
        for n in self.spec["nodes"]:
            for ifn in n.get("slaac") or []:
                if not first: time.sleep(3.0)   # three seconds apart, in spec order, like the engine (engine/src/ipv6.js start()): the kernel's probe timing varies by about a second, so one host's solicitation and the router's answer are clear of the next host's
                first = False
                l3.nsx(self.ns[n["name"]], "sh", "-c", f"echo 3600 > /proc/sys/net/ipv6/neigh/{ifn}/delay_first_probe_time || true")
                # Pin what makes the first solicitation random: no random solicitation delay (the engine sends at once; the delay also staggers the probe).
                # Duplicate address detection is on for a `dad` node (one probe, then the solicitation) and off otherwise.
                dadv = 1 if n.get("dad") else 0
                for k, v in (("accept_dad", dadv), ("dad_transmits", dadv), ("router_solicitation_delay", 0)):
                    l3.sysctl(self.ns[n["name"]], f"net.ipv6.conf.{ifn}.{k}", v)
                l3.sysctl(self.ns[n["name"]], f"net.ipv6.conf.{ifn}.disable_ipv6", 0)

    def slaac_state(self):
        """What autoconfiguration built on each autoconfigured interface: global addresses and default routes (the engine's `slaac` entry)."""
        out = {}
        for n in self.spec["nodes"]:
            if not n.get("slaac"): continue
            addrs, routes = [], []
            for ifn in n["slaac"]:
                for a in json.loads(l3.nsx(self.ns[n["name"]], "ip", "-6", "-j", "addr", "show", "dev", ifn, "scope", "global") or "[]"):
                    for ai in a.get("addr_info", []):
                        if ai.get("family") == "inet6": addrs.append({"iface": ifn, "address": str(ipaddress.ip_address(ai["local"])), "prefixLength": ai["prefixlen"]})
                for r in json.loads(l3.nsx(self.ns[n["name"]], "ip", "-6", "-j", "route", "show", "default", "dev", ifn) or "[]"):
                    routes.append({"iface": ifn, "destination": "::/0", "via": str(ipaddress.ip_address(r["gateway"]))})
            out[n["name"]] = {"addresses": addrs, "routes": routes}
        return out

    def flush(self):
        super().flush()
        for n in self.spec["nodes"]:
            if n["kind"] != "switch" or n.get("ifaces6"): l3.nsx(self.ns[n["name"]], "ip", "-6", "neigh", "flush", "all", check=False)

    def act(self, a):
        if self.pin and not self.enabled: self.enable()
        if a["do"] == "wait":
            time.sleep(a["seconds"]); return {"waited": a["seconds"]}
        if a["do"] == "addr6":
            l3.sh("ip", "-n", self.ns[a["src"]], "-6", "addr", "add", a["address"], "dev", a["iface"])
            return {"added": True, "address": a["address"]}
        if a["do"] == "ping" and ":" not in a["dst"]: return super().act(a)   # IPv4: validate/l3's probe
        ns = self.ns[a["src"]]
        return json.loads(l3.nsx(ns, sys.executable, str(HERE / "probe6.py"), "ping", a["dst"], str(a.get("ttl", 64)), str(a.get("timeout", 2))))


def kernel_run(name):
    spec = json.loads((HERE / f"{name}.json").read_text()); spec["_file"] = name; actions = json.loads((HERE / f"{name}.actions.json").read_text())
    k = Net6(spec); out = []
    try:
        for a in actions:
            k.flush(); k.types(); before = k.counters(); r = k.act(a); time.sleep(a.get("settle", 1)); after = k.counters(); time.sleep(0.3)
            out.append({"action": a, "result": r, "frames": {key: after[key] - before.get(key, 0) for key in after if after[key] - before.get(key, 0)}, "icmp6": k.types(), "adverts": k.adverts, "trace": k.trace, "slaac": k.slaac_state() or None})
    finally:
        k.close()
    return out


def inner():
    l3.sh("mount", "-t", "tmpfs", "none", "/run")
    print(json.dumps({name: kernel_run(name) for name in SPECS}))


def comparable(r): return {k: v for k, v in r.items() if k not in ("rtt_ms", "time")}   # time: the engine's clock after a wait; Linux has no such number


def norm_slaac(s):
    """Autoconfigured addresses and routes, in a fixed order (None when the spec has no autoconfiguration)."""
    if s is None: return None
    return {name: {"addresses": sorted(v["addresses"], key=json.dumps), "routes": sorted(v["routes"], key=json.dumps)} for name, v in s.items()}


def main():
    if os.geteuid() != 0 or not all(shutil.which(x) for x in ("unshare", "ip", "nft")):
        print("Needs root, unshare, iproute2 and nftables.")
        if os.environ.get("GITHUB_ACTIONS"): print("This check is required in CI: failing instead of skipping."); return 1
        print("Skipping."); return 0
    kern = json.loads(subprocess.run(["unshare", "-n", "-m", sys.executable, __file__, "--inner"], check=True, stdout=subprocess.PIPE, text=True, timeout=900).stdout)
    rows, detail = [], {}
    for name in SPECS:
        os.environ["OPR_RA_CONTENT"] = "1"
        eng = json.loads(l3.sh("node", str(ROOT / "engine" / "tools" / "run_spec.mjs"), str(HERE / f"{name}.json"), str(HERE / f"{name}.actions.json")))
        assert len(eng) == len(kern[name]), f"{name}: engine ran {len(eng)} actions, Linux {len(kern[name])}"
        for e, k in zip(eng, kern[name]):
            a = e["action"]; same = comparable(e["result"]) == comparable(k["result"])
            keys = sorted(set(e["frames"]) | set(k["frames"]))
            diffs = {key: (e["frames"].get(key, 0), k["frames"].get(key, 0)) for key in keys if e["frames"].get(key, 0) != k["frames"].get(key, 0)}
            tkeys = sorted(set(e["icmp6"]) | set(k["icmp6"]))
            tdiffs = {key: (e["icmp6"].get(key, []), k["icmp6"].get(key, [])) for key in tkeys if e["icmp6"].get(key, []) != k["icmp6"].get(key, [])}
            sdiff = {"engine": norm_slaac(e.get("slaac")), "linux": norm_slaac(k.get("slaac"))} if norm_slaac(e.get("slaac")) != norm_slaac(k.get("slaac")) else None
            # every router advertisement, cable by cable, in order: addresses, hop limits, flags, lifetimes, options and prefixes
            adiff = {key: (e["adverts"].get(key, []), k["adverts"].get(key, [])) for key in sorted(set(e["adverts"]) | set(k["adverts"])) if e["adverts"].get(key, []) != k["adverts"].get(key, [])}
            ok = same and not diffs and not tdiffs and not sdiff and not adiff
            res = e["result"]
            summary = ("ok" if res.get("ok") else res.get("error", "?")) + (f' from {res["from"]}' if res.get("from") else "")
            ttl = f' (hop limit {a["ttl"]})' if "ttl" in a else ""
            what = f'ping {a["src"]} → {a["dst"]}{ttl}' if a["do"] == "ping" else f'{a["src"]} adds {a["address"]} on {a["iface"]}' if a["do"] == "addr6" else f'wait {a["seconds"]} s (interfaces come up, addresses are probed, hosts autoconfigure)'
            if a["do"] == "addr6": summary = "added: " + ("yes" if res.get("added") else "no")
            if a["do"] == "wait": summary = "; ".join(f'{n}: {", ".join(x["address"] for x in v["addresses"]) or "no address"}' + (f' via {v["routes"][0]["via"]}' if v["routes"] else "") for n, v in (e.get("slaac") or {}).items())
            rows.append((name, what, summary, f'{sum(e["frames"].values())} frames on {len(e["frames"])} cable directions, types checked', "✓" if ok else "✗"))
            if not ok: detail[f'{name}: {what}'] = {"engine": comparable(e["result"]), "linux": comparable(k["result"]), "frame_diffs": diffs, "icmp6_type_diffs (engine, linux)": tdiffs, "autoconfig_diffs": sdiff, "advertisement_diffs (engine, linux)": adiff, "linux_trace": k.get("trace")}
    md = ["| Network | Action | Engine result (same in Linux?) | Frames and ICMPv6 types (engine = Linux, cable by cable?) | Match |", "|---|---|---|---|---|"]
    md += [f"| {a} | {b} | {c} | {d} | {e} |" for a, b, c, d, e in rows]
    sfx = "-cli" if os.environ.get("IPV6_RENDER") == "cli" else ""   # the CLI-rendered run keeps its own result files
    (HERE / f"results{sfx}.md").write_text("\n".join(md) + "\n"); (HERE / f"mismatches{sfx}.json").write_text(json.dumps(detail, indent=1))
    print("\n".join(md))
    l3.gh_note("notice", "IPv6 results.md", "\n".join(md)); l3.gh_note("notice", "IPv6 mismatches.json", json.dumps(detail))
    if detail: print(json.dumps(detail, indent=1)[:5000]); l3.gh_note("error", "IPv6 engine vs Linux mismatch", json.dumps(detail))
    return 0 if not detail else 1


if __name__ == "__main__":
    if sys.argv[1:] == ["--inner"]: inner()
    else: sys.exit(main())
