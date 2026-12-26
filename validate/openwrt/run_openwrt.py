#!/usr/bin/env python3
"""The device CLI's OpenWrt rendering, applied by a real OpenWrt (its own `uci`) and read back.

    python3 validate/openwrt/run_openwrt.py        (needs docker; CI runs it on the runner)

For every device of every example lab that has addresses or static routes, this renders the UCI batch with

    node cli/bin/opr-cli.mjs SPEC DEVICE --render openwrt

feeds it to `uci batch` inside the official OpenWrt rootfs container (an empty /etc/config/network and dhcp), then reads
the result back with `uci show network` and compares it with the spec: every interface address and mask, and
every static route (target, mask, gateway), for IPv4 and IPv6, every NAT zone, masquerade, static redirect and source rule, and the DHCP pools on local subnets as exactly the ranges left to hand out (interface, start, limit, lease) (ip6addr lists and route6 sections). This proves OpenWrt itself accepts what the CLI renders and stores
exactly the engine's configuration. It does not boot netifd (no kernel configuration is applied here).
"""
import glob, ipaddress, json, os, re, signal, subprocess, sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
IMAGE = os.environ.get("OPENWRT_IMAGE", "openwrt/rootfs:x86_64-23.05.5")

def note(level, title, text):
    """On GitHub Actions also an annotation (readable with `gh api .../annotations` when the raw log is not)."""
    if os.environ.get("GITHUB_ACTIONS"):
        esc = str(text)[:9000].replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
        print(f"::{level} title={title}::{esc}", flush=True)

def sh(args, stdin=None):
    return subprocess.run(args, input=stdin, capture_output=True, text=True, cwd=ROOT)

def render(spec, dev):
    r = sh(["node", "cli/bin/opr-cli.mjs", spec, dev, "--render", "openwrt"])
    if r.returncode: raise RuntimeError(f"render {spec} {dev}: {r.stderr.strip()[:300]}")
    return r.stdout

def apply(cmds):
    # the image has no network file, but its dhcp file holds sample pools for `lan` and `wan`: start without them, so every pool found comes from the export
    script = "mkdir -p /etc/config /var/lock; touch /etc/config/network /etc/config/firewall; : > /etc/config/dhcp; uci batch || exit 3; uci show network; uci show dhcp; uci show firewall"
    name = f"opr-openwrt-{os.getpid()}"
    try: r = sh(["docker", "run", "--rm", "-i", "--name", name, IMAGE, "sh", "-c", script], stdin=cmds)
    except TimeoutError:         # stopping the client leaves the container running
        sh(["docker", "rm", "-f", name])
        raise
    if r.returncode: return None, r.stderr or r.stdout
    return r.stdout, ""

def parse(show):
    secs = {}
    for line in show.splitlines():
        m = re.match(r"((?:network|dhcp|firewall)\.[^.=]+)(?:\.(\w+))?=(.*)$", line)
        if not m: continue
        name, opt, val = m.groups()   # name is "file.section", so sections of different files cannot collide
        d = secs.setdefault(name, {})
        if opt:
            vals = re.findall(r"'([^']*)'", val)
            d[opt] = val.strip("'") if len(vals) < 2 else vals      # a UCI list prints as 'a' 'b'
            if opt in ("ip6addr", "ports", "dhcp_option", "network", "masq_src", "ra_flags"): d[opt] = vals
        else: d["_type"] = val.strip("'")
    return secs

def pull():
    r = sh(["docker", "pull", IMAGE])
    if r.returncode:
        note("error", "OpenWrt image", f"docker pull {IMAGE} failed: {r.stderr.strip()[-600:]}")
        sys.exit(f"docker pull {IMAGE} failed: {r.stderr.strip()[-600:]}")

def remaining(first, last, taken):
    """The addresses of [first, last] outside every `taken` range, as inclusive (first, last) numbers. Worked out here from the spec, not by the engine."""
    free = [(int(ipaddress.ip_address(first)), int(ipaddress.ip_address(last)))]
    for t in taken:
        a, b = (int(ipaddress.ip_address(x)) for x in t)
        free = [(x, y) for lo, hi in free for x, y in ((lo, min(hi, a - 1)), (max(lo, b + 1), hi)) if x <= y]
    return free

