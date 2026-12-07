# Two routers over a serial WAN line

**What it shows:** A serial point-to-point line: the DCE end supplies the clock (and the line speed), both ends must use the same framing (HDLC or PPP), there is no MAC and no ARP, and OSPF runs across it. The serial line is a teaching model.

**The network:** PC1 - R1 == serial == R2 - SRV, with a console cable from PC1 to R1.

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

On **R1**:

```console
R1> enable
R1> show interfaces s0/0/0
R1> show ip interface brief
R1> show running-config
```

- `show interfaces s0/0/0`: line protocol, encapsulation, clock rate and whether this end is the DCE.
- In `show running-config`: `media serial`, `clock rate 64000`.

On a router you can also set `encapsulation ppp` or `encapsulation hdlc` under the interface.

## What to expect

- After about 25 seconds OSPF has converged and PC1 can ping SRV.
- The round trip is about 22 ms: the 64 kbit/s clock is the line speed.
- With no clock rate on R1, or with different encapsulations, the line protocol stays down and the reason is shown.

## Change something

Set `encapsulation` to `ppp` on R1 only and see the `encapsulation mismatch` reason; set it on both and the line is back.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/serial-wan/spec.json examples/serial-wan/actions.json --text
```

This lab has no Linux comparison for HDLC over a virtual Ethernet link.

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/serial-wan/spec.json DEVICE
```
