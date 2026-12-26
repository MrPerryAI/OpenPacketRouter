# DHCP vs real Linux (dnsmasq + udhcpc)

Checks the engine's DHCP server, client and relay against a real `dnsmasq` server and busybox `udhcpc` clients.

## Run it

```
validate/docker/run.sh dhcp
```

CI step: **DHCP vs real Linux (dnsmasq + udhcpc, frame for frame)**. It installs `dnsmasq-base` and `busybox` first. Without root, `unshare`, `ip`, `dnsmasq` and `busybox` the script prints "Skipping" and exits 0 (unlike some other validators, it does not fail in CI when tools are missing). Set `OPR_CAPTURE=1` to print a tcpdump of the relay router's interfaces to stderr.

## Cases

| Spec | Actions |
|---|---|
| `dhcp-lan` | `PC1` and `PC2` each get a lease from the server `SRV` on the same LAN (a bystander host `BYST` is on the switch) |
| `dhcp-relay` | `PC1` gets a lease from a server on another subnet through a relay on router `R` (the Linux relay is dnsmasq's relay mode, because Debian/Ubuntu busybox has no `dhcprelay`) |

Linux side: each interface marked `"dhcp"` in the spec starts with no address. A node with `services.dhcp` runs dnsmasq (no DNS, no ping check; the specs set `dhcpPing: 0`, the same on the engine side) with each pool's own range, lease time and router option (and DNS server and domain when set), one tag per pool, as the Linux export writes them; `pools` are for subnets behind a relay. The relayed pool in `dhcp-relay` has its own lease time, so the client's reported lease shows it got that pool's settings. The `dhcp` action runs `udhcpc -n -q -a500 -t TRIES -T INTERVAL` with no script; `-a500` makes the client check the address by ARP before using it, as the engine's clients do. The server's check before an offer is not compared.

## Compared

- The result: address obtained, server address, lease time.
- The frame count on every cable direction, per action.

## Not compared

- The contents of the DHCP messages (options, xid, flags): only the number of frames per cable direction and the lease udhcpc reports.
- Renewal, rebind, release, NAK and lease expiry. Each action is one `udhcpc -n -q` run.
- DNS options (dnsmasq runs with `--port=0`) and the lease file.
- Relay options such as option 82; the relay is checked only through the frames and the resulting lease.

Output: `results.md` and `mismatches.json` in this directory (regenerated on each run; copy them from the run or CI log, do not edit them).
