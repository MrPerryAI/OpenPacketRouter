#!/usr/bin/env python3
"""MAC address aging: the engine vs real Linux kernel bridges (`ageing_time`), frame for frame.

    sudo python3 validate/aging/run_kernel_aging.py        (inside a privileged Linux container on a Mac)

The network (aging.json) has two switches with different aging times. The same steps (aging.steps.json)
run on the engine and on kernel bridges in network namespaces: pings (flooding vs unicast shows in the
per-cable frame counts), real waits, and snapshots of every switch's learned MAC table. All of it must
match exactly. The waits are chosen away from an expiry instant, because the kernel removes expired
entries from a garbage-collection timer, not at the exact instant.

The neigh case compares how ARP entries age on hosts (engine/src/neigh.js): the state of every entry and the frames
on each cable through reachable, stale, delay, probe and failed, with the kernel's own timers. The kernel draws an
entry's reachable time at random from 15 to 45 s (the engine uses 30), so no step uses an entry 10 to 45 s after
it was confirmed.
"""
import json, math, os, re, shutil, subprocess, sys, tempfile, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT / "validate" / "l3")); sys.path.insert(0, str(ROOT / "validate" / "l2"))
from run_kernel_l3 import sh, nsx  # noqa: E402
import run_kernel_l3 as l3  # noqa: E402
from run_kernel_l2 import Net  # noqa: E402

CASES = [("aging", "aging.steps"), ("neigh", "neigh.steps")]
ALIGN = None   # seconds after a jiffies-second boundary at which the bridges start and every step runs (validate/tcn sets 0.5); see below
PIN_PROBE = None   # delay_first_probe_time (s) for both sides; validate/tcn and validate/lacp set it high: their waits and pings were not placed around ARP checks, which this validator compares
WATCH = [("SW1", "p3")]   # (set to [] by validators that do not need the sniffer)


def macs(k):
    """MAC -> "node:iface" for every interface of every node."""
    m = {}
    for n in k.spec["nodes"]:
        ns = k.ns[n["name"]]
        for l in json.loads(sh("ip", "-n", ns, "-j", "link", "show")):
            if l["ifname"] != "lo": m[l["address"]] = f'{n["name"]}:{l["ifname"]}'
    return m


def table(k, sw, owner, fresh=False):
    """Dynamic (learned) entries of a switch: {"vlan|node:iface": port}."""
    out = {}
    for e in json.loads(nsx(k.ns[sw], "bridge", "-j", "fdb", "show", "br", "br0") or "[]"):
        if e.get("state") in ("permanent", "static") or e["mac"] not in owner: continue   # local addresses and group addresses are not learned
        if fresh and (e.get("state") == "stale" or k.kind[owner[e["mac"]].split(":")[0]] == "switch"): continue   # see run_aging.mjs
        out[f'{e.get("vlan", 0)}|{owner[e["mac"]]}'] = e["ifname"]
    return out


JIFFY = {}   # how the start was aligned: method, HZ, phase (seconds after a jiffies-second boundary on CLOCK_MONOTONIC at the start), cpu skew


