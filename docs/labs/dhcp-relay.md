# DHCP through a relay

**What it shows:** Why a router does not forward DHCP broadcasts, and how a relay hands them to a server on another network.

**The network:** The only DHCP server is on 10.0.0.0/24. PCs are on 10.1.0.0/24, behind R1, which relays.

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

On **R1**:

```console
R1> enable
R1> show running-config
```

- `enable`: Privileged mode.
- `show running-config`: Look for the helper address on the PC-side interface.

On **DHCP**:

```console
DHCP> show ip dhcp binding
DHCP> show ip dhcp pool
```

- `show ip dhcp binding`: What the server has handed out, with the pool and lease time (the PCs ask by themselves when the network comes up, so the list is already filled).
- `show ip dhcp pool`: The pools, which network each serves and whether it is directly attached or reached through a relay.

## What to expect

- The PC's broadcast stops at R1. R1 forwards it as a unicast to the server, then passes the reply back to the PC. PC1 gets 10.1.0.100 and PC2 gets 10.1.0.101 from the server's second pool.
- The server chose the pool by the relay's address and gave that pool's lease time; `show ip dhcp pool` on DHCP lists both pools.
- Without the relay setting, the PCs never get an address.

## Change something

In R1’s CLI, enter configuration mode, select `interface lan` and enter `no ip helper-address`. On PC1, use `ipconfig /release` and then `ipconfig /renew`. Watch for a DHCP request on the PC’s LAN and check whether the server answers.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/dhcp-relay/spec.json examples/dhcp-relay/actions.json --text
```

`--text` prints a readable report of what every device did. Without it you get JSON with the frames on each cable.

Developer notes are in [the lab's own README](../../examples/dhcp-relay/README.md).

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/dhcp-relay/spec.json DEVICE
```
