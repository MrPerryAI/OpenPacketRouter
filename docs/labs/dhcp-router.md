# DHCP on the same LAN, then a router

**What it shows:** A host with no address gets one automatically, then uses the router and DNS server that DHCP told it about to reach a web server on another network.

**The network:** PC1 starts with no address. A DHCP server shares its switch; R1 joins that LAN to the network where WEB lives. WEB runs a DNS service and a web server (HTTP on port 80).

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

An interface set to `ip address dhcp` starts asking for an address as soon as the network comes up, so a console already shows PC1 with its lease; no separate step is needed.

On **DHCP**:

```console
DHCP> show ip dhcp binding
DHCP> show ip dhcp pool
```

- `show ip dhcp binding`: The addresses handed out, to which client, from which pool, for how long and how much time is left.
- `show ip dhcp pool`: The pool, its range and options, and how many addresses are in use.

On **PC1**:

```console
PC1> ipconfig /all
PC1> nslookup www.school.lan
PC1> ping www.school.lan
```

- `ipconfig /all`: The address, gateway and DNS server PC1 got, the DHCP server's address and the lease timers.
- `nslookup www.school.lan`: Asks the DNS server DHCP named (a real DNS query on the wire).
- `ping www.school.lan`: Looks the name up first, then pings the address it got.

## What to expect

- The four DHCP messages (discover, offer, request, acknowledge) appear in the **Simulation** event list, first as broadcasts. PC1 gets 10.0.0.100 plus a gateway and a DNS server.
- The routed ping to WEB works only because DHCP provided the default gateway, and the web page loads from WEB's own HTTP service.
- The lease lasts 3600 simulated seconds: PC1 renews it at half time (1800 s) and, if the server is gone, tries again at 7/8 and gives up the address at the end. The lease timers are a teaching model; they are not compared with Linux frame for frame.

## Change something

On DHCP, use `show ip dhcp pool` to find the pool name. In configuration mode, open it with `ip dhcp pool NAME` and enter `lease 60`. Release and renew PC1’s lease, then advance the clock and look for the renewal after about 30 seconds.

For a DHCP server that is not on the client's LAN, see [DHCP through a relay](dhcp-relay.md); for names, [DHCP, DNS, then a web page by name](dhcp-dns-web.md).

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/dhcp-router/spec.json examples/dhcp-router/actions.json --text
```

`--text` prints a readable report of what every device did. Without it you get JSON with the frames on each cable.

Developer notes are in [the lab's own README](../../examples/dhcp-router/README.md).

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/dhcp-router/spec.json DEVICE
```
