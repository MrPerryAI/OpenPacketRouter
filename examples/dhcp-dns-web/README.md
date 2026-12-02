# DHCP, then DNS, then a web page by name

PC1 starts with nothing. DHCP gives it an address, a default gateway and the address of a DNS server (10.1.0.53). When PC1 is asked for `www.school.lan`, it sends a real DNS query (UDP 53) to that server, gets 10.1.0.80, and only then pings or connects to WEB. A name the DNS server does not know fails with `unknown host`, and a PC with no DNS server at all says so without sending anything.

```bash
node engine/bin/openpacketrouter.mjs run examples/dhcp-dns-web/spec.json examples/dhcp-dns-web/actions.json --text
```

**Look for:** in the ping and the HTTP request, a DNS query and answer between PC1 and DNS come first, then the ICMP echo or the TCP handshake with WEB; the last action finds no such name.

**Try:** on PC1, `ipconfig /all` (the lease and the DNS server's source), `nslookup www.school.lan`, `ping www.school.lan`, `tracert www.school.lan`. Set `ip name-server 10.1.0.53` in config mode to choose a resolver yourself: it wins over the one DHCP gave.

The web server answers by path only (it ignores the name in the request); the DHCP, DNS and web exchanges are a teaching model, with the first DHCP exchange and the HTTP transfer also checked against Linux.
