# Firewall vs Linux nftables and conntrack

Checks the engine's `firewall` key (zones, a policy between them, stateful or stateless) against nftables rules with connection tracking.

## Run it

```
validate/docker/run.sh firewall
```

CI step: **Firewall zones vs Linux nftables with conntrack**. Needs root, `unshare`, iproute2 and `nft`; in CI missing tools fail the step.

## How Linux is configured

The router's `firewall` key becomes one `inet opr_fw` table with a forward chain (policy drop):

- every zone is an interface set (`iifname @z_inside`), and traffic inside one zone is accepted;
- stateful: `ct state established,related accept`, `ct state invalid drop`, and a TCP segment that is not an opening SYN and has no conntrack entry is dropped (Linux would pick it up mid-stream);
- each policy rule is one rule with a counter, `accept` or `drop`;
- a packet no rule permits falls to the chain policy and is dropped silently, as the engine does.

## Cases

Two networks, `firewall-lab` (stateful) and `firewall-stateless-lab` (the same network with return-traffic rules), each with 16 actions. Host `IN` (10.1.0.0/24, inside), server `OUT` (203.0.113.0/24, outside) and server `WEB` (10.2.0.0/24, DMZ) around router `FW`. Actions: pings in every direction, TCP connects that are permitted, refused (a closed port the policy lets through) and silently dropped, a UDP datagram whose ICMP port-unreachable comes back, and two TCP connect scans of the DMZ server, from the outside and from the inside (`scan_probe.py` does the scan with Linux sockets).

The TCP connects that are dropped silently wait 1.5 s: the Linux client process lives about a second after its connect timeout, and Linux's third SYN goes out 3 s after the first, so a longer wait would race with it.

## Compared, per action

- The result, including the scan's open, closed and filtered ports.
- The frame count on every cable direction.
- The packet count of every policy rule against the engine's per-rule match counts.

## Not compared

- The intrusion detector (`ids`): Linux has no equivalent. It is a teaching model covered by unit tests (`engine/test/firewall.test.js`).
- The connection table beyond its effect on the traffic.
- Application-layer inspection: the engine does not model it.

Output: `results.md` and `mismatches.json` here. Copy them from the log; never hand-edit.
