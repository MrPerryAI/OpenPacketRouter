# DHCP snooping

**What it shows:** A switch that only accepts DHCP server messages from the port the real server is plugged into, so a rogue DHCP server elsewhere on the LAN is ignored.

**The network:** SW trusts port `p1` (the real server SRV). A rogue server ROGUE is on `p3`. PC1 and PC2 are DHCP clients on `p2` and `p4`.

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

On **SW**:

```console
SW> enable
SW> show ip dhcp snooping
SW> show running-config
```

- `enable`: Privileged mode.
- `show ip dhcp snooping`: Whether snooping is on, which ports are trusted, how many server messages were dropped, whether option 82 is inserted, and whether option 82 is allowed on untrusted ports.
- `show running-config`: The `ip dhcp snooping` line and the `ip dhcp snooping trust` line on `p1`. Option 82 insertion is on, which is the default, so it prints nothing; `no ip dhcp snooping information option` would show up as a line of its own.

## What to expect

- PC1 gets 10.0.0.100 from SRV. ROGUE also answers, but its offer arrives on the untrusted port `p3` and is dropped.
- SW adds option 82 (circuit ID and remote ID) to each DISCOVER and REQUEST on its way to the servers and removes it from the replies; `show ip dhcp snooping` counts them (`Option 82 added ... removed from replies ...`). SRV is a plain server, so it accepts the option; a Cisco router as DHCP server would also need `ip dhcp relay information trusted` on its interface (or `trust-all`) to accept it.
- The drop counter for `p3` goes up each time ROGUE answers.
- PC2 finds SRV's one-address pool empty, and ROGUE's offers are dropped too, so PC2 gets nothing.

## Change something

Remove trust from `p1` with `no ip dhcp snooping trust` in `interface p1`. Release and renew PC1’s lease, then check `show ip dhcp snooping` on SW for the offers it dropped.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/dhcp-snooping/spec.json examples/dhcp-snooping/actions.json --text
```

`--text` prints a readable report of what every device did. Without it you get JSON with the frames on each cable.

For machine-readable console output, use `show ip dhcp snooping | json`.

Developer notes are in [the lab's own README](../../examples/dhcp-snooping/README.md).

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/dhcp-snooping/spec.json DEVICE
```
