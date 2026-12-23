# Device CLI design (`cli/`)

A free, open command line for routers and switches, in the style network engineers already know, that
works on the OpenPacketRouter engine first and on real open routers (Linux, FRRouting, OpenWrt) next.
It is a library first (any simulator or router can embed it) and a terminal program second.
License: Apache-2.0, like the rest of the repository.

Not to be confused with `engine/bin/openpacketrouter.mjs`, the tool that runs a spec and its actions. This
document is about the *device* CLI: the prompt you get when you open a console on R1.

## Goals

1. **Familiar.** Modes, prompts, abbreviations, `?` and Tab behave the way people who learned on
   industry gear expect. Routing commands follow FRRouting's style (`ip route 10.2.0.0/24 10.0.0.2`,
   `router rip`, `network 10.0.0.0/8`); switching commands follow the common industry style
   (`switchport mode access`, `switchport access vlan 10`, `vlan 10` / `name STAFF`, `spanning-tree`).
2. **Data-driven.** Every command is a definition in a JSON file under `cli/commands/`. Adding a command
   means adding a definition and, if it needs new behaviour, one handler function. The parser, `?` help,
   Tab completion and error messages come from the definitions; nothing is hand-coded per command.
3. **One model, many backends.** Commands never touch a backend directly. They edit a configuration
   *model* shaped like OpenConfig; a backend turns the model into something real.
4. **Automation-ready.** Every `show` command accepts `| json`. `show running-config` prints commands
   that rebuild the same device when replayed (a round-trip test enforces it). The terminal program
   takes commands from arguments or stdin, so scripts and CI can drive it.
5. **Clean-room.** We write our own command definitions, help text, messages and code. We never copy
   Cisco IOS code, documentation or help text, and never copy FRRouting code or text (FRR is GPL).
   Command *names* that are an industry convention (`interface`, `ip address`, `switchport`) are used
   as conventions. Command definitions from the SONiC management framework (Apache-2.0) may be adapted;
   anything adapted is listed in `NOTICE` with its source.

## Architecture

```
 keyboard / script / studio console
            │  text
            ▼
 ┌─────────────────────────┐   cli/commands/*.json  (definitions: syntax, help, modes, handler name)
 │ session (modes, prompt) │◄──────────────────────
 │ parser  (?, Tab, abbrev)│
 └───────────┬─────────────┘
             │ handler(name, args)
             ▼
 ┌─────────────────────────┐
 │ configuration model     │  OpenConfig-shaped JSON: system, interfaces, network-instances,
 │ (+ operational state)   │  stp, relay-agent, openpacketrouter extensions
 └───────────┬─────────────┘
             │ getConfig / setConfig / state / run
   ┌─────────┼──────────────┬──────────────────┬───────────────┐
   ▼         ▼              ▼                  ▼               ▼
 engine    Linux          FRRouting          OpenWrt         (yours)
 (spec)    iproute2 +     frr.conf /         UCI
           bridge         vtysh
```

- **Session** keeps the mode, the selected interface (or VLAN, pool, routing process), the prompt and
  the history. `exec(line)`, `help(line)` and `complete(line)` are the whole interface a front end needs.
- **Parser** matches typed words against the definitions for the current mode.
- **Handlers** are small functions keyed by name (`interface.ipv4.address.set`). Each one receives a copy
  of the model and the parsed arguments and returns the changed model. The session hands the new model
  to the backend; if the backend refuses it (for example, the engine's spec validator finds a gateway
  that is not on any subnet), the session prints the reason and keeps the old model. Every command is
  all-or-nothing.
- **Backends** implement one small interface (below). The engine backend is complete; the others start
  as stubs that can at least render a model, and each gets one working proof against a real system.

## Modes

