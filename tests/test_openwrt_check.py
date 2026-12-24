"""The OpenWrt validator's own expectations (no container needed)."""
import importlib.util
import pathlib

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("run_openwrt", ROOT / "validate" / "openwrt" / "run_openwrt.py")
owrt = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(owrt)


def sections(*vlans):
    return {f"network.bvlan{v}": {"_type": "bridge-vlan", "vlan": str(v), "ports": ["p1:t"]} for v in vlans}


TRUNK = {"mode": "trunk"}


def test_without_a_vlan_database_every_vlan_is_expected():
    node = {"vlans": {"p1": TRUNK}}
    every = sections(*range(1, 4095))
    every["network.bvlan1"]["ports"] = ["p1:u*"]
    assert owrt.check("x", node, every) == []
    assert owrt.check("x", node, sections(10))


def test_with_a_vlan_database_exactly_its_active_vlans_are_expected():
    node = {"vlans": {"p1": TRUNK}, "vlanDb": {"10": {}, "20": {"shutdown": True}, "30": {"state": "suspend"}}}
    want = sections(1, 10, 1002, 1003, 1004, 1005)
    want["network.bvlan1"]["ports"] = ["p1:u*"]
    assert owrt.check("x", node, want) == []
    assert owrt.check("x", node, {**want, **sections(20)})
    assert owrt.check("x", node, {k: v for k, v in want.items() if k != "network.bvlan10"})


def test_a_device_that_hangs_fails_by_name_and_its_container_is_removed(monkeypatch):
    calls = []

    def hang(args, stdin=None):
        calls.append(args[1])
        if args[1] == "run":
            owrt.deadline(None, None)

    monkeypatch.setattr(owrt, "sh", hang)
    with pytest.raises(TimeoutError, match="120 seconds"):
        owrt.apply("")
    assert calls == ["run", "rm"]


def test_a_voice_vlan_is_expected_tagged():
    node = {"vlans": {"p1": {"mode": "access", "access": 10, "voice": 150}}}
    data = {"network.bvlan10": {"_type": "bridge-vlan", "vlan": "10", "ports": ["p1:u*"]}}
    voice = {"network.bvlan150": {"_type": "bridge-vlan", "vlan": "150", "ports": ["p1:t"]}}
    assert owrt.check("x", node, {**data, **voice}) == []
    assert owrt.check("x", node, data)


def test_excluded_addresses_mean_no_pool_sections():
    node = {"ifaces": {"eth0": "192.0.2.1/24"}, "services": {"dhcp": {"range": ["192.0.2.10", "192.0.2.20"]}, "dhcpExcluded": [["192.0.2.10", "192.0.2.11"]]}}
    iface = {"network.eth0": {"_type": "interface", "device": "eth0", "proto": "static", "ipaddr": "192.0.2.1", "netmask": "255.255.255.0"}}
    pool = {"dhcp.pool0": {"_type": "dhcp", "interface": "eth0", "start": "10", "limit": "11", "leasetime": "3600s"}}
    assert owrt.check("x", node, iface) == []
    assert owrt.check("x", node, {**iface, **pool})