def check_pools(node, secs):
    """The exported pool sections are exactly the ranges the server hands out on its own subnets: per interface, the first pool of its
    subnet, without the excluded addresses and the router's own; one section per range, no more and no fewer."""
    errs = []
    have = sorted((str(v.get("interface")), str(v.get("start")), str(v.get("limit")), str(v.get("leasetime")))
                  for v in secs.values() if v.get("_type") == "dhcp" and "ra" not in v)   # (the other dhcp sections are odhcpd's router advertisements)
    services = node.get("services") or {}
    d = services.get("dhcp")
    if not d: return [f"dhcp pool sections without a DHCP server: {have}"] if have else []
    ifaces = [(name, ipaddress.ip_interface(c)) for name, c in (node.get("ifaces") or {}).items() if isinstance(c, str) and c.lower() not in ("dhcp", "negotiated")]
    taken = list(services.get("dhcpExcluded") or []) + [[str(i.ip), str(i.ip)] for _, i in ifaces]
    want, served = [], set()
    for q in [d, *d.get("pools", [])]:
        if not q.get("range"): continue
        lo, hi = q["range"]
        name, net = next(((n, i.network) for n, i in ifaces if ipaddress.ip_address(lo) in i.network and ipaddress.ip_address(hi) in i.network), (None, None))
        if net is None or name in served: continue      # a remote subnet (relay) has no local section; a subnet's later pools are never used
        served.add(name)
        free = remaining(lo, hi, taken)
        if not free: errs.append(f"dhcp pool {lo}-{hi}: no address is left after the exclusions, and it was not exported")
        lease = q.get("lease", d.get("lease", 3600))
        want += [(re.sub(r"[^A-Za-z0-9_]", "_", name), str(a - int(net.network_address)), str(b - a + 1), f"{lease}s") for a, b in free]
    if sorted(want) != have: errs.append(f"dhcp pools (interface, start, limit, lease): want {sorted(want)}, have {have}")
    return errs

