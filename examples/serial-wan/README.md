# Two routers over a serial WAN line

```
PC1 -- R1 ==serial== R2 -- SRV        (PC1 --console-- R1)
```

R1 and R2 are joined by a serial cable. R1 is the **DCE** (`"dce": "R1:s0/0/0"`): it supplies the clock, so it needs a `clockRate` (64000 bit/s), which is also the line speed. Framing is HDLC (the default); `"encapsulation": {"s0/0/0": "ppp"}` on both routers switches to PPP. A serial interface is point-to-point: no MAC address and no ARP. OSPF runs across it as a point-to-point network (no DR election). PC1 has a console cable to R1 (top-level `consoles`): it carries no frames; Studio opens R1's CLI from PC1.

This is a **teaching model**: Linux has no HDLC on veth, so it is not validated against Linux; its tests are in `engine/test/cables.test.js`.

```bash
node engine/bin/openpacketrouter.mjs run examples/serial-wan/spec.json examples/serial-wan/actions.json --text
node cli/bin/opr-cli.mjs examples/serial-wan/spec.json R1
```

| Step | What to see |
|---|---|
| after 25 s | OSPF has converged over the line. |
| ping PC1 to SRV | Works. The round trip is about 22 ms: each way the packet takes 6 ms to serialize at 64 kbit/s. The trace shows `HDLC frame out s0/0/0`. |
| traceroute | PC1, then 10.1.0.1, 10.0.0.2, 10.2.0.10. |

**Break it:** remove `clockRate` from R1 (the line protocol stays down: `no clock rate on the DCE end`), or set `encapsulation` to `ppp` on one router only (`encapsulation mismatch`).
