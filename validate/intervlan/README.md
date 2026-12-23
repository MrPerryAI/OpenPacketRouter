# Inter-VLAN routing vs real Linux

Checks router-on-a-stick (802.1Q subinterfaces) and Layer 3 switch (SVI) routing between VLANs.

## Run it

```
validate/docker/run.sh intervlan
```

CI step: **Inter-VLAN routing (subinterfaces + SVIs) vs real Linux**. Needs root, `unshare` and iproute2.

## How Linux is built

Namespaces, veth pairs and kernel bridges via `validate/l2`'s `Net`.

- `native` puts the VLAN 10 address on the Linux parent interface. The simulator uses `eth0.10` with `encapsulation dot1q 10 native`. VLAN 20 stays tagged.
- `roas`: the router's `eth0.10` / `eth0.20` are 802.1Q subinterfaces (`ip link add link eth0 name eth0.10 type vlan id 10`) on one trunk cable; the untagged `eth0` is on the trunk's native VLAN.
- `svi`: the switch is a `vlan_filtering` bridge whose `vlan10`, `vlan20`, `vlan30` are VLAN devices on `br0` itself (`bridge vlan add dev br0 vid 10 self`), with `ip_forward` on, so the switch routes between its VLANs.

## Cases

| Spec | Actions |
|---|---|
| `roas` | 9: pings between VLAN 10, 20 and 30 hosts through the router, within a VLAN, from a native-VLAN host (`N`), to the router's subinterface address, a traceroute, and a ping to a non-existent host |
| `svi` | 10: pings between VLANs through the switch, within a VLAN, to a server on a routed network (10.9.0.10) with a traceroute, a ping from the switch itself, to the switch's VLAN address, to a non-existent host, and to an address with no route (10.8.0.1) |

## Compared, per action

- The result (reached, replying address, hops as in `validate/l3`).
- The frame count on every cable direction (tagged and untagged frames counted together).
- ARP caches and MAC tables are flushed before each action.

## Not compared

- Whether a frame was tagged or not: only counts per cable direction.
- Frame contents, RTTs.
- STP in these networks (see `validate/l2`), DHCP relay, access lists on SVIs.

Output: `results.md` and `mismatches.json` here.
