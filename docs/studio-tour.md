# Studio tour

A short look at what the Studio does. Start it with `npm run studio` from the repository root and browse to `http://127.0.0.1:8640/`. The longer walk-through is [studio-guide.md](studio-guide.md). Every picture here is produced by `node tests/studio/shots.mjs`.

![The VRRP gateway lab mid-run](img/studio/11-hero.png)

**A lab on the map.** Pick an example lab and the Studio draws its devices and cables, runs the actions on the engine and lets you step through every frame. Here the VRRP gateway lab is paused on frame 57 of 112: an ARP request from H1 is crossing the cable to switch S1.

![Three devices cabled in the editor, with the edit form open](img/studio/5-editor.png)

**Build your own network.** The toolbar above the map adds switches, routers, hosts and servers. Choose a type under **Cables** to join two devices. The form beside the map edits hostnames, addresses and VLANs. The spec is checked as you go, the same way `openpacketrouter check` does it.

![Playback paused on a frame](img/studio/2-playback.png)

**Playback.** Play, pause and step through the run, or click an action to jump to it. In Realtime, choose **Follow newest** to keep up with new frames. Each frame description says what was sent and where it went.

![Protocol filters and the event list](img/studio/9-filters.png)

**Filters and the event list.** One checkbox per protocol that appears in the run, with its frame count (ARP 25, ICMP 18 and DNS 6 here). Unchecked protocols are skipped when you play, and the event list (bottom right) has one row per frame; click a row to jump to it.

![The console on router R](img/studio/4-console.png)

**Consoles.** Double-click a router or switch to open its **CLI** tab. Press **Ctrl+Space** or choose **Complete** to complete a command. Configuration you type there changes the network on the map.

![A router's OSPF panel](img/studio/10-ospf-panel.png)

**Protocol panels.** Click a device to see its state at the current frame. For router R2 in the OSPF lab that is the neighbors, interfaces, routes and the link state database for each area, next to the usual routing and ARP tables.

![SW1 with its guard column](img/studio/8-stp-guard.png)

**Switch details.** A switch panel shows its MAC table and spanning-tree roles; with guards configured it adds a guard column, as here for SW1 in the guards lab.
