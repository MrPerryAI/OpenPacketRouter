# Cables: a wrong cable and a fiber uplink

```
PC1 --straight-- SW1 ==fiber== SW2 --straight-- SRV
PC2 --crossover- SW1
```

PC1 and SRV are cabled correctly. PC2 is plugged into SW1 with a **crossover** cable, but a PC-to-switch link needs a **straight-through** one, so the link stays down. SW1 and SW2 are joined by a **fiber** link: both ports are declared `fiber`, and the link runs at 1 Gbit/s.

This is a **teaching model**: Linux has no cable types (a veth pair is always plugged in the right way), so nothing here is validated against Linux; the unit tests are `engine/test/cables.test.js`.

```bash
node engine/bin/openpacketrouter.mjs check examples/cables-lab/spec.json     # warns about the wrong cable
node engine/bin/openpacketrouter.mjs run examples/cables-lab/spec.json examples/cables-lab/actions.json --text
```

| Step | What to see |
|---|---|
| ping PC1 to SRV | Works, across the fiber uplink. |
| ping PC2 to SRV | Fails: PC2's link is down from the start. `check` says why: `wrong cable: PC2:eth0–SW1:p2 needs straight-through (host to switch); crossover used`. |

**Rule:** devices are in two groups, end devices (host, server, router) and network devices (switch). Different groups need a straight-through cable, the same group a crossover cable. `"autoMdix": true` on either end makes any copper cable work.

**Fix it:** change PC2's cable to `"straight"` in `spec.json`, or add `"autoMdix": true` to SW1 or PC2, and run again.
