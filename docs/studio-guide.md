# Studio user guide

Studio is the browser workspace for building a network, running actions on it, and watching every frame. Everything stays on your computer.

## For developers: start Studio from the repository

Start it from the repository root with `npm run studio` (after `npm ci --prefix studio` once), then open
`http://127.0.0.1:8640/`.

## 1. Open a lab

Pick one from the **Lab** list at the top. The map shows the devices and cables, the **Actions** list on the right shows what the
lab does (pings, TCP connections, DNS lookups and so on), and the **Student guide** explains the lab and what to look for.

![A lab as it opens](img/studio/1-open-lab.png)

A green mark beside an action means it worked, a red cross means it failed (a failure can be the point of the lab), and a small dot
means a step that only waits or changes a cable.

## 2. One live network: Realtime and Simulation

Studio runs **one live network** for the project. It starts when you open a lab, **cold**: t = 0, every device just powered on, so you watch spanning
tree ports go through listening and learning, OSPF and RIP neighbours form and DHCP clients get their leases (those frames are in the event list,
marked "the network running on its own"). The lab's scripted actions start once the network has had time to settle (the Actions list says when).

- **Realtime**: the network keeps running while you work. **Play** and **Pause** start and stop its clock, the slider sets its speed (1x is real time), and **+10 s**
  and **+60 s** fast forward. Use **Follow newest** to return to the current frame and keep up as new frames arrive. MAC and ARP tables age by themselves and are not emptied between actions;
  a change you make (a form, the console, the Desktop) is applied to the running devices: a shut-down interface goes down and its neighbour sees
  the carrier change and a new route appears. You can add and remove devices or cables while the network runs. Dragging a device changes its position on the map.
- **Simulation**: the **same** network, paused. **Forward** at the newest frame moves it exactly one event (control traffic such as spanning-tree
  hellos is an event too). **Play** steps at an interval. **Back** revisits frames that were already captured.
  **Send a packet** puts a packet on the paused network and it **stays in flight**: each Forward moves the whole network one step, so the packet goes one hop at a
  time among the spanning-tree, routing and ARP traffic. Actions shows **In progress** until the action ends, then describes the result. Switch to
  Realtime and everything in flight finishes at clock speed. (A console `ping` or `traceroute` streams in Simulation mode and holds that console until it ends; Ctrl-Shift-6 stops it.) Switching modes keeps the network, its time and its history.
- Studio retains up to 10,000 recent frames. The playback controls show how many earlier frames are no longer listed. The Realtime event list
  displays up to 1,500 matching frames. Filter by protocol to find earlier retained frames. Studio keeps device tables for up to the newest
  1,500 frames and may omit them during heavy traffic. The **Inspector** shows, for the frame you selected, what the
  sender and the receiver do at each layer (Ethernet, ARP, IPv4, ICMP, UDP, TCP, DHCP, DNS, spanning tree ...). Protocols that ride directly in the IP
  payload (ICMP, OSPF, VRRP) are shown as layer 3 cards "carried in IP", not as transport or application layers; only TCP and UDP get a layer 4 card.
  Filter by **OSPFv3** to follow Hello, Database Description, Link State Request, Link State Update and Link State Acknowledgment packets at layer 3.
  Filter by **BGP** to inspect OPEN, UPDATE, KEEPALIVE and NOTIFICATION messages alongside their TCP headers. TCP handshakes stay under **TCP**.
  Expand **Raw frame (JSON)** to see the recorded fields.
- The console, the Config tab, the Desktop and the device panel read this one network, so `show` always reflects the current time. Routers and
  switches log events to their console as they happen (`logging console`, `show logging`, `terminal monitor`, `debug ...`).

## 2b. Play and step through the frames

Use **First frame**, **Back**, **Play** or **Pause**, and **Forward** under the map. In Realtime, the slider changes the clock speed. In
Simulation, it changes the interval between steps. Space plays or pauses, Left Arrow and Right Arrow step, and Home goes to the first frame.

Each frame appears as an envelope on a cable, and a sentence under the controls describes it ("ARP: who has 10.1.0.11?").
Tab to an action button and press Enter or Space to jump to its first frame. On a map envelope, Enter or Space opens the frame inspector.

![Playback paused on a frame](img/studio/2-playback.png)

