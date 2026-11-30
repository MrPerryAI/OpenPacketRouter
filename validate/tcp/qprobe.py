import os, subprocess, sys, time, socket, threading
def sh(*a):
    r = subprocess.run(a, capture_output=True, text=True); return (r.stdout + r.stderr).strip()
def inner():
    sh("mount", "-t", "tmpfs", "none", "/run")
    for ns in ("c", "s"): sh("ip", "netns", "add", ns)
    sh("ip", "link", "add", "ec", "netns", "c", "type", "veth", "peer", "name", "es", "netns", "s")
    for ns, ip, dev in (("c", "10.0.0.1/24", "ec"), ("s", "10.0.0.2/24", "es")):
        sh("ip", "-n", ns, "addr", "add", ip, "dev", dev); sh("ip", "-n", ns, "link", "set", dev, "up")
        sh("ip", "netns", "exec", ns, "ethtool", "-K", dev, "gro", "off", "tso", "off", "gso", "off")
    if os.environ.get("NETEM"):
        for ns, dev in (("c", "ec"), ("s", "es")): sh("tc", "-n", ns, "qdisc", "replace", "dev", dev, "root", "netem", "delay", "20ms")
    srv = 'import socket,sys\ns=socket.socket();s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);s.bind(("0.0.0.0",9));s.listen()\nc,_=s.accept()\nwhile c.recv(65536): pass\n'
    cli = 'import socket\ns=socket.create_connection(("10.0.0.2",9));s.sendall(b"x"*100000);s.close()\n'
    def rx(ns, dev):
        l = sh("ip", "-n", ns, "-s", "link", "show", "dev", dev).splitlines()
        return int(l[[i for i, x in enumerate(l) if x.strip().startswith("RX:")][0] + 1].split()[1])
    for name, cmd in (("default", None), ("host32", ("ip", "-n", "s", "route", "replace", "10.0.0.1/32", "dev", "es", "quickack", "1")),
                      ("net24", ("ip", "-n", "s", "route", "replace", "10.0.0.0/24", "dev", "es", "src", "10.0.0.2", "quickack", "1"))):
        if cmd: print(name, "route cmd:", sh(*cmd))
        print(name, "route get:", sh("ip", "-n", "s", "route", "get", "10.0.0.1"))
        p = subprocess.Popen(["taskset", "-c", "0", "ip", "netns", "exec", "s", sys.executable, "-c", srv]); time.sleep(0.5)
        before = rx("c", "ec")
        subprocess.run(["taskset", "-c", "0", "ip", "netns", "exec", "c", sys.executable, "-c", cli]); time.sleep(1); p.wait(timeout=5)
        print(name, "ACK-ish frames received by client:", rx("c", "ec") - before, "(data segments ~70)", flush=True)
if __name__ == "__main__":
    if sys.argv[1:] == ["--inner"]: inner()
    else:
        r = subprocess.run(["unshare", "-n", "-m", sys.executable, __file__, "--inner"], capture_output=True, text=True, timeout=120); print(r.stdout, r.stderr[-1500:])
