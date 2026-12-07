# HSRP gateway

Two routers share one gateway address per LAN with HSRP, Cisco's first-hop redundancy protocol. This is a teaching model: Linux has no HSRP, so it is covered by unit tests (`engine/test/hsrp.test.js`) and this lab rather than a validator.

R1 has priority 110 with preempt and tracks its interface towards the server (decrement 20). R2 has the default priority 100 with preempt. The actions wait for the election, ping the server through the virtual gateway, cut R1's server-side cable (R1 drops to 90 and R2 takes over), ping again, restore the cable (R1 preempts again), and ping a third time.

```bash
node engine/bin/openpacketrouter.mjs run examples/hsrp-gateway/spec.json examples/hsrp-gateway/actions.json --text
node cli/bin/opr-cli.mjs examples/hsrp-gateway/spec.json R1     # then: show standby
```

Groups are set per interface: `standby GROUP ip ADDRESS`, `standby GROUP priority N`, `standby GROUP preempt`, `standby GROUP timers HELLO HOLD`, `standby GROUP track INTERFACE [decrement N]` and `standby version 2`.
