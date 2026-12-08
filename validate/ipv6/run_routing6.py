#!/usr/bin/env python3
"""Compare IPv6 switch forwarding and ACLs with Linux, and DHCPv6 with radvd and dnsmasq."""
import ipaddress
import json
import subprocess
import sys
import time

from run_kernel_ipv6 import CHATTER, HERE, ROOT, Net6, comparable, l3, norm_slaac


def acl_rules(config):
    chains = []
    # Frames reach the switch's own VLAN interface only after prerouting (which sees br0), so inbound lists
    # run in input (traffic to the switch) and forward (traffic through it), before the outbound lists.
    for direction, hook, interface, priority in [("in", "input", "iifname", 0), ("in", "forward", "iifname", -1),
                                                  ("out", "forward", "oifname", 0)]:
        chains.append(f"chain acl_{direction}_{hook} {{ type filter hook {hook} priority {priority}; policy accept;")
        chains.append("  icmpv6 type { 133, 134, 135, 136 } accept")
        for port, bindings in config["bind"].items():
            name = bindings.get(direction)
            if name not in config["lists"]:
                continue
            seq = 0
            for rule in config["lists"][name]:
                seq = rule.get("seq", seq + 10)
                match = [f'{interface} "{port}"']
                for key, field in [("src", "saddr"), ("dst", "daddr")]:
                    if rule.get(key, "any") != "any":
                        match.append(f'ip6 {field} {rule[key]}')
                proto = rule.get("proto", "ip")
                if proto != "ip":
                    match.append(f'meta l4proto {"ipv6-icmp" if proto == "icmp6" else proto}')
                for field in ("sport", "dport"):
                    if field in rule:
                        match.append(f'{proto} {field} {rule[field]}')
                if "icmpType" in rule:
                    match.append(f"icmpv6 type {rule['icmpType']}")
                if rule.get("established"):
                    match.append("tcp flags & (ack | rst) != 0")
                verdict = "accept" if rule["action"] == "permit" else "drop"
                chains.append(f'  {" ".join(match)} counter {verdict} comment "{name}:{seq}"')
            chains.append(f'  {interface} "{port}" drop')
        chains.append("}")
    return "table ip6 opr_acl6 {\n" + "\n".join(chains) + "\n}\n"


class Routing6(Net6):
    capture_filter = "icmp6 or (udp and (port 546 or port 547))"

    def __init__(self, spec):
        self.dhcp_types = {}
        self.ra_flags = {}
        self.dhcp_clients = {}
        self.lease_files = {}
        super().__init__(spec)

    def nft(self, name, rules):
        subprocess.run(["ip", "netns", "exec", self.ns[name], "nft", "-f", "-"], text=True, input=rules, check=True)

    def configure_switch(self, node):
        name = node["name"]
        ns = self.ns[name]
        l3.sh("ip", "-n", ns, "link", "set", "br0", "type", "bridge", "vlan_filtering", "1", "mcast_snooping", "0")
        l3.sysctl(ns, "net.ipv6.conf.all.forwarding", int(node.get("ipRouting", True)))
        l3.sysctl(ns, "net.ipv6.conf.all.accept_redirects", 0)
        l3.sysctl(ns, "net.ipv6.conf.all.accept_dad", 0)
        l3.sysctl(ns, "net.ipv6.conf.default.accept_dad", 0)
        for port, vlan in node["vlans"].items():
            l3.nsx(ns, "bridge", "vlan", "del", "dev", port, "vid", "1")
            l3.nsx(ns, "bridge", "vlan", "add", "dev", port, "vid", str(vlan["access"]), "pvid", "untagged")
        for port in node["ifaces6"]:
            if port.startswith("vlan"):
                vid = port[4:]
                l3.nsx(ns, "bridge", "vlan", "add", "dev", "br0", "vid", vid, "self")
                l3.sh("ip", "-n", ns, "link", "add", "link", "br0", "name", port, "type", "vlan", "id", vid)
                l3.sh("ip", "-n", ns, "link", "set", port, "up")
            else:
                l3.sh("ip", "-n", ns, "link", "set", port, "nomaster")
            l3.sysctl(ns, f"net.ipv6.neigh.{port}.delay_first_probe_time", 3600)
        self.nft(name, CHATTER)
        self.configure(node)

    def setup_services(self):
        for node in self.spec["nodes"]:
            name = node["name"]
            if "acl6" in node:
                self.nft(name, acl_rules(node["acl6"]))
            if node["kind"] != "router" or not node.get("dhcp6"):
                continue
            leases = self.lease_files[name] = f"{self.tmp}/{name}.leases"
            args = ["dnsmasq", "--no-daemon", "--conf-file=/dev/null", "--port=0", "--bind-interfaces",
                    f"--dhcp-leasefile={leases}", "--no-resolv", "--no-hosts"]
            for port, config in node["dhcp6"].items():
                net = ipaddress.IPv6Interface(node["ifaces6"][port]).network
                pool = (f"{config['start']},{config['end']}" if config["mode"] == "address"
                        else f"{net.network_address},static")
                args.extend([f"--interface={port}", f"--dhcp-range=set:{port},{pool},{net.prefixlen},600s",
                             f"--dhcp-option=tag:{port},option6:dns-server,[{config['dns']}]"])
            self.procs.append(subprocess.Popen(["ip", "netns", "exec", self.ns[name], *args],
                                               stdout=subprocess.DEVNULL))

    def inspect_packet(self, key, packet):
        if packet[12:14] != b"\x86\xdd":
            return
        if len(packet) > 62 and packet[20] == 17:
            self.dhcp_types.setdefault(key, []).append(packet[62])
        if len(packet) > 70 and packet[20] == 58 and packet[54] == 134:
            flags = packet[59]
            pos = 70
            while pos + 2 <= len(packet):
                kind, units = packet[pos:pos + 2]
                assert units, packet.hex()
                if kind == 3:
                    self.ra_flags.setdefault(key, []).append([bool(flags & 0x80), bool(flags & 0x40), bool(packet[pos + 3] & 0x40)])
                pos += 8 * units

    def enable_slaac(self):
        super().enable_slaac()
        for node in self.spec["nodes"]:
            if node["kind"] != "host":
                continue
            for iface in node.get("dhcp6", {}):
                peer, remote = self.ifmap[(node["name"], iface)].split(":")
                router = next(n for n in self.spec["nodes"] if n["name"] == peer)
                info = l3.nsx(self.ns[node["name"]], sys.executable, str(HERE / "probe_dhcp6.py"),
                               iface, router["dhcp6"][remote]["mode"])
                self.dhcp_clients[node["name"]] = [json.loads(info)]

    def dhcp_state(self):
        state = dict(self.dhcp_clients)
        for node in self.spec["nodes"]:
            name = node["name"]
            if name not in self.lease_files:
                continue
            with open(self.lease_files[name]) as f:
                leases = [row.split()[2] for row in f if row.split() and row.split()[0].isdigit()]
            state[name] = []
            for port, config in node["dhcp6"].items():
                net = ipaddress.IPv6Interface(node["ifaces6"][port]).network
                state[name].append({"interface": port, "mode": config["mode"], "dns": config["dns"],
                                    "leases": [addr for addr in leases if ipaddress.IPv6Address(addr) in net]})
        return state

    def slaac_state(self):
        state = super().slaac_state()
        for name, rows in self.dhcp_clients.items():
            address = rows[0].get("address")
            if address:
                # The DHCP address is compared separately. It must also be installed as a host address.
                installed = {"iface": rows[0]["interface"], "address": address, "prefixLength": 128}
                state[name]["addresses"].remove(installed)
        return state

    def counters6(self):
        counters = {}
        for node in self.spec["nodes"]:
            if "acl6" not in node:
                continue
            name = node["name"]
            rules = json.loads(l3.nsx(self.ns[name], "nft", "-j", "list", "table", "ip6", "opr_acl6"))
            lists = counters[name] = {}
            for item in rules["nftables"]:
                rule = item.get("rule", {})
                if "comment" in rule:
                    acl, seq = rule["comment"].rsplit(":", 1)
                    counts = lists.setdefault(acl, {})
                    counts[seq] = counts.get(seq, 0) + sum(e["counter"]["packets"] for e in rule["expr"] if "counter" in e)
        return counters

    def flush(self):
        super().flush()
        for node in self.spec["nodes"]:
            if node["kind"] == "switch":
                l3.sh("ip", "-n", self.ns[node["name"]], "-6", "neigh", "flush", "all")


