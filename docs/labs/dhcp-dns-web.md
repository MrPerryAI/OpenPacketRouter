# DHCP, then DNS, then a web page by name

**What it shows:** The whole chain a client goes through to open a web page by name: DHCP gives an address, a gateway and a DNS server; the client asks that DNS server for the name (a real DNS query on the wire); then it connects to the address it got.

**The network:** PC1 and the DHCP server share SW1. R1 joins that LAN to a second one (SW2) with the DNS server and the web server WEB (10.1.0.80, HTTP on port 80).

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

PC1 asks for its address by itself when the network comes up. On **PC1**:

```console
PC1> ipconfig /all
PC1> nslookup www.school.lan
PC1> ping www.school.lan
PC1> tracert www.school.lan
PC1> nslookup nope.school.lan
```

- `ipconfig /all`: The address, gateway and DNS server from DHCP, with the lease timers.
- `nslookup www.school.lan`: One DNS query to 10.1.0.53; the answer is 10.1.0.80.
- `ping www.school.lan`: The same lookup first, then the ping.
- `tracert www.school.lan`: The lookup, then the route: R1, then WEB.
- `nslookup nope.school.lan`: The server answers that it has no such name: an honest failure, not a guess.

On **DNS**:

```console
DNS> show hosts
```

- `show hosts`: The names this DNS server answers.

On **PC1**, open **Desktop**, choose **Web Browser**, enter `http://www.school.lan/about` and click **Fetch**. Look for HTTP 200 and the address of WEB. Compare it with the answer from `nslookup`.

## What to expect

- When PC1 pings a name or opens a page by name, it asks DNS for the address first.
- A device with no DNS server (neither `ip name-server` nor one from DHCP) reports `no name server configured` and sends nothing.
- The web server ignores the name in the request and answers by path.

## Change something

On DHCP, use `show ip dhcp pool` to find the pool name. In configuration mode, open it with `ip dhcp pool NAME` and enter `no dns-server`. On PC1, run `ipconfig /release` and `ipconfig /renew`, then try the lookup again. Restore name resolution with `ip name-server 10.1.0.53` in PC1’s configuration mode.

The DHCP part alone is [DHCP, then a router](dhcp-router.md).

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/dhcp-dns-web/spec.json examples/dhcp-dns-web/actions.json --text
```

`--text` prints a readable report of what every device did. Without it you get JSON with the frames on each cable.

Developer notes are in [the lab's own README](../../examples/dhcp-dns-web/README.md).

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/dhcp-dns-web/spec.json DEVICE
```