- **Show** (under the controls): untick a protocol to hide its frames, for example everything except ICMP.
- **Realtime event list** shows the frame number, time and summary in time order. Tab to a frame and press Enter or Space to select it and show what happened.
- **Simulation event table** groups frames by action. On a laptop, look to the right of the map. The list follows the current frame as you step or play. Scroll **Current step** below the list to read longer explanations without moving the map. On narrow screens the summary shows the route and protocol, and **Current step** shows the full frame description. Tab into the table, then use Up or Down to move between frames and group headers. Home and End jump to the first and last available controls. Press Enter or Space to select a frame or expand or collapse a group. Tab leaves the table. Use **Inspect frame** in **Current step** to open the inspector.
- Click a cable to see its details. Choose **Unplug** to disconnect it or **Replug** to reconnect it.

In Simulation the list can be narrowed by **Device**, by **Address** (IPv4, IPv6, MAC, or a network like `10.0.0.0/24`) and by protocol, all at once. The filters are saved with the project.

## 3. Look inside a device

Click a device on the map. The **Device** section shows its interfaces and MAC addresses, routing table, ARP cache and, depending on
what it runs, a MAC table, spanning tree ports, DHCP leases, RIP/RIPng/OSPF/BGP neighbors and routes, NAT translations, ACL hit
counts, LACP bundles, LLDP neighbors, VRRP groups and service logs. A firewall (the **FW** model in the router menu, drawn with a firewall icon) shows its zones, the rules between them with how many packets each decided, the connections it remembers and the alerts of its intrusion detector. The tables are those at the frame you are looking at, so step
forward and watch them change.
On an OSPFv3 router, check neighbor states and roles, interface costs and the designated and backup routers (DR and BDR). The OSPFv3 routes table lists each IPv6 prefix, cost and next hop.

**IP Configuration** on the same tab sets the IPv4 address and, under **IPv6**, turns IPv6 off, takes the address from the router (**Automatic**) or sets it by hand (**Static**). In the Command Prompt, `ipconfig` shows both, `ipv6config` shows the IPv6 settings only, `ping` and `tracert` take IPv6 addresses and names, and `netstat` lists open connections, including SSH and Telnet sessions from both ends (`netstat -a` adds the ports the computer is listening on). A connection is listed only while it is open, so most short requests are gone by the time you look.

A PC or server's **Desktop** tab has a **Port Scanner**: it tries a TCP connection to each port of a host you name and lists the ports that are open or filtered (a filtered port gave no answer, as when a firewall drops the connection). The same scan is `portscan HOST [PORTS]` in the Command Prompt and on the device CLI.

**FTP.** The Desktop's FTP tool lists, fetches, sends, deletes and renames files on a server. On the server, **Services**, **FTP** has a box for
each thing an account may do (read, write, delete, rename, list); clearing one makes the server answer `550 Permission denied`. In the CLI:
`ftp rights USER read,list`, and `ftp HOST passive USER PASSWORD delete NAME` or `rename NAME NEWNAME`.

To stay connected, type `ftp HOST` on a PC, laptop or server. Enter your user name and password on separate lines. The console hides the password, but FTP sends it as readable text, so a packet capture shows it. To leave before you are signed in, press Ctrl+C or type `quit` at `Username:`.
If the connection cannot be made or the password is wrong, anything you pasted behind it is not run, so a pasted password is not taken for a command.
In the **Command Prompt** on the **Desktop** tab, `ftp` and `nslookup` show their own prompts there; when you quit, you are back at the Command Prompt.
At `ftp>`, try `dir` or `ls`, then `get NAME`, `put NAME`, `rename OLD NEW` or `delete NAME`. Use `?` or `help` for a reminder.
The client opens a passive data connection for each list or transfer. Check `netstat` on the server for the control connection on port 21.
Use `quit` or `bye` to close it.

