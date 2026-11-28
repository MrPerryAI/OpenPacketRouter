# LLDP neighbors

**What it shows:** Devices announce themselves to whatever is cabled directly to them with LLDP, so each one can list its neighbors: who they are and which port they are on.

**The network:** R1 - R2 - H in a line. All three run LLDP, advertising every 5 s. R2 has two neighbors; R1 and H have one each.

## Run it

```bash
node engine/bin/openpacketrouter.mjs run examples/lldp-neighbors/spec.json examples/lldp-neighbors/actions.json --text
```

`--text` prints a readable report of what every device did. Without it you get JSON with the frames on each cable.

## Try it on a device console

Open a console with `node cli/bin/opr-cli.mjs examples/lldp-neighbors/spec.json DEVICE`, or use the Studio. Type `?` at any point to see what is allowed.

On **R2**:

```console
R2> enable
R2> show lldp
R2> show lldp neighbors
```

- `enable`: Privileged mode.
- `show lldp`: Whether LLDP is running, the advertisement interval and hold multiplier.
- `show lldp neighbors`: The neighbor table: local port, neighbor name and its port (add `| json` for machine-readable output).

## What to expect

- After 12 s R2 lists R1 on `eth0` and H on `eth1`; R1 and H list only R2.
- Cutting the R1-R2 cable removes the neighbor on both ends immediately, because the port lost carrier.

## Change something

Set `lldp timer 30` on R1 to advertise less often, or `no lldp run` to stop LLDP on a device: its neighbors forget it once the hold time (timer x hold multiplier) runs out.

More detail for the curious: [the lab's own README](../../examples/lldp-neighbors/README.md).
