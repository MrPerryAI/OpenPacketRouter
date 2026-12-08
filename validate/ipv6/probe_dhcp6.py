#!/usr/bin/env python3
"""Request DNS information or an IA_NA from the Linux DHCPv6 server."""
import ipaddress
import json
import socket
import struct
import subprocess
import sys


def option(code, value):
    return struct.pack("!HH", code, len(value)) + value


def options(data):
    result = {}
    while data:
        code, length = struct.unpack("!HH", data[:4])
        assert len(data) >= length + 4, (code, length, data)
        result.setdefault(code, []).append(data[4:4 + length])
        data = data[4 + length:]
    return result


def address(data):
    return str(ipaddress.IPv6Address(data[:16]))


def main(iface, mode):
    ll = json.loads(subprocess.check_output(["ip", "-6", "-j", "addr", "show", "dev", iface, "scope", "link"]))[0]
    local, = [row["local"] for row in ll["addr_info"] if "local" in row]  # iproute2 prints filtered-out addresses as {}
    with open(f"/sys/class/net/{iface}/address") as f:
        duid = struct.pack("!HH", 3, 1) + bytes.fromhex(f.read().strip().replace(":", ""))
    scope = socket.if_nametoindex(iface)
    client = socket.socket(socket.AF_INET6, socket.SOCK_DGRAM)
    client.settimeout(4)
    client.bind((local, 546, 0, scope))
    discover = ("ff02::1:2", 547, 0, scope)
    common = option(1, duid) + option(8, b"\0\0") + option(6, struct.pack("!H", 23))
    iaid = struct.pack("!III", 1, 0, 0)

    def exchange(kind, expected, extra=b""):
        xid = bytes((0, 0, kind))
        client.sendto(bytes([kind]) + xid + common + extra, discover)
        reply, peer = client.recvfrom(4096)
        assert peer[1] == 547 and reply[:4] == bytes([expected]) + xid, (reply, peer)
        decoded = options(reply[4:])
        assert decoded[1] == [duid], decoded
        return decoded

    if mode == "address":
        offered = exchange(1, 2, option(3, iaid))
        associations = offered[3]
        assert len(associations) == 1 and associations[0][:4] == iaid[:4], offered
        addresses = options(associations[0][12:])[5]
        assert len(addresses) == 1, offered
        addr = address(addresses[0])
        reply = exchange(3, 7, option(2, offered[2][0]) + option(3, iaid + option(5, addresses[0])))
        assert reply[2] == offered[2] and reply[3][0][:4] == iaid[:4], reply
        leased, = options(reply[3][0][12:])[5]
        assert address(leased) == addr, reply
        preferred, valid = struct.unpack("!II", leased[16:])
        assert valid == 600 and preferred <= valid, (preferred, valid)
        subprocess.run(["ip", "-6", "addr", "add", f"{addr}/128", "dev", iface, "nodad",
                        "valid_lft", str(valid), "preferred_lft", str(preferred)], check=True)
        state = {"state": "bound", "address": addr}
    else:
        reply = exchange(11, 7)
        assert 3 not in reply, reply
        state = {"state": "informed"}
    assert 2 in reply and len(reply[23]) == 1 and len(reply[23][0]) == 16, reply
    print(json.dumps({"interface": iface, "mode": "client", "dns": address(reply[23][0]), **state}))


if __name__ == "__main__":
    main(*sys.argv[1:])