**DNS.** Type `nslookup` to see your default DNS server. At `>`, enter a name to find its address or an address to look up its name.
Try `server 192.0.2.53` (or a server's name) to ask another server, or `set type=mx` to find mail servers. The other types are A, AAAA, CNAME, NS, PTR and TXT.
Use `exit` or `quit` to leave. Ctrl+C leaves either prompt.

**HTTPS.** **Services**, **HTTP** turns HTTPS on beside HTTP and sets the name on the certificate. Type an `https://` address in the Web Browser, or
send an **HTTPS GET** packet in Simulation and inspect the frames: the handshake and the certificate name can be read, the page cannot. It shows how
a TLS connection is put together; it is not real encryption.

**Text Editor.** A PC or server's **Desktop** has a Text Editor for its own files. FTP can send them (choose **File on this computer**), and
`dir`, `type`, `echo TEXT > NAME`, `ren` and `del` work on the same files at the prompt. A file fetched with FTP can be opened here; it is kept
with the project once you save it. If the open file is changed, renamed or deleted elsewhere, the editor says so and asks which text to keep.
Closing the window with text that is not saved asks first. A file holds up to 100,000 characters, and `ren` will not take another file's name.

**MIB Browser.** It reads an SNMP agent on a router or switch: give its address and community, pick an object, and use **Get** or **Get next**. A
wrong community gets no answer, as with a real agent. The simulator's agents have no objects that can be set. In the CLI: `snmpget`,
`snmpgetnext` and `snmpwalk`.

**Command Prompt.** It takes the same words as the device's CLI tab, including `arp -a`.

![A router's tables at the last frame](img/studio/3-device-panel.png)

### Add a router port

Double-click an R1941, R2911, R4321 or R4331 and open **Physical**. Choose a module beside the slot number. For example, choose **1 Gigabit** in slot 1 for `interface g0/1/0`. For `interface serial 0/2/0`, choose **2 serial** in slot 2 on a router with that slot. The new ports start shut down. Connect a cable and enter `no shutdown` on each end. Check the card with `show inventory`.

Choosing **Empty** removes the module. Disconnect its cables and clear its port settings first. A port with settings in the saved configuration counts too: clear them and save, or erase the saved configuration. So does a port that a practice check names. Undo and Redo also work for slot changes. These routers use Gigabit Ethernet for copper connections. If a worksheet says Fa0/0, use the port shown on your cable.

### Let DHCPv6 supply the addresses

On the router interface, enter `ipv6 nd managed-config-flag` and `ipv6 nd prefix 2001:db8:1::/64 no-autoconfig` with your network prefix. Set up a DHCPv6 server as well. In a router advertisement, the A flag for that prefix is now clear. A new host can still learn its gateway. Use `no ipv6 nd prefix 2001:db8:1::/64 no-autoconfig` to let hosts make addresses again.

### Switch traffic priorities

Switches recognize `mls qos` and the interface commands `mls qos trust cos` and `mls qos trust dscp`. They explain that quality of service is not simulated on switches and save no setting. Routers take `class-map`, `policy-map` and `service-policy`: see Quality of service below.

### Quality of service

On a router, `class-map` sorts packets (by DSCP mark, access list or protocol), `policy-map` says what happens to each class (`priority`, `bandwidth`, `police`, `set ip dscp`) and `service-policy output NAME` puts it on a port. Priority and bandwidth matter on a port with a line rate, such as a serial line, while packets are waiting. `show policy-map interface` counts, for each class, the packets sent, dropped and waiting; the one being sent counts as waiting. A policy never drops ARP, routing protocol messages or GRE keepalives, also inside a GRE or IPsec tunnel; a real router may, so keep room for them there. IKE, which sets up a VPN, has no such exception. If `clock rate` or `bandwidth` is lowered until the port cannot carry an output policy's `priority` and `bandwidth`, the policy is taken off the port and the console says so.

### Power and password recovery

Each device has a power switch, on the device's card and on its **Physical** tab (in a console, `power off` and `power on`). A device that is off has its links down. A router or switch starts again from its saved configuration, so Studio asks first when there are unsaved changes; **Undo** brings them back. To recover lost passwords, turn the device on and type `break` in its console before anything else. The lab **Recover a router whose passwords are lost** walks through it.

## 4. Use the console

Press **C** on a focused device or use its console button, such as **Open console on R1**, in the **Device** panel. To use the CLI inside a device window, select the device, choose **Open device** in its panel, then choose **CLI**. Double-clicking a router or switch opens its device window on that tab.

In either command field, press **Tab** to finish a unique abbreviation such as `sh` for `show`. If several commands match, the text stays as typed. **Ctrl+Space** and **Complete** also work. Press **Shift+Tab** to leave the field with your text intact, or **Tab** to move forward from an empty field. **Escape** inside the console or device window closes it and returns focus to the control that opened it. Type `?` to list commands. Several consoles can be open as tabs.

A console `ping` sends five requests on a router or switch and four on a PC. Read the last line for the success rate. Use `ping 10.1.0.53 repeat 1` for a single request. Each request appears separately in Simulation.

Use `show version` to see how long the device has been running. Adding a static route, naming a VLAN, editing an access list or changing a port description keeps unrelated neighbors and learned addresses.

Save the project before refreshing or closing the page. Your browser may ask you to confirm leaving with unsaved changes. Saving a device’s startup configuration updates that device inside the project. Use **Save project** to keep the whole network.

Configuration typed in a console changes the network on the map straight away, and `ping` and `traceroute` add their frames to the
playback.

While a `ping` or `traceroute` is running (in Simulation mode it waits for you to step Forward), the console is busy, as a router's is: there is no prompt, and anything you type is ignored, not run. It ends by itself, or press **Ctrl-Shift-6** (the Stop button does the same) to abort it: the remaining probes are cancelled, the probe in flight is removed from the actions list (it does not stay as an action that finishes silently; frames it already put on the wire stay in the history, under no action), the console prints what was sent and answered so far, and the prompt comes back.

![The console on router R](img/studio/4-console.png)

## 5. Build your own network

Use the toolbar above the map to build and edit the network. On a phone, open **Add device** to choose a device type and model.

1. **+ Switch, + Router, + Host, + Server** add a device. You start with an **S2960** switch, an **R4331** router, a **PC** and a **SERVER**. **Auto** connects the router’s G0/0/0 to the switch’s copper G0/1, then uses G0/2 for a second router. Use the menu beside each button to change models. If your activity uses `interface g0/0` and `interface s0/0/0`, choose **R1941** or **R2911** under **Course** before adding the router. Both have two serial ports and a console. Choose **R2911** if you also need a third copper port (`g0/2`). Choose **S24** for fiber uplinks or **L3-24** for a Layer 3 switch. A model device starts with its built-in ports. **Generic** gives the old kind whose ports appear as you cable it; for a switch that choice is called **Linux virtual switch** (it behaves like the Linux bridge used in cloud hosts and was checked frame for frame against real Linux). Double-click a model device and open its **Physical** tab: the front panel has a link light on every port (green connected, amber blocked by spanning tree, red err-disabled or a wrong cable, off notconnect). Hover a port to see what is plugged into it, click it for its details.
2. Under **Cables**, choose **Auto** or a cable type, then click two devices to connect them. **Delete** removes a cable or device when you click it.
3. Choose **Select**, click a device, and edit its hostname, addresses and gateway in the **Device** section. Studio checks every change
   with the same validator as `openpacketrouter check` and shows the problem instead of applying a bad change.
4. Drag devices to arrange them.
   **Ctrl+C**, **Ctrl+X**, **Ctrl+V** and **Ctrl+D** (**Cmd** on a Mac) copy, cut, paste and duplicate selected devices. **Delete** removes all selected devices. **Ctrl+A** selects every device, and **Shift+click** (or **Shift+Enter** from the keyboard) selects several. Copies keep the cables between them.
5. **+ Note** puts a text note on the map and **+ Box** a box you can label, to show what belongs together (on a phone, both are inside **Add device**). Drag a note, or a box by its edge or label, and resize a box from its bottom right corner. With the keyboard, Tab to one, press **Enter** to edit it, use the arrow keys to move it (Shift and the arrow keys resize a box) and **Delete** to remove it. **Ctrl+Z** undoes a note or box change and **Ctrl+Y** redoes it. Notes and boxes are saved with the project and in share links; they never change the network and are not part of a downloaded network file.

A newly placed IP phone or access point takes its power from the cable: connect it to an access port of a PoE switch, or tick **Own power supply plugged in** on its **Physical** tab. Until then the map shows **No power** and its links stay down. On a PoE switch, set a port's power under **Config**, **Interfaces**, and see the watts in use under **Device** or with `show power inline`.

To build with the keyboard, tab to a device button such as **+ Host** and press **Enter** or **Space**. Studio places the device at the next free position, focuses it on the map, and announces its name. To choose the position with a pointer, click the device button and then click the map.

Open **Topology devices and ports** below the map to select a device or read its port media, cable peers and port states. In **Connect ports**, choose **Device A** and **Port A**, then choose **Device B** and a compatible **Port B**. Activate **Connect** to add the cable. Occupied ports are left out of the choices. Copper uses automatic cable selection, and a serial connection lets you choose the DCE end.

![Three devices, cabled, with the edit form open](img/studio/5-editor.png)

Under **Files**, use **Download network (JSON)** or **Download network (YAML)** to download the network, or **Download actions (JSON)** to download the list of actions.
**Open network file…** and **Open actions file…** load those files again. **Share link** copies a link that opens the network and its actions. If the network is too large to share as a link, use **Save project** and share the file. **Restore autosave…** brings back a project saved in this browser.

## 6. The student guide

Open **Student guide** beside the map for the lab’s exercises. Use the run buttons or open a device’s **CLI** tab to enter commands. In the bottleneck lab, **run on PC** opens PC’s console and enters the command beside the button.

![The guide with run buttons](img/studio/6-student-guide.png)

A lab that you saved, shared or restored shows its guide again when you open it. A share link made with an older Studio opens without one. There is a run button only for a device that
still has its name. The guide stays with that work even after large changes; **New** starts a project without one.

To read the guide with the keyboard, Tab to it and use the arrow keys, Page Down or Space. Printing the page from the
browser prints the whole guide or instructions, without the map and controls. **Files → Print map** still prints the map.

## 6b. Check your work (students)

A lab with practice checks has a **Checks** list at the top of the right side. Choose **Check my work**. Each line then says:

- **Done**: it works.
- **Not yet**: it does not work yet. The line below says what was seen, such as `No reply from 10.0.2.10`. Fault-finding labs
  leave that line out, so that you do the finding.
- **Settling**: the network had not finished starting. Check again.
- **Cannot run**: the check itself has a problem, such as a device that is no longer there. Tell your teacher.

Open **Hint** if you are stuck. Fix something and check again. The checks run on a copy of your network started from your current
settings, with every device freshly started, so your own network is not changed. Things it has learned while running (MAC tables,
counters, a port shut down by a violation) are not part of the copy; the panel names the ports that are err-disabled now.
**All checks pass** means the listed checks pass, not that every step of a lab has been done. This is for practice: nothing is
graded or sent anywhere.

## Write an activity

Open your finished network and choose **Files → Instructions and checks**. Write the task and
review the preview. You can use headings, lists, emphasis and backticks. For example,
“On PC1, try `ping 10.0.2.1`” gives the student a command to run. Use a separate paragraph for each device.
Links and pictures
appear as plain text. A saved copy of a built-in lab shows the lab’s guide again, unless you wrote instructions of your own:
those are shown in its place.

Choose **Suggest checks**. Review the ticks, then choose **Add selected**. With up to 20
suggestions, pings start ticked. Edit the sentences and try the checks. Choose **Save**,
then **Save project** to keep your finished copy. Remove the settings students should
supply and try the checks again. Save that starting network as a separate project.

## 6c. Practice checks (teachers)

To add checks to your own network, open **Files** and choose **Instructions and checks**. A project that already has checks
also has an **Edit checks** button beside them.

1. **Add check** and write the sentence the student reads, such as "PC1 can reach the file server".
2. Choose the kind: a ping or connection that must work or must fail, a name lookup, an address, VLAN, trunk, port state, route,
   neighbor, spanning tree root, HSRP role, stored file, configuration line or saved configuration. Prefer results (a ping) over exact
   configuration, so that any correct solution passes. A configuration line matches lines that begin with your text, as
   `show running-config` prints them; `int` may stand for `interface`, and `interface fa0/1, fa0/2` asks for the line under each of
   those ports. For a line one level further down, write both headings with `>` between them, such as
   `policy-map WAN > class VOICE`. You can also require the whole line to match, the line to be absent, or that no other line is
   under the same heading. Settings that are on by default are often
   not printed, so they cannot be checked this way.
3. Add a hint if you like, and use **Move up** and **Move down** to order the list. In a fault-finding exercise, tick **Show only
   whether it is done**, so that the result does not say what is wrong.
4. **Try checks** runs them on the network as it is now. On your finished network they should all pass; on the starting one they should not.
5. **Save**, then **Save project**. The checks are stored in the project file as plain text; students can read them.

The same checks run from a terminal, on a project or network file:

```bash
node cli/bin/opr-cli.mjs mylab.opr --check          # exit status 0: all done, 1: some not yet, 2: no usable file or no checks
node cli/bin/opr-cli.mjs mylab.opr --check --hints
```

Up to 50 checks run. A "must fail" check counts only when something stops the traffic:

- It says **Not yet** if the sender has no address, or if the target could not be reached even with access lists, firewall rules,
  port security, DHCP snooping, ARP inspection, 802.1X and VLAN separation taken away (no route, a port down, a wrong gateway).
- A refused connection counts: the target answered and said no.
- It says **Cannot run** if the target is not an address, a device name or a name the sender can look up.

## 7. Linux comparisons

Above the student guide, **Behaviour checked against real Linux** names the features in the lab that have a comparison.
Open **What was compared** for details. The student guide points out teaching scenarios that haven't been compared.

![Linux comparisons for the spanning tree guards lab](img/studio/7-badge.png)

## 8. Spanning tree guards

A switch that has BPDU guard or root guard on a port gets an extra **guard** column in its spanning tree table. Here SW1's p1 has root
guard and is held in *listening* because SW2 claims to be a better root, and p2 has BPDU guard and was shut down by the first BPDU from the
rogue switch SW3.

![SW1 with its guard column](img/studio/8-stp-guard.png)

### Phone calls

Double-click an IP phone and choose the **Phone** tab to see its line number, dial on the keypad, answer, decline or hang up. After a call it shows how many voice packets arrived and their delay and jitter. In Simulation mode, open a voice or call control packet to see its priority marking. The phones need a call manager on a router and DHCP option 150: see [Set up IP phones and make a call](labs/net-19-ip-phones.md).

## Keyboard and phones

Use the skip link to jump to **Network map**. Tab moves between devices and cables and brings the focused item into view. On a device,
Enter selects it, C opens its console and the arrow keys move it. Use **Fit** to see the whole network, or zoom in and drag an empty
part of the map to see details. For exact port choices, open **Topology devices and ports**. On a phone, swipe beside the map to
scroll the page. The columns stack below the map and the project buttons fold into one **Project** menu.

The playback bar (Realtime / Simulation switch, the **Send test packet** quick ping with its From and To pickers, and the step and play controls) sticks to the bottom of the window beside the map on laptops, so it is on screen without scrolling. The
Simulation event list is resized by dragging its handle, by the **+** and **-** buttons, or with the arrow keys on the handle. On a phone the
front panel of a hardware model scrolls sideways inside its box so every port stays at least 24 px wide.

Colour is never the only signal. A blocked or down port light carries a cross, a listening, learning or unplugged one a bar, and the
legend says so; the focus ring is dark with a white inner ring so it shows on any surface. A refused edit in the side panel is marked
invalid and explained next to its field, and error messages are announced. While auto-play runs the frame counter and step text stay
silent for screen readers; one line says where it stopped.

A screen reader reads what a console or Command Prompt prints, and the result of a test packet you send. Long output is
shortened; read the whole of it in the window. **Escape** closes the front device window, also from the controls behind it,
except in a list, a text field or a menu, which use Escape themselves.

Floating windows manage focus. Opening a device window, the console, the frame inspector or the port picker moves focus into it, and
closing it (Escape or its close button) puts focus back where it was. Tab strips (device window, console) and the Realtime / Simulation
switch are one tab stop: use Left and Right (Home and End on the tab strips) to move and select; Tabs link to their panels.

## For developers: regenerate the screenshots

`node tests/studio/shots.mjs` rewrites the pictures in `docs/img/studio/` from the current Studio.

## Import an action script

Under **Files**, choose **Open network file…** to open a JSON or YAML network. Then choose its script with
**Open actions file…**. Studio confirms how many actions it loaded and starts a new
run from the beginning with that script. The Actions panel lists the scheduled
actions. Let the Realtime clock run or use **+10 s** or **+60 s** to advance the
clock and see the results.

## Save and recover a Studio project

**Save project** writes one `<name>.opr` file with the network spec, actions, and map positions (the file is JSON; the older `.opr-project.json` name still opens).
**Open project…** reads a `.opr` file and also accepts a standalone JSON or YAML network file. Use **Files** when you need individual network or actions files.

**New**, the example picker, and opening a project or network file ask before replacing unsaved changes.
**Restore autosave…** asks the same question when you select a recovery point. The confirmation opens
with focus on **Cancel**. Press Escape to keep working on the current project. The confirmation tracks
changes since the last project load or successful **Save project**. Starting or opening a project clears
the share link from the address bar.

Studio keeps up to five recent recovery points per project in this browser. **Restore autosave…**
lists them by time and shows the device count for each point. Reopening a saved project file continues
its recovery history in the same browser. Recovery also imports the previous single autosave if one
exists.

After deleting a device or cable, choose **Undo delete** in the toolbar or press Ctrl+Z (Command+Z
on macOS) before making another edit. Undo restores the deleted device or cable together with
associated project data such as the device position and attached cables.

### For developers: Desktop bridge

Studio's `projectToFile(project)` writes a JSON string with `format: "opr-project"`, `version: 1`,
`spec`, `actions`, and `layout`. The layout maps device names to numeric `{x, y}` coordinates. Notes and
boxes on the map are an optional `annotations` list. Simulation's filters are an
optional `capture` object, `{hide: [protocol], device, address}`. Studio
can also write an optional `id` to track recovery history across opens. `fileToProject(text)` returns
`{spec, actions, layout}` or throws an error for invalid input. A standalone spec yields empty actions
and a null layout so Studio can supply its own.

A desktop preload can provide either or both methods on `window.oprDesktop`. Each method may return
a value or a promise.

- `saveProject(text)` receives the serialized file contents. Return `false` or `null` if the user
  cancels, or resolve successfully after writing the file. Reject or throw if the write fails.
- `openProject()` returns the selected file's text, or `null` or `undefined` on cancel. It may also
  return `{text, name, actionsText?}`: a plain spec (JSON or YAML) as `text` with the contents of the
  `.actions.json` beside it as `actionsText`. Reject or throw if the read fails. Studio validates the
  returned text and handles replacement confirmation.

The Electron app also sets `window.oprDesktop.isDesktop`, and uses three more optional members:
`onMenu(callback)` (the File menu asks Studio to `new`, `open` or `save`, which run the toolbar
functions, and to give a `snapshot` of the spec for the terminal window), `ready()` and
`documentState({dirty, loaded, fromFile})` (the window title and the close prompt follow Studio's
unsaved state, and Save writes back only to a project file that was just opened).

Studio uses the browser download or file picker for each method the desktop bridge leaves out.

## Quick ping and test playback

In the playback bar, beside **Realtime** and **Simulation** (in both modes, and visible without scrolling on a laptop), choose a **From** device and a **To**
device address from the map's devices. Select **Send test packet** to send one
ping. The destination list includes IPv4 and usable IPv6 addresses, including
addresses learned automatically. Link-local IPv6 is offered when the source
can reach the target on a directly connected cable. For UDP, TCP, or HTTP, open **Send a packet** under **Actions**, choose the protocol and destination, then click **Send**.

In Realtime, a ping finishes as the clock runs. In Simulation, select
**Forward** to move it along. Select **Follow this test** on the ping's action
or in its frame inspector to tag its frames **This test**. **Forward** then
skips other traffic on the way to the test's next visible frame. Use
**Only this test** to hide other traffic in the timeline or event list and
**Stop following** to resume stepping through all visible traffic.

If a ping times out while ports on the path are still starting, the action
shows an estimate in network seconds. **Retry test** advances the network
clock by the remaining estimate and sends the same ping again.

## First-run notes

The **Lab** picker groups labs by topic. The legend and protocol filters list only protocols that appear in the run. **First frame** selects the first available frame and leaves the network running as before.

## For developers: lab recipes

For shell commands, open the lab’s Markdown guide in the [lab index](labs/README.md) and go to **Run it from a terminal**. Studio hides that section and any **For developers** sections.