def run_linux(name):
    spec = json.loads((HERE / f"{name}.json").read_text())
    spec["_file"] = name
    actions = json.loads((HERE / f"{name}.actions.json").read_text())
    kernel = Routing6(spec)
    try:
        rows = []
        for action in actions:
            kernel.flush()
            kernel.types()
            kernel.dhcp_types.clear()
            kernel.ra_flags.clear()
            before = kernel.counters()
            result = kernel.act(action)
            time.sleep(action.get("settle", 1))
            after = kernel.counters()
            types = kernel.types()
            rows.append({"result": comparable(result), "frames": {k: v - before[k] for k, v in after.items() if v != before[k]},
                         "icmp6": types, "slaac": norm_slaac(kernel.slaac_state() or None), "acl6": kernel.counters6(),
                         "dhcp6": kernel.dhcp_state(), "dhcp6Packets": dict(kernel.dhcp_types), "raFlags": dict(kernel.ra_flags)})
        return rows
    finally:
        kernel.close()


def run(name):
    if name not in ("ipv6-switch-acl", "ipv6-dhcp"):
        raise ValueError(name)
    linux = json.loads(subprocess.check_output(
        ["unshare", "-n", "-m", sys.executable, __file__, "--inner", name], text=True, timeout=900))
    engine = json.loads(l3.sh("node", str(ROOT / "engine/tools/run_spec.mjs"),
                              str(HERE / f"{name}.json"), str(HERE / f"{name}.actions.json")))
    assert len(linux) == len(engine), (len(linux), len(engine))
    failed = False
    for actual, expected in zip(engine, linux):
        acl = {node: {name: {str(row["seq"]): row["matches"] for row in rules} for name, rules in lists.items()}
               for node, lists in actual.get("acl6Counters", {}).items()}
        observed = {"result": comparable(actual["result"]), "frames": actual["frames"], "icmp6": actual["icmp6"],
                    "slaac": norm_slaac(actual.get("slaac")), "acl6": acl, "dhcp6": actual.get("dhcp6", {}),
                    "dhcp6Packets": actual.get("dhcp6Packets", {}), "raFlags": actual.get("raFlags", {})}
        differences = {key: {"engine": observed[key], "linux": value} for key, value in expected.items() if observed[key] != value}
        print(json.dumps({"action": actual["action"], "match": not differences, **({"differences": differences} if differences else {})}))
        failed |= bool(differences)
    return int(failed)


if __name__ == "__main__":
    if sys.argv[1] == "--inner":
        l3.sh("mount", "-t", "tmpfs", "none", "/run")
        print(json.dumps(run_linux(sys.argv[2])))
    else:
        sys.exit(run(sys.argv[1]))
