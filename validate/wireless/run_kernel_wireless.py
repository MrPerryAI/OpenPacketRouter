#!/usr/bin/env python3
"""Validate RADIUS PAP against FreeRADIUS and the AP data path against Linux bridges."""
import json
import os
from pathlib import Path
import socket
import struct
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "l2"))
from run_kernel_l2 import Net, nsx, sh

CLIENT = "10.66.0.1"
SERVER = "10.66.0.2"
SECRET = "same-lab-secret"
PASSWORD = "staff password spanning two RADIUS blocks"
CASES = [
    ["alice", PASSWORD, SECRET],
    ["alice", "wrong password", SECRET],
    ["unknown", PASSWORD, SECRET],
    ["alice", PASSWORD, "different-lab-secret"],
]
LINUX_NIC = "wlc0"   # the engine names the controller port GigabitEthernet0 (16 characters); a Linux interface name holds 15


def linux_names(spec):
    return json.loads(json.dumps(spec).replace("GigabitEthernet0", LINUX_NIC))


RADIUS = {
    "nodes": [
        {"name": "WLC", "kind": "server", "model": "WLC", "ifaces": {"GigabitEthernet0": CLIENT + "/24"}},
        {"name": "AAA", "kind": "server", "ifaces": {"eth0": SERVER + "/24"},
         "services": {"radius": {"clients": {CLIENT: SECRET}, "users": {"alice": PASSWORD}}}},
    ],
    "links": [["WLC:GigabitEthernet0", "AAA:eth0"]],
}
VLAN_LINKS = [
    ["WLC:GigabitEthernet0", "SW:mgmt"],
    ["AP:Ethernet0", "SW:trunk"],
    ["SW:staff", "DeskA:eth0"],
    ["SW:guest", "DeskB:eth0"],
]
VLAN_ENDS = [
    {"name": "WLC", "kind": "server", "ifaces": {"GigabitEthernet0": "10.67.0.1/24"}},
    {"name": "SW", "kind": "switch", "vlans": {"trunk": {"trunk": [1, 20, 30], "native": 1},
                                             "staff": {"access": 20}, "guest": {"access": 30}}},
    {"name": "DeskA", "kind": "host", "ifaces": {"eth0": "10.68.0.20/24"}},
    {"name": "DeskB", "kind": "host", "ifaces": {"eth0": "10.68.0.30/24"}},
]
STATIONS = [
    {"name": "STA", "kind": "host", "ifaces": {"Wlan0": "10.68.0.10/24"}},
    {"name": "GST", "kind": "host", "ifaces": {"Wlan0": "10.68.0.11/24"}},
]
VLAN = {
    "engine": {
        "nodes": [
            {**VLAN_ENDS[0], "model": "WLC", "wlc": {"wlans": {
                "1": {"ssid": "Staff", "security": "open", "vlan": 20},
                "2": {"ssid": "Guest", "security": "open", "vlan": 30}}}},
            *VLAN_ENDS[1:],
            {"name": "AP", "kind": "host", "model": "LAP", "ifaces": {"Ethernet0": "10.67.0.2/24"},
             "controller": "10.67.0.1"},
            {**STATIONS[0], "model": "WPC", "wifi": {"ssid": "Staff"}},
            {**STATIONS[1], "model": "WPC", "wifi": {"ssid": "Guest"}},
        ],
        "links": VLAN_LINKS,
    },
    "linux": {
        "nodes": [*VLAN_ENDS, *STATIONS, {"name": "AP", "kind": "switch", "vlans": {
            "Ethernet0": {"trunk": [1, 20, 30], "native": 1}, "STA": {"access": 20}, "GST": {"access": 30}}}],
        "links": [*VLAN_LINKS, ["STA:Wlan0", "AP:STA"], ["GST:Wlan0", "AP:GST"]],
    },
    "actions": [{"src": src, "dst": dst} for src, dst in [
        ("STA", "10.68.0.20"), ("GST", "10.68.0.30"),
        ("DeskA", "10.68.0.10"), ("DeskB", "10.68.0.11"),
        ("STA", "10.68.0.30"), ("GST", "10.68.0.20"),
    ]],
}


def ethernet_fields(packet, outgoing):
    dst, src, ethertype = struct.unpack_from("!6s6sH", packet)
    common = {"direction": "out" if outgoing else "in", "src": src.hex(":"), "dst": dst.hex(":")}
    if ethertype == 0x0806:
        opcode = struct.unpack_from("!H", packet, 20)[0]
        return {**common, "arp": [{1: "request", 2: "reply"}[opcode],
                                  socket.inet_ntoa(packet[28:32]), socket.inet_ntoa(packet[38:42])]}
    if ethertype != 0x0800 or packet[23] != 17:
        raise ValueError(f"Unexpected Ethernet frame: {packet.hex()}")
    start = 14 + 4 * (packet[14] & 15)
    sport, dport, length = struct.unpack_from("!HHH", packet, start)
    return {**common, "ip": [socket.inet_ntoa(packet[26:30]), socket.inet_ntoa(packet[30:34]), sport, dport],
            "wire": packet[start + 8:start + length].hex()}


