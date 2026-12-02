# DHCP, then across a router

PC1 starts with no address. The DHCP server on the same switch gives it 10.0.0.100 (the first free address in its range), tells it the router and DNS server, and PC1 can then reach WEB on a second network through R1: a ping, and a web page from WEB's HTTP service on port 80.

```bash
node engine/bin/openpacketrouter.mjs run examples/dhcp-router/spec.json examples/dhcp-router/actions.json --text
```

**Look for:** the four DHCP steps (discover, offer, request, acknowledge), all broadcasts at first; then ARP for the router and the routed ping, and the HTTP exchange. The server's `router` option is what gives PC1 its default gateway.

**Note:** DHCP broadcasts do not cross a router, so here the server sits on PC1's side. A server on another network is reached through a relay: see [dhcp-relay](../dhcp-relay/). The `dhcp` action in `actions.json` is the scripted client the Linux check compares frame for frame; on a console, an interface set to `ip address dhcp` gets its lease by itself.
