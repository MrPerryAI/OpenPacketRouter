#!/usr/bin/env python3
"""Compare the engine's Modbus TCP with a real server and client, byte for byte.

1. The same request frames go to the simulated PLC and to two servers holding the same tables, one made of libmodbus
   and one of pymodbus: every answer, the exceptions included, must be the same as libmodbus's and as pymodbus's,
   except for the requests where pymodbus does not do what the specification says (DEVIATIONS). Those must
   still get exactly the answer written there from pymodbus, so a change in either side is noticed.
2. mbpoll (libmodbus) and the engine's `modbus` command do the same reads and writes: the requests they send and the
   answers they get must be the same. Exit status 1 on any difference."""
import json
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
TABLES = {"coils": [True, False, False, True], "inputs": [False, True, True, False], "registers": [7, 0, 513, 65535]}


def frame(pdu, tid):
    return tid.to_bytes(2, "big") + b"\x00\x00" + (len(pdu) + 1).to_bytes(2, "big") + b"\x01" + pdu


def words(*values):
    return b"".join(v.to_bytes(2, "big") for v in values)


PDUS = [
    b"\x01" + words(0, 4), b"\x02" + words(0, 4), b"\x03" + words(0, 4), b"\x01" + words(3, 1),
    b"\x05" + words(1, 0xFF00), b"\x05" + words(0, 0), b"\x06" + words(1, 4096), b"\x10" + words(2, 2) + b"\x04" + words(10, 20),
    b"\x01" + words(0, 4), b"\x03" + words(0, 4),
    b"\x01" + words(4, 1), b"\x02" + words(2, 3), b"\x03" + words(0, 5), b"\x05" + words(4, 0xFF00), b"\x06" + words(9, 1),
    b"\x10" + words(3, 2) + b"\x04" + words(1, 2),                                   # no such address: exception 2
    b"\x01" + words(0, 0), b"\x03" + words(0, 126), b"\x01" + words(0, 2001), b"\x05" + words(0, 1),
    b"\x10" + words(0, 0) + b"\x00", b"\x10" + words(0, 2) + b"\x02" + words(1),     # bad value or count: exception 3
    b"\x55" + words(0, 1),                                                           # no such function: exception 1
]

# request PDU (hex) -> what pymodbus 3.0 answers where it departs from the specification ("" = nothing at all)
DEVIATIONS = {
    "0500000001": "000000000006010500000000",   # a coil value that is neither on nor off is taken as off, not refused (exception 3)
    "1000000002020001": "",                 # a byte count that does not fit the register count gets no answer (exception 3)
}

# (the engine's command, the same thing as mbpoll options)
COMMANDS = [
    ({"op": "read", "table": "coils", "address": 0, "count": 4}, ["-t", "0", "-r", "0", "-c", "4"]),
    ({"op": "read", "table": "inputs", "address": 1, "count": 3}, ["-t", "1", "-r", "1", "-c", "3"]),
    ({"op": "read", "table": "registers", "address": 0, "count": 4}, ["-t", "4", "-r", "0", "-c", "4"]),
    ({"op": "write", "table": "coils", "address": 2, "values": [1]}, ["-t", "0", "-r", "2", "--", "1"]),
    ({"op": "write", "table": "registers", "address": 1, "values": [300]}, ["-t", "4", "-r", "1", "--", "300"]),
    ({"op": "write", "table": "registers", "address": 0, "values": [5, 6, 7]}, ["-t", "4", "-r", "0", "--", "5", "6", "7"]),
    ({"op": "read", "table": "registers", "address": 3, "count": 4}, ["-t", "4", "-r", "3", "-c", "4"]),
]


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Server:
    def __init__(self, script="server.py"):
        self.script = script

    def __enter__(self):
        self.port = free_port()
        self.process = subprocess.Popen([sys.executable, str(HERE / self.script), str(self.port), json.dumps(TABLES)],
                                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(100):
            try:
                socket.create_connection(("127.0.0.1", self.port), 1).close()
                return self
            except OSError:
                time.sleep(0.05)
        raise RuntimeError("the Modbus server did not start")

    def __exit__(self, *_):
        self.process.terminate()
        self.process.wait(10)


def read_frame(connection):
    data = b""
    while len(data) < 6 or len(data) < 6 + int.from_bytes(data[4:6], "big"):
        chunk = connection.recv(4096)
        if not chunk:
            break
        data += chunk
    return data


def relay(port, seen):
    """One connection to the server on `port`, recording each request and answer."""
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    listener.listen()

    def run():
        client, _ = listener.accept()
        with client, socket.create_connection(("127.0.0.1", port)) as server:
            while request := read_frame(client):
                seen["up"].append(request.hex())
                server.sendall(request)
                answer = read_frame(server)
                seen["down"].append(answer.hex())
                client.sendall(answer)

    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    return listener.getsockname()[1], thread


def main():
    requests = [frame(pdu, i + 1).hex() for i, pdu in enumerate(PDUS)]
    engine = json.loads(subprocess.run(
        ["node", str(HERE / "engine_modbus.mjs")], text=True, stdout=subprocess.PIPE, check=True, timeout=120,
        input=json.dumps({"tables": TABLES, "requests": requests, "commands": [c for c, _ in COMMANDS]})).stdout)
    failures = 0

    for script, label in (("libmodbus_server.py", "libmodbus"), ("server.py", "pymodbus")):
        with Server(script) as server:
            for request, ours, pdu in zip(requests, engine["answers"], PDUS, strict=True):
                # A connection each, so that a request with no answer does not disturb the next one.
                with socket.create_connection(("127.0.0.1", server.port), 5) as connection:
                    connection.settimeout(2)
                    connection.sendall(bytes.fromhex(request))
                    try:
                        theirs = read_frame(connection).hex()
                    except TimeoutError:
                        theirs = ""
                expected = DEVIATIONS.get(pdu.hex()) if label == "pymodbus" else None
                if expected is None:
                    same, note = ours == theirs, "match"
                else:   # bytes 7 on are unit and PDU; the transaction number differs between requests
                    same = theirs[4:] == expected[4:] if expected else theirs == ""
                    note = f"differs as written down (engine {ours}, {label} {theirs or 'nothing'})"
                failures += not same
                print(f"{label} {pdu.hex()}: {note if same else f'mismatch, engine {ours}, {label} {theirs}'}")

    for (command, options), ours in zip(COMMANDS, engine["sessions"], strict=True):
        with Server() as server:
            seen = {"up": [], "down": []}
            port, thread = relay(server.port, seen)
            write = "--" in options
            before, after = (options[:options.index("--")], options[options.index("--"):]) if write else (options, [])
            subprocess.run(["mbpoll", "-m", "tcp", "-p", str(port), "-a", "1", "-0", "-1", "-q", *before, "127.0.0.1", *after],
                           capture_output=True, timeout=20)
            thread.join(10)
        same = all(ours[way] == seen[way] for way in ("up", "down"))
        failures += not same
        name = f'{command["op"]} {command["table"]} {command["address"]}'
        print(f"{name}: {'match' if same else 'mismatch ' + json.dumps({'engine': ours, 'mbpoll': seen})}")
    print(f"{len(PDUS)} requests to two servers and {len(COMMANDS)} commands, {failures} differences")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
