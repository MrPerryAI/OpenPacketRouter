# DHCP, then DNS, then a web page by name

**What it shows:** The whole chain a client goes through to open a web page by name: DHCP gives an address, a gateway and a DNS server; the client asks that DNS server for the name (a real DNS query on the wire); then it connects to the address it got.

**The network:** PC1 and the DHCP server share SW1. R1 joins that LAN to a second one (SW2) with the DNS server and the web server WEB (10.1.0.80, HTTP on port 80).

## Run it

```bash
node engine/bin/openpacketrouter.mjs run examples/dhcp-dns-web/spec.json examples/dhcp-dns-web/actions.json --text
```

`--text` prints a readable report of what every device did. Without it you get JSON with the frames on each cable.

## Try it on a device console

Each device has a console. Open one with `node cli/bin/opr-cli.mjs examples/dhcp-dns-web/spec.json DEVICE`, or use the Studio. Type `?` at any point to see what is allowed.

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

## What to expect

- In the `ping` and `tcp` actions, a DNS query and its answer come before the first ICMP or TCP frame.
- A device with no DNS server (neither `ip name-server` nor one from DHCP) reports `no name server configured` and sends nothing.
- The web server ignores the name in the request and answers by path.

## Change something

Remove `dns` from the DHCP pool and run again: PC1 still has an address, but names fail until you give it a resolver with `ip name-server 10.1.0.53`. That setting wins over a DNS server learned from DHCP.

More detail for the curious: [the lab's own README](../../examples/dhcp-dns-web/README.md). The DHCP part alone is [DHCP, then a router](dhcp-router.md).
