# @openpacketrouter/cli

A free, open command line for routers and switches. It behaves the way people who learned on industry gear
expect — modes, prompts, abbreviations, `?` help, Tab completion — and it is built for automation:
every `show` command takes `| json`, and `show running-config` prints commands that rebuild the device.

It is a library first. The commands live in data files, edit an OpenConfig-shaped configuration model, and a
*backend* applies that model somewhere: the OpenPacketRouter engine today, and Linux, FRRouting and OpenWrt
next. Another simulator or router can embed it by writing one backend. Design: [docs/cli-design.md](../docs/cli-design.md).
No dependencies, plain ES modules, Node 22+ or any current browser. License: Apache-2.0.

## Try it

```bash
node cli/bin/opr-cli.mjs examples/routed-lan-dns/spec.json R1          # a console on R1 (? for help, Tab, exit)
```

```text
R1>enable
R1#show ip route
Legend: C = connected network, S = static route

C  10.0.0.0/24 on eth0 (directly connected)
C  10.1.0.0/24 on eth1 (directly connected)
R1#configure terminal
R1(config)#ip route 10.9.0.0/16 10.1.0.53
R1(config)#end
R1#show ip route | json
[{"prefix": "10.0.0.0/24", "protocol": "connected", "interface": "eth0"}, …]
R1#ping 10.1.0.53 repeat 1
Reply from 10.1.0.53: time 8 ms
ping 10.1.0.53: 1 sent, 1 answered (100% success)
```

For scripts:

```bash
node cli/bin/opr-cli.mjs lab.json SW1 -c enable -c "show vlan brief | json"         # print each command and its output
node cli/bin/opr-cli.mjs lab.json SW1 --json -c enable -c "show spanning-tree"     # one JSON array
printf 'enable\nconf t\ninterface p3\nswitchport access vlan 20\nend\nwrite\n' | node cli/bin/opr-cli.mjs lab.json SW1
node cli/bin/opr-cli.mjs lab.json --check                                           # practice checks (exit 1: some not done)
node cli/bin/opr-cli.mjs lab.json R1 --render linux                                # the same config as iproute2 commands
node cli/bin/opr-cli.mjs lab.json R1 --render linux --lab-parity                   # plus what makes Linux's frames match the engine's
```

`write`, `write memory`, and `copy running-config startup-config` save the selected device's startup
configuration. The terminal CLI writes the updated spec back to the file. Exit code 1 means a
command was refused or a sign-in was left incomplete.

In a script, supply each answer as the next `-c` argument or stdin line. For example, a console
using `login local` followed by privileged-mode authentication can be driven with:

```bash
node cli/bin/opr-cli.mjs lab.json R1 --json \
  -c student -c "$CONSOLE_PASSWORD" -c enable -c "$ENABLE_SECRET" -c 'show users'
```

Password replies are omitted from the transcript and session history. In JSON output a password
reply has `"command": null`. For scripts where process arguments are visible to other users,
supply replies on stdin.

## Commands

