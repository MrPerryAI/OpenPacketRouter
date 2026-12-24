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


def pool(start, limit, lease="3600s", interface="eth0"):
    return {"_type": "dhcp", "interface": interface, "start": str(start), "limit": str(limit), "leasetime": lease}


def served(*pools, address="10.0.0.1/24", **dhcp):
    """A router with one DHCP server, and the sections of an export of it."""
    node = {"ifaces": {"eth0": address}, "services": {**({"dhcpExcluded": dhcp.pop("excluded")} if "excluded" in dhcp else {}), "dhcp": dhcp}}
    secs = {"network.eth0": {"_type": "interface", "device": "eth0", "ipaddr": "10.0.0.1", "netmask": "255.255.255.0"}}
    return owrt.check("x", node, {**secs, **{f"dhcp.pool{i}": p for i, p in enumerate(pools)}})


# 10.0.0.1-254 without .1-.10 and .100-.110
GAPS = {"range": ["10.0.0.1", "10.0.0.254"], "excluded": [["10.0.0.1", "10.0.0.10"], ["10.0.0.100", "10.0.0.110"]]}


def test_a_pool_with_exclusions_is_expected_as_the_ranges_that_are_left():
    assert served(pool(11, 89), pool(111, 144), **GAPS) == []
    assert served(pool(1, 254), **GAPS)


def test_a_missing_range_fails():
    assert served(pool(11, 89), **GAPS)
    assert served(**GAPS)
    assert served(range=["10.0.0.10", "10.0.0.20"])


@pytest.mark.parametrize("wrong", [pool(12, 88), pool(11, 90), pool(11, 89, lease="60s"), pool(11, 89, interface="eth1")])
def test_a_wrong_range_fails(wrong):
    assert served(wrong, pool(111, 144), **GAPS)


def test_a_range_too_many_fails():
    assert served(pool(11, 89), pool(111, 144), pool(100, 1), **GAPS)
    assert served(pool(11, 89), pool(111, 144), pool(111, 144), **GAPS)


def test_the_routers_own_address_is_not_expected():
    assert served(pool(2, 19), range=["10.0.0.1", "10.0.0.20"]) == []
    assert served(pool(1, 20), range=["10.0.0.1", "10.0.0.20"])


def test_a_pool_with_nothing_left_still_fails():
    assert served(range=["10.0.0.10", "10.0.0.20"], excluded=[["10.0.0.1", "10.0.0.254"]])


def test_only_the_first_pool_of_a_subnet_is_expected_and_it_keeps_its_own_lease():
    second = {"range": ["10.0.0.30", "10.0.0.40"]}
    assert served(pool(10, 11), range=["10.0.0.10", "10.0.0.20"], pools=[second]) == []
    remote = {"range": ["10.9.0.10", "10.9.0.20"], "lease": 60}
    assert served(pool(10, 11), range=["10.0.0.10", "10.0.0.20"], pools=[remote]) == []
    assert served(pool(10, 11, lease="60s"), range=["10.9.0.10", "10.9.0.20"], pools=[{"range": ["10.0.0.10", "10.0.0.20"], "lease": 60}]) == []


def advertising(*, own_pool=True, spec=None, **option):
    """A router that sends advertisements on eth0, set as in `spec`, and has a pool there or not; `option` is what its export says beyond the times."""
    ra = {"_type": "dhcp", "interface": "eth0", "ra": "server", "ra_lifetime": "1800", "ra_maxinterval": "600", "ra_mininterval": "200", "ra_flags": ["none"], **option}
    node = {"ifaces": {"eth0": "10.0.0.1/24"}, "ra": {"eth0": spec or {}}, **({"services": {"dhcp": {"range": ["10.0.0.10", "10.0.0.20"]}}} if own_pool else {})}
    secs = {"network.eth0": {"_type": "interface", "device": "eth0", "ipaddr": "10.0.0.1", "netmask": "255.255.255.0"}, "dhcp.ra_eth0": ra}
    return owrt.check("x", node, {**secs, **({"dhcp.pool0": pool(10, 11)} if own_pool else {})})


def test_a_router_advertisement_section_adds_no_pool_and_keeps_the_ports_own():
    assert advertising(dhcpv4="disabled") == []
    assert advertising(own_pool=False, dhcpv4="disabled") == []
    assert advertising(ignore="1")                        # OpenWrt then serves no DHCPv4 on the port at all
    assert advertising()                                  # OpenWrt then adds its default range, .100 to .249
    assert advertising(own_pool=False)


def test_the_advertisement_flags_are_compared():
    assert advertising(dhcpv4="disabled", ra_flags=None)               # OpenWrt then sets other-config
    assert advertising(dhcpv4="disabled", ra_flags=["other-config"])
    assert advertising(dhcpv4="disabled", spec={"managed": True})
    assert advertising(dhcpv4="disabled", spec={"managed": True}, ra_flags=["managed-config"]) == []
    assert advertising(dhcpv4="disabled", spec={"managed": True, "other": True}, ra_flags=["other-config", "managed-config"]) == []


def test_a_pool_that_runs_past_its_subnet_is_not_served_so_the_next_one_is_expected():
    dhcp = {"range": ["10.0.0.200", "10.0.1.20"], "pools": [{"range": ["10.0.0.10", "10.0.0.20"]}]}
    assert served(pool(10, 11), **dhcp) == []
    assert served(pool(200, 77), **dhcp)
    assert served(**dhcp)
