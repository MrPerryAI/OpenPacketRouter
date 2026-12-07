# LLDP neighbors

**What it shows:** Devices announce themselves to whatever is cabled directly to them with LLDP, so each one can list its neighbors: who they are and which port they are on.

**The network:** R1 - R2 - H in a line. All three run LLDP, advertising every 5 s. R2 has two neighbors; R1 and H have one each.

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

On **R2**:

```console
R2> enable
R2> show lldp
R2> show lldp neighbors
```

- `enable`: Privileged mode.
- `show lldp`: Whether LLDP is running, the advertisement interval and hold multiplier.
- `show lldp neighbors`: The neighbor table: local port, neighbor name and its port.

## What to expect

- In **Actions**, find R2’s neighbor check after the 12-second wait. R2 lists R1 on `eth0` and H on `eth1`. The consoles on R1 and H each show only R2 while both cables are up.
- Click the R1–R2 cable and choose **Unplug** to take both ends down. Check `show lldp neighbors` on R2 again. R1 disappears because the port lost carrier.

## Change something

Set `lldp timer 30` on R1 to advertise less often, or `no lldp run` to stop LLDP on a device: its neighbors forget it once the hold time (timer x hold multiplier) runs out.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/lldp-neighbors/spec.json examples/lldp-neighbors/actions.json --text
```

`--text` prints a readable report of what every device did. Without it you get JSON with the frames on each cable.

For machine-readable console output, use `show lldp neighbors | json`.

Developer notes are in [the lab's own README](../../examples/lldp-neighbors/README.md).

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/lldp-neighbors/spec.json DEVICE
```
