# NAT vs Linux nftables

Checks the engine's address translation (static and overload) against Linux netfilter, including the connection tracking table.

## Run it

```
validate/docker/run.sh nat
```

CI step: **NAT vs Linux nftables (masquerade, snat and dnat; frames, pings, TCP and UDP)**. Needs root, `unshare`, iproute2, `nft` and `conntrack`; in CI (`GITHUB_ACTIONS` set) missing tools fail the step instead of skipping.

## How Linux is configured

Each router's `nat` key becomes an nftables `ip opr_nat` table:

- a static entry without a protocol: `dnat` in prerouting (outside interface, outside address) plus `snat` in postrouting (inside to outside);
- a static entry with a protocol and ports: a port `dnat` in prerouting;
- `overload`: `masquerade` in postrouting, limited to `src` when the spec gives one.

Static outside addresses are also added as secondary addresses on the outside interface so Linux answers ARP for them, as the engine does.

## Cases (`nat-lab`, 12 actions)

Router `R` has inside `eth0` (10.1.0.0/24, overloaded) and outside `eth1` (203.0.113.1/24, server `S` at 203.0.113.50). Statics: 10.1.0.10 (`A`) ↔ 203.0.113.10, and tcp 203.0.113.1:8080 → 10.1.0.20:80 (`W`). Actions: pings from `B` and `A` to `S`, from `S` to the static address and to the router's outside address; TCP from `B`, `W` (static host) and `S` (to the static address and to the port forward) including a refused port 81; UDP to 9999; a DNS query; and a traceroute.

`nat-further-lab` (5 actions): `R`'s outside port has a further address in a second subnet. Pings and TCP from `B` leave with the address in the next hop's subnet, as `masquerade` picks it.

## Compared, per action

- The result (reached or not, replying address, hops).
- The frame count on every cable direction.
- The **new tracking entries** (`conntrack -L`) created by the action, per router: protocol, original and reply tuples, with addresses and service ports. Ephemeral ports (30000 and up) and ICMP ids are replaced by `*`, so only the rest of the entry is compared.

## Not compared

- Which ephemeral port or ICMP id Linux picks (it is random); the engine's choice is not checked either.
- Entry timeouts and when an entry is removed; only entries that appear after each action are listed.
- Frame contents (addresses inside frames are checked indirectly through results and tracking entries).
- Translation of embedded packets inside ICMP errors, ALGs, hairpin NAT.

Output: `results.md` and `mismatches.json` here (also printed as GitHub annotations in CI). Copy them from the log; never hand-edit.
