#!/usr/bin/env python3
"""Compare FTP sessions against vsftpd and Python's ftplib in Linux namespaces."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT / "validate" / "l3"))
import run_kernel_l3 as l3

CLIENT = "192.0.2.10"
SERVER = "192.0.2.20"
USER = "oprftp"
PASSWORD = "ftp-validation"
# A second account that may only list and read; vsftpd says the same thing with cmds_denied.
READER = "oprreader"
FILES = {"hello.txt": "Hello from the file server.\n", "sample.bin": {"hex": "00ff800a" * 512}}
SPEC = {
    "nodes": [
        {"name": "PC", "kind": "host", "ifaces": {"eth0": f"{CLIENT}/24"}},
        {"name": "SERVER", "kind": "server", "ifaces": {"eth0": f"{SERVER}/24"},
         "services": {"ftp": {"users": {USER: PASSWORD, READER: PASSWORD}, "files": FILES,
                              "rights": {READER: ["read", "list"]}}}},
    ],
    "links": [["PC:eth0", "SERVER:eth0"]],
}


def requests():
    for mode in ("passive", "active"):
        base = {"do": "ftp", "src": "PC", "dst": SERVER, "user": USER, "password": PASSWORD, "mode": mode}
        yield {**base, "operation": "ls", "password": "incorrect"}
        yield {**base, "operation": "ls"}
        yield {**base, "operation": "get", "name": "sample.bin"}
        yield {**base, "operation": "get", "name": "hello.txt"}
        name = f"{mode}.txt"
        yield {**base, "operation": "put", "name": name, "file": "Uploaded text.\n"}
        yield {**base, "operation": "get", "name": name}
        yield {**base, "operation": "ls"}
        reader = {**base, "user": READER}
        yield {**reader, "operation": "ls"}
        yield {**reader, "operation": "get", "name": "hello.txt"}
        yield {**reader, "operation": "put", "name": name, "file": "Not allowed.\n"}
        yield {**reader, "operation": "delete", "name": name}
        yield {**reader, "operation": "rename", "name": name, "to": "other.txt"}
        yield {**base, "operation": "rename", "name": name, "to": f"{mode}-renamed.txt"}
        yield {**base, "operation": "rename", "name": name, "to": "gone.txt"}
        yield {**base, "operation": "delete", "name": f"{mode}-renamed.txt"}
        yield {**base, "operation": "delete", "name": f"{mode}-renamed.txt"}
        yield {**base, "operation": "ls"}


def as_bytes(file):
    return file.encode() if isinstance(file, str) else bytes.fromhex(file["hex"])


def client(actions):
    from ftplib import FTP, error_perm

    class Session(FTP):
        def __init__(self):
            super().__init__(timeout=8)
            self.codes = []

        def getmultiline(self):
            reply = super().getmultiline()
            self.codes.append(int(reply[:3]))
            return reply

    results = []
    for action in actions:
        with Session() as ftp:
            try:
                ftp.connect(action["dst"])
                ftp.login(action["user"], action["password"])
                ftp.set_pasv(action["mode"] == "passive")
                ftp.voidcmd("TYPE I")
                op = action["operation"]
                if op in ("delete", "rename"):
                    ftp.delete(action["name"]) if op == "delete" else ftp.rename(action["name"], action["to"])
                    ftp.quit()
                    results.append({"ok": True, "codes": ftp.codes})
                    continue
                command = {"ls": "NLST", "get": "RETR", "put": "STOR"}[op]
                if op != "ls":
                    command += " " + action["name"]
                with ftp.transfercmd(command) as channel:
                    if op == "put":
                        content = as_bytes(action["file"])
                        channel.sendall(content)
                    else:
                        with channel.makefile("rb") as reader:
                            content = reader.read()
                ftp.voidresp()
                ftp.quit()
                if op == "ls":
                    result = {"names": sorted(content.decode().splitlines())}
                elif op == "get":
                    try:
                        file = content.decode("utf-8")
                    except UnicodeDecodeError:
                        file = {"hex": content.hex()}
                    result = {"file": file, "bytes": len(content)}
                else:
                    result = {"bytes": len(content)}
                results.append({"ok": True, "codes": ftp.codes, **result})
            except error_perm:
                results.append({"ok": False, "codes": ftp.codes})
    print(json.dumps(results))


def kernel(actions):
    l3.sh("mount", "-t", "tmpfs", "none", "/run")
    k = l3.KernelNet(SPEC)
    try:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            root.chmod(0o755)
            files = root / "files"
            files.mkdir()
            l3.sh("chown", USER, str(files))
            for name, file in FILES.items():
                (files / name).write_bytes(as_bytes(file))
            empty = root / "empty"
            empty.mkdir()
            per_user = root / "users"
            per_user.mkdir()
            (per_user / READER).write_text("cmds_denied=STOR,DELE,RNFR,RNTO\n")
            config = root / "vsftpd.conf"
            config.write_text("\n".join([
                "listen=YES", f"listen_address={SERVER}", "anonymous_enable=NO", "local_enable=YES",
                "write_enable=YES", "connect_from_port_20=YES", "port_enable=YES", "pasv_enable=YES",
                f"local_root={files}", f"secure_chroot_dir={empty}", f"user_config_dir={per_user}", "pam_service_name=vsftpd", "",
            ]))
            daemon = subprocess.Popen(["ip", "netns", "exec", k.ns["SERVER"], "vsftpd", str(config)])
            k.procs.append(daemon)
            # Readiness check in the server namespace. This sends no frames across the test cable.
            l3.nsx(k.ns["SERVER"], "python3", "-c",
                   "import socket; import time; time.sleep(0.2); "
                   f"s=socket.create_connection(('{SERVER}',21), 2); assert s.recv(4096).startswith(b'220 '); s.close()")
            result = subprocess.run(
                ["ip", "netns", "exec", k.ns["PC"], sys.executable, str(HERE / Path(__file__).name), "--client"],
                input=json.dumps(actions), text=True, capture_output=True, timeout=90, check=True)
            print(result.stdout, end="")
    finally:
        k.close()


def main():
    actions = list(requests())
    with tempfile.TemporaryDirectory() as tmp:
        spec, recipe = (Path(tmp) / name for name in ("ftp.json", "ftp.actions.json"))
        spec.write_text(json.dumps(SPEC))
        recipe.write_text(json.dumps(actions))
        engine = json.loads(l3.sh("node", str(ROOT / "engine/tools/run_spec.mjs"), str(spec), str(recipe)))
    real = subprocess.run(["unshare", "-n", "-m", sys.executable, __file__, "--kernel"],
                          input=json.dumps(actions), text=True, stdout=subprocess.PIPE, timeout=100, check=True)
    failures = 0
    for output, linux in zip(engine, json.loads(real.stdout), strict=True):
        result = output["result"]
        # FTP defines reply codes. Reply prose belongs to the server.
        compared = {key: value for key, value in result.items() if key != "error"}
        same = compared == linux
        a = output["action"]
        print(f'{a["mode"]} {a["operation"]} {a.get("name", "")}: {"match" if same else "mismatch"}')
        if not same:
            failures += 1
            print(json.dumps({"engine": result, "linux": linux}))
    return 1 if failures else 0


if __name__ == "__main__":
    if sys.argv[1:] == ["--client"]:
        client(json.load(sys.stdin))
    elif sys.argv[1:] == ["--kernel"]:
        kernel(json.load(sys.stdin))
    else:
        sys.exit(main())