| Mode | Prompt | Entered with | Left with |
|---|---|---|---|
| user | `R1>` | session start | `exit` (closes) |
| privileged | `R1#` | `enable` | `disable`, `exit` |
| config | `R1(config)#` | `configure terminal` | `exit`, `end`, Ctrl-Z |
| interface | `R1(config-if)#` | `interface eth0` | `exit` (to config), `end` |
| router | `R1(config-router)#` | `router rip` (RIP lands after RIPv2) | `exit`, `end` |
| vlan | `SW1(config-vlan)#` | `vlan 10` | `exit`, `end` |
| dhcp pool | `R1(config-dhcp)#` | `ip dhcp pool LAN` | `exit`, `end` |

- User mode allows `show` (status only, no `show running-config`), `ping`, `traceroute` and `enable`.
- In any configuration mode, `do <command>` runs a privileged command without leaving the mode.
- A configuration-mode command that is not defined in a sub-mode but is defined in config mode
  (for example `interface eth1` typed while in `config-if`) is run in config mode and moves you there,
  as people expect.
- Which commands exist depends on the device kind the backend reports (`router`, `switch`, `host`,
  `server`): switching commands only on switches, routing and IP services only on IP devices.

## Command definition files

`cli/commands/<feature>.json`, one file per feature, all loaded at start (a front end may load a subset).

```json
{
  "feature": "ip-static",
  "commands": [
    {
      "modes": ["config"],
      "kinds": ["router", "host", "server"],
      "syntax": "ip route PREFIX NEXTHOP",
      "args": {"PREFIX": "ipv4-prefix", "NEXTHOP": "ipv4-address"},
      "help": {"ip": "IPv4 settings", "route": "Add a static route", "PREFIX": "Destination network",
               "NEXTHOP": "Next-hop router address"},
      "handler": "static.add"
    },
    {
      "modes": ["config"], "kinds": ["router", "host", "server"],
      "syntax": "no ip route PREFIX NEXTHOP",
      "args": {"PREFIX": "ipv4-prefix", "NEXTHOP": "ipv4-address"},
      "help": {"no": "Remove a setting"}, "handler": "static.remove"
    }
  ]
}
```

- `syntax`: words separated by spaces. Lower-case words are keywords; UPPER-CASE words are arguments
  whose type is in `args`. Alternatives are separate definitions (simple to read, simple to match).
- `help`: one short line per word, written by us. When two definitions share a keyword at the same
  position, the first help text wins, so a keyword is explained once.
- `handler`: the name of a function in `cli/src/handlers.js` (config) or `cli/src/show.js` (show).
  `show` handlers return `{text, json}`, so `| json` works for every show command by construction.