| Mode | Prompt | Commands |
|---|---|---|
| user | `R1>` | `enable`, `show …` (not the configuration), `ping`, `traceroute`, `exit` |
| privileged | `R1#` | every `show` (`running-config`, `running-config openconfig`, `version`, `interfaces [IFNAME]`, `interfaces status` (one line per port: connected, notconnect, disabled or err-disabled, VLAN, speed, type), `ip interface brief`, `ip route`, `arp`, `ip dhcp binding`, `mac address-table`, `spanning-tree`, `vlan brief`), `configure terminal`, `write`, `ping`, `traceroute` (both take `| json`; a switch needs SVIs), `disable` |
| config | `R1(config)#` | `hostname`, `interface IFNAME`, `ip route PREFIX NEXTHOP` (or `NETWORK MASK NEXTHOP`), `ip default-gateway`, `spanning-tree` and its `priority / hello-time / max-age / forward-time / bridge-address`, `ip dns server`, `ip host NAME ADDRESS`, `ip dhcp pool NAME`, `service tcp-echo PORT` |
| interface | `R1(config-if)#` | (`interface range fa0/1 - 12` makes the next commands apply to every port of the range: `R1(config-if-range)#`) `ip address A.B.C.D/M` (or `A.B.C.D MASK`, or `dhcp`), `shutdown`, `description`, `ip helper-address`, `shape rate R burst B limit L`, `switchport mode access/trunk`, `switchport access vlan N`, `switchport trunk allowed vlan LIST`, `switchport trunk native vlan N`, `spanning-tree cost / port-priority` |
| line | `R1(config-line)#` | `line console 0` or `line vty 0 4` / `line vty 0 15` selects a group. Set `password`, `login`, `login local`, `exec-timeout`, and `logging synchronous`. VTY lines also take `transport input` and `access-class`. |
| cables | `R1(config-if)#` / `R1(config)#` | `media copper/fiber/serial`, `clock rate BPS`, `encapsulation hdlc/ppp` (interface); `mdix auto` (whole device). A teaching model: see docs/spec-format.md |
| DHCP pool | `R1(config-dhcp)#` | `range FIRST LAST`, `default-router`, `dns-server`, `lease SECONDS`, `netmask` (for a relayed network's pool) |

Inter-VLAN routing: `interface eth0.10` on a router makes an 802.1Q subinterface (the number is the VLAN), and `interface vlan10` on a VLAN-aware switch makes an SVI (a Layer 3 switch; it then also takes `ip route`, `show ip route` and `show arp`). `show vlan brief` lists each SVI beside its VLAN. See `examples/intervlan-roas` and `examples/l3-switch`.

`no …` undoes each setting. In any configuration mode, `do <command>` runs a privileged command; a config-mode
command typed in a sub-mode runs there and leaves the sub-mode. Which commands exist depends on the device:
switching commands on switches, IP commands on routers, hosts and servers. The full reference (every command, examples, `| json` shapes) is
[docs/cli-reference.md](../docs/cli-reference.md), generated by `node cli/tools/gen-reference.mjs`. Routing commands follow FRRouting's style; switching commands the common industry style.

### Classic configuration

- Under `router ospf`, `network 10.1.2.0 0.0.0.255 area 0` selects interfaces by their IPv4 addresses.
  The wildcard must be the inverse of a contiguous mask. `default-information originate` advertises an
  installed default. Add `always` to advertise without one. `auto-cost reference-bandwidth 1000`
  divides the reference rate by the local port rate in Mb/s and rounds to the nearest whole number
  between 1 and 65535. An explicit `ospf cost` takes priority.
  Ethernet auto uses 1000 Mb/s for OSPF. A serial interface uses the line clock, with 1.544 Mb/s when
  the clock is unavailable. Without a reference setting the default cost is 10.
- Under `router rip`, `network 10.0.0.0` selects the class A major network (`10.0.0.0/8`). Version 2
  is the default and carries subnet masks. Use `version 1` for broadcasts and classful route inference.
  RIPv1 always summarizes at major-network boundaries. RIPv2 accepts `no auto-summary` and refuses
  `auto-summary`. Use `show ip ospf` and `show ip protocols` to inspect the routing processes.
- `access-list 10 permit 10.1.2.0 0.0.0.255` creates a standard list. Numbers 100–199 take extended
  IPv4 rules for IP, ICMP, TCP or UDP. Use `any`, `host ADDRESS`, or `ADDRESS WILDCARD` at either
  end. TCP and UDP support numeric `eq`, `gt`, `lt`, and inclusive `range` matches after either
  endpoint. `access-list NUMBER remark TEXT` adds a note. Bind with `ip access-group NUMBER in|out`.
- `ip dhcp excluded-address LOW [HIGH]` reserves addresses across local and relayed pools. In a pool,
  `network ADDRESS MASK` sets the range from the first to the last usable address. Configure the
  interface for the first pool with the same subnet and mask.
- `ip nat inside source list ACL interface IFNAME overload` translates permitted flows that leave
  the named outside interface. Apply `ip nat inside` and `ip nat outside` to the relevant ports.
  The engine supports one dynamic overload rule. NAT address pools are unavailable.
- `ip route NETWORK MASK IFNAME` treats destinations in the prefix as directly attached on the exit
  interface. With a next hop, use `ip route NETWORK MASK NEXTHOP DISTANCE` for a backup route.
  The most specific prefix wins, followed by the lowest administrative distance among candidates
  for that prefix. Connected routes use 0, ordinary statics 1, OSPF 110 and RIP 120.
- On switches, edit allowed VLANs with `switchport trunk allowed vlan LIST` or `add LIST`,
  `remove LIST`, `all` and `none`. `none` prunes every VLAN, including a configured native VLAN.
  Use `show interfaces trunk` and `show interfaces switchport [IFNAME]` to inspect port settings.
  `switchport mode dynamic auto|desirable` uses DTP to negotiate trunking with the neighbour. The teaching model
  supports 802.1Q trunking only. On an access or trunk port, `switchport nonegotiate` stops DTP. Use `show dtp`
  to see what each port heard.
  A hardware-model switch starts with every port dynamic auto. `switchport voice vlan N` adds a voice VLAN to an access port.
  `no vlan N` leaves the ports that use it assigned but inactive (nothing forwards until the VLAN is created again);
  `state suspend` and `shutdown` inside `vlan N` stop a VLAN without deleting it.
- `vtp mode server|client|transparent|off`, `vtp domain`, `vtp password`, `vtp version 1|2` share VLANs over trunks
  (teaching model, see [switch routing](../docs/switch-routing.md#sharing-vlans-with-vtp)); `show vtp status`,
  `show vtp counters`, `show vtp password`. Version 3 and pruning are not simulated.
- `cdp run` (a hardware-model device runs it from the start), `cdp timer`, `cdp holdtime`, `no cdp enable` per interface;
  `show cdp neighbors [detail]`, `show cdp interface`, `show cdp traffic`, `clear cdp table`.
  The CDP teaching model runs on Ethernet interfaces.
  `no ip routing` stops IPv4 forwarding between SVIs. `ip routing` restores it.
  Physical switch ports stay in the bridge, so `no switchport` reports that routed ports are unavailable.
- On Ethernet ports, `speed` and `duplex` set a teaching model. Auto speed uses the peer's selected
  rate or 1000 Mb/s when both ends are auto. Two explicit speeds use the lower of the two.
  Auto duplex means full duplex. `show interfaces` warns on an active link with different duplex
  modes at its ends. Frame delivery and timing are independent of these settings.
- `ip address ADDRESS MASK secondary` gives a router or Layer 3 switch interface a further address, and
  `no ip address ADDRESS MASK secondary` takes it away. `no ip address` removes every address;
  `no ip address ADDRESS MASK` cannot remove the first one while further ones remain. See [further addresses](../docs/spec-format.md#further-addresses).

## Device management

Use `show startup-config` to inspect what will load at boot. Use `reload` to test the saved
configuration, including console sign-in. From exec mode, use `telnet ADDRESS` or
`ssh -l USER ADDRESS` to open another device's CLI in the same console. Use `exit` to return.
See the [device security lab](../docs/labs/device-security.md) for a complete exercise.

## Live console: logging and debug

Console `ping` sends five requests on routers and switches and four on hosts and servers. Set `repeat 1` for one request and the single-result JSON format. Scripted ping actions still send one request.

At a terminal a `ping` or `traceroute` runs on that clock and holds the console, as on a real router: each reply line appears when its answer arrives, typed keys are ignored, and the prompt returns when it ends. Press Ctrl-Shift-6 (Ctrl-^) to abort it: the remaining probes are cancelled and the partial result is printed (in Studio the probe in flight is also removed from the actions list). (Piped and `-c` runs are unchanged.)

At a terminal the network runs in real time while you type (`--speed 10` for ten times faster, `--no-clock` to keep it still between
commands, as `-c` and piped runs do), and a router or switch prints its event messages on the screen as they happen:

```text
R1(config-if)#shutdown
00:01:11.880: %LINK-5-CHANGED: Interface eth0 is now administratively down
00:01:11.880: %OSPF-5-ADJCHG: Neighbor 2.2.2.2 (10.12.0.2) on eth0 went from Full to Down: the interface or the neighbor went away
```

`logging console [LEVEL]`, `no logging console`, `logging buffered [SIZE] [LEVEL]`, `logging host A.B.C.D`, `logging trap LEVEL`,
`service timestamps log uptime|datetime`, `show logging`, `clear logging`, `terminal monitor`, and `logging synchronous` under `line console 0`
(the prompt and what you typed are drawn again after a message). `debug ip icmp|packet|ospf adj|ospf events|rip|dhcp server events`,
`debug spanning-tree events` (switches), `debug arp`, `undebug all`, `show debugging`. Teaching model: message identifiers follow the usual
`%FACILITY-SEVERITY-MNEMONIC` convention, the texts are ours.

## Embed it

```js
import {createSession} from "./cli/src/index.js";
import {engineBackend} from "./cli/src/backends/engine.js";

const backend = engineBackend(spec);                     // or engineBackend({spec: () => mine, setSpec, cut, setCut, run, state})
const s = createSession(backend, "R1");
s.prompt();                                              // "R1>"
s.exec("enable");                                        // {output, changed: null | "spec" | "actions", json?}
s.help("show ip ?");                                     // what can come next, with help
s.complete("sh ip ro");                                  // {line: "sh ip route ", options: ["route"]}
```

`changed` tells a front end what to redraw: `"spec"` after a configuration change, `"actions"` after `ping` or
`traceroute`. Every configuration command is all-or-nothing: if the backend refuses the new configuration (the
engine's spec validator finds a problem the spec did not have before), the old one stays and the reason is
printed. Settings the spec cannot hold yet (a DHCP pool before its range, an interface with no address) stay
visible in `show running-config` until the spec is changed from elsewhere.

## Add a command

1. Add a definition to a file in `commands/` (or a new file, listed in `commands/index.js`):
   ```json
   {"modes": ["config"], "kinds": ["router"], "syntax": "ip route PREFIX NEXTHOP",
    "args": {"PREFIX": "ipv4-prefix", "NEXTHOP": "ipv4-address"},
    "help": {"ip": "IPv4 settings", "route": "Add a static route"}, "handler": "static.add"}
   ```
   Lower-case words are keywords, UPPER-CASE words are typed arguments (types in `src/types.js`). `enter` moves
   to a sub-mode. A handler name may carry a parameter: `"stp.set:hello-time"`.
2. Write the handler in `src/handlers.js` (it edits a copy of the model) or, for a show, in `src/show.js`
   (it returns `{text, json}`).
3. Print it in `src/render.js` so `show running-config` includes it, and map it in the backend
   (`src/backends/engine.js`: model ↔ spec).
4. `npm test`: the definition checks, and the round trip over every spec in `examples/` and `validate/`,
   tell you what is missing. Write help text in your own words: never copy Cisco IOS or FRRouting text.

## Add a backend

Implement `kind(device)`, `ports(device)`, `getConfig(device)` → model, `setConfig(device, model)` → `[]` or
reasons, and optionally `state(device)`, `run(device, action)`, and `canCreatePorts(device)`.
The management commands use `saveStartup(device)`, `eraseStartup(device)`, `showStartup(device)`,
`reload(device)`, and `clock(device, setting)`. The model is
described in [docs/cli-design.md](../docs/cli-design.md); `model.toOpenConfig()` gives the standard OpenConfig JSON.
`src/backends/linux.js`, `frr.js` and `openwrt.js` are renderers today (model → iproute2/bridge/tc/dnsmasq
commands, `frr.conf`, UCI); each gets one working proof against a real system. The Linux one has it:
`validate/cli/run_kernel_cli.py` configures the L3 validation networks in Linux namespaces only from
`--render linux --lab-parity` and gets the engine's frames, cable by cable ([results](../validate/cli/results.md)).

## Tests

```bash
cd cli && npm test     # definitions, parser and session, | json on every show, backends, the terminal program,
                       # and the running-config round trip on every device of every spec in the repository
```
