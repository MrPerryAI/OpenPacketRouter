# Network spec format, version 1

A network is one JSON file; what to do on it is a second JSON file (actions). The engine, the CLI and
the Linux validators (`validate/*/run_kernel_*.py`) all read the same two files, so a spec that passes
the validator is the same network the engine simulates.

The reference implementation is `engine/src/spec.js` (`validateSpec`, `validateActions`, `runActions`).
A JSON Schema of the structure is in `engine/spec.schema.json` (`openpacketrouter schema` prints it) for editors
and other tools; `openpacketrouter check` also checks meaning (gateways on a subnet, cabled interfaces exist).

## Running it

```bash
node engine/bin/openpacketrouter.mjs check validate/l3/fti-routed.json            # validate only
node engine/bin/openpacketrouter.mjs run   validate/l3/fti-routed.json            # uses fti-routed.actions.json
node engine/bin/openpacketrouter.mjs run   spec.json actions.json --trace         # add every engine decision
node engine/bin/openpacketrouter.mjs run   spec.json actions.json --text          # readable report instead of JSON
node engine/bin/openpacketrouter.mjs actions                                      # list action types
node engine/bin/openpacketrouter.mjs run   examples/vlans/spec.json examples/vlans/actions.json --text   # ready-made labs: see examples/
```

(`npm link` in `engine/` installs it as `openpacketrouter`.) Exit codes: `0` ok, `1` the spec or actions
are invalid (every problem is printed to stderr as `error: spec $.path: message`), `2` usage or file error.

### YAML input

Spec and actions files can be YAML as well as JSON; the schema is the same, and the file extension (`.yaml`, `.yml`
or `.json`) picks the reader. A missing actions file is looked up next to the spec as `NAME.actions.json`,
`NAME.actions.yaml` or `NAME.actions.yml`. The reader is small and has no dependencies, so it covers what a spec needs:
indented mappings and lists, short `[a, b]` and `{k: v}` forms on one line, plain and quoted text, numbers, booleans,
`null`, `#` comments and a leading `---`. It rejects anchors, tags, several documents in one file, `|` and `>` text
blocks, flow collections that span lines and tab indentation, and says which line is wrong. Studio opens and saves
YAML too.

## Spec

```json
{
  "version": 1,
  "name": "Two LANs",
  "about": "Free text.",
  "nodes": [
    {"name": "R1", "kind": "router", "ifaces": {"a": "10.0.0.1/24", "b": "10.1.0.1/24"}},
    {"name": "SW1", "kind": "switch"},
    {"name": "PC1", "kind": "host", "ifaces": {"eth0": "10.0.0.10/24"}, "gw": "10.0.0.1"},
    {"name": "DNS", "kind": "server", "ifaces": {"eth0": "10.1.0.53/24"}, "gw": "10.1.0.1",
     "services": {"dns": {"pc1.lan": "10.0.0.10"}}}
  ],
  "links": [["R1:a", "SW1:p1", 1], ["PC1:eth0", "SW1:p2"], ["R1:b", "DNS:eth0", 2]]
}
```

