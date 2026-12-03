# PVST+ load sharing

SW1, SW2 and SW3 form a triangle of trunks that carry VLANs 10 and 20. With one spanning tree the same uplink would be blocked for both VLANs. With per-VLAN spanning tree (`mode: "pvst"`) each VLAN elects its own root: SW1 is the root of VLAN 10 (priority 4096), SW2 the root of VLAN 20, so SW3 blocks the SW2 uplink in VLAN 10 and the SW1 uplink in VLAN 20, and both uplinks carry traffic.

```bash
node engine/bin/openpacketrouter.mjs run examples/pvst-load-sharing/spec.json examples/pvst-load-sharing/actions.json --text
```

Teaching model: follows the published standard / documented behaviour, not compared frame-for-frame with real equipment (the classic `stp` and `rstp` modes are the Linux-validated ones). Spec: `stp.mode` `pvst` or `rapid-pvst`, `stp.vlans`; CLI: `spanning-tree mode pvst`, `spanning-tree vlan 10 priority 4096`, `show spanning-tree`.