def jiffy_boundary():
    """Fraction of a CLOCK_MONOTONIC second at which jiffies cross a multiple of HZ (where round_jiffies() lands), and how it was found.
    round_jiffies() rounds the absolute jiffies counter to a multiple of HZ. That counter is not wall-clock seconds: it starts at
    INITIAL_JIFFIES = 2^32 - 300*HZ at boot, so its second boundaries sit (2^32 mod HZ)/HZ before a monotonic second boundary (and
    each CPU's timer is skewed by 3 jiffies per CPU, small against the half second kept as margin). Measured from /proc/timer_list
    (jiffies and 'now at' read together) when it can be read; otherwise from that formula with CONFIG_HZ."""
    try:
        t = open("/proc/timer_list").read()
        jif = int(re.search(r"^jiffies: (\d+)", t, re.M).group(1)); now = int(re.search(r"^now at (\d+) nsecs", t, re.M).group(1))
        j2 = jif
        time.sleep(0.2); j3 = int(re.search(r"^jiffies: (\d+)", open("/proc/timer_list").read(), re.M).group(1))
        hz = min((100, 250, 300, 1000), key=lambda h: abs((j3 - j2) / 0.2 - h))
        since = (jif % hz) / hz   # seconds since the last boundary at 'now'
        return ((now / 1e9 - since) % 1.0), {"method": "timer_list", "hz": hz}
    except (OSError, AttributeError, ValueError): pass
    hz = None
    for f in (f"/boot/config-{os.uname().release}", "/proc/config"):
        try: hz = int(re.search(r"^CONFIG_HZ=(\d+)", open(f).read(), re.M).group(1)); break
        except (OSError, AttributeError, ValueError): pass
    if hz: return ((-(2 ** 32 % hz) / hz) % 1.0), {"method": "formula", "hz": hz}
    return 0.0, {"method": "wall clock (jiffies phase unknown)", "hz": None}


SLIP_AFTER = 0.15   # seconds late at which an aligned run moves a cable step to the next whole second (see the link step)
STEPLOG = []   # aligned runs: [scheduled, actual] start of each step, seconds after time 0 (kept with CABLE_DEBUG)
ACTS = {}   # aligned runs: case name -> for every step, when the kernel side really did it (seconds after time 0; a ping: [start, end]).
            # The engine then does each step at that same instant (engine/tools/run_aging.mjs "at"/"until"), so a step the kernel side
            # got to late (the Docker VM on a Mac stalls now and then, up to half a second) is late on both sides alike.
TIMELINES = {}   # case name -> {cable: [[seconds, kind]]}, printed with a mismatch


