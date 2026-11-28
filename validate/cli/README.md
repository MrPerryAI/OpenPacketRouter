# The device CLI's Linux rendering vs the engine

Proves that `opr-cli ... --render linux` builds the same network the engine simulates: real Linux is configured only from the CLI's output.

## Run it

```
validate/docker/run.sh cli
```

CI step: **Device CLI's Linux backend vs engine (devices configured only by the CLI, frame for frame)**. Needs root, `unshare`, iproute2 and node; without them the script prints "Skipping" and exits 0.

## How Linux is built

For each spec the script creates only the cabling (one namespace per device, one veth pair per cable). Every device is then configured only with the commands from

```
node cli/bin/opr-cli.mjs SPEC DEVICE --render linux --lab-parity
```

(addresses, routes, forwarding, bridges, the DNS server and the sysctls that pin the kernel to the engine's model). One substitution: the engine's DNS is a simplified teaching protocol, so the `dnsmasq --host-record=NAME,IP` names the CLI renders are served by the same stand-in as `validate/l3` (`dns_server.py`) instead of dnsmasq.

## Cases

The L3 networks `fti-routed`, `fti-loop`, `fti-noreturn` (from `validate/l3`) and `roas`, `svi` (from `validate/intervlan`), with the same actions as those validators. For spanning tree the checks also read every bridge's root, costs and port roles and states after convergence, after a cable cut and after a restore.

## Compared

- Results and the frame count on every cable direction, per action (same as `validate/l3` and `validate/intervlan`).
- Spanning-tree roots, costs, port roles and states where the spec has STP.

## Not compared

- Services the CLI does not render for Linux, and routing protocols (see `validate/rip`, `validate/ospf` for those renderings).
- OpenWrt and FRR output formats (see `validate/openwrt` and the `RIP_RENDER=cli` and `OSPF_RENDER=cli` runs).
- Interactive CLI behaviour (help, completion, prompts): covered by `(cd cli && npm test)`.

Output: `results.md` and `mismatches.json` here.
