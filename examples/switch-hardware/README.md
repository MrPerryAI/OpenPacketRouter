# A real switch: 24 ports, most of them empty

**What it shows:** Hardware models with fixed ports. SW1 is an S24 (`"model": "S24"`): 24 Fast Ethernet ports and two Gigabit uplinks, all of which exist from the start. Three are cabled (PC1 on Fa0/1, PC2 on Fa0/2, R1, an R2 router, on Gi0/1); the other 23 are notconnect (no carrier, no frames, disabled for spanning tree). A teaching model: Linux has no port that exists with no cable, so this is not validated against Linux; see `engine/test/models.test.js`.

**The network:** PC1 and PC2 (model PC) and R1 (model R2) on SW1. The S24's `Gi0/1` is an SFP cage (fiber), and the router has only copper ports, so the lab fits a copper module in that cage with `"media": {"GigabitEthernet0/1": "copper"}`.

## Run it

```bash
node engine/bin/openpacketrouter.mjs run examples/switch-hardware/spec.json examples/switch-hardware/actions.json --text
node cli/bin/opr-cli.mjs examples/switch-hardware/spec.json SW1 -c enable -c "show interfaces status"
```

The student guide is [docs/labs/switch-hardware.md](../../docs/labs/switch-hardware.md).

| Step | What to see |
|---|---|
| wait 35 s | Spanning tree opens the three cabled ports; the other 23 stay `disabled`. |
| ping PC1 to PC2, PC2 to R1 | Both work. Frames leave only `Fa0/1`, `Fa0/2`, `Gi0/1`. |
| stp | All 26 ports are listed. |

The model names the ports (`FastEthernet0/1`, `GigabitEthernet0/1`, `Serial0/1/0`, ...); the CLI accepts `fa0/1`, `g0/1`, `s0/1/0` and `interface range fa0/1 - 12`. See docs/spec-format.md, "Hardware models".
