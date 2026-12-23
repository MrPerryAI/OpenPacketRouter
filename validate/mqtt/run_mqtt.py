#!/usr/bin/env python3
"""Compare the engine's MQTT broker and clients with mosquitto: the packets byte for byte, and what each client receives.

mosquitto, mosquitto_pub and mosquitto_sub talk over the loopback through a relay that records every packet; the engine
runs the same steps (engine_mqtt.mjs). TCP itself is compared by validate/tcp. Exit status 1 on any difference."""
import json
import os
import pwd
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
USERS = {"panel": "green-lamp-7"}
SIGN = {"user": "panel", "password": "green-lamp-7"}


def pub(client, topic, message, **extra):
    return {"id": client, "topic": topic, "message": message, **SIGN, **extra}


def sub(client, topics, wait=2, **extra):
    return {"id": client, "topics": topics, "wait": wait, **SIGN, **extra}


STEPS = [
    {"name": "publish QoS 1, retained", "kind": "pub", "client": pub("p1", "home/a", "on", qos=1, retain=True)},
    {"name": "publish QoS 0, retained", "kind": "pub", "client": pub("p2", "home/b", "21", retain=True)},
    {"name": "subscribe with +: retained messages", "kind": "sub", "client": sub("s1", ["home/+"], count=2)},
    {"name": "subscribe with #, QoS 1", "kind": "sub", "client": sub("s2", ["home/#"], qos=1, count=2)},
    {"name": "clear a retained message", "kind": "pub", "client": pub("p3", "home/a", "", qos=1, retain=True)},
    {"name": "only the other one is left", "kind": "sub", "client": sub("s3", ["home/#"])},
    {"name": "wrong password", "kind": "pub", "client": {**pub("p4", "home/a", "x"), "password": "wrong"}},
    {"name": "no user name", "kind": "pub", "client": {"id": "p5", "topic": "home/a", "message": "x"}},
    {"name": "two filters, wildcards, live messages", "kind": "live", "listener": sub("s4", ["a/+/c", "b/#"], qos=1),
     "clients": [pub("p6", "a/1/c", "one", qos=1), pub("p7", "a/1/d", "no"), pub("p8", "b", "parent"),
                 pub("p9", "b/x/y", "deep", qos=1), pub("p10", "c/b", "no")]},
    {"name": "keepalive: ping and answer", "kind": "sub", "client": sub("s5", ["quiet/#"], wait=8, keepalive=5)},
    {"name": "last will of a client that dies", "kind": "live", "listener": sub("s6", ["state/#"], qos=1),
     "clients": [sub("victim", ["nothing"], keepalive=60, will={"topic": "state/lamp", "payload": "offline", "qos": 1, "retain": True})], "kill": 0},
    {"name": "the will was retained", "kind": "sub", "client": sub("s7", ["state/#"])},
]


# ---------------------------------------------------------------- the real thing
def packets(buffer):
    """Whole MQTT packets at the start of `buffer`; returns them and what is left."""
    found = []
    while len(buffer) >= 2:
        length, shift, i = 0, 1, 1
        while i < len(buffer):
            length += (buffer[i] & 127) * shift
            shift *= 128
            i += 1
            if not buffer[i - 1] & 128:
                break
        else:
            break
        if len(buffer) < i + length:
            break
        found.append(buffer[:i + length].hex())
        buffer = buffer[i + length:]
    return found, buffer


class Relay:
    def __init__(self, target):
        self.target, self.connections = target, []
        self.server = socket.socket()
        self.server.bind(("127.0.0.1", 0))
        self.server.listen()
        self.port = self.server.getsockname()[1]
        threading.Thread(target=self.accept, daemon=True).start()

    def accept(self):
        while True:
            client, _ = self.server.accept()
            broker = socket.create_connection(("127.0.0.1", self.target))
            record = {"up": [], "down": []}
            self.connections.append(record)
            for source, sink, way in ((client, broker, "up"), (broker, client, "down")):
                threading.Thread(target=self.pump, args=(source, sink, record[way]), daemon=True).start()

    def pump(self, source, sink, record):
        rest = b""
        try:
            while data := source.recv(4096):
                found, rest = packets(rest + data)
                record.extend(found)
                sink.sendall(data)
        except OSError:
            pass
        try:
            sink.shutdown(socket.SHUT_WR)
        except OSError:
            pass