def kernel(name, steps_name, here=HERE):
    spec = json.loads((here / f"{name}.json").read_text()); steps = json.loads((here / f"{steps_name}.json").read_text())
    Net.DEFER_UP = True
    if any(n.get("channels") for n in spec["nodes"]):   # LACP hashes on MAC addresses: give every kernel interface the engine's
        Net.MACS = json.loads(sh("node", str(ROOT / "engine/tools/run_aging.mjs"), "--macs", str(here / f"{name}.json")))
    k = Net(spec); out = []; sniffers = []
    try:
        owner = macs(k)
        for n in spec["nodes"] if PIN_PROBE else []:
            for l in json.loads(sh("ip", "-n", k.ns[n["name"]], "-j", "link", "show")):
                if l["ifname"] != "lo": nsx(k.ns[n["name"]], "sh", "-c", f"echo {PIN_PROBE} > /proc/sys/net/ipv4/neigh/{l['ifname']}/delay_first_probe_time")
        time.sleep(1.0); cum = 0.0; counted = {}
        if ALIGN is not None:
            # The kernel arms the spanning-tree hold timer with round_jiffies(), which rounds to whole jiffies seconds, so
            # a pending BPDU leaves on a second boundary. Start the bridges ALIGN seconds after one and keep every step on
            # the engine's schedule from there (engine/src/stp.js _holdTime models the same rounding with jiffyHolds = ALIGN).
            frac, info = jiffy_boundary(); off = time.time() - time.monotonic()
            m = time.monotonic(); m_base = int(m) + frac + ALIGN
            while m_base < m + 1: m_base += 1
            t_base = m_base + off
            JIFFY.update(info, phase_s=round(ALIGN, 3), boundary_at=round(frac, 3))
            if info["hz"] is None and os.environ.get("GITHUB_ACTIONS"): raise RuntimeError("the kernel's jiffies phase is unknown (no /proc/timer_list, no CONFIG_HZ): refusing to align to the wall clock in CI")
            time.sleep(max(m_base - time.monotonic(), 0))   # (on CLOCK_MONOTONIC, the kernel timers' clock: the VM's wall clock is stepped now and then)
        t_zero = time.time()
        for n in spec["nodes"]:   # the bridges' clocks (spanning tree, MAC collector) start now, as the engine's start at step 0
            if n["kind"] == "switch":
                sh("ip", "-n", k.ns[n["name"]], "link", "set", "br0", "up")
                for cn in (n.get("channels") or {}): sh("ip", "-n", k.ns[n["name"]], "link", "set", cn, "up")   # the bond's 802.3ad clock starts here, as the engine's does at step 0
        for sw, port in WATCH:   # diagnostic only: what the kernel really sent on these cables (shown if a step mismatches)
            f = f"/tmp/aging-{sw}-{port}.txt"; open(f, "w").close()
            sniffers.append(subprocess.Popen(["ip", "netns", "exec", k.ns[sw], sys.executable, str(HERE / "sniff.py"), port, f]))
        cables = {}   # "node:if>peer:if" -> file of the kinds of frames that interface sent (cable.py), for "bpdus" steps and "frames": "data"
        if any("bpdus" in s or s.get("frames") == "data" for s in steps):
            for (node, ifn), peer in k.ifmap.items():
                f = f"/tmp/cable-{node}-{ifn}.txt"; open(f, "w").close(); cables[f"{node}:{ifn}>{peer}"] = f
                sniffers.append(subprocess.Popen(["ip", "netns", "exec", k.ns[node], sys.executable, str(HERE / "cable.py"), ifn, f]))
        marks = {"ping": {c: 0 for c in cables}, "bpdus": {c: 0 for c in cables}}
        def sent(): return {c: [l.split()[0] for l in open(f).read().splitlines()] for c, f in cables.items()}   # (cable.py also writes each frame's time, for reading the files by hand)
        def window(who):   # what was sent since this reader last looked (pings and BPDU reports read independently)
            time.sleep(0.2); now = sent(); m = marks[who]; w = {c: now[c][m[c]:] for c in cables}; m.update({c: len(now[c]) for c in cables}); return w
        # Aligned runs (validate/tcn) do not read a window when its step comes round: reading takes time (a pause for the sniffers, then
        # every cable's file), and the cable cut or reconnect that often follows at the same scheduled time would happen that much later
        # than the engine's, close enough to the next hello to change what is sent. Instead each window is the span between two scheduled
        # step times (the engine's window exactly), filled from the kernel's own send timestamp of every frame once the run ends.
        batch = {}; pending = []; start = {"ping": float("-inf"), "bpdus": float("-inf")}   # [index in out, reader, from, to] on CLOCK_MONOTONIC
        def at(): return m_base + acts[-1]   # when this step really started, on CLOCK_MONOTONIC (cable.py's third column)
        acts = []; ACTS[name] = acts
        def defer(who, entry):
            out.append(entry); pending.append((len(out) - 1, who, start[who], at())); start[who] = at()
        time.sleep(0.3)
        sched = schedule(here / f"{steps_name}.json") if ALIGN is not None else []; probes = {}; started = set(); slip = [0]
        for si, s in enumerate(steps):
            if ALIGN is not None:
                # Start the next ping's probe well ahead, waiting for its scheduled instant: a new Python process can take a second to
                # start on a loaded Mac, which would send the ping and everything after it late.
                nxt = next((j for j in range(si, len(steps)) if "ping" in steps[j] and steps[j].get("frames") == "data"), None)
                if nxt is not None and nxt not in probes and nxt not in started:
                    src, dst = steps[nxt]["ping"]
                    started.add(nxt); probes[nxt] = subprocess.Popen(["ip", "netns", "exec", k.ns[src], sys.executable, str(ROOT / "validate" / "l3" / "probe.py"), "ping", dst, "64", "2"],
                                                   stdout=subprocess.PIPE, text=True, env={**os.environ, "PROBE_AT": str(m_base + sched[nxt] + slip[0])})
                time.sleep(max(m_base + cum - time.monotonic(), 0))   # not before the engine's time for this step
                STEPLOG.append([round(cum, 3), round(time.monotonic() - m_base, 3), json.dumps(s)])   # scheduled vs actual start (CABLE_DEBUG)
                acts.append(None if "wait" in s else round(time.monotonic() - m_base, 4))
            if "wait" in s: cum += s["wait"]
            if s.get("flush"): k.flush()
            elif "count" in s:   # frames on each cable since the last count
                now = k.counters(); out.append({"count": True, "frames": {x: now[x] - counted.get(x, 0) for x in now if now[x] - counted.get(x, 0)}}); counted = now
            elif "neigh" in s:   # each host's ARP entries and their state (a failed one is as good as gone)
                out.append({"neigh": s["neigh"], "entries": {h: {e["dst"]: [owner.get(e["lladdr"], e["lladdr"]), e["state"][0].lower()]
                            for e in json.loads(sh("ip", "-n", k.ns[h], "-4", "-j", "neigh", "show")) if "lladdr" in e and "FAILED" not in e["state"]} for h in s["neigh"]}})
            elif "swap" in s:   # a new network card: the same interface with another MAC address
                node, ifn = s["swap"]["end"].split(":")
                sh("ip", "-n", k.ns[node], "link", "set", ifn, "address", s["swap"]["mac"]); owner[s["swap"]["mac"]] = s["swap"]["end"]
            elif s.get("gcReset"):
                for n in spec["nodes"]:
                    if n["kind"] == "switch": sh("ip", "-n", k.ns[n["name"]], "link", "set", "br0", "type", "bridge", "ageing_time", str(int(n.get("agingTime", 300) * 100)))
            elif "wait" in s:
                if ALIGN is None: time.sleep(s["wait"])   # (aligned: the next step sleeps until its scheduled time)
            elif "ping" in s and ALIGN is not None and s.get("frames") == "data":
                cum += s.get("settle", 1); time.sleep(max(m_base + cum - time.monotonic(), 0))
                r = json.loads(probes.pop(si).communicate(timeout=30)[0]); start["ping"] = r["started"]
                acts[-1] = [round(r["started"] - m_base, 4), round(time.monotonic() - m_base, 4)]   # sent at "started"; the window closes now, on both sides
                out.append({"ping": s["ping"], "ok": bool(r.get("ok")), "wire": {}, "frames": None}); pending.append((len(out) - 1, "ping", start["ping"], m_base + acts[-1][1]))
            elif "ping" in s:
                if s.get("frames") == "data": window("ping")
                before = k.counters(); r = k.ping(*s["ping"]); cum += s.get("settle", 1); time.sleep(s.get("settle", 1) if ALIGN is None else max(m_base + cum - time.monotonic(), 0)); after = k.counters()
                if s.get("frames") == "data": fr = {c: v.count("data") for c, v in window("ping").items() if v.count("data")}   # not counting spanning-tree frames
                else: fr = {x: after[x] - before.get(x, 0) for x in after if after[x] - before.get(x, 0)}
                out.append({"ping": s["ping"], "ok": bool(r.get("ok")), "wire": {f"{sw}:{p}": open(f"/tmp/aging-{sw}-{p}.txt").read().splitlines()[-40:] for sw, p in WATCH}, **({} if s.get("frames") is False else {"frames": fr})})
            elif "bpdus" in s and ALIGN is not None:
                if s["bpdus"] == "mark": start["bpdus"] = at()
                else: defer("bpdus", {"bpdus": True, "kinds": None})
            elif s.get("bpdus") == "mark": window("bpdus")   # start a new window without reporting the one that ends (startup transients differ: the bridges come up a few ms apart)
            elif "bpdus" in s: out.append({"bpdus": True, "kinds": {c: sorted(set(v) - {"data"}) for c, v in window("bpdus").items() if set(v) - {"data"}}})
            elif "link" in s and ALIGN is not None:   # through a waiting `ip -batch` per namespace: no process to start at the scheduled time
                node, ifn = s["link"]["end"].split(":")
                # A cable step this side reached late (the VM did not run it for a moment) is moved to the next whole second instead:
                # the kernel's spanning-tree timers tick on whole jiffies seconds (half a second from the schedule's), so a cut 0.3 s
                # late would put the reactions it starts right next to a tick, where a few ms of timer jitter decides which hello
                # carries them. Moved by whole seconds, it keeps the schedule's phase; every later step moves with it, and the engine
                # does them all at the same instants (ACTS), so both sides see the same thing at the same time.
                late = time.monotonic() - (m_base + cum)
                if late > SLIP_AFTER:
                    n = math.ceil(late); cum += n; slip[0] += n; time.sleep(max(m_base + cum - time.monotonic(), 0))
                    for j in list(probes): probes.pop(j).kill(); started.discard(j)   # waiting for the old schedule: start them again
                if node not in batch: batch[node] = subprocess.Popen(["ip", "-n", k.ns[node], "-batch", "-"], stdin=subprocess.PIPE, text=True)
                acts[-1] = round(time.monotonic() - m_base, 4); batch[node].stdin.write(f'link set {ifn} {"up" if s["link"]["up"] else "down"}\n'); batch[node].stdin.flush()
            elif "link" in s: k.link(s["link"]["end"], s["link"]["up"])   # {"end": "SW:port", "up": bool}, as the spec action `link`
            elif "tc" in s:
                def bridge(sw):   # one read per bridge, all bridges at once
                    d = "/sys/class/net/br0/bridge/"; tc, tcd, age = map(int, nsx(k.ns[sw], "cat", d + "topology_change", d + "topology_change_detected", d + "ageing_time").split())
                    return {"topologyChange": tc, "topologyChangeDetected": tcd, "agingTime": age / 100}
                with ThreadPoolExecutor(len(s["tc"])) as ex: out.append({"tc": s["tc"], "bridges": dict(zip(s["tc"], ex.map(bridge, s["tc"])))})
            elif "lacp" in s:   # each member's LACP state as the bonding driver reports it
                ch = {}
                for sw in s["lacp"]:
                    ch[sw] = {}
                    for cn, c in (k.node[sw].get("channels") or {}).items():
                        mem = {}
                        for p in c["ports"]:
                            d = json.loads(sh("ip", "-n", k.ns[sw], "-d", "-j", "link", "show", p))[0]["linkinfo"]["info_slave_data"]
                            up = d["mii_status"] == "UP"
                            mem[p] = {"up": up, "state": d["ad_actor_oper_port_state"] if up else None, "partnerState": d["ad_partner_oper_port_state"] if up else None}
                        ch[sw][cn] = mem
                out.append({"lacp": s["lacp"], "channels": ch})
            elif "table" in s and ALIGN is not None:   # all switches at once, so a cable step at the same scheduled time is not held up
                with ThreadPoolExecutor(len(s["table"])) as ex: tabs = dict(zip(s["table"], ex.map(lambda sw: table(k, sw, owner, s.get("fresh", False)), s["table"])))
                out.append({"table": s["table"], "tables": tabs})
            elif "table" in s: out.append({"table": s["table"], "tables": {sw: table(k, sw, owner, s.get("fresh", False)) for sw in s["table"]}})
        if pending:   # aligned: fill the deferred windows from the frames' kernel send times (cable.py's third column)
            time.sleep(0.5)
            stamped = {c: [(l.split()[0], float(l.split()[2])) for l in open(f).read().splitlines()] for c, f in cables.items()}
            for i, who, a, b in pending:
                w = {c: [kd for kd, t in v if a <= t < b] for c, v in stamped.items()}
                if who == "ping": out[i]["frames"] = {c: v.count("data") for c, v in w.items() if v.count("data")}   # not counting spanning-tree frames
                else: out[i]["kinds"] = {c: sorted(set(v) - {"data"}) for c, v in w.items() if set(v) - {"data"}}
    finally:
        for p in (batch if ALIGN is not None and "batch" in locals() else {}).values(): p.stdin.close(); p.wait(timeout=10)
        for p in sniffers + list(probes.values() if "probes" in locals() else []): p.kill()
        if cables:   # diagnostic: when each cable direction sent each BPDU, in seconds after the engine's time 0 (the step schedule's origin)
            off = time.time() - time.monotonic(); t0 = (t_base if ALIGN is not None else t_zero) - off
            TIMELINES[name] = {c: [[round(float(l.split()[1]) - t0, 2), l.split()[0]] for l in open(f).read().splitlines() if l.split()[0] != "data"] for c, f in cables.items()}
        if os.environ.get("CABLE_DEBUG"):   # keep the per-cable timelines next to the steps, to read by hand
            for c, f in cables.items(): shutil.copy(f, here / f"timeline-{c.replace(':', '_').replace('>', '-')}.txt")
            if ALIGN is not None: (here / "debug-steps.json").write_text(json.dumps({"m_base": m_base, "steps": STEPLOG}))
        k.close()
    return out


