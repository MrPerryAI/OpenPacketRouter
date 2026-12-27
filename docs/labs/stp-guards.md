# Spanning tree guards: BPDU guard and root guard

**What it shows:** How a switch keeps control of its spanning tree when a neighbour misbehaves: root guard refuses a better root, BPDU guard shuts a port that should never hear a switch.

**The network:** SW1 (the root) has a customer switch SW2 on `p1` (root guard) and a rogue mini-switch SW3 on `p2` (BPDU guard). Host A is on SW1, host B on SW2.

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

On **SW1**:

```console
SW1> enable
SW1> show spanning-tree
SW1> show running-config
```

- `show spanning-tree`: `p1` shows `BKN* *ROOT_Inc` (root guard is holding it) and `p2` is disabled.
- `show running-config`: `spanning-tree guard root` under `p1`, `spanning-tree bpduguard enable` under `p2`.

## What to expect

- SW1 stays the root. Root guard blocks `p1`, so it never forwards; SW2 hears nothing better and keeps believing it is the root itself (priority 0). The ping A to B fails.
- `p2` is disabled the moment SW3's first BPDU arrives. Cut and restore the cable: it shuts again.

## Change something

- On SW1, enter `no spanning-tree root-guard` under `interface p1`. Give the tree time to settle. Check which switch is root, then ping from A to B again.
- Enter `no spanning-tree bpdu-guard` under `interface p2`, then unplug and replug its cable. Watch SW3 join the tree.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/stp-guards/spec.json examples/stp-guards/actions.json --text
```

`--text` prints a readable report of what every device did. Without it you get JSON with the frames on each cable.

In the SW1 console, `show interfaces p1 | json` reports the `rootGuard` and `bpduGuard` flags in the `stp` object.

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/stp-guards/spec.json DEVICE
```
