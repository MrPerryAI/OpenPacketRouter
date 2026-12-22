# Let only known devices use a switch port

A NET lab: Turn on 802.1X so a switch asks a RADIUS server before a port passes traffic: a known laptop gets its VLAN from the server, an unknown one is refused, a printer is let in by its MAC address, and then the server is unplugged.

Student guide: [docs/labs/net-15-port-authentication.md](../../docs/labs/net-15-port-authentication.md). The start file is `net-15-port-authentication.opr`, the finished configuration `answer.cfg`. Both are generated from `tools/ccna-labs/net-15-port-authentication.mjs` by `node tools/gen-ccna-labs.mjs`.