| Key | Meaning |
|---|---|
| `version` | Format version. Optional; missing means `1`. Any other number is rejected. |
| `instructions` | Optional Markdown text up to 20,000 characters. Studio displays it with links and images reduced to plain text. The simulator ignores it. |
| `checks` | Practice checks: a list of `{"type": "ping", "text": "PC1 can reach PC2", "from": "PC1", "to": "10.0.0.2", "hint": "..."}`. The engine ignores them; Studio and `opr-cli FILE --check` run them (kinds and fields: `CHECK_KINDS` in `cli/src/checks.js`). `"quiet": true` shows only whether a check is done, not what was seen, and quiet checks with the same `text` are shown as one line. |
| `name`, `about` | Free text. `name` is echoed in CLI results. |
| `nodes[]` | Devices. `name` is unique and has no `:`. `kind` is `switch`, `router`, `host`, `server`, `hub` (see [Hubs and half duplex](#hubs-and-half-duplex)), `modem` or `cloud` (see [Internet connections](#internet-connections)). A hub, modem or cloud needs a `model` and has no console. |
| `nativeSubinterfaces` | On a router, list subinterfaces that send and receive untagged traffic, such as `["eth0.10"]`. Choose at most one per parent. |
| `subifVlan` | On a router, the VLAN of a subinterface when it is not the number in its name: `{"eth0.10": 20}`. `0` means no encapsulation (`no encapsulation dot1q`): the subinterface carries no traffic until it has a VLAN again. |
| `ifaces` | Routers/hosts/servers: interface name → `"a.b.c.d/len"`, `"dhcp"` for an interface that gets its address from a DHCP server, or `null` for a cabled interface with no address (CLI: `no ip address`). Switch ports are created by `links`. A name like `eth0.10` is an 802.1Q **subinterface** of `eth0` in VLAN 10 (router on a stick): it shares `eth0`'s MAC and cable and sends and receives frames tagged 10; untagged frames stay with `eth0` unless you select a native subinterface. Cable the parent (`R:eth0`), never the subinterface; `eth0` needs no address of its own. **Layer 3 switch:** on a VLAN-aware switch, `ifaces` holds SVIs named `vlanN` (`{"vlan10": "10.0.10.1/24"}`): the switch routes between its VLANs, like Linux vlan devices on a `vlan_filtering` bridge. A switch with SVIs may also have `gw` and `routes`, and can be the `src` of an action. |
| `secondary` | Routers and Layer 3 switches: further IPv4 addresses of an interface listed in `ifaces`, as `{"eth0": ["10.1.2.1/24"]}`. CLI: `ip address A M secondary`. See [further addresses](#further-addresses). |
| `gw` | Default gateway. Must be on one of the node's subnets. |
| `routes` | Static routes: `[["10.2.0.0/24", "10.0.0.2"], …]`. The next hop must be on one of the node's subnets. |
| `routes6` | IPv6 static routes: `[["2001:db8:2::/64", "2001:db8::2", distance?, interface?]]`. A host or server needs the next hop on one of its prefixes. A router or routing switch may name a farther one: it is looked up in the other routes (not the default route), and the route stays out of the table until one reaches it. |
| `powerOff` | `true`: the power switch is off; the cables are down and the device answers nothing. A router or switch that loses power keeps only its saved configuration. CLI: `power off`, `power on`. |
| `bootMonitor`, `configRegister`, `configOld` | Password recovery. `bootMonitor: true` (routers, switches): the start was interrupted. `configRegister: "0x2142"` (routers): start without the saved configuration; absent is 0x2102. `configOld` (switches): the saved configuration kept under the name `flash:config.old`. |
| `services.dns` | A DNS server on UDP 53: name → IPv4 address. |
| `services.dnsRecords` | Other records of the same DNS server (needs `services.dns`, which may be `{}`): `[{"name": "school.lan", "type": "MX", "value": "mail.school.lan", "priority": 10}]`. `type` is `AAAA`, `CNAME`, `MX`, `NS`, `PTR` (`name` is the address) or `TXT`; `priority` is MX only. A name with a CNAME has no other record. A mail server with a name server sends mail for other domains to the MX host, or to the domain's own address when there is no MX, and returns it to the sender when that fails. CLI: `ip dns record NAME ...`, `no ip dns record NAME TYPE`. |
| `services.dhcp` | A DHCP server: `{"range": ["first", "last"], "lease": 3600, "router": "ip", "dns": "ip", "name": "STAFF", "mask": "255.255.255.0"}`. `lease` is seconds (default 3600); `router`, `dns`, `name` and `mask` are optional. The first pool's range must be on one of the node's subnets; `mask` defaults to that subnet's. Leases are kept (the server expires them, honours RELEASE and answers NAK); clients renew at half the lease, rebind at 7/8 and drop the address at the end (a teaching model, see engine/src/dhcp.js). |
| `services.dhcp.pools` | More pools: `[{"range": ["first", "last"], "mask": "255.255.255.0", "router": "ip", "dns": "ip", "lease": 600, "name": "LAB"}]`. A pool serves the subnet its range is in: a request that arrives on a directly attached interface of that subnet (a router can serve several LANs, one pool each), or a relayed one (the pool containing the relay's `giaddr`). `lease` of its own, else the first pool's, else 3600. `mask` defaults to the attached interface's mask, or 255.255.255.0 for a relayed network. |
| `services.dhcpRelay` | Relays DHCP broadcasts heard on some interfaces to a server elsewhere: `{"server": "10.0.0.1", "clients": ["lan"]}`, or, for several servers per interface, `{"helpers": {"lan": ["10.0.0.1", "10.0.0.2"]}}`. It applies only to the interfaces it names, so one router (or Layer 3 switch, on its SVIs) can serve one LAN with `services.dhcp` and relay another; a node that has both must name them (`clients` or `helpers`). |
| `nameServer` | Routers/hosts/servers: the IPv4 address of the DNS server this node asks to turn host names into addresses (CLI: `ip name-server`). It wins over a DNS server learned from DHCP. With neither, a lookup says so and sends nothing. |
| `services.ftp` | FTP accounts and initial files on a host or server. For example, `{"users":{"student":"practice"},"files":{"lesson.txt":"Hello"}}`. Files use the same contents format as TFTP. TCP 21 carries commands, and a separate TCP connection carries file listings and transfers. `rights` limits an account to some of `read`, `write`, `delete`, `rename` and `list`, such as `{"rights":{"student":["read","list"]}}`; an account not listed may do all of them, and a refused command gets `550`. |
| `services.mail` | Local SMTP delivery on TCP 25 and POP3 retrieval on TCP 110. For example, `{"users":{"student@lab.test":"practice"}}`. Account passwords are for the simulated lab. |
| `services.ntp` | A stratum from 1 to 15: an NTP server on UDP 123 that answers each client query (mode 3) with a 48-byte server packet (mode 4) at that stratum. |
| `services.syslog` | `true`: a log receiver on UDP 514 that stores each datagram (the `syslog` action sends one and returns what was stored). |
| `services.monitor` | On a host or server: `{"interval": 10, "devices": [{"address": "10.0.0.1", "community": "netops"}]}`. Every `interval` seconds it reads each device over SNMP version 2c (UDP 161) and keeps the last 60 samples per interface; traps arrive on UDP 162. CLI `monitor device`, `monitor interval`, `show monitoring`. |
| `services.netflow` | On a host or server: the UDP port (usually 2055) of a NetFlow version 9 collector. CLI `netflow collector`, `show netflow`. |
| `services.traffic` | On a host or server: up to four steady streams `{"to", "rate", "size"}` (bits per second up to 2000000, at most 100 packets a second, data 64-1472 bytes, UDP port 9). CLI `traffic ADDRESS rate RATE [size BYTES]`, `no traffic`, `show traffic`. |
| `services.multicast` | On a PC or server: the multicast groups it is a member of, `["239.1.1.1"]` (not 224.0.0.x, which is reserved). It joins on its first interface with an address and sends IGMP version 2 reports. CLI `multicast join ADDRESS`, `multicast leave ADDRESS`, `multicast send ADDRESS [count N]`, `show multicast`; a `services.traffic` stream may be sent to a group. |
| `services.tcp` | A TCP server: `{"7": "echo"}` listens on port 7 and echoes what it receives; `"discard"` reads and never answers. `"quickack"` also acknowledges the FIN separately for the Linux comparison. `"slow"` reads nothing for one second with a small receive buffer (a zero-window stall, see `validate/tcp`); `"http"` answers a GET with a page from `services.http`; `"https"` (usually on 443) serves the same pages over a simplified TLS, described below. |
| `services.certificate` | The name on an HTTPS server's certificate, such as `"www.school.lan"`. Without it the device's name is used. CLI `https certificate NAME`. |
| `services.http` | Pages for an `http` listener: `{"/": "hello\n"}` maps a path to its text. The reply is HTTP/1.0 (status line, `Content-Type: text/plain`, `Content-Length`, the page), then the server closes; an unknown path gets a 404. Validated against a real Python socket server in `validate/tcp/`. |
| `forwardLldp` | Switches: `true` lets LLDP frames (01:80:c2:00:00:0e) through, like a Linux bridge with `group_fwd_mask 0x4000`; default `false` (link-local, never forwarded). |
| `lldpPorts` | Switch ports with LLDP directions disabled. For example, `{"p1":["transmit"],"p2":["receive"]}` leaves p1 listening and p2 sending when LLDP runs. |
| `lldp` | (switches, routers, hosts, servers) Omit this key to leave LLDP off or use `{}` for the defaults. LLDP: `{"txInterval": 30, "holdMultiplier": 4}` (both optional, TTL is their product; `"description"` sets the System Description). Sends to 01:80:c2:00:00:0e on every cabled interface (first frame 1 s after carrier, then every txInterval) with chassis ID (MAC of the first interface), port ID (the interface MAC), port description, system name, system description and capabilities; keeps a neighbor table (`lldpNeighbors` action) with TTL expiry. Engine: `engine/src/lldp.js`, validated against `lldpd` in `validate/lldp/`. |
| `monitor` | Switches: port mirroring (SPAN). `{"1": {"destination": "p4", "sources": {"p1": "both", "p2": "rx", "p3": "tx"}}}`. Every frame a source port receives (`rx`) or sends (`tx`) is also sent out the destination port, like `tc filter ... matchall action mirred egress mirror`. The copy is taken at the port: on receive before the bridge decides anything (so frames the bridge drops are copied), on send for every frame sent. A destination is not a bridge port (it neither learns nor switches), cannot be a source, and can serve one session. Spanning tree leaves a destination port out; adding or removing a session on a running switch changes only that port. A port-channel can be a source, not a destination. Checked frame for frame against Linux in `validate/span/`. |
| `hsrp` | (routers, Layer 3 switches) HSRP v1/v2 first-hop redundancy (teaching model): a list of groups `{"iface": "eth0", "group": 1, "ip": "10.0.0.254", "version": 1, "priority": 100, "preempt": false, "preemptDelay": 0, "hello": 3, "hold": 10, "track": [{"iface": "eth1", "decrement": 10}], "name": "gw"}` (only `iface`, `group`, `ip` required). Version 2 allows groups up to 4095. |
| `tunnels` | (routers) GRE tunnel interfaces: `{"Tunnel0": {"source": "eth1", "destination": "198.51.100.1", "key": 7, "mtu": 1400, "keepalive": {"seconds": 10, "retries": 3}}}`; the tunnel's address goes in `ifaces` (or `null`). `source` is one of the router's interfaces or addresses, `destination` the far router's address; every setting is optional, and line protocol stays down until both are set and the destination has a route. Packets are GRE (RFC 2784, key RFC 2890) in IPv4 with TTL 255. `mtu` defaults to 1476 (1472 with a key); a larger packet is fragmented, or refused with ICMP "fragmentation needed" when it may not be (ping action `df: true`). OSPF (point-to-point, cost 1000), EIGRP, RIP and static routes (`["10.2.0.0/24", "Tunnel0"]`) run over it. A route to the destination that leads back into the tunnel is recursive routing: the tunnel goes down for a while and says why. The data plane is compared with Linux `gre` devices in `validate/gre/`; the up/down rules and keepalives are a teaching model. Not modeled: IPv6, checksum and sequence fields, multipoint tunnels, path MTU discovery on the outer packet. `protection` names an IPsec profile in `crypto` that encrypts the tunnel. |
| `crypto` | (routers) IPsec site-to-site VPNs: `{"isakmp": {"policies": {"10": {"encryption": "aes-256", "hash": "sha256", "authentication": "pre-share", "group": 14, "lifetime": 86400}}, "keys": {"198.51.100.1": "text"}}, "transformSets": {"TS": {"encryption": "aes", "integrity": "sha", "mode": "tunnel"}}, "maps": {"VPN": {"10": {"peer": "198.51.100.1", "transformSet": "TS", "acl": "110"}}}, "bind": {"eth1": "VPN"}}`. `acl` names a list in the router's `acl`; `bind` puts a crypto map on an interface. For IKE version 2 add `ikev2` (`proposals`, `policies`, `keyrings`: `{NAME: {PEER: {address, key}}}`, `profiles`: `{NAME: {remote, keyring, authLocal, authRemote, dpd?: {interval, retry, mode: "on-demand" | "periodic"}}}`) and give the map entry an `ikev2Profile`. For dead peer detection use `isakmp.keepalive: {seconds, retry?, periodic?}` with IKEv1 or `dpd` in the IKEv2 profile. `profiles` holds IPsec profiles (`{transformSet, ikev2Profile}`) for tunnel protection. Nothing is encrypted: the exchanges, states and packet sizes are a teaching model, and only the ESP data plane is compared with Linux (`validate/ipsec/`). Not modeled: certificates, NAT traversal, PFS, anti-replay, AH, IPv6. |
| `vrrp` | (routers, Layer 3 switches) VRRP v2 first-hop redundancy: a list of groups `{"iface": "eth0", "vrid": 1, "ip": "10.0.0.254", "priority": 100, "interval": 1, "preempt": true, "virtualMac": false}` (only `iface`, `vrid`, `ip` required). The highest priority becomes master (255 = owns the address, master at once), owns `ip` (answers ARP and ping), advertises to 224.0.0.18 every interval; a backup takes over after 3 x interval + skew of silence. Carrier loss puts the group in FAULT. `vrrpState` action returns state per group. Engine: `engine/src/vrrp.js`, modeled on keepalived; validated against keepalived in `validate/vrrp/` (master per step, ping to the virtual address, advertisements and gratuitous ARPs per cable). **`virtualMac: true` is engine-only, not validated** against keepalived's `use_vmac`. |
| `agingTime` | Switches: seconds a learned MAC address stays in the MAC table without being heard from (above 0; default 300, like a Linux bridge's `ageing_time`). |
| `ipv6UnicastRouting` | On a router or layer 3 switch, `ipv6 unicast-routing` saves `true` and advertises each active interface’s connected IPv6 network. The default interval is 600 seconds, the gateway lifetime is 1800 seconds, and a prefix stays valid for 30 days and preferred for 7 days. `no ipv6 unicast-routing` saves `false`: no port advertises, and the `ra` settings are kept. Older projects omit the setting and keep their per-port behavior; their running configuration has no `ipv6 unicast-routing` line until it is typed. |
| `slaac`, `ra` | A host or server lists its autoconfigured ports in `slaac`. Each requests a router advertisement, learns the router’s link-local address as its gateway and builds an address only from an autonomous /64. On the router, `ra` maps port names to overrides such as `{"prefix":"2001:db8:1::/64","other":true}`. With `ipv6UnicastRouting` set, `prefix` is advertised beside the connected prefix, and a port with only a link-local address (`linkLocal6`) advertises itself as a gateway with no prefix of its own. Without it, `prefix` replaces the connected prefix. Add `"noAutoconfig":true` beside `prefix` to clear that prefix’s A flag. A second, connected prefix still allows hosts to create addresses unless `autonomous` is false for the whole port. The CLI accepts `ipv6 nd prefix PREFIX [VALID PREFERRED] no-autoconfig`. The two optional lifetimes are seconds and apply to both prefixes. Linux exports the named prefix with `AdvAutonomous off`. OpenWrt uses `ra_slaac='0'` for the connected prefix and reports extra prefixes it cannot advertise. Without global routing enabled, a per-port advertisement uses 86400 valid and 14400 preferred seconds by default. Set `suppress` with `ipv6 nd ra suppress` to silence a port. Use `no ipv6 nd ra suppress` to restore it.  |
| `ipv6Enable` | Router interfaces, routed ports and VLAN interfaces with `ipv6 enable`: IPv6 with a link-local address made from the MAC address, and no other address needed. A link-local ping names its interface (`iface` in the `ping` action). |
| `dad` | (routers, hosts, servers) `true`: duplicate address detection like Linux `accept_dad=1`. Each address (the link-local one too) is probed once with a neighbor solicitation from `::` and is usable a second later; a node that already uses the address answers to all nodes, and the prober marks it failed and never uses it. Default `false`: addresses are used at once (Linux `nodad`). The `addr6` action (`src`, `iface`, `address`) adds an address to a running node. |
| `ifaces6`, `routes6`, `gw6` | (routers, hosts, servers, Layer 3 switches) IPv6: `ifaces6` maps interface name → `"2001:db8::1/64"` (one per interface; the name may also appear in `ifaces`). Each `routes6` entry is `[prefix, nextHop, distance?, interface?]`. For example, `["::/0", "fe80::1", null, "eth0"]` sets a default route with distance 1. Use `null` for an omitted distance before an interface. On a router model with serial ports, `["2001:db8:2::/64", null, null, "Serial0/0/0"]` sends packets to the only neighbor on that serial line. A link-local next hop (`fe80::/10`) requires an interface in `ifaces6`. A global next hop must be on the named link or a connected prefix if no interface is specified. `gw6` remains shorthand for a global default gateway. For equal prefixes, the lowest distance (1–254) on an available link wins. On switches, use `vlanN` for a VLAN interface or name a physical port to make it a routed port. Addresses are ready at once unless `dad` is enabled. `ping` accepts an IPv6 `dst`; errors are named `no route`, `address unreachable`, `time exceeded`. Neighbor discovery: a solicitation to the solicited-node group, up to 3 tries a second apart, a unicast advertisement back, and the target learns the asker from the solicitation. Matches Linux: [validate/ipv6/results.md](../validate/ipv6/README.md). |
| `rip` | (routers, Layer 3 switches) RIPv2: `{"networks": ["10.0.0.0/8" or interface names], "passive": [ifaces], "splitHorizon": "poisoned" (or "simple", "off"), "timers": {"update": 30, "timeout": 180, "garbage": 120, "holdoff": 3}, "triggered": true}`. Only `networks` is required. `triggered: false` is a teaching knob (not in FRR). Actions `ripTable` (one router's table) and `ripRoute` (one network on every router). Matches FRRouting ripd: [validate/rip/results.md](../validate/rip/results.md). |
| `acl6` | (routers, Layer 3 switches) IPv6 access lists with the same `lists` and `bind` structure as IPv4. Protocols are `ip` (any IPv6 packet), `icmp6`, `tcp`, and `udp`. Use an IPv6 address, prefix, or `any` for either endpoint. Inbound lists check received traffic. Outbound lists check forwarded traffic. Router and neighbor discovery pass through. Other packets that match no rule in a bound list are dropped. |
| `dhcp6` | Interface name → settings. On routers, use `{"mode":"address","start":"2001:db8::100","end":"2001:db8::1ff","dns":"2001:db8::53"}` or `{"mode":"information","dns":"2001:db8::53"}`. Hosts and servers use `{"mode":"client"}`. Advertisement settings `ra.IFACE.managed` and `ra.IFACE.other` enable address and information requests respectively. Set `ra.IFACE.autonomous` to `false` to stop clients from building a SLAAC address from that prefix. |
| `ripng` | (routers) RIPng, RIP for IPv6, on the `ifaces6` interfaces: `{"networks": ["2001:db8::/32" or interface names], "passive": [ifaces], "splitHorizon": "poisoned" (or "simple", "off"), "timers": {"update": 30, "timeout": 180, "garbage": 120, "holdoff": 3}, "triggered": true}`. Only `networks` is required. Updates go to ff02::9 (UDP 521, hop limit 255) from the link-local address; learned next hops are neighbours' link-local addresses. Engine: `engine/src/ripng.js`, validated against FRRouting ripngd in `validate/ripng/`. |
| `acl` | (routers) IPv4 access lists: `{"lists": {"NAME": [rule, …]}, "bind": {"eth0": {"in": "NAME", "out": "NAME"}}}`. A rule is `{"action": "permit"/"deny", "proto": "ip"/"icmp"/"tcp"/"udp", "src"/"dst": "any"/address/prefix, "sport"/"dport": 80 or "8000-9100", "icmpType": 8, "established": true, "seq": 15}`. `seq` is the rule's sequence number (1 to 2147483647, increasing down the list; a rule without one takes the previous number plus 10, so an unnumbered list is 10, 20, 30, …); every explicit rule counts the packets it matched (`show access-lists` "(N matches)", `clear access-list counters`). First match wins, no match = deny; a denied packet is dropped and the sender gets ICMP administratively prohibited. `in` acts before routing (netfilter prerouting), `out` on forwarded packets only. Multicast and broadcast are never filtered. Checked against nftables: engine/src/acl.js, validate/acl/. |
| `qos` | (routers) quality of service: `{"classMaps": {"VOICE": {"match": "any", "rules": [{"dscp": [46]}, {"acl": "101"}, {"protocol": "icmp"}]}}, "policyMaps": {"WAN": {"classes": [{"name": "VOICE", "priority": 64}, {"name": "class-default", "bandwidth": 32, "police": {"rate": 32000, "burst": 4000}, "setDscp": 10}]}}, "bind": {"Serial0/0/0": {"out": "WAN"}}}`. `match` is `any` or `all`; protocols are `dns`, `ftp`, `http`, `icmp` and `rtp` (told apart by the DSCP EF mark). `priority` and `bandwidth` are kbit/s, a police rate is bit/s (at least 8000), a burst is bytes (at least 1000; default 250 ms of traffic, never under 1600). A packet takes the first class that matches, else `class-default`. `in` marks and polices IPv4 packets as they arrive; `out` also queues on a port with a line rate. A policy never drops ARP, routing protocol messages, backup gateway hellos or IPv6 neighbor discovery. A teaching model (engine/src/qos.js; validate/links/ compares the queues and the policer with Linux). |
| `shutdown` | Any node: interfaces the administrator turned off, `["eth1"]`. On a router, host or server the interface and its cable go down for both ends (a different thing from a cut or unplugged cable, which is Studio's state and not in the spec); a VLAN subinterface (`eth0.10`) is down while its parent is. On a switch it lists VLAN interfaces (`vlan10`, which stop routing) and port-channels (which drop everything); a switch's physical ports use `blocked`. |
| `descriptions` | Any node: one-line notes per interface, `{"eth0": "uplink to R2"}`. Notes only: they change no behaviour. |
| `vlanIds` | Switches: VLAN numbers that exist without a name, `[10, 20]` (CLI: `vlan 10` on its own). Like `vlanNames` they label nothing and change no forwarding. |
| `dhcpSnooping` | Switches: DHCP snooping: `{"trusted": ["p1"]}` drops DHCP server messages arriving on any other port (Linux-validated). Teaching-model extras (`engine/src/l2guard.js`): `vlans` (limit snooping to these VLANs), `rateLimit` (`{"p2": 15}` DHCP packets per second, over it the port is err-disabled, cause `dhcp-rate-limit`), `arpInspection` (`{"vlans": [10], "trusted": ["p1"], "limit": {"p2": 30}}`: ARP on an untrusted port passes only when its sender MAC and IP match a binding on that port; default limit 15 per second, over it cause `arp-inspection`; `"validate": ["src-mac", "dst-mac", "ip"]` also drops an ARP packet whose frame source is not its sender MAC, a reply whose frame destination is not its target MAC, or an address that cannot be a host (0.0.0.0, 255.255.255.255, multicast); static ARP access lists: `"acls": {"HOSTS": [{"action": "permit", "ip": "10.0.0.5", "mac": "00:00:0c:11:22:33"}]}` (`ip` and `mac` may be `"any"`, first match wins) and `"filters": {"10": {"acl": "HOSTS", "static": true}}`: an ARP packet whose sender IP and MAC match a permit entry passes on an untrusted port even with no binding; without `static` anything the list does not permit falls back to the bindings, with `static` the list is the only check and everything else is dropped; a filter may name a list that is not defined, which matches nothing). DHCP option 82 (teaching model, RFC 3046, our own encoding): two independent settings. `"option82": true` (insertion) makes the switch add `relayInfo: {circuitId, remoteId}` (sub-option 1: VLAN and port; sub-option 2: the switch MAC) to client DHCP messages arriving on untrusted ports in snooped VLANs, and remove it from the replies. Separately, a client message that arrives on an untrusted port already carrying option 82 is dropped unless `"option82AllowUntrusted": true`, whether or not this switch inserts (Cisco documents this as the default). With neither key present the switch never touches option 82 (no insertion, nothing dropped: every older spec and the Linux-validated snooping scenario stay frame-for-frame as they were); once either key is present both rules apply, so `"option82": false` alone still drops such messages. The CLI writes `option82: true` whenever `ip dhcp snooping` is on, as a real switch inserts by default, `ipSourceGuard` (`["p2"]`: only bound source addresses may send IPv4 from the port). The binding table is built from DHCP ACKs (`l2guard` action, CLI `show ip dhcp snooping binding`). |
| `igmp` | Switches: IGMP snooping (`engine/src/igmp.js`), off unless the key is present: `{}` turns it on, `"querier": true` also makes the switch ask which groups are in use, `vlansOff` (`[20]`) leaves those VLANs flooding, `off: true` keeps the settings without using them. Each VLAN has its own groups, router ports and querier. Snooping and the querier run in the VLANs that exist on the switch and that a port carries: access, voice and native VLANs, VLANs in an allowed list of up to 64, VLANs of the VLAN database or `vlan N`, the switch's own interfaces, and any VLAN a frame has arrived in. A trunk that allows every VLAN creates none. When spanning tree opens a port, a querier asks on it at once (the Linux bridge does this in `br_port_state_selection` and `br_multicast_enable_port`), and a switch whose port is not an edge port also asks the querier to query, as IOS does with `tcn query solicit`, so members are found on the new path within seconds. The Linux bridge does not do this second part, and it repeats its own query on a different schedule. Times are in seconds: `queryInterval` (125), `queryResponseInterval` (10), `membershipInterval` (260), `querierInterval` (255), `lastMemberInterval` (1), `lastMemberCount` (2), `startupQueryCount` (2), `startupQueryInterval` (a quarter of `queryInterval`). Without a querier in a VLAN its multicast is flooded. IGMP version 2 only; no fast leave, no static group or router port entries, no MLD, no multicast routing. Differences from IOS: the querier is one setting for the whole switch, not `ip igmp snooping vlan N querier`, because it runs in every snooped VLAN; it needs no IP address (queries come from 0.0.0.0, as from the Linux bridge this is compared with, while a 2960 needs an address); so among several queriers the lowest MAC address wins, not the lowest IP address. `validate/igmp` compares it with Linux bridges. |
| `blocked` | Switches: ports that drop everything. A manual override; spanning tree (`stp`) blocks ports by itself. |
| `channels` | Switches: port-channels (link aggregation with LACP, 802.3ad): `{"Po1": {"ports": ["p3", "p4"], "rate": "slow"}}`. The listed ports must be cabled and are bundled into one logical port named `Po1`, which `vlans` can configure and the MAC table shows. `rate` is how often this switch asks its peer to send LACPDUs: `slow` (30 s, default) or `fast` (1 s). `mode` is `active` (default, sends LACPDUs) or `passive` (answers only; two passive ends never bundle; teaching model). Frames leave over one member chosen by the Linux `layer2` hash. Spanning tree (`stp`) runs on the channel as one port; its cost follows the bundle. `mode` may also be `"desirable"` or `"auto"` (PAgP, with optional `"nonSilent": true`). PAgP is a teaching model: Linux has no PAgP, so it is not compared with a real system. Two `auto` ends never bundle. |
| `channelProtocol` | Switches: ports held to one EtherChannel protocol (`channel-protocol`): `{"p3": "pagp"}`. |
| `portOptions` | Switches: settings by port or port-channel (on a switch without a hardware model the port needs a cable, and Studio drops its settings with the cable), `{"p1": {"protected": true, "linkType": "shared", "portPriority": 100, "action": "shutdown"}}`, all optional. `protected` (`switchport protected`): two protected ports of one switch exchange no unicast, broadcast or multicast frames. `linkType` (`shared` or `point-to-point`) overrides what the duplex says for rapid spanning tree; on a shared link a designated port gets no quick handshake. `portPriority` is the LACP port priority. `action` is what storm control does with broadcasts over the limit besides dropping them: `shutdown` err-disables the port (cause `storm-control`), `trap` logs a warning at most once a second (no SNMP trap is sent). |
| `lacpPriority` | Switches: `lacp system-priority`, 1-65535 (default 65535). At most eight members of an LACP port-channel carry traffic, chosen by port priority and then port number on the switch with the lower system priority and address. The rest are hot standby and take over when one of the eight fails. |
| `stormControl` | Switches: a limit on the broadcasts a port takes in, `{"p1": {"broadcast": {...}}}` with one of: `{"rate": "100kbit", "burst": 400}` (bits per second, bytes); `{"percent": 5}`, that share of the port's speed, with a burst of 100 ms at that rate and never under 1500 bytes; `{"pps": 100}` frames per second, with a burst of 100 ms of frames, rounded up. `percent: 0` drops every broadcast. |
| `dhcpDisabled` | Routers and Layer 3 switches: `true` for `no service dhcp`. The DHCP server and relay stop; pools and helper addresses stay. |
| `channelBalance` | Switches: `port-channel load-balance`, one of `src-mac`, `dst-mac`, `src-dst-mac`, `src-ip`, `dst-ip`, `src-dst-ip`. The last byte of the chosen addresses picks the member port. Without it: `src-mac` on the S2960 and L3-24 models, otherwise both MAC addresses and the frame type, as Linux bonding does. |
| `stp.loopGuard` | Use `{"p1":true}` to block p1 if its expected BPDUs stop. The role changes to `loop-inconsistent` until BPDUs resume. `false` leaves a port out of `stp.loopGuardDefault`, which covers every port without a setting of its own or root guard. |
| `stp` | Switches: turns on spanning tree. Optional fields: `priority` (default 32768), `mac`, `hello` (2 s), `maxAge` (20 s), `forwardDelay` (15 s), `cost` (`{"p1": n}`), `portPriority` (`{"p1": n}`), `autoEdge` (`false`: rapid spanning tree only treats ports in `edge` as edge ports; CLI `no spanning-tree auto-edge`), `bpduGuard` and `rootGuard` (`{"p1": true}`: in classic mode a BPDU arriving on a `bpduGuard` port shuts it down until the link flaps, the Linux bridge port flag `guard`; under `rstp`, `pvst` and `rapid-pvst` it err-disables the port (cause `bpduguard`, teaching model); a `rootGuard` port may never become the root port and sits in listening while it hears a better root, `root_block`). `mode`: `stp` (default), `rstp`, or the per-VLAN teaching-model modes `pvst` and `rapid-pvst` (`engine/src/pvst.js`): `priority` is then a multiple of 4096 and the VLAN number is added in the bridge id; `vlans` is `{"10": {"priority": 4096, "cost": {"p1": 100}, "portPriority": {"p1": 64}}}` (per-VLAN overrides); `edge` ports and `portfastDefault` (all access ports) are PortFast ports; `bpduGuardDefault` guards every PortFast port. Timers are in seconds, the 802.1D defaults in brackets. Topology changes are automatic: TCN BPDUs go up to the root, the root sets a flag in its BPDUs for `forwardDelay + maxAge` seconds, and while a switch has the flag its MAC entries expire after `forwardDelay` instead of `agingTime`. |
| `vlans` | Switches: makes the switch VLAN-aware. Per port: `{"access": 10}` or `{"trunk": [10, 20], "native": 1}` (the static form: it never sends DTP, but answers a dynamic neighbour). `trunk` is the allowed list and `native` (1 unless set) is the untagged VLAN: its data crosses only if `trunk` lists it, while CDP, LLDP, LACP and the single tree of `stp`/`rstp` cross either way (under PVST a trunk has no tree for a VLAN it does not carry, VLAN 1 included). A trunk with no allowed-VLAN setting allows every VLAN (1-4094), as real gear; the compact spec form is `"trunk": "all"` (what the CLI writes; an explicit 4094-element list reads the same, so older specs keep working; the older `strictAllowed` goes with either form): `switchport mode trunk` with no `allowed vlan` writes `trunk` as all 4094 VLANs, and a trunk with no `native` has native VLAN 1. Ports not listed are access VLAN 1 (on a hardware-model switch: dynamic auto, see below). With a `mode` (`"access"`, `"trunk"`, `"dynamic-auto"`, `"dynamic-desirable"`) the port takes part in DTP (teaching model, `engine/src/dtp.js`): `{"mode": "dynamic-desirable", "access": 10, "trunk": [10, 20], "native": 1}` keeps both its access VLAN and its trunk settings and uses the one it negotiates (a missing `trunk` is all VLANs, a missing `native` is 1); `"nonegotiate": true` (on mode access or trunk) sends and reads no DTP; `"voice": 20` gives an access port a voice VLAN (frames tagged 20 are accepted, sent tagged; data stays untagged; the VLAN must differ from the access VLAN). DTP frames (own frame type, to 01:00:0c:cc:cc:cc, untagged) go out as four one second apart after link-up, then every 30 s; a neighbour's status is forgotten after 90 s; a switch with DTP (every VLAN-aware switch) consumes them; a plain bridge with no VLAN awareness has no DTP and forwards them like any other multicast, so two dynamic switches behind it still negotiate. Outcome: trunk with trunk, desirable or auto gives a trunk on both ends, desirable with desirable or auto gives a trunk, auto/auto stays access, trunk/access is a mismatch (each side keeps its own mode). A host, a router or a nonegotiate neighbour says nothing, so a dynamic port stays access. |
| `vlanDb` | Switches: the VLAN database, `{"10": {"name": "sales"}, "20": {"state": "suspend"}, "30": {"shutdown": true}}` (teaching model, `engine/src/vlandb.js`). When present it is the whole truth: VLAN 1 and 1002-1005 always exist, 1006-4094 are allowed (there is no VTP), and a VLAN that is missing, suspended or shut down forwards nothing. An access port in it keeps its configuration and is inactive; a trunk's allowed list or native VLAN does not create a VLAN; an SVI in it is down. Without the key the database is implied by the ports (every VLAN a port or SVI names exists and is active), which is how specs written before it, and the Linux-validated ones, behave. Not combined with `vlanNames` or `vlanIds` (put names here). A factory-fresh hardware-model switch starts with `"vlanDb": {}`. |
| `vtp` | Switches: VTP, sharing VLANs over trunks (teaching model, `engine/src/vtp.js`): `{"mode": "client", "domain": "lab", "password": "x", "version": 2, "revision": 4, "updater": "10.0.0.1"}`. All optional; `mode` is `server` (default), `client`, `transparent` or `off`. The VLANs are in `vlanDb`; what a switch learns is written there and here. A server or client without `vlanDb` starts with the VLANs its ports and names mention, and holds none above 1005. Without this key the switch sends and reads no VTP message, and drops those that arrive if it has any VLAN setting (a switch with none forwards them like any frame). |
| `cdp` | Routers and switches: CDP (teaching model, `engine/src/cdp.js`): `true`, or `{"timer": 60, "holdtime": 180, "disabled": ["g0/1"]}` (all optional; `disabled` lists interfaces with `no cdp enable`), `false` to stop it. A node with a hardware `model` runs CDP when the key is absent; any other node does not. Cabled interfaces send a CDP frame (own frame type, to 01:00:0c:cc:cc:cc) every `timer` seconds (first one 1 s after link-up) with the hostname, port, platform, capabilities, first IPv4 address, holdtime (and native VLAN and duplex on a switch); neighbours are kept for the holdtime. Hosts do not send it (an IP phone does, see Hardware models). A switch that runs CDP consumes the frames; a switch that does not (`cdp: false`, or a plain bridge with no CDP) forwards them like any other multicast, as a real switch does. A switch access port with a voice VLAN adds it to the frame (`voiceVlan`): this is how an IP phone learns its VLAN, and `show cdp neighbors detail` prints it. |
| `vlanNames` | Switches: labels for VLANs, `{"10": "sales", "20": "lab"}` (VLAN number 1-4094 → name). Labels only: they show in `show vlan` and the CLI `vlan N` / `name` commands and change no forwarding. |
| `links[]` | Cables: `["node:iface", "node:iface", delayMs?, {shape?, shapeBack?, cable?, dce?}?]` (see [Cable types](#cable-types)). Delay defaults to 1 ms. Each end may be cabled once. `shape` limits the egress of the first end and `shapeBack` the second: `{"rate": "1mbit", "burst": 3000, "limit": 4000}` (bytes for burst and queue). Modeled on the Linux `tbf` qdisc: rate is the link's capacity, burst is how much may leave back to back, limit is the queue; frames that overflow it are dropped. |
| `bandwidth` | (routers, Layer 3 switches) Interface name → kilobits per second, like `{"s0/0": 64}`. OSPF uses it to work out the default cost (reference bandwidth divided by it); it does not limit traffic. |
| `ospf` | (routers, Layer 3 switches) OSPFv2: `{"routerId": "1.1.1.1", "processId": 1, "networks": ["10.0.0.0/8" or interface names], "passive": [ifaces], "interfaces": {"eth0": {"type": "point-to-point", "priority": 1, "cost": 10, "hello": 10, "dead": 40, "retransmit": 5}}}`. `processId` is the number typed in `router ospf 1`: a label (a router runs one OSPF process). Only `networks` is required; the router ID defaults to the highest interface address and `dead` to four times `hello`. Interfaces are broadcast networks unless `type` says `point-to-point`. Neighbor states, DR/BDR election, router and network LSAs and SPF routes match FRRouting ospfd: [validate/ospf/results.md](../validate/ospf/results.md). Areas and external routes are supported. Set `maximumPaths` from 1 to 32 (default 4) to limit installed equal-cost paths. Traffic follows one path per flow. |
| `ospf.areas` | For example, `{"0.0.0.1":{"type":"stub","noSummary":true,"authentication":"md5"}}`. Set `noSummary` on the area border router for a totally stubby area. The backbone cannot be stub. |
| `ospf.interfaces` | Each interface can override the area's `authentication` method with `"simple"`, `"md5"` or `"null"`. Store practice keys on the interface as `"authenticationKey":"example"` or `"messageDigestKeys":{"1":"example"}`. The newest MD5 key is the highest number, or `"messageDigestYoungest"` when another one was added last. See [switch and router settings](switch-routing.md). |
| `pendingOspf6` | Router OSPFv3 process that no interface uses yet: `processId`, `routerId`, `defaultOriginate` (`conditional` or `always`, as in `ospf6`) and `passive`. The first interface moves it to `ospf6`. |
| `pendingOspf` | Router or Layer 3 switch OSPF process with an empty `networks` array. The first network moves it to `ospf`. |
| `pendingHsrp` | Router and Layer 3 switch interface standby settings before a virtual address is assigned. A version-only entry keeps the interface and version 2. These entries do not run elections. |
| `pendingVrrp` | Router and Layer 3 switch interfaces: VRRP settings typed before the group has a virtual address, like `vrrp` without `ip`. These do not run elections. |
| `routeNames` | `ip route ... name`: a list of `["prefix", "next hop", "name"]`. A label only; it changes nothing on the wire. |
| `defaultGateway` | Switches: the next hop of the default route that came from `ip default-gateway`. On a routing switch, `ip default-gateway` replaces that route only, never one typed with `ip route`; a default route typed with `ip route` removes it. |
| `pendingPools` | Unfinished IPv4 DHCP pools. Each entry keeps its zero-based `index`, `name` and `settings` until the pool has an address range. |
| `pcFiles` | On PCs and servers, maps each file name to its text: what was saved with `> filename` or in Studio's Text Editor. |
| `ospfInterfaces` | (routers, Layer 3 switches) `ip ospf` interface settings on a router that runs no OSPF yet: `{"eth0": {"cost": 10}}`, the same keys as `ospf.interfaces`. Kept for when `router ospf` is configured; nothing uses them until then. |

| `autoMdix`, `media`, `clockRate`, `encapsulation`, `consoles` | Cable types: see [Cable types](#cable-types). |
| `macs` | (switches, routers, PCs, servers) The MAC addresses of the hardware, so that adding or removing devices and ports never changes one: see [MAC addresses](#mac-addresses). Studio and the CLI add them. |
| `model` | A hardware model with fixed ports (`"S24"`, `"R2"`, `"PC"` ...): see [Hardware models](#hardware-models). |
| `modules` | Optional course router slots, described under [Hardware models](#hardware-models). |

Unknown keys are **warnings**, not errors, so a spec written for a newer feature still loads (the key is
ignored). Features that add keys register them with `registerNodeKeys(kind, keys)` in `spec.js`, which
silences the warning.

`check` also warns about interface and port names that read as an `ip link` keyword, such as `a` (address),
`m` (mtu) or `up`. The Linux validators build interfaces with `ip link`, so those names can't be built there.
Use names like `eth0` for hosts and routers, and `p1` for switch ports.

### Classic CLI fields

| Field | Engine behavior |
|---|---|
| `ospf.defaultOriginate` | `"conditional"` advertises an installed non-OSPF default as an E2 external route with metric 1. `"always"` advertises even without a local default. |
| `ospf.referenceBandwidth` | Integer Mb/s. When set, default interface costs use the reference divided by the local interface rate, rounded and bounded to 1–65535. Explicit interface costs take precedence. Without this key the fixed default stays 10. |
| `rip.version` | `1` selects the classful protocol with IPv4 broadcast updates, mask inference and major-network summaries. Omit for RIPv2, which includes subnet masks. |
| `acl.lists.NUMBER[].remark` | A one-line note in a numbered list (1–199). It has no effect on matches. |
| `services.dhcpRelayTrustAll` | Routers: `true` accepts client DHCP messages that carry option 82 with giaddr 0.0.0.0 (what a snooping switch's insertion gives); without it the router's DHCP server and relay drop them, as Cisco IOS does (teaching model; CLI `ip dhcp relay information trust-all`). A plain `server` node (a dnsmasq-style host) accepts them and echoes the option. |
| `services.dhcpRelayTrusted` | Routers: a list of the router's own interfaces (`["eth0"]`) that accept those messages, as `ip dhcp relay information trusted` does on one interface; `dhcpRelayTrustAll` accepts them on every interface (teaching model). |
| `services.dhcpPing` | How many times a DHCP server checks that an address is free before offering it, 0 to 10 (default 2; 0 turns the check off). |
| `services.dhcpExcluded` | Inclusive `[first, last]` IPv4 ranges to reserve from every DHCP pool. May be set before a pool exists. |
| `nat.timeouts` | Idle times in seconds. Use `timeout` for dynamic address mappings, `icmp`, `udp` or `tcp` for flows, and `dns`, `syn` or `finrst` for more specific timers. For example, `{"udp":60,"dns":10}`. |
| `nat.overload.acl`, `nat.overload.interface` | Together select the ACL that permits translation and the outside interface that supplies the overload address. Denied or unmatched packets continue untranslated. |
| `nat.pools`, `nat.dynamic` | Dynamic NAT with address pools (`engine/src/nat.js`): `pools: {"PUB": {"start": "203.0.113.10", "end": "203.0.113.12", "prefix": 24}}` and `dynamic: [{"acl": "LAN", "pool": "PUB", "overload": true}]` (the ACL, which must be defined, picks the inside hosts). With `overload` the hosts share the first pool address by port; without it each host takes its own pool address (first free, in order) for 24 h by default after its last packet, and a new host finding the pool empty is dropped with ICMP host unreachable (teaching model: the Cisco behaviour, Linux has no allocator). The router answers ARP for pool addresses on its outside interfaces. Overload pools are compared with nftables `snat to FIRST-LAST` (`validate/nat`, network `nat-pool-lab`, pool address abstracted). |
| `firewall` | Routers: zones, a policy between them, connection tracking and a port-scan detector (`engine/src/firewall.js`). `{"zones": {"eth0": "inside", "eth1": "outside"}, "stateful": false, "policy": [{"from": "inside", "to": "outside", "rules": [rule, …]}], "ids": {"threshold": 10, "window": 10, "mode": "alert", "blockTime": 60}}`. A forwarded packet must arrive on and leave through interfaces in zones; traffic inside one zone passes; between two zones the policy of that direction decides (first matching rule, rule fields as in `acl`: `action`, `proto`, `src`, `dst`, `sport`, `dport`, `icmpType`, `established`), and what no rule permits is dropped without any reply (default deny; an interface in no zone drops too). `stateful` (default true) remembers a permitted flow (TCP SYN, UDP, ICMP echo) so its replies and ICMP errors pass by themselves; `false` judges every packet alone. Packets for the firewall itself are not filtered. A node with `"model": "FW"` is a firewall even with no key (it drops everything until its ports are in zones); other routers filter only when the key is present. `ids` (teaching model, no Linux comparison) counts flow-starting packets per source over `window` seconds: `threshold` different ports of one host raise a `port-scan` alert, that many different hosts a `host-sweep` alert, and `mode: "block"` also drops the source for `blockTime` seconds. Not modelled: application-layer inspection (payloads), fragments, TCP sequence checks. Zones, policy and connection tracking are compared with nftables and conntrack in `validate/firewall`. |
| `routes` | Each IPv4 route is `[prefix, nextHopOrInterface, distance?]`, or `[prefix, nextHop, distance or null, exitInterface]` for a fully specified route that is used only while that interface is up. An exit interface sends directly to the destination. Omitted distance defaults to 1. A higher-distance route waits until the prefix has no usable lower-distance route. |
| `vlans.PORT.strictAllowed` | Older files use `true`; it changes nothing, because the trunk list is always authoritative: the native VLAN's data crosses only if the list has it. |
| `ifaces` (switch ports) | On a Layer 3 switch an `ifaces` key that is a cabled port name (not `vlanN`) is a **routed port** (CLI `no switchport`, then `ip address`; `switchport` returns it): an addressed interface with its own MAC, outside the bridge (no VLAN, STP, learning or flooding on it), cannot also appear in `vlans` or a channel. `acl.bind` may name routed ports and SVIs on a switch. Shut one down by listing it in `blocked`. Validated against Linux (`validate/intervlan`, network `routed`). |
| `ipRouting` | On switches, `false` disables forwarding between SVIs and routed ports. Omit to enable. The switch still bridges frames and responds at its own SVI addresses. |
| `ethernet.PORT.speed`, `ethernet.PORT.duplex` | Physical Ethernet port settings for the teaching model. Choose 10, 100 or 1000 Mb/s and `"half"` or `"full"`. Omit a setting for auto. A half-duplex end makes its cable a shared one, so frames can collide, and two ends that disagree cause damaged frames under load (see [Hubs and half duplex](#hubs-and-half-duplex)). |

## Further addresses

`secondary` puts more subnets on one interface of a router or Layer 3 switch (a routed port, a VLAN
interface or a subinterface):

```json
{"name": "R", "kind": "router", "ifaces": {"eth0": "10.1.1.1/24"}, "secondary": {"eth0": ["10.1.2.1/24"]}}
```

- The interface answers ARP and ping for every address, has a connected route for each subnet and
  forwards between them. Its own packets use the address in the target's subnet, otherwise the first one.
- The further addresses are used only while the interface has its first address.
- OSPF, EIGRP and RIP advertise a further subnet when a network statement covers it. They form
  neighbors on the first address only. OSPF needs the statement to put it in the same area as the first
  address.
- A DHCP request that arrives without a relay gets an address from the pool of the first subnet only. A relay
  (`ip helper-address`) passes its first address on, so the same holds for a request through a relay.
- NAT with overload translates to the address in the next hop's subnet, as Linux does, otherwise to the
  first one. IPsec peers reach the first address only.
- An HSRP or VRRP virtual address must be in the subnet of the first address.
- Not available on loopback, tunnel or dialer interfaces, or on an interface that gets its address by
  DHCP. A further subnet must not overlap another one on the device.
- Exports: Linux and OpenWrt configure every address. The FRR export writes them too, but FRR may then
  run a routing protocol from a further address, which this simulator does not do.

## Device management

All devices may have these keys:

| Key | Shape and meaning |
|---|---|
| `management` | Optional object with `banner` (one line), `loginBanner`, `execBanner` (shown after sign-in), `loginDelay` (1-10 seconds: after a wrong password, at the console, Telnet or SSH, the device answers the next try only when they are over), `loginSuccess: true` and `loginFailure: true` (log remote sign-ins), `aaa` (`{newModel: true, login: {default: ["tacacs+", "local"]}, enable, exec, console, acct}`: method lists; see "Logins checked by a server" below), `radius` and `tacacs` (`{servers: [{name, address, key, ...}], key, timeout, retransmit, source}`), `privileges` (`{name: 15}` for local accounts), `ntp` (`{servers: [IPv4 addresses]}`, up to four NTP servers the device asks; the selected server adjusts the UTC clock), `domainName`, `noDomainLookup: true`, `passwordEncryption: true`, `rsa` (modulus bits, 512–4096), `sshVersion: 2`, `sshTimeout` (`ip ssh time-out`, 1–120 seconds, default 120), `sshRetries` (`ip ssh authentication-retries`, 0–5 passwords per sign-in, default 3; 0 allows one), and `clock` (UTC, e.g. `2026-12-01T12:00:00Z`). |
| `management.enable` | `{secret, password}`, with either or both fields. A secret is a lowercase 64-digit SHA-256 digest. The enable secret takes precedence. Password values in the spec are printable words. |
| `management.users` | Map of local account names to `{secret}` or `{password}`. |
| `management.console` | Line object with optional `password`, `login` (`password` or `local`), `execTimeout` in seconds, and `loggingSynchronous: true`. |
| `management.logging` | Routers and switches only. Event messages (teaching model): `console` (`"off"` or a severity 0-7, default 7), `buffered` (`false` or `{size, level}`, default 4096 bytes at level 7), `timestamps` (`uptime`, `datetime` or `none`, default `uptime`), `trap` (severity sent to syslog servers, default 6) and `hosts` (up to four IPv4 syslog servers; each message is also sent as a UDP 514 datagram on the live network). Severities follow the usual 0 emergencies … 7 debugging scale. A value equal to its default is not stored. CLI: `logging console|buffered|trap|host`, `service timestamps log`. |
| `management.snmp` | Routers and switches: `communities` (`{name, access: "ro"|"rw", acl}`), `location`, `contact`, `hosts` (trap receivers `{address, community}`) and `traps` (`link`, `config`). Version 2c only: the community travels as plain text. Objects can be read, not written (`rw` is accepted and behaves as `ro`). CLI `snmp-server ...`, `show snmp`. |
| `management.flow` | Routers: `destination`, `port`, `version` (9) and `interfaces` (`{name: ["ingress", "egress"]}`). CLI `ip flow-export ...`, `ip flow ingress|egress`, `show ip cache flow`. |
| `management.vty` | The same line fields plus `last` (4 or 15, first line is 0), `transport` (`ssh`, `telnet`, `all`, or `none`), and `accessClass` (an ACL name). The selected VTY range shares one configuration. Omitted transport leaves remote access closed. |
| `startupConfig` | `{node, ports?}`. The saved node omits its own `startupConfig`. Each optional `ports` entry contains the link's `delay` in milliseconds and the device's outbound `shape` and/or `loss`. Omitting `startupConfig` uses the lab's initial configuration as the saved baseline. `null` represents an erased snapshot. |

Switches may define `acl.lists` for VTY access classes. Interface ACL bindings are available on routers.
See [the CLI design](cli-design.md#device-management) for the reboot and remote-access teaching models.

## MAC addresses

An address belongs to the hardware, so the project keeps it: sticky port security, static secure addresses and MAC sign-in know a device by it. IP phones keep `mac` (see [Hardware models](#hardware-models)). Every other device except a hub keeps `macs`, which maps a place on the device to its address:

```json
"macs": {":stp": "02:00:00:00:00:02", "FastEthernet0/1..24": "02:00:00:00:00:03", "GigabitEthernet0/1..2": "02:00:00:00:00:1b"}
```

A place is a port name; `"p1..24"` for numbered ports with consecutive addresses; `":bridge"` (a switch's own address, used by its VLAN interfaces); `":stp"` (its spanning tree ID, unless `stp.mac` sets one); `"routed:PORT"` (a switch port with an IP address); or `"radio:PORT"` (an access point radio, which also holds the next 16 addresses).

- A project saved without these keys is numbered in the order of its devices, as earlier versions did. Studio and the CLI write those addresses down when they open it, and from then on they stay.
- An address is used once. A device added after another was deleted is a stranger to port security, even with the same name. The top-level key `macsUsed` remembers the addresses nobody holds any more (the highest port and radio address, and each deleted phone's), and is left out when there are none.
- New devices, ports and interfaces get addresses of their own. No two devices may hold the same one; to give a hand-copied device new addresses, delete its `macs` line.
- Restarting, erasing the saved configuration and password recovery keep them. They are not part of the configuration.

## Interface counters and captures

`show interfaces` and SNMP count the frames and bytes that really crossed the cable, with rates averaged over the last 30 seconds. CRC errors, runts and collisions come only from half duplex and duplex mismatch; output drops from a full send queue or a loss setting. Nothing in the simulator makes a giant frame or an input drop, so those stay 0. `clear counters` restarts what `show` prints; SNMP values keep counting. A reload starts them again.

A capture can be saved as a `.pcap` file for Wireshark: Save capture on the Simulation tab, or `opr-cli SPEC DEVICE --pcap FILE [--pcap-at DEVICE:PORT]`. The file is built from the recorded frames. Each protocol the simulator models is written as its real packet; fields the simulator does not model are zero, and data that exists only inside the simulator (the contents of test streams and probes, and of call control messages on TCP port 2000) is zeros of the right length. One file holds Ethernet, or one kind of serial line when every frame is one: wireless frames, and serial frames in a mixed capture, are left out and counted in the message. To capture a serial line, save its cable alone. The Studio list keeps one test traffic packet a second on each cable; `opr-cli --pcap` keeps them all.

Where the simulator does not have the real bytes, the headers are real and the rest is a stand-in:

- ESP shows its SPI and sequence number; the encrypted part is zeros of the right length. Nothing from inside it is in the file.
- IKE and IKEv2 messages have their real header. An encrypted message is zeros after it. An unencrypted one holds any error notification, then a vendor ID payload that says the contents were not exported: the proposals and keys are not there. Cookies are the simulator's 4 bytes followed by zeros, and message IDs are filled in only for quick mode, child SA and IKEv2 authentication messages.
- Voice is RTP (use Decode As in Wireshark) carrying G.711 silence.
- The messages between a lightweight access point and its controller are shown as CAPWAP over DTLS with nothing readable inside.
- An OSPF MD5 digest verifies against the bytes in the file with the key that the routers use.
- TCP timestamps are zero.
- A capture of every cable holds each packet once per cable it crossed, so Wireshark marks the copies as repeats; save one cable to avoid that.

## Cable types

**Teaching model.** Linux has no equivalent (a veth pair is always plugged in the right way, has no media and no HDLC), so none of this is validated against Linux. Its tests are `engine/test/cables.test.js` and `cable-media.test.js`. A link with no `cable` key and ports with no `media` behave exactly as before.

| Key | Meaning |
|---|---|
| link `cable` | In the link's options: `"auto"` (default: the right cable for the ends), `"straight"`, `"crossover"`, `"rollover"`, `"fiber"`, `"dac"` (twinax between SFP ports), `"coax"`, `"serial"`. |
| link `dce` | Serial cables: which end is the DCE, like `"R1:s0/0/0"`. Without it the line protocol stays down (a warning). |
| link `category`, `shielded` | Twisted pair: `"cat5e"`, `"cat6"`, `"cat6a"`, `"cat8"`; `true` for shielded. |
| link `fiber`, `connector` | Fiber: `"om3"`, `"om4"` (multimode) or `"os2"` (single-mode); `"lc"`, `"sc"`, `"st"`, `"mpo"`. |
| link `transceivers` | Fiber: the SFP module at each end, in the link's order: `["sx", "lx"]`, `null` for unstated. |
| link `length`, `plenum` | Metres; `true` for a plenum jacket. |
| node `autoMdix` | `true`: this device's copper ports adapt to the cable. Default `false`. |
| node `media` | `{"port": "copper" \| "fiber" \| "coax" \| "serial"}`; ports not listed are copper. Only routers have serial ports. Router models that have serial ports support IPv4 and IPv6 on them. A router without a model supports IPv4 there. |
| router `clockRate` | `{"s0/0/0": 64000}`: bits per second (1200 to 100000000) the port clocks the line at. Needed on the DCE end; it is the line speed. |
| router `encapsulation` | `{"s0/0/0": "ppp"}`: `"hdlc"` (default) or `"ppp"`. Both ends must match. |
| `consoles` | Top-level: `[["PC1", "R1"]]`, a PC (host or server) to a router or switch. Carries no frames; one cable per console port. |

- **Copper rule.** Hosts, servers and routers are one group, switches the other. Different groups need `straight`, the same group `crossover`. `autoMdix: true` on either end makes any copper cable work. A wrong copper cable is **not an error**: the link loads and is down from the start (no frames, port down). `check` warns, and the engine gives the reason in `net.links[i].reason` / `net.linkStatus()`: `wrong cable: R1:eth0–SW1:p1 needs straight-through (router to switch); crossover used`. A cut cable can be restored; a wrong one stays down until the spec changes.
- **Cable runs.** All the settings above are optional. The link stays down with a reason (a warning from `check`) when: a length is over the limit; the connector is not LC (every fiber port here takes LC); one end has an SX module and the other an LX one; an SX module is on single-mode fiber; or the cable is a rollover. SX is for multimode only; LX works on multimode and single-mode (on OM1 and OM2, which are not offered, it would also need a mode-conditioning patch cord). Limits: twisted pair 100 m; multimode fiber 550 m and single-mode 5 km at 1 Gb/s (both SX and LX reach 550 m on OM3 and OM4); twinax 7 m; coax 185 m (10 Mb/s). Category and fiber type give the best speed the run could carry (Cat 6 does 10 Gb/s to 55 m: that is the best case, the one modelled; TSB-155 guarantees only 37 m, and the rest depends on crosstalk from neighbouring cables. The 2.5 and 5 Gb/s of 802.3bz are not modelled); the ports here run at 1 Gb/s at most. A real over-length run may link and lose frames; here it does not come up. Shielded and plenum are recorded and shown, and change nothing. A PoE switch gives no power over fiber, coax, a rollover or a twisted pair run over 100 m. A cable that states any of this has `facts` (`{type, connector, length, best}`) in `linkStatus()`.
- **Media.** `straight`/`crossover`/`rollover` need copper ports at both ends, `fiber` and `dac` fiber (SFP) ports, `coax` coax ports, `serial` serial ports. A mismatch cannot be plugged in: **spec error**. `auto` needs both ports to have the same media.
- **Fiber** runs at 1 Gbit/s through the link shaper; an explicit `shape`/`shapeBack` on that end wins (so does a `loss` model).
- **Serial.** Point-to-point: no MAC, no ARP. The DCE end needs a `clockRate`; HDLC or PPP framing must match, or the line protocol is down (`reason`: `line protocol down: ...`). IPv4, static routes, ping/traceroute, RIP and OSPF work across it; OSPF runs point-to-point by default (no DR election, hello 10 s, dead 40 s as on Ethernet point-to-point; `type: broadcast` on a serial port is an error). Frames on the cable are `{type: "hdlc" | "ppp", proto: "ipv4", header, ip}` (the trace has `HDLC frame out s0/0/0: ...`); a frame costs its IP packet plus 6 bytes of framing, and the line transmits one frame at a time, so serialization delay = bytes x 8 / clockRate.
- **For a front end** (`Network`): `links[i]` has `cable`, `media`, `up`, `reason` (null when fine), `speed` (bits/s or null) and `serial` (`{dce, dte, clockRate, encapsulation: {a, b}}`); `linkStatus()` lists them; `consoles` is `[{from, to}]`; a serial interface has `serial: {encap, clockRate, dce, line}`.

A practice check of kind `web` opens a page from a computer: `{"type": "web", "text": "...", "from": "PC1", "url": "shop.example.com", "result": "the page loads", "contains": "Blue"}`. `result` may also be `"the web filter blocks it"`.

A practice check of kind `cable` looks at the cable between two devices: `{"type": "cable", "text": "...", "device": "CORE", "peer": "ANNEX", "length": 160, "named": true}`. It passes when a cable between them is up and has everything the check asks for: `length` (the cable must state at least this many metres), `media` (`"twisted pair"`, `"fiber"`, `"twinax"`, `"coax"`), `category`, `fiber`, `connector` (`"RJ-45"`, `"LC"`, `"SFP"`, `"BNC"`), `named` (its category or fiber type is stated) and `modules` (a transceiver is stated at both ends). Use it where a ping alone would pass with the cable left unfinished.

## Internet connections

**Teaching model** (`engine/src/wan.js`, `wan-line.js`, `pppoe.js`). PPPoE, with its echo on a line that stops delivering, is compared with Linux pppd and pppoe-server (`validate/pppoe`); serial PAP/CHAP and serial keepalives are not compared, and only PPPoE and PPP carry a protocol; the coaxial, telephone, fiber and cellular lines themselves are Ethernet frames with a speed and a delay.

| Key | Meaning |
|---|---|
| node `kind: "cloud"`, `model: "ISP"` | The provider's access network. Customer ports `Coax1-2`, `Phone1-2`, `Fiber1-2`, `Ethernet1-2`, `Cellular1-2`; `Uplink1` goes to the provider's router. Customers reach the uplink only, never each other. |
| node `kind: "modem"` | `CABLE-MODEM`, `DSL-MODEM`, `ONT` or `CELL-MODEM`: a bridge between `Line0` and `Ethernet0`. |
| node `modem` | `{down?, up?, delay?, telephone?, filter?}`: speeds such as `"20mbit"` (no more than the kind of line can carry), delay in ms. `telephone` and `filter` are for a DSL modem whose line also has a telephone: without the filter the line does not come up. |
| link `cable` | Also `"catv"` (coaxial, F connectors), `"phone"` (telephone wire, RJ-11) and `"cellular"`. A fiber terminal's line takes a single-mode SC fiber. A plug that does not fit leaves the link down with the reason. A telephone line's `length` sets a DSL modem's speed. |
| router `pppoeClient` | `{"GigabitEthernet0/1": 1}`: the port carries PPPoE for the dialers of that pool. |
| router `dialers` | `{"Dialer1": {pool, ppp: true, mtu?, chap?: {hostname?, password}, pap?: {username, password}, callin?: "chap" \| "pap"}}`. Its address in `ifaces` is `"negotiated"`. The MTU is at most 1492. `callin` keeps `ppp authentication chap callin` in the configuration and changes nothing: the router never takes a call here. One dialer to a port. |
| router `pppoeServer` | `{"GigabitEthernet0/0": {address, pool: [first, last], auth?: "chap" \| "pap", users?: {name: password}}}`. |
| router `ppp` | Serial ports with PPP: `{"s0/0/0": {authentication?: "chap" \| "pap", chap?: {hostname?, password?}, pap?: {username, password}}}`. The accounts are the router's `username NAME password X` entries (`management.users`), as on a real router: for CHAP each end needs the same password filed under the other's hostname, unless `chap` gives a name or password to use instead; for PAP the asking end needs an entry for the name sent. A refused login leaves the line protocol down. |
| top-level `walls` | `[{x, y, w, h, loss?}]` in metres, see [Wireless](#wireless). |

Line speeds are the limits of each standard (DOCSIS 3.1, ADSL by distance from the ADSL Forum's copper access introduction, GPON ITU-T G.984.1, ITU-R M.2410 for cellular). The speeds a new modem gives and all delays are chosen for teaching and are not measurements.

The action `speedtest` `{src, dst, size?}` sends data each way and returns `{ok, delay_ms, down: {mbps, ms}, up: {mbps, ms}}`; on a console it is `speedtest ADDRESS`. PPPoE sessions are shown by `show pppoe session`.

**Keepalives.** Both ends of a PPPoE session, and both ends of a serial line with `ppp` encapsulation, send an LCP echo every 10 seconds and give up after 5 with no reply (the router defaults; Linux pppd's `lcp-echo-interval 10` and `lcp-echo-failure 5` behave the same). A PPPoE session then ends on both sides and the dialer dials again; a serial line stays physically up with its line protocol down, and comes back with the first reply. The timers cannot be changed, and HDLC lines send no keepalives.

## Hardware models

A course router can have a `modules` object. Each key is a slot number and each value is `"serial"`, `"gigabit"` or `"empty"`. For example, `{"name":"R1","kind":"router","model":"R2911","modules":{"1":"gigabit","2":"serial"}}` adds GigabitEthernet0/1/0, Serial0/2/0 and Serial0/2/1.

| Model | Slots you can change | Serial (two ports) | Copper Gigabit (one routed port) |
| --- | --- | --- | --- |
| R1941 | 1 | HWIC-2T | EHWIC-1GE-SFP-CU |
| R2911 | 1, 2, 3 | HWIC-2T | EHWIC-1GE-SFP-CU |
| R4321, R4331 | 1, 2 | NIM-2T | NIM-1GE-CU-SFP |

The table below shows the starting ports. An omitted slot keeps its starting module. Slot 0 stays serial on the older pair. Slot 1 starts with a serial module on the 4300s. The model uses only the copper jack on a shared port and skips installation, power and hot-plug behavior. Modules stay with the router across a reset.

See [loopbacks and course routers](loopbacks.md) for the port sources and configuration examples.

**Teaching model.** Linux has no port that exists with no cable, so this is not validated against Linux. Its tests are `engine/test/models.test.js` (engine), `cli/test/hardware.test.js` (CLI) and `tests/studio/ports.test.mjs` (Studio). A node **without** `model` behaves exactly as before: its ports appear when a cable or an address needs them (`p1`, `p2`... on a switch, `eth0`... elsewhere), and every older example gives byte-identical output.

A node key `"model"` gives a device its starting ports, with industry-standard names, from the moment the network loads, cabled or not. The whole table is one file, [`engine/src/models.js`](../engine/src/models.js): add a model there and the engine, the CLI and the Studio know it. Names and descriptions are our own.

| Model | Kind | Ports | autoMdix |
|---|---|---|---|
| `S8` | switch | `FastEthernet0/1-8` copper, `GigabitEthernet0/1` copper uplink | true |
| `S24` | switch | `FastEthernet0/1-24` copper, `GigabitEthernet0/1-2` fiber (SFP) | true |
| `S2960` | switch | 24 Fast Ethernet ports, two copper Gigabit uplinks | true |
| `R4321` | router | G0/0/0 and G0/0/1 copper, S0/1/0 and S0/1/1 serial | true |
| `R4331` | router | R4321 ports plus G0/0/2 fiber | true |
| `R1941` | router | G0/0 and G0/1 copper, S0/0/0 and S0/0/1 serial | true |
| `R2911` | router | R1941 ports plus G0/2 copper | true |
| `L3-24` | switch | `GigabitEthernet1/0/1-24` copper, `GigabitEthernet1/1/1-4` fiber; give it VLAN interfaces or routed ports (`ifaces`) and it routes; it also runs `ospf`, `rip`, `eigrp`, `hsrp`, `vrrp` and serves DHCP (the other switch models cannot) | true |
| `S8-PoE` | switch | the ports of `S8`; the eight access ports supply power, 67 W in all | true |
| `S24-PoE` | switch | the ports of `S24`; the access ports supply power, 370 W in all | true |
| `L3-24-PoE` | switch | the ports of `L3-24`; the copper ports supply power, 370 W in all | true |
| `R2` | router | `GigabitEthernet0/0-0/1` copper, `Serial0/1/0-0/1/1` serial | true |
| `R4` | router | `GigabitEthernet0/0-0/3` copper, `Serial0/1/0-0/1/1` serial | true |
| `FW` | router | `GigabitEthernet0/0-0/3` copper; a firewall for an inside, an outside and a DMZ network (see the `firewall` key) | true |
| `IOT-LAMP`, `IOT-LOCK`, `IOT-MOTION`, `IOT-TEMP`, `IOT-CAMERA`, `IOT-PLC`, `IOT-HMI` | host | `FastEthernet0` copper, or one `Wlan0` radio when the node has `wifi`; see [IoT and industrial devices](#iot-and-industrial-devices) | true |
| `PC`, `LAPTOP` | host | `FastEthernet0` copper | false |
| `SERVER` | server | `GigabitEthernet0` copper | false |
| `IP-PHONE` | host | `FastEthernet0` (toward the switch) and `FastEthernet1` (the PC behind it), copper | true |
| `HUB` | hub | `Ethernet0/1-8` copper, 10 Mb/s | false |
| `HUB-100` | hub | `FastEthernet0/1-8` copper, 100 Mb/s | false |
| `REPEATER` | hub | `Ethernet0/1-2` copper, 10 Mb/s | false |

- **Switch defaults.** The ports of a switch model are `dynamic auto` when nothing is configured on them (as on a real Catalyst 2960-class switch; one place to change it: `switchportDefault` in `engine/src/models.js`), the model runs CDP unless `cdp` is false, and a factory-fresh one starts with an explicit VLAN database (`"vlanDb": {}`: VLAN 1 and 1002-1005 only; `switchport access vlan N` and `switchport voice vlan N` create the VLAN they name, as a real switch does). A switch without a model keeps static access ports in VLAN 1, no DTP and no CDP unless asked, which is what the Linux-validated scenarios need.
- **IP phone (`"model": "IP-PHONE"`, teaching model, `engine/src/phone.js`).** A desk IP phone with an internal three-port switch: uplink `FastEthernet0`, PC port `FastEthernet1`, and the phone itself. The PC's frames pass through untouched and untagged. The phone's own frames go out the uplink tagged with its **voice VLAN**, which it learns from the switch's CDP (a switch access port with `voice` advertises it; before it has learned one the phone is untagged, and after 5 s without one it asks for an address untagged). It gets its address by DHCP (the engine's DHCP client) on the subinterface `FastEthernet0.<vlan>`, sends CDP itself (capabilities host and phone, so `show cdp neighbors` on the switch lists it) and drops frames tagged with any other VLAN. It takes no `ifaces` (the address is always DHCP; the spec check refuses them). For calls see the next item. No Linux equivalent, so not validated against Linux. Console: `show phone`, `call NUMBER`, `answer`, `decline`, `hangup`. Lab: `examples/voice-vlan`.
- **Call manager and calls (teaching model, `engine/src/telephony.js`, `phonecall.js`).** A router key `telephony`: `{"maxEphones": 2, "maxDn": 2, "sourceAddress": "10.0.20.1", "autoReg": true, "lines": {"1": "1001"}, "phones": {"1": {"mac": "02:50:..", "buttons": {"1": 1}}}}` (`lines` are the ephone-dns, `phones` the ephones; one line per phone). A DHCP pool's `option150` tells phones the manager's address. A phone registers over TCP port 2000, keeps the registration alive every 10 s (given up after 25 s of silence) and tries again by itself. Signalling is marked DSCP CS3 and 802.1p 3; the messages are our own, not real SCCP, and do not interoperate with anything. Voice goes straight between the phones as RTP over UDP ports 16384 and up, DSCP EF and 802.1p 5, **5 packets a second: a tenth of real G.711**, so a class-size network stays quick. Delay, jitter and loss shown after a call come from the packets that arrived. A connected call goes on if the manager stops. There is no sound and no priority queueing: the markings are carried and shown, not acted on. A phone's MAC address is the phone's own and is stored as `mac` on its node (IP phones only; unicast, no two alike; the PC port uses the next address), so that adding, renaming or removing devices does not change it. Studio and the CLI write it when a spec without one is opened, giving each phone the address it had before (the next in the order of the devices), and a new phone gets one of its own. To give a hand-copied phone a new address, delete its `mac` line. No Linux equivalent, so not validated against Linux. Script action: `{"do": "phone", "src": "PH1", "op": "call", "number": "1002"}` (`answer`, `decline`, `hangup`). Practice check: `{"type": "call", "from": "PH1", "to": "PH2"}`. Lab: `examples/net-19-ip-phones`.
- **Power over Ethernet (`engine/src/poe.js`).** `IP-PHONE`, `AP` and `LAP` need power. `"powerAdapter": false` on such a node means it runs on power from the cable; without the key, or with `true`, it has its own supply (so projects saved before this existed keep working). A device with no power is off: its links are down, it sends nothing, and spanning tree sees an unplugged port. On a PoE switch, `"poe": {"FastEthernet0/1": {"mode": "static", "max": 7000}}` sets a port: `mode` is `auto` (the default), `static` or `never`, and `max` is 4000 to 30000 milliwatts. Power classes are 2 (phone, 7 W), 3 (access point, 15.4 W) and 4 (lightweight access point, 30 W). Ports that already have power keep it; then static ports are served in port order, then auto ports in the order they asked. A port that cannot be served is refused and tried again when watts are free. A device plugged into a running switch gets power after 3 s. Reloading a PoE switch cuts power to its devices.
- **Ports.** Links and per-port keys (`vlans`, `blocked`, `stp`, `portSecurity`...) name the full port names; a link to a port the model does not have is an error that says what it has. On a router or host, `ifaces` may only name the model's ports (and VLAN subinterfaces of them, `GigabitEthernet0/0.10`). The model must match the node's `kind`.
- **notconnect.** A port with no cable is down, with no carrier: no frames leave it, an interface address on it has no connected route, and spanning tree treats it as `disabled`. Cable it and it comes up; STP then moves it through listening and learning.
- **Media** comes from the model (a fiber port needs a fiber cable, a serial port a serial cable). An explicit `media` still overrides it per port: the lab `switch-hardware` fits a copper module in an S24's SFP cage so a router, which has only copper ports, can use the uplink.
- **autoMdix** defaults to the model's: modern switches and routers sense the cable (`true`), PCs and servers do not (`false`), so a PC straight into a PC with a straight-through cable is the classic wrong-cable lesson. A node's own `autoMdix` wins either way.
- **Speed.** The ports' rated speed (Fast Ethernet 100, Gigabit 1000 Mbit/s) is shown by the CLI (`show interfaces status`: the slower end of a link) and the Studio; the engine does not limit a copper link to it (fiber does run at 1 Gbit/s, see above). Serial speed is the clock rate.
- **CLI.** `model` is fixed hardware, not configuration, so it has no command (and `cli/test/roundtrip.test.js` replays a model device onto a blank device of the same model). `show running-config` names it in a comment line (`! hardware model S24 (fixed ports; not a command)`), leaves out the empty blocks of ports nobody configured, and prints `mdix auto` / `no mdix auto` only when the device differs from its model's default. The CLI accepts `fa0/1`, `Gi0/1`, `g1/0/24`, `s0/1/0` for the full names, and `interface range fa0/1 - 12`; `show interfaces status` lists every port.
- **Not covered:** Linux validators and the Linux/FRR/OpenWrt renderers do not support model port names (they contain `/`; Linux interface names cannot).

## Hubs and half duplex

**Teaching model (`engine/src/duplex.js`).** A node of kind `hub` repeats every frame out of every other port. It has no addresses, MAC table, settings or console, and it needs a `model`. A cable with a hub on it, or with an end set to `duplex: "half"`, is half duplex; a port left on auto opposite a hub comes up half duplex.

- Only half-duplex cables take time to carry a frame (its length at the port's speed). Everything else behaves as before.
- All ports of one hub, and the cables to them, are one collision domain. A station that hears another one waits. Two that start within the same 512 bit times collide, send a jam signal, back off and try again, up to 16 times. The backoff is worked out from the MAC address and attempt number, so a run repeats exactly.
- A collision seen after the first 512 bit times is a late collision: the frame is not sent again.
- When the ends of a cable disagree, the full-duplex end sends without listening. The half-duplex end counts collisions and late collisions, the full-duplex end counts CRC errors and runts, and frames are lost. A single ping still works.
- `show interfaces` names half duplex and prints the counts; `clear counters` resets them.
- Hubs joined in a loop repeat a frame forever. Spanning tree on a switch with two ports into one hub blocks the higher port.

Linux has no half duplex or collisions, so none of those are compared with it. Forwarding through a hub is compared with a Linux bridge that forgets every address at once (`validate/hub`).

## Wireless

Use a host with model `AP` for an access point, or add `wlan` to a generic host. Specify `wlan: {ssid, channel, security, hidden?, vlan?}`. An SSID is 1 to 32 UTF-8 bytes. Channels are 1 through 11, 36, 40, 44 and 48. Security is `"open"` or `{"wpa2psk": "passphrase"}` with 8 to 63 printable ASCII characters. A hidden network leaves its name out of beacons and responds to a probe for its exact SSID.

The AP bridges traffic through `Ethernet0`. A generic AP can use its first cabled Ethernet interface when `Ethernet0` is uncabled. With `wlan.vlan` (1 through 4094), the AP tags traffic sent to the wire and accepts frames tagged with that VLAN. Use `shutdown: ["Wlan0"]` to turn the radio off.

Use a server with model `WLC` for a wireless LAN controller. Set its IPv4 address on `GigabitEthernet0`. Configure `wlc: {wlans: {"1": {ssid, security, vlan?, hidden?, enabled?}}}` with IDs from 1 to 16. SSID, VLAN, and hidden use the same values as on an access point. Managed WLANs also accept `security: "enterprise"`. WLANs are enabled by default. An empty WLAN list is valid.

Use a host with model `LAP` for a lightweight access point. Set its IPv4 address on `Ethernet0`, either statically or with DHCP, and set `controller` to the WLC's IPv4 address. The same `range` and `pos` settings apply as on an AP. A joined LAP serves the controller's enabled WLANs on channel 6 with one BSSID per WLAN. It bridges each WLAN to its configured VLAN on Ethernet0. Leave VLAN unset for untagged traffic.

A host with model `WPC` or `WLAPTOP` has a `Wlan0` interface. A generic host gains the interface when it has `wifi`. Set `wifi: {ssid, psk?}` to select a network or `wifi: {}` to leave the station unconfigured. Set `ifaces.Wlan0` to `"dhcp"` or a static address to use IPv4.

### Logins checked by a server

A method list is tried in order. The next method is used only when one cannot answer (no server replies, the key is wrong, or there is nothing to check against); a refusal is final. Without a `default` list, `aaa new-model` makes remote lines use local accounts and lets the console straight in. `management.console` and `management.vty` take `authList` and `execList` to name another list. A server device holds `services.radius` and `services.tacacs`, each `{clients: {address: key}, users: {name: password}, privilege: {name: 15}}`. RADIUS listens on UDP 1812 and 1813, TACACS+ on TCP 49.

Wired 802.1X: a switch takes `dot1x: {system: true, ports: {p1: {...}}}` with, per access port, `control` (`auto`, `force-authorized`, `force-unauthorized`), `pae: "authenticator"`, `mab: true`, `hostMode` (`single-host`, `multi-host`, `multi-domain`), `violation` (`shutdown`, `restrict`, `protect`), `reauth`, `reauthPeriod`, `txPeriod`, `quiet`, `guestVlan`, `authFailVlan`, `criticalVlan` and `serverAlive`. It also needs `management.aaa.dot1x: {default: ["radius"]}`, a RADIUS server in `management.radius` and an address to reach it from. A PC or phone takes `supplicant: {username, password}`. A server's `services.radius` may add `vlan: {user: "20"}` (number or VLAN name) and `voice: {user: true}`. A device without a supplicant is checked with its MAC address as twelve hex digits, used as both name and password.

For WPA2-Enterprise, set `wlc.radius: {address, secret}` on the controller. Set `services.radius: {clients, users}` on the server. The clients map pairs each controller IPv4 address with its shared secret. The users map pairs usernames with their passwords. On a station, set `wifi: {ssid, enterprise: {username, password}}`. The controller uses UDP 1812 and must be able to reach the RADIUS server from its management interface. Use lab credentials in these fields. They are saved in the project.

In Studio, the controller's **Wireless** tab manages WLANs and the RADIUS target. The **Controller** tab on a lightweight AP configures its controller address. Configure accounts and client secrets on the server's **Services → RADIUS** page. The equivalent CLI commands are `wlan ID security wpa2-enterprise`, `wlc radius ADDRESS secret SECRET`, `radius client ADDRESS secret SECRET`, `radius user USER password PASSWORD`, and `wifi ssid NAME username USER password PASSWORD`.

Distances are in metres. Set `layout` at the top level with node names mapped to `{x, y}`, or set a node's `pos: [x, y]`. A device without coordinates starts at the origin. In Studio, moving a device sets its position from the map. The AP has a default `range` of 40 m. A station may set its own `range` to limit the connection further.

### 802.11 standards, signal and walls

**Teaching model** (`engine/src/radio.js`). `wlan.standard` and `wifi.standard` are `802.11a`, `b`, `g`, `n`, `ac`, `ax` or `be`; `wlan.width` is 20, 40, 80 or 160 MHz as the standard and band allow. A network that names no standard behaves as before. When one is named:

- the link uses the newest standard both ends speak in the channel's band (a client that names none speaks whatever the access point runs);
- the signal is 20 dBm transmit power less the ITU-R P.1238 office path loss for the distance and frequency, less walls;
- the speed is the fastest rate whose IEEE 802.11 minimum sensitivity the signal reaches, for one spatial stream; each doubling of width needs 3 dB more;
- access points on the same or overlapping channels share the air (at 2.4 GHz channels closer than five apart overlap).

A wall takes `loss` dB (default 10, chosen for teaching) at each side the signal crosses. `show wlan` and `show wlan clients` print the standard, band, width, signal and speed; a practice check of kind `wifi` (`device`, `rate?`, `alone?`) and one of kind `speed` (`from`, `to`, `down`) test them.

## Actions

A JSON array. Each action starts from a cold network (ARP caches and switch MAC tables flushed), so its
frame counts don't depend on the order of actions — the same rule the Linux validators use.

| `do` | Required | Optional |
|---|---|---|
| `ping` | `src`, `dst` | `ttl` (64), `timeout` s (2). `dst` may be a host name: the client asks its name server first (a real DNS query on UDP 53), and the result adds `name`, `address` and `server`; a failed lookup is the result (`error`). `traceroute` and `tcp` take names the same way. |
| `traceroute` | `src`, `dst` | `maxHops` (8) |
| `dns` | `src`, `name` | `server` (default: the client's own name server) | One DNS query on UDP 53; returns `{ok, from, answer}`. `type` asks for `A` (default), `AAAA`, `CNAME`, `MX`, `NS`, `PTR` or `TXT`. |
| `nslookup` | `src`, `name` | `server` | A lookup result `{ok, name, address, server, error}`; without `server` it asks the client's name servers (`nameServer`, then DHCP's). Unknown names and a missing name server are reported, not guessed. `type` asks for one record type and adds `records`; an address as `name` asks for its PTR record. |
| `reload` | `src` | Flaps the device's connected cables for one simulated second and boots the saved configuration. `current: true` reboots the configuration already applied by Studio. |
| `management` | `src`, IPv4 `dst`, `protocol` (`ssh` or `telnet`), `stage` (`probe` or `authenticate`) | Authenticated actions take a `username` for local login. Telnet uses `sealed`, the typed password in the reversible saved form (the packets on the cable still carry it readable); files with `password` still run. SSH uses `digest` and the typed password's `length`. `readyAt` is the simulated time to wait until before connecting. |
| `tcp` | `src`, `dst`, `port` | `http` (a path like `"/"`: send a GET for it instead of `size` bytes, read until the server closes; the result has `status` and `bytes` of body), `size` (bytes to send, default 100, maximum 1,482,752 per write), `timeout` s. Opens a connection, sends the data, closes. The result is `ok` or `error` (`refused`, `timeout`) plus the `wire` list of segments the client sent and received. Set `flights: true` to count outgoing data segments in bursts separated by more than 10 ms. With `discard: true`, `size2` adds a second write after `gap` seconds (default 0.5), `pause` waits after the last write before closing, and `cwnd: true` reports `cwnd` and `ssthresh` in segments at close (2147483647 means no threshold yet). The sender starts with ten segments and respects the receiver’s smaller limit. Each segment acknowledged adds one until the threshold, then a full window of acknowledgments adds one. Fast recovery halves the window. A timeout restarts at one. TCP measures the round trip from the handshake and later acknowledgments, also those of resent segments. It waits for the smoothed round trip plus a margin of at least 200 ms before resending. Each timeout doubles the wait, up to 120 seconds. |
| `ftp` | `src`, `dst`, `mode`, `user`, `password`, `operation` | Use `active` or `passive`. Operations are `ls`, `get` and `put`. Use `name` for a file transfer. For uploads, supply `file` or use a file previously downloaded to the PC under that name. |
| `mailSend` | `src`, `dst`, `from`, `to`, `subject`, `body` | Deliver one message to a mailbox on the destination SMTP server. |
| `mailReceive` | `src`, `dst`, `user`, `password` | Retrieve the messages in one mailbox. Returns an array of messages with sender, subject and body. |
| `ntp` | `src`, `dst` | `version` (default 4), `timeout` | One NTP client query to UDP 123 on `dst`; returns `{ok, from, stratum, version, received}` (`received` is what each server logged for this query: `vn=4 mode=3 len=48`). |
| `syslog` | `src`, `dst`, `message` | `tag` (default `user`), `facility` (default `user`), `severity` (default `notice`), `settle` s. Sends one RFC 3164 datagram to UDP 514 and returns `received`: the messages the destination's syslog service stored. Text: `<PRI>Mmm dd hh:mm:ss HOST TAG: MESSAGE` (the engine's clock is a fixed day). Validated against util-linux `logger` in `validate/services/`. |
| `udp` | `src`, `dst`, `port` | |
| `scan` | `src`, `dst` | `ports` (a list like `"22,80,1000-1024"`, at most 4096 ports; default `"1-1024"`), `timeout` s (3). A TCP connect scan: tries to open a connection to every port at once and returns `{open, closed, filtered, results: [{port, state}]}`. Open: the connection was accepted (and is closed again); closed: the host refused it; filtered: no answer in time, or an ICMP error that is not a refusal. The Desktop port scanner and the CLI `portscan` run it. |
| `udpBurst` | `src`, `dst`, `port`, `count`, `size` | sends `count` UDP datagrams of `size` bytes back to back, to load a shaped link |
| `udpMix` | `src`, `dst`, `sends` | sends several lots of datagrams back to back, each lot `{port, count, size, dscp?}`; `received` lists them as `port/size/dscp` in the order they reached `dst` (quality of service) |
| `dropOnce` | `cable`, `dataSegment` | arms one lost segment: the `dataSegment`-th TCP segment with payload leaving `cable` (`"C:eth0"`) reaches the far end of the cable and is lost there; ARP, SYN, ACK and FIN do not count; use before a `tcp` action to make fast retransmit visible |
| `dropSynAck` | `cable` | every TCP SYN+ACK leaving `cable` from now on is lost at the far end of the cable, so the handshake is never finished; use before a `tcp` action with a long `settle` to see the retransmissions |
| `wait` | `seconds` | Pauses simulated time, so MAC entries age. Actions flush caches first unless `"keepCaches": true`; put it on the actions around a `wait`. |
| `macTable` | `switch` | The switch's MAC table now: `{vlan, mac, port, age}` per entry. |
| `dhcp` | `src` | `iface` (default: the first interface marked `"dhcp"`), `tries` (3), `interval` (1 s). Runs a DHCP client (like `udhcpc -n -q`); the result is the address, server and lease. A run that scripts `dhcp` actions starts no client on its own (the validators compare these exchanges with Linux frame for frame); a run with none starts every interface in DHCP mode by itself and lets it get its lease first. |
| `dhcpRenew`, `dhcpRelease` | `src` | `iface` | `ipconfig /renew` and `/release`: renew the lease with its server (or ask for one when there is none); or send RELEASE and drop the address. Teaching model, not compared with Linux. |
| `dhcpClear` | `src` | `ip` | `clear ip dhcp binding`: the server forgets its bindings (all, or the one for `ip`). |
| `igmpJoin`, `igmpLeave` | `src`, `group` | `iface` | A PC or server joins or leaves a multicast group and sends the report or leave. |
| `multicast` | `src`, `group`, `port` | `iface`, `count` (1), `size` | Sends UDP datagrams to a group (TTL 1) and returns `sent`. |
| `igmpSnooping` | `switch` | | The switch's snooping table: per VLAN the querier, router ports and each group's ports. |

Every action also takes `at` (seconds of network time at which it starts, at least 0: the network runs until then first. Without `at` an action starts where the previous one ended. In Studio a lab opens cold, at t = 0: the first action without `at` starts once the network has had time to settle, each later one after the previous ends, and an action with `at` starts at that time whatever the others are doing), `settle` (seconds to let frames in flight land after the answer, default 1; 0 for `wait` and `macTable`) and `keepCaches` (true: do not flush ARP caches and MAC tables before this action).
Features add action types with `registerAction(name, {required, run})`.

## Result (`openpacketrouter.result/1`)

```json
{"format": "openpacketrouter.result/1", "spec": "Two LANs", "specVersion": 1,
 "actions": [{"action": {...}, "result": {"ok": true, "from": "10.1.0.53", "rtt_ms": 8},
              "frames": {"PC1:eth0>SW1:p2": 2, ...},
              "trace": [{"t": 0, "node": "PC1", "event": "arp-request", "detail": "who has 10.0.0.1? (try 1)"}, ...]}]}
```

- `frames`: frames sent on each cable direction during the action (`"A:if>B:if": n`). This is what the
  validators compare against Linux.
- `trace` (with `--trace`): every decision, in plain English, with simulated time in seconds.

`engine/tools/run_spec.mjs` prints the bare `actions` array (no envelope); the Python validators read it.

## Stability

Version 1 is stable: new optional keys and action types may be added; nothing is renamed or removed and no
default changes without bumping `version` (and `format`).

### Port security and err-disable (switch)

`staticMacs` is a switch's list of fixed MAC table entries, `[{mac, vlan, port}]` (`mac address-table static`): they never age, move or clear.

`portSecurity` is `{port: {max, violation, enabled?, sticky?, agingTime? (minutes), agingType?, agingStatic?, addresses?, stickyAddresses?}}`: `violation` is `protect`, `restrict` or `shutdown`;
`enabled: false` keeps the settings but limits nothing; `addresses` are fixed secure MACs, `sticky: true` keeps learned addresses and `stickyAddresses`
lists the ones already kept; fixed and sticky addresses together may not exceed `max`. `errdisable` is `{recovery: [cause...], interval: seconds}`
(causes include `psecure-violation` and `storm-control`, listed in `docs/errdisable.md`; interval 30 to 86400, default 300): a listed cause brings its port back by itself. See `docs/errdisable.md`.


## HTTPS

`service tcp-https 443` serves a server's pages over a teaching model of TLS 1.2. A capture shows the order of the exchange: Client Hello (with the
name asked for), Server Hello and the certificate (with the server's name), the key exchange, Change Cipher Spec and Finished from both ends, then
Application Data that shows neither the request nor the page. A capture of HTTP on the same server shows both.

**This is not encryption.** The stream that hides the data is made from numbers sent in the clear, nothing is authenticated, certificates are not
checked (there is no warning for a wrong name), and the exported capture cannot be decrypted by a capture tool. The load balancer, the web filter
and the web proxy carry plain HTTP only: the CLI will not combine a load balancer with HTTPS, and a project file that does both answers HTTPS
with a page saying so. Not compared with a real server.

## TFTP and flash files

On a host or server, set `services.tftp.files` to a map from file name to contents. A string holds UTF-8 text, `{"size": 1536}` holds 1,536 zero bytes, and `{"hex": "ff00"}` holds two binary bytes. Set `services.tftp.enabled` to `false` to stop serving files while keeping them. Names may use letters, digits, dots, underscores and hyphens. The service uses octet mode and accepts uploads under new names.

A router or switch can store the same file map under `flash`. Omit the key for the default practice image, or use an empty map for empty flash. Studio saves this map in the project alongside `startupConfig`. Use `dir flash:`, `copy`, and `delete flash:NAME` to work with it. Saving or restoring device settings leaves flash contents in place.

## IoT and industrial devices

Hosts with one job each. They take `ifaces`, `gw` and `wifi` like any host. What a device is doing (on, locked, movement, degrees) belongs to the running network and is not saved; as on real equipment, a lock stays as it was through a loss of power, a temperature reading stays, and a PLC keeps its inputs and holding registers (its outputs start off).

| Key | Where | Value |
|---|---|---|
| `iot` | lamp, lock, motion and temperature sensor, camera | `{"broker": "10.0.0.10", "username": "lamp", "password": "secret", "topic": "home/lamp1"}`, all optional. Without `broker` the device reports to nobody. `topic` is `home/` and the name in small letters when absent |
| `iot` | `IOT-HMI` | `{"plc": "10.0.0.30"}` |
| `services.mqtt` | server, router | `{"users": {"lamp": "secret"}, "rules": [{"topic": "home/motion1/state", "is": "=", "value": "on", "send": "on", "to": "home/lamp1/set"}]}`; `{}` is a broker that lets everyone in. `is` is `=`, `!=`, `<`, `<=`, `>` or `>=`; at most 50 rules; user names, passwords, `value` and `send` are one word |

**MQTT 3.1.1** on TCP port 1883: CONNECT with user name, password and will, CONNACK, PUBLISH at QoS 0 and 1, SUBSCRIBE with `+` and `#`, retained messages, keepalive and DISCONNECT. No QoS 2, saved sessions or TLS. A payload is at most 1024 bytes. A device publishes its state (retained) on `<topic>/state`, `online` on `<topic>/status` with the last will `offline`, and a lamp, lock or camera obeys `<topic>/set` (`on`, `off`, `toggle`, `lock`, `unlock`). The rules are the broker's own addition, standing in for a home automation controller. Compared with mosquitto in [validate/mqtt](../validate/mqtt/README.md).

**Modbus TCP** on port 502: the PLC has four inputs, four outputs (coils) and four holding registers, numbered from 0, and offers functions 1, 2, 3, 5, 6 and 16 with exceptions 1, 2 and 3. Like the real protocol it has no sign-in. Compared with libmodbus and pymodbus in [validate/modbus](../validate/modbus/README.md).

Actions: `{"do": "device", "src": "Lamp1", "command": "on"}` (or `"motion": true`, `"temperature": 30`, `"input": 0, "value": true`, or from a panel `"write": {"table": "coils", "address": 0, "value": 1}`); `{"do": "mqttPublish", "src": "PC1", "broker": "10.0.0.10", "topic": "home/lamp1/set", "message": "on", "qos": 1, "retain": false, "username": "u", "password": "p"}`; `{"do": "mqttSubscribe", "src": "PC1", "broker": "10.0.0.10", "topics": ["home/#"], "count": 1, "seconds": 5}`; `{"do": "modbus", "src": "PC1", "dst": "10.0.0.30", "op": "read", "table": "registers", "address": 0, "count": 4}` (`"op": "write"` takes `values`).

Practice checks: `{"type": "device", "device": "Lamp1", "state": "on", "trigger": "Motion1", "event": "motion"}` and `{"type": "topic", "device": "SRV1", "topic": "home/motion1/state", "value": "on"}`; that a device cannot reach another is a `ping` or `connect` check with `"reach": false` (`"refusal": true` on a `connect` check counts a refused connection as reached, so that nothing may get through). Labs: `examples/net-24-iot`, `examples/net-25-plant-network`.

## Host firewall, load balancer, web filter and web proxy

Studio and the CLI write these keys under `services`. The commands work in configuration mode and at a PC's command prompt, `no` removes a setting, and `show firewall`, `show balancer`, `show webfilter` and `show proxy` report what is running.

| Key | Where | Value |
|---|---|---|
| `services.hostFirewall` | host, server | `{"enabled": true, "incoming": "block", "rules": [{"action": "allow", "direction": "in", "protocol": "tcp", "port": 80, "remote": "10.0.0.1"}]}` |
| `services.balancer` | server | `{"pool": ["10.0.0.3", "10.0.0.4"], "method": "round", "sticky": false}` |
| `services.filter` | server | `{"sites": ["example.com"], "categories": {"games": ["play.example.org"]}, "blocked": ["games"], "start": "08:00", "end": "15:00"}` |
| `services.webProxy` | host, server | `"10.0.0.5"` |

**Host firewall.** Off unless `enabled` is true. Rules are read in order and the first match decides. `protocol` is `tcp`, `udp` or `icmp` (leave it out for any), `port` is the destination port, `remote` is the other computer (the sender of incoming traffic, the destination of outgoing), and `direction` is `in` (the default) or `out`. With no match, incoming traffic takes `incoming` (`allow` unless set) and outgoing traffic passes. Replies of a connection it let through, and the ICMP errors about its packets, pass without a rule; a connection is remembered for an hour (TCP) or two minutes (UDP and ICMP) after its last packet. Only IPv4 is filtered: IPv6 passes. Addresses from DHCP still arrive.

**Load balancer.** The server's own address is the address clients use, on TCP port 80. It answers each client on one connection and fetches the page from a web server on a second, so the web servers see the balancer's address, not the client's. Every five seconds it fetches `/` from each server; one that does not answer is down until it does. Any answer counts, an error page such as 404 too, and the status shows what the last test got. A balancer needs port 80 to itself, and a web filter port 8080. `method` is `round` (in turn, the default) or `least` (fewest requests in progress). `sticky` keeps a client on its server while that server is up. It is a service of a server, not a separate device, because it needs only what a server already has.

**Web filter and proxy.** `services.filter` starts a web proxy on TCP port 8080; `{}` blocks nothing. A listed site also blocks the names under it. `categories` are your own lists and `blocked` names those in force. With `start` and `end` it blocks only between those times of the server's clock (`clock set`), and may run over midnight; a simulation starts at 00:00. A computer with `services.webProxy` sends its web requests to port 8080 of that address, and the proxy looks up the site's name with its own DNS server. It answers a blocked request with status 403 and a page that names the site and the reason, and keeps the last 200 requests.

**What a filter cannot see.** A filter goes by the name in the request, so a site reached by its address is not matched by its name, and a computer without the proxy setting goes past the filter altogether. The filter does not carry HTTPS, and a computer with the proxy setting refuses `https://` addresses. On a real network a filter sees only the name of an HTTPS site, not the pages or their contents, unless the computers are set up to let it decrypt the traffic.

These are teaching models, not compared with real products.