def command(client, port):
    args = ["mosquitto_sub" if "topics" in client else "mosquitto_pub", "-h", "127.0.0.1", "-p", str(port), "-i", client["id"]]
    if "user" in client:
        args += ["-u", client["user"], "-P", client["password"]]
    if "keepalive" in client:
        args += ["-k", str(client["keepalive"])]
    if client.get("qos"):
        args += ["-q", str(client["qos"])]
    if "will" in client:
        will = client["will"]
        args += ["--will-topic", will["topic"], "--will-payload", will["payload"], "--will-qos", str(will["qos"])]
        args += ["--will-retain"] if will["retain"] else []
    if "topics" in client:
        for topic in client["topics"]:
            args += ["-t", topic]
        args += ["-F", "%r\t%t\t%p"]
        args += ["-C", str(client["count"])] if "count" in client else []
    else:
        args += ["-t", client["topic"], "-m", client["message"]] + (["-r"] if client.get("retain") else [])
    return args


def start(client, port):
    return subprocess.Popen(command(client, port), stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)


def finish(process, client):
    if "topics" in client and process.poll() is None:
        process.send_signal(signal.SIGINT)     # as Ctrl-C: it disconnects and ends
    out, err = process.communicate(timeout=20)
    messages = []
    for line in out.splitlines():
        retain, topic, payload = line.split("\t", 2)
        messages.append([topic, payload, int(retain)])
    return {"messages": messages, "refused": "not authorised" if "not authori" in (out + err).lower() else None}


def real(directory):
    passwords = directory / "passwords"
    for name, password in USERS.items():
        subprocess.run(["mosquitto_passwd", "-c", "-b", str(passwords), name, password], check=True, capture_output=True)
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    config = directory / "mosquitto.conf"
    me = pwd.getpwuid(os.getuid()).pw_name
    config.write_text(f"listener {port} 127.0.0.1\nallow_anonymous false\npassword_file {passwords}\nuser {me}\n")
    broker = subprocess.Popen(["mosquitto", "-c", str(config)], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    out = []
    try:
        until = time.monotonic() + 60          # a busy machine can take several seconds to start it
        while True:
            try:
                socket.create_connection(("127.0.0.1", port), 1).close()
                break
            except OSError:
                if broker.poll() is not None or time.monotonic() > until:
                    broker.kill()
                    raise SystemExit(f"mosquitto did not start listening:\n{broker.stdout.read()}")
                time.sleep(0.05)
        relay = Relay(port)
        for step in STEPS:
            relay.connections = []
            if step["kind"] in ("pub", "sub"):
                client = step["client"]
                process = start(client, relay.port)
                try:
                    process.wait(client["wait"] if step["kind"] == "sub" else 10)
                except subprocess.TimeoutExpired:
                    pass
                seen = [finish(process, client)]
            else:
                listener = start(step["listener"], relay.port)
                time.sleep(1)
                others = []
                for client in step["clients"]:
                    others.append(start(client, relay.port))
                    time.sleep(1)
                if "kill" in step:
                    others[step["kill"]].kill()
                    time.sleep(1)
                seen = [finish(listener, step["listener"])]
                seen += [finish(p, c) for p, c in zip(others, step["clients"])]
            time.sleep(0.5)
            out.append({"name": step["name"], "clients": seen, "connections": relay.connections})
    finally:
        broker.terminate()
        broker.wait(10)
    return out


def main():
    engine = json.loads(subprocess.run(["node", str(HERE / "engine_mqtt.mjs")], input=json.dumps({"users": USERS, "steps": STEPS}),
                                       text=True, stdout=subprocess.PIPE, check=True, timeout=120).stdout)
    # Ubuntu 26.04 and later confine mosquitto (AppArmor, in containers too) to the files below /etc/mosquitto
    allowed = "/etc/mosquitto/conf.d"
    with tempfile.TemporaryDirectory(dir=allowed if os.access(allowed, os.W_OK) else None) as tmp:
        linux = real(Path(tmp))
    failures = 0
    for e, r in zip(engine, linux, strict=True):
        different = [key for key in ("clients", "connections") if e[key] != r[key]]
        count = sum(len(c["up"]) + len(c["down"]) for c in r["connections"])
        print(f'{e["name"]}: {"mismatch" if different else "match"} ({len(r["connections"])} connections, {count} packets)')
        for key in different:
            failures += 1
            print(json.dumps({key: {"engine": e[key], "mosquitto": r[key]}}))
    print(f"{len(STEPS)} steps, {failures} differences")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