def radius_client():
    requests = json.load(sys.stdin)
    output = []
    with socket.socket(socket.AF_PACKET, socket.SOCK_RAW, socket.htons(3)) as trace:
        trace.bind((LINUX_NIC, 0))
        trace.setblocking(False)
        began = time.monotonic()
        for number, request in enumerate(requests, 1):
            start, end, sport, dport = request["ip"]
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as udp:
                udp.bind((start, sport))
                udp.settimeout(2)
                udp.sendto(bytes.fromhex(request["wire"]), (end, dport))
                try:
                    reply = udp.recvfrom(4096)
                except TimeoutError:
                    reply = None
            # The engine gives each exchange 3.1 s (engine_probe.mjs): the same here, so that both sides see the ARP check a host makes
            # 5 s after it first uses an entry (engine/src/neigh.js), in the same exchange.
            time.sleep(max(began + 3.1 * number - time.monotonic(), 0))
            frames = []
            while True:
                try:
                    packet, address = trace.recvfrom(8192)
                except BlockingIOError:
                    break
                frames.append(ethernet_fields(packet, address[2] == socket.PACKET_OUTGOING))
            output.append({"reply": reply[0][0] if reply else None, "frames": frames})
            if reply and reply[1] != (SERVER, 1812):
                raise ValueError(f"Unexpected RADIUS peer {reply[1]}")
    print(json.dumps(output))


def start_radius(namespace, config, logfile):
    with logfile.open("wb") as log:
        process = subprocess.Popen(
            ["ip", "netns", "exec", namespace, "freeradius", "-X", "-d", str(config)],
            stdout=log, stderr=subprocess.STDOUT,
        )
    deadline = time.monotonic() + 10
    while process.poll() is None and time.monotonic() < deadline:
        if "Ready to process requests" in logfile.read_text(errors="replace"):
            return process
        time.sleep(0.02)
    process.terminate()
    process.wait(timeout=5)
    raise RuntimeError(logfile.read_text(errors="replace"))


def radius_run(engine):
    class RadiusNet(Net):
        MACS = {f"WLC:{LINUX_NIC}": "02:00:00:00:00:01", "AAA:eth0": "02:00:00:00:00:02"}

    net = RadiusNet(linux_names(RADIUS))
    try:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            (path / "dictionary").touch()
            (path / "users").write_text(f'alice Cleartext-Password := "{PASSWORD}"\n')
            (path / "radiusd.conf").write_text(f"""
name = freeradius
prefix = /usr
libdir = /usr/lib/freeradius
logdir = {path}
run_dir = {path}
pidfile = {path}/freeradius.pid
raddbdir = {path}
max_request_time = 5
cleanup_delay = 1
security {{
    reject_delay = 0
}}
client controller {{
    ipaddr = {CLIENT}
    secret = {SECRET}
    require_message_authenticator = yes
}}
modules {{
    files {{
        filename = {path}/users
    }}
    pap {{
    }}
}}
server default {{
    listen {{
        type = auth
        ipaddr = {SERVER}
        port = 1812
    }}
    authorize {{
        files
        pap
    }}
    authenticate {{
        Auth-Type PAP {{
            pap
        }}
    }}
    post-auth {{
        update reply {{
            Message-Authenticator := 0x00000000000000000000000000000000
        }}
        Post-Auth-Type REJECT {{
            update reply {{
                Message-Authenticator := 0x00000000000000000000000000000000
            }}
        }}
    }}
}}
""")
            daemon = start_radius(net.ns["AAA"], path, path / "log")
            try:
                run = subprocess.run(
                    ["ip", "netns", "exec", net.ns["WLC"], sys.executable, __file__, "--client"],
                    input=json.dumps([row["request"] for row in engine]), capture_output=True,
                    text=True, check=True, timeout=30,
                )
                return json.loads(run.stdout)
            except subprocess.CalledProcessError as error:
                raise RuntimeError(error.stderr + (path / "log").read_text()) from error
            finally:
                daemon.terminate()
                daemon.wait(timeout=5)
    finally:
        net.close()


def vlan_run():
    net = Net(linux_names(VLAN["linux"]))
    try:
        results = []
        for action in VLAN["actions"]:
            net.flush()
            before = net.counters()
            result = net.ping(action["src"], action["dst"], timeout=4)
            after = net.counters()
            results.append({"ok": result["ok"],
                            "frames": {key: value - before[key] for key, value in after.items() if value != before[key]}})
        return results
    finally:
        net.close()


def compare(expected, actual, label):
    if expected != actual:
        raise ValueError(f"{label}\nEngine: {expected}\nLinux:  {actual}")


def main():
    sh("mount", "-t", "tmpfs", "none", "/run")
    raw = subprocess.run(["node", str(HERE / "engine_probe.mjs")],
                         input=json.dumps({"radius": RADIUS, "vlan": VLAN, "cases": CASES}),
                         check=True, capture_output=True, text=True, timeout=30)
    engine = json.loads(raw.stdout)
    linux_radius = radius_run(engine["radius"])
    decisions = {2: "accepted", 3: "credentials rejected", None: "radius unavailable"}
    for expected, actual, code in zip(engine["radius"], linux_radius, [2, 3, 3, None], strict=True):
        compare(decisions[code], expected["status"], "Engine RADIUS decision")
        compare(code, actual["reply"], "RADIUS decision")
        compare(expected["frames"], actual["frames"], "RADIUS Ethernet directions and packet bytes")
    linux_vlan = vlan_run()
    for action, expected, actual, reachable in zip(VLAN["actions"], engine["vlan"], linux_vlan,
                                                  [True, True, True, True, False, False], strict=True):
        compare(reachable, actual["ok"], f"VLAN reachability: {action}")
        compare(expected, actual, f"VLAN results and per-direction counts: {action}")
    print("RADIUS: four exchanges match FreeRADIUS byte for byte. WLAN VLANs: six probes match Linux bridges frame for frame.")


if __name__ == "__main__":
    if "--client" in sys.argv:
        radius_client()
    elif "--inner" in sys.argv:
        main()
    else:
        subprocess.run(["unshare", "-n", "-m", sys.executable, __file__, "--inner"], check=True, timeout=120)
