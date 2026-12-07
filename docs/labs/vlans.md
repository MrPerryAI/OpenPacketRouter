# Two VLANs across a trunk

**What it shows:** How VLANs split one switch network into separate broadcast domains, and how one trunk cable carries several of them.

**The network:** SW1 and SW2 are joined by a trunk carrying VLAN 10 (sales) and VLAN 20 (labs). SALES1 and SALES2 are in VLAN 10, LABS1 and LABS2 in VLAN 20. All four use 10.0.0.0/24.

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

On **SW1**:

```console
SW1> enable
SW1> show vlan
```

- `enable`: Privileged mode.
- `show vlan`: Which ports are in which VLAN, and what the trunk carries.

On **SALES1**:

```console
SALES1> ping 10.0.0.3
SALES1> ping 10.0.0.2
```

- `ping 10.0.0.3`: Same VLAN across the trunk: works.
- `ping 10.0.0.2`: Different VLAN, same subnet: times out.

## What to expect

- Pings inside a VLAN work, even across the trunk. Pings between VLANs time out: the ARP broadcast asking "who has this address?" never leaves its VLAN.
- The hosts share a subnet but not a broadcast domain, which is why you need a router to connect VLANs (see intervlan-roas and l3-switch).

## Change something

On SW2, enter configuration mode, select `interface p1`, and enter `switchport access vlan 20`. Ping SALES2 from SALES1 and then from LABS1 to see which host can now reach it.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/vlans/spec.json examples/vlans/actions.json --text
```

`--text` prints a readable report of what every device did. Without it you get JSON with the frames on each cable.

Developer notes are in [the lab's own README](../../examples/vlans/README.md).

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/vlans/spec.json DEVICE
```