def check(spec, node, secs):
    errs = []
    got = {v.get("device"): v for v in secs.values() if v.get("_type") == "interface"}
    for name, c in (node.get("ifaces") or {}).items():
        if not isinstance(c, str): continue
        g = got.get(name)
        if c.strip().lower() == "dhcp":           # a DHCP client: OpenWrt must store proto=dhcp and no static address
            if not g: errs.append(f"{name}: no interface section")
            elif g.get("proto") != "dhcp" or "ipaddr" in g: errs.append(f"{name}: want proto dhcp, got {g.get('proto')} {g.get('ipaddr')}")
            continue
        if c == "negotiated":                     # a PPPoE dialer: proto=pppoe on the port of its pool, with the account it signs in with
            dial = (node.get("dialers") or {}).get(name) or {}
            port = next((p for p, pool in (node.get("pppoeClient") or {}).items() if pool == dial.get("pool")), None)
            chap, pap = dial.get("chap") or {}, dial.get("pap") or {}
            want = ("pppoe", port, chap.get("hostname") or pap.get("username"), chap.get("password") or pap.get("password"), str(dial.get("mtu", 1492)))
            s = secs.get(f"network.{name}") or {}
            have = (s.get("proto"), s.get("device"), s.get("username"), s.get("password"), s.get("mtu"))
            if want != have: errs.append(f"{name}: want pppoe {want}, have {have}")
            continue
        try: ifc = ipaddress.ip_interface(c)
        except ValueError: errs.append(f"{name}: spec value {c!r} is neither CIDR nor dhcp"); continue
        if not g: errs.append(f"{name}: no interface section"); continue
        if g.get("ipaddr") != str(ifc.ip) or g.get("netmask") != str(ifc.netmask):
            errs.append(f"{name}: got {g.get('ipaddr')}/{g.get('netmask')}, want {ifc.ip}/{ifc.netmask}")
    for name, c in (node.get("ifaces6") or {}).items():
        ifc6 = ipaddress.ip_interface(c)
        g = got.get(name)
        if not g: errs.append(f"{name}: no interface section for {c}"); continue
        have = [ipaddress.ip_interface(x) for x in (g.get("ip6addr") or [])]
        if ifc6 not in have: errs.append(f"{name}: ip6addr want {c}, have {[str(x) for x in have]}")
    routes6 = [(str(ipaddress.ip_network(v.get("target"))), v.get("gateway")) for v in secs.values() if v.get("_type") == "route6"]
    wanted6 = [(str(ipaddress.ip_network(d)), nh) for d, nh in (node.get("routes6") or [])]
    if node.get("gw6"): wanted6.append(("::/0", node["gw6"]))
    for d, nh in wanted6:
        if (d, nh) not in routes6: errs.append(f"route6 {d} via {nh} missing (have {routes6})")
    if node.get("vlans"):
        want = set()
        every = list(range(1, 4095))
        for p, c in node["vlans"].items():
            trunk, native = c.get("trunk"), c.get("native", 1)
            # a trunk with no allowed list (mode trunk without one, or "all") carries every VLAN
            if trunk == "all" or (c.get("mode") == "trunk" and trunk is None): trunk = every
            elif c.get("access") is not None or "voice" in c: want.add((c.get("access", 1), p, "u*"))
            if "voice" in c: want.add((c["voice"], p, "t"))   # a voice VLAN rides the access port tagged
            # the native VLAN (1 unless set) is untagged, and only if it is allowed
            for v in (trunk if isinstance(trunk, list) else []): want.add((v, p, "u*" if v == native else "t"))
        if "vlanDb" in node:
            db = {v: {} for v in (1, 1002, 1003, 1004, 1005)}
            db.update({int(v): entry for v, entry in node["vlanDb"].items()})
            active = {v for v, entry in db.items() if not entry.get("shutdown") and entry.get("state", "active") == "active"}
            want = {row for row in want if row[0] in active}
        have = set()
        for v in secs.values():
            if v.get("_type") == "bridge-vlan":
                for m in v.get("ports", []):
                    port, _, mode = m.partition(":"); have.add((int(v["vlan"]), port, mode))
        if want != have: errs.append(f"bridge-vlan: want {sorted(want)}, have {sorted(have)}")
    if node.get("igmp") is not None:
        b = secs.get("network.br0") or {}
        want = ("bridge", "1", "1" if node["igmp"].get("querier") else "0")
        have = (b.get("type"), b.get("igmp_snooping"), b.get("multicast_querier"))
        if want != have or not b.get("ports"): errs.append(f"bridge with IGMP snooping: want {want}, have {have}, ports {b.get('ports')}")
    errs += check_pools(node, secs)
    advertisements = dict(node.get("ra") or {})
    if node.get("ipv6UnicastRouting"):
        for port in {**node.get("ifaces6", {}), **node.get("linkLocal6", {})}:
            advertisements.setdefault(port, {})
    for name, r in advertisements.items():
        mx = r.get("interval", 600); g = next((v for k, v in secs.items() if v.get("_type") == "dhcp" and v.get("interface") == name and v.get("ra") == "server"), None)
        if g is None: errs.append(f"{name}: no odhcpd ra server section"); continue
        if g.get("ignore") == "1" or g.get("dhcpv4") != "disabled":
            errs.append(f"{name}: the ra section must only turn off DHCPv4 for itself (dhcpv4 disabled, no ignore), have dhcpv4 {g.get('dhcpv4')}, ignore {g.get('ignore')}")
        bare = name in node.get("linkLocal6", {}) and name not in node.get("ifaces6", {}) and "prefix" not in r
        net = secs.get(f"network.{name}") or {}
        if bare and (net.get("proto"), net.get("device"), net.get("ip6addr")) != ("static", name, None):   # netifd brings it up; Linux gives it its link-local address
            errs.append(f"{name}: want a static interface section with no address on the port, have {net}")
        if bare and g.get("ra_default") != "2": errs.append(f"{name}: with no prefix to announce odhcpd must name itself a router anyway (ra_default 2), have {g.get('ra_default')}")
        for opt, want in (("ra_lifetime", r.get("routerLifetime", 1800)), ("ra_maxinterval", mx), ("ra_mininterval", max(3, mx // 3))):
            if g.get(opt) != str(want): errs.append(f"{name}: {opt} want {want}, have {g.get(opt)}")
        flags = [f for f, k in (("managed-config", "managed"), ("other-config", "other")) if r.get(k)] or ["none"]   # with no list odhcpd sets other-config
        if sorted(g.get("ra_flags") or []) != sorted(flags): errs.append(f"{name}: ra_flags want {flags}, have {g.get('ra_flags')}")
    for name in node.get("slaac") or []:
        g = secs.get(f"network.{name}") or {}
        if (g.get("proto"), g.get("reqaddress"), g.get("reqprefix")) != ("dhcpv6", "none", "no"): errs.append(f"{name}: want advertisement-only dhcpv6, have {(g.get('proto'), g.get('reqaddress'), g.get('reqprefix'))}")
    nat = node.get("nat")
    if nat:
        zones = {v.get("name"): v for k, v in secs.items() if v.get("_type") == "zone"}
        for z, key in (("lan", "inside"), ("wan", "outside")):
            want = sorted(re.sub(r"[^A-Za-z0-9_]", "_", n) for n in nat.get(key, []))   # a zone lists UCI interface sections, whose names cannot hold "/"
            if sorted((zones.get(z) or {}).get("network", [])) != want: errs.append(f"zone {z}: want networks {want}, have {(zones.get(z) or {}).get('network')}")
            for n in want:
                if f"network.{n}" not in secs: errs.append(f"zone {z}: network {n} has no interface section")
        wanm = zones.get("wan") or {}
        if bool(nat.get("overload")) != (wanm.get("masq") == "1"): errs.append(f"wan masq: want {bool(nat.get('overload'))}, have {wanm.get('masq')}")
        if nat.get("overload", {}).get("src") and nat["overload"]["src"] not in wanm.get("masq_src", []): errs.append(f"masq_src {nat['overload']['src']} missing")
        have = [(v.get("src_dip"), v.get("dest_ip"), v.get("proto"), v.get("src_dport"), v.get("dest_port")) for v in secs.values() if v.get("_type") == "redirect"]
        for r in node.get("acl", {}).get("lists", {}).get(nat.get("overload", {}).get("acl"), []):   # networks an access list chooses, and its exceptions
            key, value = ("masq_src", r["src"]) if r["action"] == "permit" else ("masq_dest", "!" + r["dst"])
            if value not in wanm.get(key, []): errs.append(f"{key} {value} missing")
        for r in nat.get("static", []):
            w = (r["outside"], r["inside"], r.get("proto", "all"), str(r["outsidePort"]) if r.get("proto") else None, str(r["insidePort"]) if r.get("proto") else None)
            if w not in have: errs.append(f"redirect {w} missing (have {have})")
        # a one-to-one entry also sends that host's own connections out from its outside address
        have = sorted((v.get("src"), v.get("target"), v.get("src_ip"), v.get("snat_ip")) for v in secs.values() if v.get("_type") == "nat")
        want = sorted(("wan", "SNAT", r["inside"], r["outside"]) for r in nat.get("static", []) if not r.get("proto"))
        if have != want: errs.append(f"source rules: want {want}, have {have}")
    routes = [(v.get("target"), v.get("netmask"), v.get("gateway")) for v in secs.values() if v.get("_type") == "route"]
    wanted = list(node.get("routes") or [])
    if node.get("gw"): wanted.append(["0.0.0.0/0", node["gw"]])      # the default gateway is rendered as a 0.0.0.0/0 route
    by_port = [(v.get("target"), v.get("netmask"), v.get("interface")) for v in secs.values() if v.get("_type") == "route"]
    for prefix, nh in wanted:
        n = ipaddress.ip_network(prefix)
        if not re.match(r"[0-9.]+$", nh):   # a route out of an interface, with no gateway
            want = (str(n.network_address), str(n.netmask), re.sub(r"[^A-Za-z0-9_]", "_", nh))
            if want not in by_port: errs.append(f"route {prefix} out {nh} missing (have {by_port})")
            continue
        if (str(n.network_address), str(n.netmask), nh) not in routes:
            errs.append(f"route {prefix} via {nh} missing (have {routes})")
    return errs

def deadline(signum, frame):
    raise TimeoutError("device took longer than 120 seconds")

def main():
    signal.signal(signal.SIGALRM, deadline)
    pull()
    bad = checked = 0
    rows = []
    for path in sorted(glob.glob(os.path.join(ROOT, "examples", "*", "spec.json"))) + [os.path.join(ROOT, "validate", "ipv6", "ipv6-lab.json"), os.path.join(ROOT, "validate", "ipv6", "ipv6-ra.json"), os.path.join(ROOT, "validate", "ipv6", "ipv6-connected.json"), os.path.join(ROOT, "validate", "ipv6", "ipv6-advert.json"), os.path.join(ROOT, "validate", "openwrt", "dhcp-exclusions.json")]:   # the lab specs, plus the IPv6 validator's own
        spec = os.path.relpath(path, ROOT)
        for node in json.load(open(path))["nodes"]:
            if not (node.get("ifaces") or node.get("routes") or node.get("gw") or node.get("ifaces6") or node.get("routes6") or node.get("gw6") or node.get("slaac") or node.get("ra") or node.get("vlans") or node.get("nat") or node.get("igmp")): continue
            if node["kind"] == "switch" and not any(isinstance(c, str) for c in (node.get("ifaces") or {}).values()) and not node.get("routes") and not node.get("vlans") and not node.get("igmp"): continue
            checked += 1
            try:
                signal.alarm(120)
                out, err = apply(render(spec, node["name"]))
                errs = [f"uci refused: {err.strip()[:300]}"] if out is None else check(spec, node, parse(out))
            except Exception as e:       # one bad device is a FAIL with an annotation, not the end of the run
                errs = [f"{type(e).__name__}: {e}"]
            finally:
                signal.alarm(0)
            tag = f"{spec} {node['name']}"
            if errs:
                bad += 1; print(f"FAIL {tag}: " + "; ".join(errs)); rows.append(f"FAIL {tag}")
                note("error", f"OpenWrt {tag}", "; ".join(errs))
            else: print(f"ok   {tag}"); rows.append(f"ok   {tag}")
    summary = f"{checked} devices checked, {bad} failed"
    print(summary)
    print("not covered here: OSPF/RIP/RIPng (UCI has no routing-protocol sections; they go through the FRR backend), STP/LACP/port security, ACL (no fw4 rule rendering yet), whether fw4 turns the zones/redirects into the engine's nftables (only `uci` is run); netifd is not booted")
    note("notice", "OpenWrt results", summary + "\n" + "\n".join(rows))
    sys.exit(1 if bad or not checked else 0)

if __name__ == "__main__":
    main()
