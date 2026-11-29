# IPv6 autoconfiguration

Router R announces 2001:db8:1::/64 on the LAN. Hosts A and B build their own address and default route from the announcement. C is on a second network behind R, with typed addresses and a static route.

```bash
node engine/bin/openpacketrouter.mjs run examples/ipv6-autoconfig/spec.json examples/ipv6-autoconfig/actions.json --text
node cli/bin/opr-cli.mjs examples/ipv6-autoconfig/spec.json A
```

Student guide with commands to try and what to expect: [docs/labs/ipv6-autoconfig.md](../../docs/labs/ipv6-autoconfig.md). The same behaviour is checked against real Linux in [validate/ipv6](../../validate/ipv6/) (case `ipv6-ra`).
