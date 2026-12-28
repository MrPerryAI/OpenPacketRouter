# PVST+ load sharing

**What it shows:** Per-VLAN spanning tree gives each VLAN its own root and its own blocked port, so a triangle of trunks carries traffic on every uplink (teaching model, not compared with real equipment).

**The network:** SW1, SW2 and SW3 in a triangle of trunks (VLANs 10 and 20). SW1 is the root of VLAN 10 (priority 4096), SW2 the root of VLAN 20. A10 and B10 are in VLAN 10, A20 and B20 in VLAN 20.

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

On **SW3**:

```console
SW3> enable
SW3# show spanning-tree
SW3# show spanning-tree root
SW3# show spanning-tree summary
SW3# show running-config
```

- `show spanning-tree`: one block per VLAN. In VLAN0010 the port toward SW2 is `Altn BLK`; in VLAN0020 the port toward SW1 is.
- `show spanning-tree root`: a different root bridge for each VLAN.

## What to expect

- Both pings work. SW3 blocks a different uplink in each VLAN, so VLAN 10 uses the SW3-SW1 cable and VLAN 20 the SW3-SW2 cable.
- The bridge id is the priority plus the VLAN number: VLAN 10 at priority 4096 is 4106.

## Change something

- Give VLAN 20 the same root as VLAN 10 (`spanning-tree vlan 20 priority 4096` on SW1, and remove it on SW2): both VLANs now block the same uplink.
- Enter `spanning-tree mode rapid-pvst` in global configuration on all three switches to use rapid spanning tree per VLAN.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/pvst-load-sharing/spec.json examples/pvst-load-sharing/actions.json --text
```

`--text` prints a readable report of what every device did. Without it you get JSON with the frames on each cable.

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/pvst-load-sharing/spec.json DEVICE
```
