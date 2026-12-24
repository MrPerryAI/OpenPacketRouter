# OpenPacketRouter Studio

A browser front end for the engine, written in React 18 with Vite (plain JavaScript, no UI kit). The page imports `engine/src`
and `cli/src` directly, so it always runs the same engine as the CLI and the Linux validators.

```bash
npm ci --prefix studio         # once: React, Vite and its React plugin (lockfile: studio/package-lock.json)
npm run studio                 # Vite dev server from the repository root, http://127.0.0.1:8640/  (or ?lab=loop-no-stp)
npm run studio:build           # production build into studio/dist (static files; serve them with any web server)
node tests/studio/smoke.mjs    # builds, serves studio/dist and drives it with Playwright
```

`vite.config.js` lets Vite read outside `studio/` (`server.fs.allow`), serves `examples/` and `docs/labs/` in development, copies
them into `dist/` for a build, and gives the bundle `cli/src/engine-modules.js` as static imports (the CLI itself is untouched).
Use `base: "./"` paths, so `dist/` works from any folder or URL.

## What it does

- **Load a network**: pick a lab from **Lab**, or choose **Open network file…** under **Export** to open a JSON or YAML network. If a field needs fixing, the error includes its path in the file.
- **Map**: switches, routers, hosts and servers with their cables. Access ports are colored by VLAN, trunks are
  dashed and labeled with their VLANs. Switch ports carry a dot: green forwarding, orange listening/learning,
  red blocked (by spanning tree or the spec's `blocked` list). Drag devices to move them (saved in the browser).
- **Playback**: Studio runs the lab's actions on one network. Realtime runs the clock as you work. Choose **Follow newest** to keep up with new frames. Simulation pauses the clock so you can step frame by frame. Studio keeps up to 10,000 frames and says how many earlier frames are no longer listed.
- **Device panel**: click a device. Switches: MAC address table, spanning-tree roles and states (a guard column appears when BPDU guard or root guard is set: "root guard: blocked", "BPDU guard: port disabled"), VLAN per port.
  Routers, hosts and servers: interfaces, routing table, ARP cache, and DHCP leases on a DHCP server. The tables
  show the moment of the current frame (or the network at rest, after spanning tree settles).
- **Loop and storm notices**: the toolbar reports a circulating broadcast or a storm with its doubling time. The tooltip
  explains that this is a teaching model and gives the spectral radius (ρ) and growth rate. Loop-free networks show no notice.
- **Cables**: the *Cables* palette (Auto, Straight, Crossover, Fiber, Serial, Console) enters cable mode (Esc leaves it). Clicking a device opens a port picker listing all its ports (used ones greyed with what they connect to, ports of the wrong media disabled with a tooltip, plus an add-port row); after the first pick a rubber band follows the mouse. Auto skips the pickers and takes the right cable and next free ports. Serial asks which end is DCE and offers an optional clock rate. The serial link stays down until the DCE end has a clock rate. Console joins a PC to a router or switch (no packets; the PC's Desktop gets a Terminal tool). Clicking a cable only selects it: an info card shows its ends, type, delay and state (with the reason when it is down) and offers Unplug/Replug, Change cable type and Delete. Spec fields follow the cable contract (`opts.cable`, `dce`, `consoles`, `media`, `clockRate`); the red port lights and the card's reason come from the engine's `linkStatus()` through `linkState()` in `src/cables.js`. Parallel cables fan out by link index, so they never jump.
- **Console**: double-click a router or switch for its **CLI** tab. To open a separate console, use the button in the **Device** panel, such as **Open console on R1**.
  Words abbreviate to any
  unique prefix, `?` lists what can come next, Tab completes a unique word, Shift+Tab leaves the field, ↑/↓ recall history, Ctrl+Z ends configuration, `do`
  runs a show command from configuration mode, and `| json`, `| include`, `| exclude` filter show output. Show
  commands read the tables at the current frame. The CLI applies configuration to the running network and reports rejected changes. `shutdown` brings an interface down, and `ping` and `traceroute` add their frames to the player. Each device you open gets its own tab (own history and mode); ✕ on a tab closes it. Commands: see `cli/README.md` and
  `docs/cli-design.md`.

- **Pasting commands**. Paste several lines into the console, the CLI tab or the Desktop Command Prompt to run them in order. Check each prompt and error before continuing.
- **Editing the map**. Select a device and use Ctrl+C and Ctrl+V to duplicate it. The copy gets new hardware addresses. Check its IP settings before connecting it. Delete removes the selected cable or device. Undo with Ctrl+Z and redo with Ctrl+Y or Ctrl+Shift+Z. On a Mac, use Command in place of Ctrl.
  Choose *+ Note*, click where the text belongs and type. Under *Network and actions files*, choose *Save map as picture (SVG)* or *Print map* for the entire drawing.
- **Topology editor**: *New* starts an empty project. The toolbar above the map adds a switch, router, host or server at factory defaults: choose the device, then click the map where it goes (Esc cancels). As a teaching model, router ports start administratively down with no IP address. Enable each port explicitly with `no shutdown`. Hosts and servers start with their primary NIC in DHCP mode. The *Cables* palette joins two devices without assigning addresses; the *Delete* tool removes a cable or a device (with its
  cables); *Select* is the usual mode. The device panel has an *Edit* form: hostname (cables follow a rename),
  interface addresses (`10.0.0.1/24` or `dhcp`), default gateway, and for a switch the VLAN of each port (`10` for
  access, `trunk 10,20 native 1`). Every edit goes through the same spec validator as `openpacketrouter check`; one it
  refuses is reported with its path and nothing changes. Actions that no longer fit the network are dropped.
  The pure edit functions live in `src/editor.js`.
- **Save and export**: *Save project* saves the network, actions and layout together. The *Export* menu offers downloads
  as *Network file (JSON)*, *Network file (YAML)* and *Actions file (JSON)*. *Open network file…* and *Open actions file…*
  accept JSON and YAML (`.yaml` or `.yml`). *Restore autosave…* appears in the header when a browser autosave exists.
  *Share link* copies a link with the network, actions and map layout. Studio shows a message if the link exceeds 32,000 characters.

- **Feature panels** (in the device panel, at the current frame): RIP and RIPng routes (RIPng frames get their own filter); OSPF neighbors, interfaces and routes;
  NAT translations with time left; ACL rules with **hit counts** (Studio counts them: it wraps each router's ACL check
  during the run, the engine keeps no counters); LLDP neighbors; on switches the MAC table with each entry's age and
  time left before it ages out (plus the aging time, shortened by a topology change), and port-channel (LACP)
  members with link, mux and partner state. At rest, Studio now runs long enough for OSPF, RIP and LLDP to settle.
- **OSPF database and external routes**: an OSPF router's panel lists its link state database grouped by area (and AS external): LSA type (router, network, summary, ASBR-summary, external), ID, advertising router, sequence number and a detail column. A redistributing router is marked ASBR, and routes say inter-area, intra-area, external E1 or external E2.
- **IPv6 router advertisements and SLAAC**: router solicitation/advertisement frames get an *IPv6 RA/RS* filter and plain-English
  descriptions; the device panel shows advertisements a router sends and marks a host's address and default route as learned from one.
- **IPv6, DHCP snooping, lossy cables, HTTP, OSPF areas**: the device panel lists a device's IPv6 addresses, routes and
  neighbor cache (filled by neighbor discovery); IPv6 frames get two filters, *ICMPv6* and *IPv6 ND* (neighbor solicitation
  and advertisement), and the event list describes them. A switch with `dhcpSnooping` shows its trusted ports and how many
  DHCP server messages each port dropped. A cable with a loss model is drawn dotted, and an action that lost frames on it
  says how many in the action list (a lost frame never reaches the wire, so it has no playback step). A TCP segment that
  carries an HTTP request or response names its first line. The OSPF panel shows the router's areas (and says when it is
  an area border router), each interface's area, and marks routes as intra-area or inter-area.
- **TCP window**: a segment from a limited-buffer receiver names the window it advertises ("window 0 B (full: the sender
  must wait)" for a zero window), so a stall and its window update can be followed frame by frame.
- **Services**: a router, host or server that runs the syslog receiver or the NTP server gets a
  *Services* section in its device panel: the stored syslog messages, and the NTP stratum with how many queries it has
  answered, at the current playback frame.
- **TCP**: a host with TCP connections gets a *TCP connections* table (endpoints, state, unacked segments, bytes queued, the peer's window, retransmits (retx)) at the current playback frame.
- **TCP**: a host with TCP connections gets a *TCP connections* table (endpoints, state, unacked segments, bytes queued, the peer's window, retransmits (retx) and fast retransmits (fast retx)) at the current playback frame.
- **Lose one segment**: under the actions list, pick a cable end and a data-segment number and *Add to actions* puts a `dropOnce` action before the first TCP action. The lost frame is marked "lost on arrival" in playback, and the TCP table then shows the retransmissions.
- **VRRP**: a router in a VRRP group gets a *VRRP* table in its device panel (interface, vrid, virtual IP, priority, MASTER/BACKUP/FAULT, and the current master's address) at the current playback frame.
- **Simulation mode**: the Realtime / Simulation switch beside the player (the choice is saved in the browser). Simulation docks a virtualized event table under the map (one row per frame, grouped by action with folding headers, click a row to jump), a step card (the device's decisions, the cable the frame went out on, *Inspect PDU* sets `state.inspect`), Back / Forward / Auto-play with an adjustable step interval, jump to the next or previous frame of a protocol, and protocol chips with *Show all* / *Show none*. The chips and the Show checkboxes are one filter state, and stepping skips hidden protocols.
- **Playback filters and event list**: under the map, one checkbox per protocol that appears in the run (ARP, ICMP, NTP, syslog, HTTP (TCP port 80),
  TCP, UDP, DHCP, DNS, STP, LACP, RIP, OSPF, LLDP) with its frame count. Unchecked protocols are skipped when you
  play or step, and leave the **Event list** in the side panel (like Packet Tracer's simulation mode: one row per
  frame with time, protocol, from → to and a description; click a row to jump to that frame). Studio now describes
  OSPF, RIP and LLDP frames (it used to fail on them).
- **Keyboard and phones**: Tab moves between devices and cables (a skip link jumps to the map). On a device: Enter or
  Space selects, **C** opens its console, arrow keys move it (Shift for bigger steps), Escape clears the selection;
  Enter on a cable shows its details. Escape closes the console. Player buttons and the frame counter are labelled
  for screen readers; animation stops under *reduce motion*. Under 700 px wide the page is one column, the console
  fills the width, tables scroll sideways and buttons are touch sized.

## Files

| File | What |
|---|---|
| `index.html`, `vite.config.js`, `package.json` | Vite entry, build configuration, dependencies |
| `src/main.jsx` | Mounts the app and defines `window.studio` (the seam the tests use) |
| `src/store.js` | All state and the actions that change it (a small external store, `useStore()`); the old `app.js` logic |
| `src/components/` | `Toolbar` (top bar, loop and storm notices), `Editor` (topology palette, device edit form), `Map` (SVG map, cables, ports, `PacketToken` layer), `DeviceIcon` (the one component that draws a device), `PacketToken`, `Playback` (player, legend, filters, decision text), `ActionsPanel` (actions, lose-one-segment, event list), `DevicePanel` (all the tables), `Console` (tabs, draggable window), `Guide` (guide and Linux comparisons) |
| `src/sim.js` | Runs a spec + actions and records frames, reasons and device tables per step (no DOM; Node can import it) |
| `src/editor.js`, `src/layout.js`, `src/guide.js`, `src/validated.js`, `src/examples.js` | Pure spec edits, automatic placement, the guide's Markdown subset, the "checked against" table, the built-in lab list |
| `src/style.css` | Light theme: `--opr-*` surface variables and one `--pkt-<kind>` color per protocol |
| `src/assets/icons/` | Where the SVG device icons go (the map draws simple shapes until then) |

Tests: `node tests/studio/smoke.mjs` (Playwright, headless Chromium, against the built `studio/dist`) loads every lab, plays, steps, opens the
panels, cuts a cable and drives the console. For every lab it also checks that each frame has a description without
`undefined`/`NaN`, that each frame kind has a filter checkbox, and that every device panel opens at the last frame. It runs in CI.

- **Student guide**: Studio shows the guide from `docs/labs/<lab>.md`, or the example's README when there is no dedicated guide.
  **Run it from a terminal** and **For developers** sections are hidden in Studio. The renderer in `src/guide.js` supports a subset of Markdown and only relative links
  stay links. A command in backticks or a code block that starts with `show`, `ping` or `traceroute` gets a "▶ run on R" button that
  opens that device's console tab and runs it. The device is the last one the text names ("On R: ...", `R`, **R**), else the first router.

A walk-through with pictures for teachers and students is in [docs/studio-guide.md](../docs/studio-guide.md).
- **Linux comparisons**: **Behaviour checked against real Linux** lists the features in the network that have a comparison. Expand **What was compared** for details.
- **OSPF area ranges**: an ABR with `ospf.ranges` lists each active range in its OSPF routes as an "area range (discard)" route, the blackhole the router installs for the summary.
- The [desktop app](../desktop/README.md) runs this Studio offline with native project dialogs and a device terminal.