def schedule(steps_path):
    """Each step's scheduled time (the sum of the waits before it, a ping's settle included)."""
    t, out = 0.0, []
    for s in json.loads(Path(steps_path).read_text()):
        out.append(t); t += s.get("wait", 0) + (s.get("settle", 1) if "ping" in s else 0)
    return out


def inner(here=HERE, cases=CASES):
    sh("mount", "-t", "tmpfs", "none", "/run")
    res = {n: kernel(n, st, here) for n, st in cases}
    print(json.dumps({**res, "timelines": TIMELINES, "jiffy": JIFFY, "acts": ACTS}))


def main(here=HERE, cases=CASES, script=__file__):
    if os.geteuid() != 0 or not shutil.which("unshare") or not shutil.which("ip") or not shutil.which("bridge"):
        print("Needs root, `unshare`, iproute2 (ip, bridge). Skipping."); return 0
    proc = subprocess.run(["unshare", "-n", "-m", sys.executable, script, "--inner"], capture_output=True, text=True, timeout=900)
    if proc.returncode:
        print("kernel side failed:\n" + proc.stderr[-3000:]); l3.gh_note("error", "Aging kernel side failed", proc.stderr[-6000:]); return 1
    kern = json.loads(proc.stdout); timelines = kern.pop("timelines", {}); jiffy = kern.pop("jiffy", {}); acts = kern.pop("acts", {})
    if jiffy: print("jiffies alignment:", json.dumps(jiffy)); l3.gh_note("notice", "Kernel jiffies alignment", json.dumps(jiffy))
    md = ["| Network | Step | Result | Match |", "|---|---|---|---|"]; ok_all = True; detail = {}
    for name, steps_name in cases:
        tlf = tempfile.mktemp(suffix=".json"); os.environ["OPR_TIMELINE_FILE"] = tlf
        steps_file = str(here / f"{steps_name}.json")
        if acts.get(name):   # aligned: the engine does every step when the kernel side really did it
            st = json.loads(Path(steps_file).read_text()); assert len(st) == len(acts[name]), f"{name}: {len(st)} steps, {len(acts[name])} timings"
            st = [{**s, "at": a[0], "until": a[1]} if isinstance(a, list) else {**s, "at": a} for s, a in zip(st, acts[name]) if a is not None]   # (the waits are in the "at"s now)
            steps_file = tempfile.mktemp(suffix=".json"); Path(steps_file).write_text(json.dumps(st))
            sched = schedule(here / f"{steps_name}.json"); began = [a[0] if isinstance(a, list) else a for a in acts[name]]
            late = {f"step {i + 1} ({sched[i]:g} s)": round(b - sched[i], 3) for i, b in enumerate(began) if b is not None and b - sched[i] > 0.1}
            if late: print("kernel side did these steps later than scheduled (s; a cable step moved to the next whole second shows as a whole number more); the engine does them at the same instants:", json.dumps(late))
        if PIN_PROBE: os.environ["OPR_DELAY_FIRST_PROBE"] = str(PIN_PROBE)
        eng = json.loads(sh("node", str(ROOT / "engine/tools/run_aging.mjs"), str(here / f"{name}.json"), steps_file))
        etl = json.loads(open(tlf).read()) if os.path.exists(tlf) else {}
        for i, (e, k) in enumerate(zip(eng, kern[name])):
            wire = k.pop("wire", None); ok = e == k; ok_all &= ok
            if "ping" in e:
                label = f'ping {e["ping"][0]} → {e["ping"][1]}'
                res = f'{"ok" if e["ok"] else "no reply"}' + (f' · {sum(e["frames"].values())} frames on {len(e["frames"])} cable directions' if "frames" in e else "")
            elif "bpdus" in e:
                label = "BPDU kinds per cable direction"; res = f'{len(e["kinds"])} cable directions with BPDUs'
            elif "lacp" in e:
                label = "LACP " + ", ".join(e["lacp"]); res = " · ".join(f'{sw}/{cn}: ' + ",".join(f'{p}={m["state"]}' for p, m in mem.items()) for sw, chs in e["channels"].items() for cn, mem in chs.items())
            elif "tc" in e:
                label = "topology change " + ", ".join(e["tc"]); res = " · ".join(f'{sw}: tc={b["topologyChange"]} aging={b["agingTime"]:g}s' for sw, b in e["bridges"].items())
            elif "count" in e:
                label = "frames since the last count"; res = f'{sum(e["frames"].values())} frames on {len(e["frames"])} cable directions'
            elif "neigh" in e:
                label = "ARP entries"; res = " · ".join(f'{h}: ' + (", ".join(f'{ip} {st}' for ip, (_, st) in t.items()) or "none") for h, t in e["entries"].items())
            else:
                label = "MAC tables " + ", ".join(e["table"]); res = " · ".join(f'{sw}: {len(t)} entries' for sw, t in e["tables"].items())
            md.append(f'| {name} | {i + 1}. {label} | {res} | {"✓" if ok else "✗"} |')
            if not ok: detail[f"{name} step {i + 1}: {label}"] = {"engine": e, "kernel": k, "kernel_wire": wire}
            if not ok and "tc" in e and name in timelines:   # when each cable direction carried the TC flag or a TCN, per side (seconds after time 0)
                def runs(v):   # [[first time, kind, count, last time]] for each run of one kind of BPDU
                    r = []
                    for t_, kd in v:
                        if r and r[-1][1] == kd: r[-1][2] += 1; r[-1][3] = t_
                        else: r.append([t_, kd, 1, t_])
                    return r
                keep = lambda t: {c: runs(sorted(v)) for c, v in sorted(t.items()) if v}
                # (kept out of `detail`: a GitHub annotation is cut at 4000 characters, so each side gets its own short note: only the runs
                # that carry the flag, as "first-last kind xCount", for the cables whose direction carried one)
                short = lambda t: {c: [f"{r[0]:g}-{r[3]:g} {r[1]} x{r[2]}" for r in rs if r[1] != "config" and r[0] < 40] for c, rs in keep(t).items()}
                for side, tl in (("engine", etl), ("kernel", timelines[name])):
                    l3.gh_note("error", f"Aging {side} BPDU timeline (seconds after time 0)", json.dumps({c: v for c, v in short(tl).items() if v}))
        if len(eng) != len(kern[name]): ok_all = False; detail[f"{name}: step count"] = {"engine": len(eng), "kernel": len(kern[name])}
    (here / "results.md").write_text("\n".join(md) + "\n"); (here / "mismatches.json").write_text(json.dumps(detail, indent=1))
    print("\n".join(md))
    if detail: print(json.dumps(detail, indent=1)[:6000]); l3.gh_note("error", "Aging engine vs Linux mismatch", json.dumps(detail))
    return 0 if ok_all else 1


if __name__ == "__main__":
    if sys.argv[1:] == ["--inner"]: inner()
    else: sys.exit(main())
