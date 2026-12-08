#!/usr/bin/env python3
"""Compare TFTP on one cable with Linux tftp-hpa and in.tftpd."""
import ipaddress
import json
import os
from pathlib import Path
import select
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT / "validate" / "l3"))
import run_kernel_l3 as l3  # noqa: E402

CLIENT, SERVER = "192.0.2.1", "192.0.2.2"
CASES = [("get", "small.txt"), ("get", "exact.bin"), ("get", "multi.bin"),
         ("get", "missing.txt"), ("put", "upload.bin")]
MULTI = bytes(range(256)) * 4 + b"last block\n"
UPLOAD = bytes(reversed(range(256))) * 3 + b"upload\n"


def run_in(net, name, *command):
    return ["ip", "netns", "exec", net.ns[name], *command]


def stop(process):
    if process.poll() is None:
        process.send_signal(signal.SIGINT)
        process.wait(timeout=4)


def ready_line(process, stream):
    if not select.select([stream], [], [], 4)[0]:
        raise RuntimeError(f"Process not ready: {process.args}")
    line = stream.readline()
    if not line:
        raise RuntimeError(f"Process exited before startup: {process.args}")
    return line


def ready_server(net, process):
    deadline = time.monotonic() + 4
    while time.monotonic() < deadline and process.poll() is None:
        if f"{SERVER}:69" in l3.nsx(net.ns["S"], "ss", "-Hlun"):
            return
        time.sleep(0.01)
    raise RuntimeError("in.tftpd did not open UDP port 69")


def packets(path):
    """Keep every captured frame. Decode Ethernet, ARP, IPv4 and UDP without tcpdump text parsing."""
    capture = path.read_bytes()
    endian = {b"\xd4\xc3\xb2\xa1": "<", b"\xa1\xb2\xc3\xd4": ">"}[capture[:4]]
    assert struct.unpack_from(endian + "I", capture, 20)[0] == 1, "expected Ethernet capture"
    at = 24
    tids = {}
    frames = []

    def port(ip, number):
        if number == 69:
            return 69
        mapping = tids.setdefault(ip, {})
        return mapping.setdefault(number, len(mapping) + 1)

    def ip(raw):
        return str(ipaddress.IPv4Address(raw))

    while at < len(capture):
        _, _, size, on_wire = struct.unpack_from(endian + "IIII", capture, at)
        frame = capture[at + 16:at + 16 + size]
        at += 16 + size
        assert len(frame) == size == on_wire, "truncated capture"
        entry = [frame[6:12].hex(), frame[:6].hex()]
        ethertype = struct.unpack_from("!H", frame, 12)[0]
        if ethertype == 0x806:
            htype, proto, hlen, plen, op = struct.unpack_from("!HHBBH", frame, 14)
            assert (htype, proto, hlen, plen) == (1, 0x800, 6, 4)
            entry += ["ARP", op, frame[22:28].hex(), ip(frame[28:32]), frame[32:38].hex(), ip(frame[38:42])]
        else:
            assert ethertype == 0x800 and frame[14] == 0x45 and frame[23] == 17, f"unexpected frame {frame.hex()}"
            assert struct.unpack_from("!H", frame, 20)[0] & 0x3fff == 0, "fragmented UDP"
            src, dst = ip(frame[26:30]), ip(frame[30:34])
            sport, dport, length = struct.unpack_from("!HHH", frame, 34)
            assert length + 20 == struct.unpack_from("!H", frame, 16)[0] and 34 + length <= size
            entry += ["UDP", src, dst, frame[22], port(src, sport), port(dst, dport), frame[42:34 + length].hex()]
        frames.append(entry)
    return frames