- `kinds`, `modes`: where the command exists. `enter`: the mode the command moves to (`"config-if"`).
- Argument types (`cli/src/types.js`): `ipv4-address`, `ipv4-prefix` (`A.B.C.D/M`), `ipv4-mask`,
  `uint:LOW-HIGH`, `vlan-id`, `vlan-list` (`10,20,30-40`), `word`, `ifname` (completed from the
  backend's real interface names), `rate` (`1mbit`), `mac`, `line` (rest of the line).

A file format check runs in the tests: every definition parses, every handler exists, every keyword
has help, and no two definitions in one mode have the same syntax.

## Help, completion and abbreviations (Klish-style)

- **`?` after a space** lists what can come next, one per line with its help, plus `<cr>` when the
  command is already complete. **`?` right after letters** (`sh?`) lists the keywords that start with them.
- **Tab** completes the current word when only one keyword fits; otherwise it extends to the longest
  common prefix and lists the choices. Interface names complete from the backend.
- **Abbreviations:** any unique prefix of a keyword is accepted (`conf t`, `sh ip ro`, `int eth0`).
  Interface names accept a unique prefix too, and the short form of a standard name, in any case: the letters that start the
  interface type, then the number (`fa0/1` is FastEthernet0/1, `gi0/1` and `g1/0/24` GigabitEthernet, `s0/1/0` Serial0/1/0). Tables
  print the short form (`Fa0/1`), everything else the full name; `| json` always has the full name. A hardware model's ports
  (`engine/src/models.js`) all exist, so these names resolve whether or not a cable is plugged in.
- **`interface range`:** `interface range fa0/1 - 12` and `interface range g0/1 - 2, fa0/5` enter `config-if-range`; the spaces
  around the dash are optional. Each interface command that follows runs once per port on one copy of the model, so it applies
  to all of them or, if one port refuses, to none. A range counts the last number of the name (`g1/0/1-4` is 1/0/1 to 1/0/4).
  The session joins the words after `range` into one argument (type `ifrange`), so the command definition stays an ordinary one.
- **Errors** point at the word: `% Unknown word at '^'`, `% Command is incomplete`,
  `% Ambiguous: "s" could be show, shutdown`. Messages are our own wording.

## Output pipes

Any `show` command may end with a pipe:

- `| json` — the same data as JSON (one object, stable keys, documented per command in
  `docs/cli-reference.md`). `show running-config | json` prints the configuration model itself.
- `| include WORD`, `| exclude WORD` — keep or drop lines that contain WORD.

## The configuration model

The model is the contract between commands and backends. It follows OpenConfig's tree and leaf names so
that a gNMI/NETCONF front end, or an OpenConfig-speaking router, can be added later without changing
commands. Keyed lists are stored as objects keyed by the list key (easier to edit); `toOpenConfig()`
converts to the standard JSON encoding (RFC 7951 lists) for export.

```json
{
  "system": {"config": {"hostname": "R1"}},
  "interfaces": {"interface": {
    "eth0": {"config": {"name": "eth0", "enabled": true},
             "subinterfaces": {"subinterface": {"0": {"ipv4": {
               "addresses": {"address": {"10.0.0.1": {"config": {"ip": "10.0.0.1", "prefix-length": 24}}}},
               "config": {"dhcp-client": false}}}}},
             "ethernet": {"switched-vlan": {"config": {"interface-mode": "ACCESS", "access-vlan": 10}}},
             "openpacketrouter:shaper": {"rate": "1mbit", "burst": 3000, "limit": 4000}}}},
  "network-instances": {"network-instance": {"default": {
    "protocols": {"protocol": {"STATIC": {"static-routes": {"static": {
      "10.2.0.0/24": {"next-hops": {"next-hop": {"10.0.0.2": {"config": {"next-hop": "10.0.0.2"}}}}}}}}}},
    "vlans": {"vlan": {"10": {"config": {"vlan-id": 10, "name": "STAFF"}}}}}}},
  "stp": {"global": {"config": {"enabled-protocol": ["STP"], "bridge-priority": 4096}},
          "interfaces": {"interface": {"p1": {"config": {"cost": 19, "port-priority": 128}}}}},
  "relay-agent": {"dhcp": {"interfaces": {"interface": {"lan": {"config": {"helper-address": ["10.0.0.1"]}}}}}},
  "openpacketrouter:services": {"dns": {...}, "dhcp-server": {...}, "tcp": {...}}
}
```

Things OpenConfig has no model for (the engine's DNS, DHCP server and TCP echo services, link shaping)
live under `openpacketrouter:` keys, so they never clash with a future OpenConfig module.

Operational state (`show ip route`, `show arp`, `show mac address-table`, `show spanning-tree`) is not
part of the configuration model; backends return it from `state(device)` in plain JSON that the show
handlers format.

### IPv6 static routes

A link-local address identifies a neighbor only on a particular link. In configuration mode, put the local exit before the neighbor address. For example, on a router with IPv6 configured on both ports, the same address can identify two different neighbors.

```
ipv6 route ::/0 eth0 fe80::1
ipv6 route ::/0 eth1 fe80::1 20
do show ipv6 route
do show running-config
no ipv6 route ::/0 eth1 fe80::1 20
```

The first default has distance 1. The second takes over when eth0 goes down, until the last command removes it. Longest prefix wins before distance. A global next hop can omit the interface. Use `no ipv6 route PREFIX` to remove all static next hops for that prefix.

In Studio, open **Config → Static routes** and choose an exit under **IPv6 static routes**. The [guided lab](labs/srwe-18-ipv6-link-local.md) shows how to find the neighbor's address. See the [spec format](spec-format.md) for the corresponding `routes6` entries.

## Backend interface

```js
{
  kind(device)             // "router" | "switch" | "host" | "server"
  ports(device)            // interface names that exist (for completion and checks)
  getConfig(device)        // -> model
  setConfig(device, model) // -> [] or ["reason it was refused", ...]; applies all or nothing
  state(device)            // -> {interfaces, routes, arp, mac, stp, vlans} (each optional)
  run(device, tool, args)  // ping / traceroute -> result (optional)
  rename(device, newName)  // hostname (optional)
  save()                   // write memory (optional)
}
```

### (a) Engine backend — first, complete

`cli/src/backends/engine.js` maps the model to one node of a spec (`docs/spec-format.md`) and back:
interface addresses to `ifaces`, static routes to `routes` (the default route to `gw`), switchport
settings to `vlans`, spanning tree to `stp`, `shutdown` on a switch port to `blocked`, shaping to the
cable's `shape`/`shapeBack`, DHCP relay to `services.dhcpRelay`, and the services to `services.*`.
`setConfig` runs the engine's own spec validator, so the CLI can never produce a spec the engine
rejects. When the CLI needs something the spec cannot say yet (VLAN names, for example), the spec
grows a key through the usual `registerNodeKeys` route, documented in `docs/spec-format.md`.

Running the engine needs no root, so this backend is what Studio's console and the tests use.

**Administrative state.** `shutdown` is a setting, stored in the spec and saved with it: a switch's physical port goes to
`blocked`; an SVI, a port-channel and every router, host or server interface (subinterfaces included) go to the node's
`shutdown` list. It is separate from an unplugged cable (`cut`, below), which is the host's runtime state and is never
written to the spec. A subinterface is down while its parent is.

**One live simulation.** The standalone backend keeps one running `Network` for as long as it lives: traffic, ARP and MAC
tables, NAT translations, frame counters and the simulated clock accumulate across commands. A configuration change is
applied when the network is next looked at (a `show`, a `ping`): the devices whose settings changed are swapped in place
(`applySpec`, `engine/src/live.js`) and run on until their protocols have settled; everything they had learned that a restart
would not lose (ARP, MAC table, NAT, DHCP leases, addresses a DHCP client got) is carried over. If the *shape* of the
network changed (a device or cable added, removed or moved) nothing can be kept: the network is rebuilt and the console
prints one `Note:` line saying so.

Runtime API of the engine backend, for commands that act on the running network (the DHCP/host commands use it too):

```js
backend.network()                 // the live Network, reconciled with the spec (null if the spec is invalid)
backend.run(device, action)       // an engine ACTION (ping, traceroute, dhcp, tcp, dns, ntp, syslog ...) on the live network, then settle
backend.advance(seconds)          // let simulated time pass; returns the clock
backend.clear(device, what)       // "arp" | "mac" | "nat" | "counters"; returns how many entries went
backend.notes()                   // lines the backend wants the user to see (it rebuilt the network); the session prints them as "Note: ..."
backend.loadStartup(device)       // copy startup-config running-config
```

**Logging and debug.** Event messages and debug output are produced by a `LogBus` (`engine/src/logbus.js`) attached to the live network; a
host passes its own as `logbus`, the standalone backend keeps one (`backend.logbus`). Sessions subscribe with `session.onMessage(fn)`
(`fn({text, message, synchronous})`): the console gets what `logging console LEVEL` lets through, a remote session gets them after
`terminal monitor`. `opr-cli` interactive moves simulated time with the wall clock (`--speed N`, `--no-clock`) and prints messages above the
prompt, redrawing the prompt and the typed text when the line has `logging synchronous` (`src/liveconsole.js`). The messages follow the
`%FACILITY-SEVERITY-MNEMONIC: text` convention with texts of our own (teaching model). Debug switches (`debug ip icmp`, `ip packet`,
`ip ospf adj`, `ip ospf events`, `ip rip`, `ip dhcp server events`, `spanning-tree events`, `arp`) are session-time state, not saved in the
configuration, as on real gear.

**Host contract (Studio).** A host that owns the spec passes `engineBackend({spec, setSpec, ...})`. The pieces, all optional
except `spec`:

| option | meaning |
|---|---|
| `spec()` / `setSpec(next)` | the host's spec, and where an edited spec goes; `setSpec` returns an array of problems (empty = accepted) |
| `cut` / `setCut(set)` | link indexes the user unplugged on the map: they hold the cables down and show the ports as `down`. They are not `shutdown` |
| `network()` | **the live `Network` the host is showing.** With it the CLI reads every table with `stateOf` (routes, ARP, MAC, NAT, OSPF/RIP/RIPng, VRRP, LLDP, IPv6, NTP, syslog, leases, STP, LACP, port security ...) and runs ping, traceroute, DHCP, TCP, DNS ... on it, so the console always agrees with the device panel. Prefer this to the two hooks below |
| `state(device)` | legacy: the operational state as plain JSON, same shape as `stateOf` returns. A host that passes less makes `show` say a feature is off, so pass `network` instead. `status` must be `admin-down` for a port in `spec.nodes[].shutdown` (or a switch's `blocked`), and `down` for a cut cable |
| `run(action)` | legacy: run an action (the action carries `src`) and return the engine's result |
| `logbus` | the `LogBus` (`engine/src/logbus.js`) of the host's live network: event messages and debug output reach every session that called `session.onMessage`. Without it the backend keeps its own |
| `onRename(old, new)`, `onReload(name)`, `save(spec)` | notifications: a device was renamed, reloaded (host re-runs from the new spec), the startup configuration was saved |

Without `network`, `state` and `run`, a hosted backend falls back to building its own live network from `spec()`, exactly as the
standalone one does.

**What Studio passes now (phase 2).** Studio keeps one live `Network` per project (`studio/src/live/project.js`) and hands it to the CLI as
`network()`, with its own `LogBus` as `logbus`. `setSpec` and `setCut` apply a changed spec to the running network at once (`applySpec`:
the changed device restarts its protocols; an interface `shutdown`, a management or logging change and a note change are applied in place,
nothing restarts); only a change in the shape of the network (a device or cable added, removed or moved) rebuilds it. The console, the
Config tab, the inspector's device panel and the Desktop read and write that one network; `show` reflects the current simulated time.
The old paragraph below describes the earlier recorded-run model, kept for reference.

**What Studio passed before (recorded run).** Studio played a recorded run (every frame keeps the tables as they were when the frame left), and it can
show any frame, so it cannot hand the CLI one live `Network`: that network only exists at the end of the run. It passes `state(device)`
and `run(action)` instead, and `state` returns the engine's own `stateOf` snapshot taken for the frame being shown (`step.cli`, or the
network at rest). The console, the device panel and the Desktop therefore read the same moment, which is what "the console agrees with
the panel" needs. A host that only ever shows the latest state should pass `network()` as above. `shutdown` is not a cut: Studio draws
a shut-down cable from the spec (`shutdownLinks(spec)`), separately from the cables the user unplugged, and both are saved.

**DHCP clients and the live network.** An interface in DHCP mode starts its client by itself, once, when the network is built (a
warm-up of simulated time so the leases exist before the first command). A configuration change swaps only the devices that changed
(`applySpec`) and keeps their leases, ARP and MAC tables and the clock, so nothing starts again. After `ipconfig /release` the client
stays released: neither time passing nor `ping` brings the address back; only `ipconfig /renew` (or removing and re-adding the DHCP
mode) asks again. A client that never got a lease keeps retrying with backoff, as the DHCP client does. When a run scripts `dhcp`
actions, nothing starts by itself (this includes Studio's network at rest), so the validated exchanges are unchanged. Teaching model:
the timers are real DHCP timers (T1, T2, expiry) but the first exchange is the only part validated against dnsmasq and udhcpc.

### (b) Linux backend — iproute2 and bridge

Renders the model as the commands that build it on a Linux box: `ip link`, `ip addr`, `ip route`,
`bridge vlan`, `ip link set … type bridge stp_state 1`, `tc qdisc … tbf`. These are the same commands
the validators in `validate/` already use, so the proof is that a model rendered this way builds a
network that the existing Linux validators accept. Starts as a renderer only (no reading back).

### (c) FRRouting backend

Renders routing configuration (static routes, RIP, later OSPF) as `frr.conf` text and can apply it with
`vtysh -f`. Starts as a renderer; the proof is the RIPv2 validation that runs real `ripd`.

### (d) OpenWrt backend

Renders `network` (addresses, static routes, bridge-VLANs), `dhcp` (pools on a local subnet) and `firewall`
(NAT: an inside and an outside zone, masquerade, static redirects, and for each one-to-one static entry a source NAT rule) as UCI batch commands (`uci set …`). The proof
(`validate/openwrt`) applies the batch with the real `uci` in an OpenWrt rootfs container and reads it back.

Not proven, and said so: netifd is not booted, so nothing reaches a kernel; fw4 is not run, so we do not show that
the zones and redirects become the engine's nftables rules; ACLs are not rendered for OpenWrt, and neither are OSPF/RIP/BGP, spanning tree and the other switch features; `opr-cli --render openwrt` names each skipped part on stderr (stdout stays a clean UCI batch), so a student is never left thinking it was included. ACLs were tried: fw4 rules with src/dest `*` (so they land in the forward chain, plus an input copy for `in` lists) loaded into real `uci` fine, and `fw4 print` in the OpenWrt 23.05 container showed what they become, which is not the engine's ACL: (1) fw4's chains start with `ct state established,related accept`, but the engine's ACLs are stateless; (2) fw4 has no way to say `reject with icmp type admin-prohibited`: a REJECT target becomes `jump handle_reject` for TCP and UDP only (TCP reset or port-unreachable), and other protocols fall through; (3) fw4 rejects the `extra` option on a rule, so `established` entries cannot be written; (4) the forward and input chains have `policy drop` and end in `handle_reject`, so traffic on interfaces with no ACL is refused too, where the engine forwards it; (5) a UCI rule matches by zone, so the order of `in` and `out` lists across interfaces is not the engine's order (before routing, then after). So ACLs stay out of the OpenWrt backend; the `validate/acl` nftables reference remains the proof for the engine's ACL. routing protocols go through the FRR backend, since UCI has no sections for them.

## `show running-config` round trip

For every device of every spec in `examples/` and `validate/`:

1. Print `show running-config`.
2. Start a blank device of the same kind with the same cabled ports.
3. Replay every line in configuration mode.
4. The resulting spec node (and its cables' shaping) must equal the original.

`cli/test/roundtrip.test.js` does this, so a new spec feature without a matching command, or a
command that forgets to print itself, fails CI.

## Package

```
cli/
  README.md            how to embed it, how to add a command, how to add a backend
  package.json         @openpacketrouter/cli, ES modules, no dependencies
  commands/*.json      command definitions
  src/index.js         createSession, loadDefinitions, engineBackend, …
  src/parser.js        definitions → matcher, help, completion
  src/types.js         argument types
  src/session.js       modes, prompt, pipes, do
  src/handlers.js      configuration handlers (model in, model out)
  src/show.js          show handlers ({text, json})
  src/render.js        running-config text from a model
  src/backends/        engine.js, linux.js, frr.js, openwrt.js
  bin/opr-cli.mjs      terminal program
  test/                parser, help/completion, round trip, pipes, backends
```

Terminal program:

```bash
node cli/bin/opr-cli.mjs examples/vlans/spec.json SW1                    # interactive console on SW1
node cli/bin/opr-cli.mjs examples/vlans/spec.json SW1 -c "show vlan brief | json"
printf 'conf t\ninterface p3\nswitchport access vlan 20\nend\nwrite\n' | node cli/bin/opr-cli.mjs lab.json SW1
```

## Roll-out

1. This design, `cli/` with the parser, modes, help/completion, pipes, the engine backend, the base
   commands (hostname, interfaces and addresses, static routes, switchport access/trunk, spanning tree,
   the engine's services, ping/traceroute and the show commands), and the round-trip test.
2. Studio's console uses `cli/` instead of its stub.
3. More switching commands (VLAN names, spanning-tree detail), RIP commands after RIPv2 lands.
4. `docs/cli-reference.md`: every command, generated from the definition files where possible.
5. One working proof per real backend: Linux first (checked in the Docker validator), then FRR, then
   OpenWrt. Linux: done for routers, hosts and plain switches (`validate/cli/`, 12/12 frame-for-frame matches).

## VRRP wording

The commands live on the interface and keep to our own vocabulary: `vrrp <group> address <ip>`, `priority`, `interval <seconds>`, `virtual-mac`, and `no vrrp <group> preempt` to stop a recovered higher-priority router taking over again. We chose `address` (it is the virtual address clients use as their gateway) and spelled-out `virtual-mac` rather than copying vendor keywords. The protocol terms (group, priority, master, backup, preempt) stay because they come from RFC 3768, not from any one vendor. `show vrrp` prints one row per group with the live state taken from the engine; `| json` gives the same rows.


## Device management

The CLI session owns the prompt and the current authentication attempt. Front ends display `greeting`
once and render a password control while `hiddenInput` is set. Console login and privileged mode each
allow three tries. An exhausted console login closes the session. An exhausted attempt to enable or
connect remotely returns control to the originating prompt. `exec-timeout` counts idle time since the
last submitted line, with zero disabling it. `logging synchronous` moves idle notices onto their own line.
The date set by `clock set` is UTC and advances with elapsed console time. It restarts at the configured
value after reload. Unknown single exec words trigger a simulated 250 ms lookup when domain lookup
is enabled. The domain name supplies the suffix, and the lookup ends with a message because the CLI
has no configured resolver.

Configuration uses the `openpacketrouter:management` model extension. Plain password fields can be
obscured in configuration displays by XORing each byte at index `i` with `(0x59 + 37*i) & 255`
and printing hex after `7`. The scheme is reversible and provides no security. `secret` commands
store a deterministic, unsalted SHA-256 digest so the original text never needs to appear in a config
export. The spec can hold plaintext settings for the password commands. Use classroom credentials
in these fields and in Telnet exercises.

The CLI keeps the original node and its configurable cable settings as the implicit startup snapshot.
Saving writes a separate snapshot. Erasing sets it to null, so reload uses the current configuration
when no saved settings exist. `show running-config` can replay an explicit startup snapshot separately
from the active settings. The startup snapshot's text export is hexadecimal JSON.

A reload takes the affected device's links down with the engine's carrier-change machinery. One
simulated second later, the engine boots a fresh device and starts its protocols, then restores the
links that were connected. The device retains its interface MAC addresses where possible. Other
devices keep their protocol state and respond to the carrier transitions. Configurable cable
settings are restored from startup. Physical cables and manual cut state belong to the lab.
The CLI opens a fresh console on the rebooted local device. Reloading from a VTY returns the user
to the originating console.

Remote access uses a TCP setup exchange followed by one TCP exchange per submitted credential.
The destination selects the VTY group, checks its transport and first matching `access-class` rule
against the incoming SYN, and validates the login at the receiving application. A missing or
unmatched ACL denies access when an access class is set. Telnet sends the username and password
as readable data. SSH requires the simulated RSA identity, version 2 and `login local`.
Its TCP data is deterministic opaque bytes. Authentication uses the credential digest in simulator
metadata. The RSA command records the chosen modulus and requires a non-default hostname and a
domain. These are teaching models for the application layer. After a successful exchange, the
session runs the remote CLI locally until `exit`, an idle timeout, or reload. Studio replays those
exchanges so their frames and payloads are available in the inspector.
