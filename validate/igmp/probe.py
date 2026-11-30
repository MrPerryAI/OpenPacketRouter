#!/usr/bin/env python3
"""Feasibility probe for IGMP snooping validation (CI only, prints what the kernel does; compares nothing).

Bridge br0 (snooping + querier) with ports pa, pb to host namespaces a, b. Host b joins a group several times with the
unsolicited report intervals pinned; we print the frames on each bridge port and the mdb table, to see whether the
frames and their order are deterministic.
"""
import json, os, subprocess, sys, time, shutil

def sh(*a, check=True):
    r = subprocess.run(a, capture_output=True, text=True)
    if check and r.returncode: print("FAILED:", a, r.stderr, file=sys.stderr)
    return r.stdout + r.stderr

def txp(d):
    l = sh("ip", "-s", "link", "show", "dev", d).splitlines()
    return l[l.index([x for x in l if x.strip().startswith("TX:")][0]) + 1].split()[1]

def inner():
    sh("mount", "-t", "tmpfs", "none", "/run")
    print("kernel", sh("uname", "-r").strip())
    sh("ip", "link", "add", "br0", "type", "bridge", "vlan_filtering", "0", "stp_state", "0")
    sh("ip", "link", "set", "br0", "address", "02:00:00:00:00:99")
    for h, mac in (("a", "02:00:00:00:00:0a"), ("b", "02:00:00:00:00:0b"), ("c", "02:00:00:00:00:0c")):
        sh("ip", "netns", "add", h)
        sh("ip", "link", "add", "p" + h, "type", "veth", "peer", "name", "eth0", "netns", h)
        sh("ip", "-n", h, "link", "set", "eth0", "address", mac)
        sh("ip", "-n", h, "addr", "add", f"10.0.0.{ord(h) - 96}/24", "dev", "eth0")
        sh("ip", "link", "set", "p" + h, "master", "br0")
        sh("ip", "-n", h, "link", "set", "eth0", "up"); sh("ip", "-n", h, "link", "set", "lo", "up")
        sh("ip", "netns", "exec", h, "sysctl", "-qw", "net.ipv6.conf.all.disable_ipv6=1", "net.ipv6.conf.default.disable_ipv6=1")
        for k in ("force_igmp_version=2", "igmpv2_unsolicited_report_interval=1", "igmpv3_unsolicited_report_interval=1"):
            sh("ip", "netns", "exec", h, "sysctl", "-w", f"net.ipv4.conf.all.{k}", f"net.ipv4.conf.eth0.{k}".replace(" ", "")).strip()[:200]
    sh("ip", "netns", "add", "q")
    sh("ip", "link", "add", "pq", "type", "veth", "peer", "name", "q0", "netns", "q")
    sh("ip", "-n", "q", "link", "add", "brq", "type", "bridge", "stp_state", "0")
    sh("ip", "-n", "q", "link", "set", "brq", "address", "02:00:00:00:00:77")
    sh("ip", "-n", "q", "link", "set", "q0", "address", "02:00:00:00:00:78"); sh("ip", "-n", "q", "link", "set", "q0", "master", "brq")
    sh("ip", "link", "set", "pq", "master", "br0")
    sh("ip", "netns", "exec", "q", "sysctl", "-qw", "net.ipv6.conf.all.disable_ipv6=1", "net.ipv6.conf.default.disable_ipv6=1")
    sh("sysctl", "-qw", "net.ipv6.conf.all.disable_ipv6=1", "net.ipv6.conf.default.disable_ipv6=1")
    for k, v in (("mcast_snooping", "1"), ("mcast_querier", "0"), ("mcast_query_response_interval", "100"), ("mcast_query_interval", "1000"), ("mcast_startup_query_interval", "1000"), ("mcast_startup_query_count", "1"), ("mcast_last_member_interval", "100"), ("mcast_last_member_count", "1")):
        sh("ip", "link", "set", "br0", "type", "bridge", k, v)
    for k, v in (("mcast_snooping", "1"), ("mcast_querier", "1"), ("mcast_startup_query_count", "1"), ("mcast_startup_query_interval", "100"), ("mcast_query_interval", "360000"), ("mcast_querier_interval", "360000"), ("mcast_membership_interval", "360000"), ("mcast_last_member_interval", "100"), ("mcast_last_member_count", "1")):
        sh("ip", "-n", "q", "link", "set", "brq", "type", "bridge", k, v)
    for k, v in (("mcast_querier_interval", "360000"), ("mcast_membership_interval", "360000"), ("mcast_last_member_interval", "100"), ("mcast_last_member_count", "1")): sh("ip", "link", "set", "br0", "type", "bridge", k, v)
    for p in ("br0", "pa", "pb", "pc", "pq"): sh("ip", "link", "set", p, "up")
    sh("bridge", "link", "set", "dev", "pc", "mcast_flood", "off")
    sh("ip", "-n", "q", "link", "set", "q0", "up"); sh("ip", "-n", "q", "link", "set", "brq", "up")
    print(sh("ip", "-d", "link", "show", "br0").strip().split("bridge")[1][:400])
    caps = {p: subprocess.Popen(["tcpdump", "-l", "-n", "-e", "-tt", "-Q", "inout", "-i", p, "not", "ip6"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True) for p in ("pa", "pb", "pc", "pq")}
    time.sleep(1.5)
    joiner = '''
import socket, struct, sys, time
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
s.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, struct.pack("4s4s", socket.inet_aton("239.1.1.1"), socket.inet_aton("10.0.0.2")))
time.sleep(float(sys.argv[1]))
'''
    sender = '''
import socket
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 4)
s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton("10.0.0.1"))
for i in range(3): s.sendto(b"x" * 20, ("239.1.1.1", 9000))
'''
    def send(tag):
        print("--- send", tag, flush=True); sh("ip", "netns", "exec", "a", sys.executable, "-c", sender); time.sleep(1)
    def mdb(): print("mdb:", sh("bridge", "mdb", "show").strip() or "(empty)", "| S:", sh("bridge", "-d", "link", "show", "dev", "pq").strip().split("mcast_router")[1][:3], "| Q:", sh("bridge", "-n", "q", "mdb", "show").strip() if False else sh("ip", "netns", "exec", "q", "bridge", "mdb", "show").strip() or "(empty)", flush=True)
    time.sleep(3); mdb(); send("no members"); mdb()
    print("tx pc before:", txp("pc"), "pb:", txp("pb"))
    j = subprocess.Popen(["ip", "netns", "exec", "b", sys.executable, "-c", joiner, "6"]); time.sleep(1)
    print("--- b joined"); mdb(); send("b is a member"); print("MDB-D", " ; ".join(sh("bridge", "-d", "mdb", "show").split("\n")), "| BRQ", {k: v for k, v in json.loads(sh("ip", "-d", "-j", "link", "show", "br0"))[0]["linkinfo"]["info_data"].items() if k.startswith("mcast") or k.startswith("multicast")}); send("b is a member again"); print("tx pc after:", txp("pc"), "pb:", txp("pb"))
    j.wait(); time.sleep(1); print("--- b left"); mdb(); send("after leave")
    time.sleep(1)
    for n, ns in (("S", None), ("Q", "q")):
        j = json.loads(sh(*(["ip", "-n", ns] if ns else ["ip"]), "-d", "-j", "link", "show", "br0" if n == "S" else "brq"))[0]["linkinfo"]["info_data"]
        print("FINAL", n, {k: v for k, v in j.items() if k in ("mcast_querier_state_ipv4", "mcast_query_intvl", "mcast_startup_query_intvl", "mcast_startup_query_cnt", "mcast_querier_intvl", "mcast_querier")})
    for c in caps.values(): c.terminate()
    for p, c in caps.items():
        out = c.communicate()[0]
        lines = [l for l in out.splitlines() if l.strip()]
        t0 = float(lines[0].split()[0]) if lines else 0
        print(f"===== frames on {p}")
        prev = None
        for l in lines:
            kind = "UDP" if "UDP" in l else l.split(": ", 2)[-1][:70]; t = float(l.split()[0]) - t0
            if prev and prev[0] == kind and abs(t - prev[1]) < 0.05: prev[2] += 1; continue
            if prev: print(f"{prev[1]:8.3f} {prev[0]} x{prev[2]}")
            prev = [kind, t, 1]
        if prev: print(f"{prev[1]:8.3f} {prev[0]} x{prev[2]}")

def main():
    if os.geteuid() != 0: print("needs root"); return 0
    r = subprocess.run(["unshare", "-n", "-m", sys.executable, __file__, "--inner"], capture_output=True, text=True, timeout=300)
    print(r.stdout[-7000:]); print(r.stderr[-1500:]); return r.returncode

if __name__ == "__main__":
    if sys.argv[1:] == ["--inner"]: inner()
    else: sys.exit(main())