def trial(net, role, case, spec_path, root, expected):
    direction, name = case
    data = root / "server"
    data.mkdir()
    data.chmod(0o777)
    for filename, contents in expected.items():
        if filename != "upload.bin":
            (data / filename).write_bytes(contents)
    local_file = root / "local"
    if direction == "put":
        local_file.write_bytes(expected[name])
    output = root / "stored" if role == "server" else data / name
    pcap = root / "frames.pcap"
    net.flush()
    processes = []
    try:
        if role == "server":
            server = subprocess.Popen(run_in(net, "S", "node", str(HERE / "peer.mjs"),
                                          role, direction, name, str(output), str(spec_path)),
                                      stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
            processes.append(server)
            assert ready_line(server, server.stdout).strip() == "ready"
        else:
            server = subprocess.Popen(run_in(net, "S", "in.tftpd", "--foreground", "--ipv4", "--create",
                                          "--address", f"{SERVER}:69", "--user", "nobody", "--secure", str(data)))
            processes.append(server)
            ready_server(net, server)
        cap = subprocess.Popen(run_in(net, "A", "tcpdump", "-p", "-U", "-s", "0", "-i", "eth0", "-w", str(pcap)),
                               stderr=subprocess.PIPE, text=True)
        processes.append(cap)
        assert "listening on" in ready_line(cap, cap.stderr)
        if role == "client":
            cmd = run_in(net, "A", "node", str(HERE / "peer.mjs"), role, direction, name, str(local_file), str(spec_path))
            result = subprocess.run(cmd, capture_output=True, text=True, check=True, timeout=4)
            assert json.loads(result.stdout) == ({"ok": False, "code": 1} if name not in expected else {"ok": True})
        else:
            paths = f"{name} {local_file}" if direction == "get" else f"{local_file} {name}"
            result = subprocess.run(run_in(net, "A", "tftp", SERVER), input=f"binary\n{direction} {paths}\nquit\n",
                                    text=True, capture_output=True, timeout=4)
            if name in expected:
                result.check_returncode()
        if role == "server":
            server.communicate("done\n", timeout=4)
            assert server.returncode == 0
        # tcpdump writes what it has read; let it drain the kernel ring before it is told to stop.
        deadline, last, steady = time.monotonic() + 4, -1, 0
        while time.monotonic() < deadline and steady < 5:
            size = pcap.stat().st_size if pcap.exists() else 0
            steady = steady + 1 if size == last and size > 24 else 0
            last = size
            time.sleep(0.05)
        stop(cap)
        capture_status = cap.stderr.read()
        assert cap.returncode == 0 and "0 packets dropped by kernel" in capture_status, capture_status
        trace = packets(pcap)
        udp = [f for f in trace if f[2] == "UDP"]
        assert udp, f"no UDP frames; trace={trace}; stderr={capture_status}"
        assert udp[0][3:8] == [CLIENT, SERVER, 64, 1, 69], udp
        assert udp[1][3:8] == [SERVER, CLIENT, 64, 1, 1], udp
        if name in expected:
            received = local_file if direction == "get" else output
            assert received.read_bytes() == expected[name], f"{role}: wrong file contents for {name}"
        else:
            assert bytes.fromhex(udp[1][-1])[:4] == b"\x00\x05\x00\x01", f"{role}: {udp}"
        return trace
    finally:
        for process in reversed(processes):
            if process.poll() is None:
                process.kill()
                process.wait(timeout=4)


def inner():
    l3.sh("mount", "-t", "tmpfs", "none", "/run")
    spec = json.loads((HERE / "spec.json").read_text())
    spec["nodes"][1]["services"]["tftp"]["files"]["multi.bin"] = {"hex": MULTI.hex()}
    expected = {"small.txt": b"A short file.\n", "exact.bin": bytes(512), "multi.bin": MULTI, "upload.bin": UPLOAD}
    with tempfile.TemporaryDirectory(prefix="opr-tftp-") as tmp:
        root = Path(tmp)
        fixture = root / "spec.json"
        fixture.write_text(json.dumps(spec))
        net = l3.KernelNet(spec)
        try:
            for i, node in enumerate(("A", "S"), 1):
                l3.sh("ip", "-n", net.ns[node], "link", "set", "eth0", "address", f"02:00:00:00:00:{i:02x}")
            for case in CASES:
                traces = {}
                for role in ("linux", "server", "client"):
                    work = root / f"{case[1]}-{role}"
                    work.mkdir()
                    traces[role] = trial(net, role, case, fixture, work, expected)
                for role in ("server", "client"):
                    reference = traces["linux"]
                    if role == "client" and case[1] not in expected:
                        # tftp-hpa's own `tftp` program answers a received ERROR with an ACK of block 1. That is that
                        # program's habit, not the server's behaviour, so the engine's client is compared up to the ERROR.
                        last = reference[-1]
                        assert last[2] == "UDP" and bytes.fromhex(last[-1]) == b"\x00\x04\x00\x01", reference
                        reference = reference[:-1]
                    assert traces[role] == reference, json.dumps({
                        "case": case, role: traces[role], "linux": reference}, indent=2)
                print(f"{case[0]} {case[1]}: {len(traces['linux'])} frames match in both roles", flush=True)
        finally:
            net.close()


if __name__ == "__main__":
    if sys.argv[1:] == ["--inner"]:
        inner()
    else:
        tools = ("unshare", "ip", "ss", "tcpdump", "in.tftpd", "tftp", "node")
        if os.geteuid() != 0 or not all(shutil.which(tool) for tool in tools):
            sys.exit(f"Needs root and {', '.join(tools)}.")
        sys.exit(subprocess.run(["unshare", "-n", "-m", sys.executable, __file__, "--inner"], timeout=240).returncode)
