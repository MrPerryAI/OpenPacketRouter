# Changelog

All notable changes to OpenPacketRouter. Every feature listed under "Validated" is compared frame for frame against
real Linux (kernel, FRRouting, dnsmasq, keepalived, …) in CI; see `validate/` and `docs/STATUS.md`.

0.9.0-beta is the first public beta. The owner decides when v1.0 is released.

## Unreleased

- EIGRP shares the load: traffic uses every installed path, equal ones alike and, with `variance`, slower ones in proportion to their metric. Each source and destination pair stays on one path. Before, only the best path carried traffic.
- `show ip protocols` includes EIGRP, with its maximum paths and variance.
- Quality of service on routers (a teaching model): `class-map`, `policy-map` and `service-policy` give a phone call or a ping priority over a download on a slow line, limit or mark traffic, and `show policy-map interface` counts each class.
- VTP (versions 1 and 2, a teaching model): VLANs made on a server reach the other switches over trunks, with server, client, transparent and off modes, domain, password and revision number, so a switch with a higher number can be seen replacing everyone's VLANs.
- With `pvst` or `rapid-pvst`, trunk ports whose native VLANs differ are blocked in both VLANs, an access port facing a trunk is blocked too, and `show spanning-tree inconsistentports` and the log say why. Before, two such trunks could loop.
- Lab guides show the prompt each device really prints, and say whose console it is when the prompt shows another name.
- Routers and Layer 3 switches take more than one IPv4 address on an interface (`ip address A M secondary`), in the CLI, the project file and Studio.
- Studio: a cable whose port has its own settings, such as a fiber port's media type, can be deleted; the settings, including a routed port's addresses and routes, come back when the port is cabled again.
- `mdix auto`, `no mdix auto` and a few other switch settings no longer restart spanning tree on every port.
- Redistributing OSPF, EIGRP or RIP into another protocol also carries the connected subnets it runs on, as Cisco routers do.
- `show ip dhcp pool` no longer counts fewer than 0 free addresses.
- A ping, traceroute or test packet into a broadcast storm ends unanswered within a few seconds instead of freezing the page.
- A port that BPDU guard shut is listed as err-disabled.
- A frame still on a cable that is unplugged, cut or without power no longer arrives, so neighbors drop at once.
- The settings of a port that has no cable survive `write memory` and `reload`, and a saved configuration still boots after a cable is deleted.
- Studio: your own faulty cable gets its warning in a lab that has the same fault elsewhere.
- After `erase startup-config`, the restart message no longer says there is a saved configuration.
- `no network ADDRESS/PREFIX area N` works under `router ospf`.
- The Actions panel shows VLAN 1, not vlan 0, for a switch without VLANs.
- Studio: an old MAC table entry reads "aged out".
- Studio: the frame inspector names the fields and flags of a spanning tree frame.
- Studio: when a router module cannot be removed, the message lists the settings to clear and says when to enter `write memory`.
- Studio: the replies to a ping take one place in Restore autosave, so earlier work stays in the list.
- Studio: labs with a faulty cable to find open without a warning, and the warning for your own file names the devices and ports in plain words.
- Fit serial and copper Gigabit modules on course routers in Studio or in a project file.
- Switches explain that quality of service is not simulated when students enter `mls qos` or `mls qos trust cos` or `dscp`.
- Use `ipv6 nd prefix PREFIX no-autoconfig` to keep hosts from making their own addresses from an advertised network.
- Studio: the lab guide can be scrolled with the keyboard.
- Studio: a lab that you saved, shared or restored shows its guide again.
- Studio: printing the page prints the whole lab guide or the instructions, without the map and controls.
- Studio: screen readers read console and Command Prompt output, the questions a command asks, and the result of a test packet.
- Studio: a device's spoken name includes the address written under it, and screen readers find only tabs in the console's tab list.
- Studio: Escape closes the front device window from the controls behind it too.
- Studio: a damaged project file is refused with a short message.
- OSPF: a border router announces its backbone network to its other areas right after it starts, and withdraws routes from other areas when it has no backbone neighbor left.
- OSPF recalculates routes immediately after a quiet spell and spaces out updates when several links change together.
- With two border routers between the same areas, the route to a cut network can stay for 5 to 10 seconds before every router drops it. Real OSPF routers do the same.
- A passive OSPF port on a LAN shows Waiting for 40 seconds after it comes up. Its network is advertised from the start.
- More lab consoles open under their map names. The cabling and plant labs explain when to press +60 s before testing.
- The port list in Studio puts the ports the cable does not fit at the end. The Actions list of a course lab starts empty.
- A server asks for its client's MAC address again about 5 seconds after a connection starts, as Linux does, unless it answered the client in the meantime. An answer in the first tenth of a second does not count.
- `?` describes a command by what it does, not by the last word of another command. For example `ssh`, `login`, `logging`, `ntp` and `vlan` were described wrongly.
- TCP now measures how long replies take, so a slow cable alone no longer causes unnecessary resends.
- Switches reject a lower broadcast limit above the upper limit in packets per second.
- Switches stop at eight ports when you build a channel in on, desirable or auto mode. Existing projects with larger channels still work, but pasting such a configuration into another switch adds only the first eight.

- At most eight cables of an LACP port-channel carry traffic, as on a real switch. The others wait as hot standby (`H` in `show etherchannel summary`) and take over when one fails.
- Removing a cable from a switch with no model no longer leaves a project that cannot be opened because of settings on that port.
- The map and the front panel say when storm control shut a port.
- New: `switchport protected` keeps the protected ports of a switch from reaching each other.
- New: `storm-control broadcast level` sets the limit as a share of the port speed or in packets per second, and `storm-control action shutdown` or `trap` chooses what else happens. A lower threshold is not simulated.
- New: `spanning-tree link-type`, `lacp port-priority`, `lacp system-priority`, `banner exec`, `service dhcp`, `login delay`, `login on-failure log`, `login on-success log` and `show ip dhcp server statistics`.
- `show spanning-tree` marks a shared link `Shr`, and `show lacp neighbor` shows the system priority.
- On a switch that gives no power, `power inline` and `show power inline` name the models that do.
- Studio: when a lab's actions have failed, for example the TCP uploads before the PC had an address, **Run the actions again** restarts the network with your settings.
- Studio: in Simulation a narrow frame list says how much data each TCP frame carries, or ACK and SYN for the others. The TCP congestion window has a table of its own that fits the side panel.
- Studio: a cable's **Type and length** shows the state and the Apply button together on a small screen, and clicking the map or a cable with the mouse no longer draws a black frame.
- Labs: the port scan lab's checks now need the whole permitted range, with a hint for the rule. The service desk lab's last check is no longer done before you start. Several labs' routers and switches open under the names their guides use.
- Practice checks: a web page check can ask that two visits get different pages, and a connection check can count a refusal as reaching.
- New: IGMP snooping and a querier on switches (`ip igmp snooping`), so a switch can send multicast only to the computers that joined the group. PCs and servers join, leave and send to groups in Studio or at the Command Prompt.
- TCP now paces long transfers and shows the congestion window after ten segments. Existing short transfers keep their frames and display. Longer streams in saved projects can take more round trips, especially after loss. Default acknowledgments are unchanged.
- In a capture of an OSPF LAN, a router answers a link state request to the group address, as real routers running FRRouting do.
- A switch takes an `ip default-gateway` that is outside its subnet. As on a real switch it does not work, and typing the right one replaces it.
- On a subinterface, `ip ospf cost`, `standby` and `vrrp` settings can be typed before the address, and stay when the address is removed.
- A PC can `ssh` to an IPv6 address.
- OSPFv3 has `default-information originate [always]`.
- Removing an interface setting that was never made, such as `no ip access-group` or `no standby 1 priority`, now says nothing.
- `ip route` takes `name`.
- `enable` and `username` take `algorithm-type scrypt secret`, shown as `secret 9` in the running configuration.
- New: `show ssh`, `show etherchannel port-channel`, `show etherchannel load-balance` and `port-channel load-balance`.
- `clock rate` on the DTE end of a serial cable is refused and says which end to set.
- Studio guide buttons follow the device named for each command and disappear when several devices are requested.
- NET-33 adds a patch room for matching connectors and modules. NET-34 asks students to restore access between VLANs and share web requests.
- A device or note can be placed where a cable or a wall's edge runs. Such a click was ignored before.
- A shortened `telnet` or `ssh` at the Command Prompt, such as `tel`, shows the session and hides the password.
- A router's Services tab makes IPv6 DHCP pools, serves them on an interface with the managed or other flag, and adds DHCPv6 relay, without typing commands. A PC or server can choose DHCPv6 in IP Configuration.
- After you delete or rename a device, a new start time changes only the action you edited, and Undo brings waiting actions back. A renamed device's waiting actions run under its new name.
- An action has the same number in the Actions list, Start times and frame details. Undoing a rename keeps the actions in their order.
- A password typed at `telnet` is no longer readable in saved projects, autosaves or share links. The simulated Telnet packets still show it, as real Telnet does.
- Lines pasted after a `telnet` or `ssh` that does not connect are not run, so a password among them is not shown.
- A prompt such as `nslookup` opened in the Console stays in the Console, also after you used `ftp` or `telnet` at the Command Prompt.
- A big network saved without device positions opens as a readable map: routers in the middle or on top, end devices in rows next to their switch, no device covering another. Names on crowded maps stop growing before they run into each other, and laptops packed around one access point are drawn smaller.
- Practice checks on a cable can ask for unshielded cable and for the kind of transceiver at both ends.
- Each DHCP pool in a Linux export gives clients its own gateway, DNS server, domain and lease time, also through a relay.
- Standby settings on a router port or a VLAN interface survive reopening a project before you assign a virtual address.
- On a PC or server, removing the IPv6 address that reaches the default gateway removes the gateway too, and says so.
- Shutting down a PC or server port clears its learned IPv6 address and default route at once. They return after `no shutdown`.
- Deleting a device removes its actions, also those still waiting, from the Actions panel at once. Undo restores them.
- After clicking a device and then a wall, note or cable, Delete removes only what you clicked last.
- A blocked FTP data connection is explained in a sentence.
- The Command Prompt shows only what you typed and were answered there, including the first replies from `ftp` and `nslookup`.
- Cabled PCs and servers can clear automatic IPv6 settings with `no ipv6 address` and keep the cable connected.
- In Studio, Select All followed by Delete removes the highlighted devices even when a note or wall has focus. If deleting or cutting devices removes actions, Studio explains how to undo it.
- Shutting down a switch VLAN interface clears its learned IPv6 address and default route. Editing an address no longer reports a route loss when the route is still there.
- Linux DHCP exports allow requests from remote networks to arrive through another interface.
- Router subinterfaces keep standby settings across saves even before you enter the virtual address.
- On PCs, laptops and servers, `ftp HOST` keeps a connection open for file transfers and hides the password as you type.
- On the same devices, `nslookup` opens a prompt for repeated lookups and lets you change the DNS server or record type.
- IPv6 works over HDLC and PPP serial links on the router models with serial ports, and OSPFv3 treats them as point-to-point. A static IPv6 route can use the serial exit port alone, with an optional distance.
- Choose R1941 or R2911 beside **+ Router** for activities that use G0/0 and S0/0/0. R2911 also has G0/2.
- In Simulation, you can watch a packet on the map and read its event and device details together as you step forward or back.
- Exports with a subinterface that is left out also leave out its DHCP pool and RIP, RIPng and BGP references to it. The OpenWrt export puts a native VLAN subinterface on the untagged port.
- `sh v br ?` shows the same help as `show vlan brief ?`.
- `ipv6 address autoconfig` and `no ipv6 address autoconfig` on a switch's VLAN interface no longer restart the switch: leases and learned addresses stay, and the address arrives within seconds of a router advertising. The switch also asks again when the VLAN interface comes up.
- A switch lists a VLAN interface whose only setting is `ipv6 address autoconfig`, and `no ipv6 address` with no argument takes autoconfiguration away as well as typed addresses.
- Describing VLAN 1 leaves it down until you assign an address, request DHCP, turn on IPv6 or use `no shutdown`. An explicit `shutdown` stays in effect even after reopening the project.
- `no ip nat inside` and `no ip nat outside` remove the matching NAT role on a port or subinterface.
- Linux exports explain which DHCP relays were left out because their interfaces have no IPv4 address.
- On a subinterface without an IPv4 address, the CLI asks you to add one before setting standby or VRRP priority, or EIGRP hello and hold times. OSPF cost needs an IPv4 or IPv6 address.
- `no ip address` and `no ipv6 address` on a subinterface are refused while a setting needs that address, and the message names the commands to type first. The running configuration can then always be pasted back.
- `configure` on its own enters configuration mode, and a Layer 3 switch port accepts `switchport trunk encapsulation dot1q`.
- New routers use the R4331. You can enter `interface g0/0/0`.
- New switches use the S2960. Auto connects routers to its copper ports G0/1 and G0/2.
- In Studio, Ctrl or Cmd with C, X, V, D and A copy, cut, paste, duplicate and select all devices; Ctrl+C on a device no longer opens its console.
- Studio selects several devices at once (Shift+click, Shift+Enter or select all), to copy or delete them together.
- `show crypto key mypubkey rsa`, `show controllers serial 0/1/0` and `no encapsulation dot1q` are accepted. A subinterface with no encapsulation carries no traffic until it gets a VLAN again, so two swapped VLANs can be fixed.
- `ip arp inspection validate src-mac dst-mac ip` drops ARP packets whose addresses disagree on untrusted ports, and `show ip arp inspection` counts them.
- `ip ssh time-out` and `ip ssh authentication-retries` limit an SSH sign-in, and `show ip ssh` shows both limits. A sign-in that takes more than 120 seconds (or the time set) is now closed.
- VRRP can be typed as `vrrp 1 ip A.B.C.D`, and `show vrrp brief` lists one line per group. `no vrrp 1 ip`, `priority` and `interval` take a setting away.
- `show running-config interface NAME` (`show run int g0/0/0`) prints one interface, also a VLAN interface, port-channel, subinterface or loopback.
- `show etherchannel summary` lists a port-channel with no members, per-VLAN spanning-tree settings on a port-channel stay after its members leave, and a refusal for an interface range names the port once.
- `show running-config` no longer drops more aged-out typed secure MAC addresses than newly learned ones need.
- `encapsulation dot1q` alone on a subinterface of a cabled router port with no address no longer makes later commands report configuration errors.
- `ipv6 router ospf` with no interface yet is still there after saving and opening the project again.
- A router subinterface takes `description`, `shutdown`, `ip access-group`, `ip helper-address`, `ip nat` and `ipv6 nd ra suppress` before it has an address. `ipv6 nd ra suppress` there no longer makes later commands fail.
- Layer 3 switches have `traceroute` to an IPv6 address.
- `ping` and `traceroute` with `source IFNAME` work on a PC whose IPv6 address came from a router advertisement or DHCPv6.
- VLAN 1 stays in `show ip interface` after `interface vlan 1`, and `shutdown`, `no shutdown` and `description` work on it before it has an address. Other VLAN interfaces take `shutdown` and `description` too.
- In Studio, a test packet sent in a lab no longer brings up the hint about actions that run automatically.
- `traceroute` to an IPv6 address takes `source IFNAME`. To a link-local address on a router with several links, it now says to add it.
- The OpenWrt export leaves EtherChannels and their member ports out and says so, instead of bridging the cables one by one.
- `show ip interface` and `show controllers` work without a name, and `show interfaces vlan 1`, `show ip interface` and `show ip interface brief` show VLAN 1 before it is configured.
- `spanning-tree loopguard default` turns on loop guard for every port without its own setting; `spanning-tree guard none` leaves a port out.
- Switches take fixed MAC table entries with `mac address-table static`, shown as STATIC.
- Port security addresses can expire: `switchport port-security aging time`, `type` and `static`, with the time left in `show port-security`.
- `ipv6 enable` turns on IPv6 with only a link-local address. Link-local addresses can now be pinged; name the interface with `source` when there is more than one.
- EtherChannel with PAgP: `channel-group N mode desirable` and `auto` (with or without `non-silent`), `channel-protocol`, `show pagp neighbor` and `show pagp internal`. It is a teaching model, and Linux and OpenWrt exports leave such channels out and say so.
- CDP logs a native VLAN mismatch between two switches. New commands: `show interfaces transceiver`, `show ip arp inspection statistics`, `show ip flow export` and `show dhcp lease`. Several lab guides now say when to wait and what a refused connection looks like. `sh int tr` is now ambiguous; type `sh int tru` for trunks.
- Teachers can write instructions in Studio and choose practice checks suggested from a finished network.
- PCs update their IPv6 gateway when a router changes its link-local address or shuts down an interface. Undo keeps earlier commands after a pasted restart or power off.
- IPv6 advertisements with `ipv6 unicast-routing`: a port with only a link-local address gives PCs their gateway, `ipv6 nd prefix` adds to the connected prefix instead of replacing it, and a layer 3 switch with `no ip routing` still forwards IPv6. `ipv6 nd suppress-ra` is accepted. Saved projects without `ipv6 unicast-routing` behave as before.
- Desktop app: Save, Save As, New, Open and Open Recent in the File menu act at once; they waited ten seconds. Closing the app with unsaved changes works: Save saves and closes, Discard closes, and text not saved in a computer's text editor is asked about.
- `ipv6 unicast-routing` alone now makes a router or layer 3 switch advertise its connected /64 prefixes, so PCs set to autoconfigure get an address. Older projects behave as before until the command is typed. In a finished copy of lab SRWE-21 saved before this version, type it once on R1 and R2 for **Check my work** to pass again.
- Fixed: after a router restarts, others no longer keep an old OSPF record that has the same number as a new one. OSPFv3 waits as long as FRRouting before it acknowledges or accepts a repeated record.
- Fixed: **New** and opening another lab ask first when a computer's text editor holds text that is not saved.
- `ipconfig /renew` finds a new DHCP server when the old one no longer answers. A saved 802.1X switch no longer lets a wrong password in through critical access while its own ports are starting. `show monitor session N` works, and a Wi-Fi client that is not connected is drawn as a faint dotted line.
- Lab checks recognize older network and DHCP commands, verify remote login settings and phone numbers, and check the switch and duplex after repairs. Saved routers keep their clocks through a restart. A wrong 802.1X password no longer passes because a port opened before the server answered.
- Whole DHCP pools show their network and mask. Monitoring lists recent traps so a configuration change no longer hides a link failure.
- PCs and servers say when a command needs `configure terminal` first. Telephone and TV cable runs no longer claim a speed of 1 Gb/s, and a new TCP connection is no longer labelled a retransmission.
- **Check my work** checks the passwords and shared keys in the file, mail and server login labs, the type of the help desk access list and which ports can accept DHCP replies. Guides now spell out the root election, gateway failover, address reservations and backup tasks.
- A laptop keeps asking for an address after joining Wi-Fi. A new IPv6 prefix reaches computers already listening. Turning on port security clears old dynamic addresses on that port.
- Running configurations show BGP masks, OSPF wildcards and areas, and the guard commands used in class. Interface status shows duplex and automatic negotiation. A new TFTP upload can replace a completed file.
- Fixed: when a single-tree switch passes along a per-VLAN spanning tree message, a switch that receives it on an access port or in the wrong VLAN now blocks the affected ports until the mismatch clears. As on Catalyst switches, an access link behind a switch without per-VLAN spanning tree can now be blocked (look for `%SPANTREE-2-TYPE_BLOCK`), so make both links trunks or use the same link type on both sides.
- Added: `show spanning-tree inconsistentports` lists blocked ports and why they are blocked. The spanning tree table marks them with `BKN*`, and the log tells you when root guard blocks or releases a port.
- Fixed: `show interfaces | json` reports the default native VLAN as 1. Help for standard access lists offers source addresses without suggesting protocols.
- Fixed: a PVST+ or Rapid PVST+ switch joined by two links to a switch running `stp` or `rstp` could storm in a tagged VLAN. Like a real switch, it now hears its own BPDUs come back and blocks one of the two ports. The same goes for two cables to a switch without spanning tree.
- Commands as courses type them. Access lists take IOS syntax (`host`, wildcard masks, port names, `log`, ICMP types, standard named lists) and `show access-lists` and the running configuration write it that way; the short `/24` form is still accepted. Settings may be typed before what they need exists (DHCP pools and snooping, OSPF on an interface, static routes, NAT rules, tunnel sources), and `show` says what is missing. DHCPv6 has named pools, `ipv6 dhcp server NAME` and `ipv6 dhcp relay destination` (the relay is a teaching model). A subinterface may carry a VLAN other than the number in its name. Also: more `show` and `clear` forms, copies to and from flash, `login block-for`, `security passwords min-length`, extended `ping`, and more PC command prompt forms. What is not simulated is refused with the reason. Lab: [Hand out IPv6 settings with DHCPv6](docs/labs/srwe-21-dhcpv6.md).
- The **Network and actions files** menu is now called **Files**, so that the top bar fits one row on a 1366-pixel screen.
- **Check my work** in the fault-finding labs says only whether each thing works, without what it saw, so it does not give the faults away; it also fails when something that worked has been broken. Their guides no longer print the finished output. A teacher can set the same on a check, and a phone call check can require a line number.
- Four new labs: [fix the Wi-Fi in a vet clinic](docs/labs/net-28-clinic-wifi-faults.md), [check an office network against its records](docs/labs/net-29-check-the-records.md), [get a restaurant's phones working](docs/labs/net-30-phone-faults.md) and [protect an office server with two firewalls](docs/labs/net-31-office-server-firewalls.md).
- Fixed: `show wifi` no longer lists a channel and access point address for a network the laptop is out of range of.
- Internet connections: a provider cloud, cable, DSL, fiber and cellular modems with their own cables, speeds and lights, PPPoE on routers (dialer interface, CHAP and PAP), PAP and CHAP on serial lines, and `speedtest`. A PPPoE session or a PPP serial line that stops getting answers is given up after 5 keepalives, 10 seconds apart, and comes back. PPPoE is compared with Linux pppd and pppoe-server; the lines, modems and radio are a teaching model. Lab: [Connect a home and a branch to a provider](docs/labs/net-26-internet-connections.md).
- Wireless detail: 802.11 standards and channel widths, signal strength in dBm, speed that follows the signal, access points that share a channel share the air, and walls on the map. Networks that name no standard behave as before. Lab: [Survey a floor and fix a slow wireless client](docs/labs/net-27-wireless-survey.md).
- IoT and industrial devices: a smart lamp, door lock, motion sensor, temperature sensor and camera (cabled or Wi-Fi) that speak MQTT to a broker on a server or router, with rules such as "when movement is detected, switch the lamp on"; a PLC with an operator panel over Modbus TCP, which has no sign-in. Each has a **Device** tab. PCs take `mosquitto_pub`, `mosquitto_sub` and `modbus`, and **Check my work** can test a device's state and a topic's last message. MQTT is compared with mosquitto, Modbus with libmodbus and pymodbus. New labs: [an IoT network with a rule](docs/labs/net-24-iot.md) and [protect a PLC](docs/labs/net-25-plant-network.md).
- Fixed: the OpenWrt rendering of a trunk with no allowed VLAN list leaves VLAN 1 untagged, as the simulator does, and a long `--render` is no longer cut off when it is piped into another program.
- Fixed: a device added after another was deleted gets a MAC address of its own, so sticky port security no longer takes it for the old one.
- Fixed: a TCP connection whose handshake is never finished is given up after about a minute, so BGP can no longer stay down for good behind it.
- Fixed: a computer whose neighbor was replaced or moved no longer keeps its old MAC address for good. Hosts and servers age ARP and IPv6 neighbor entries as Linux does, so an ARP request sent to one address only can appear about 5 seconds after a conversation. Routers keep an entry for 4 hours; `arp timeout SECONDS` changes that per interface, `clear arp-cache` empties the table, and `show ip arp` shows each entry's age. `show arp` on a computer shows each entry's state.
- Fixed: large OSPF, EIGRP and RIPng updates are split into packets that fit the link instead of leaving as one oversized frame.
- Fixed: a trunk carries data of its native VLAN only if that VLAN is on the allowed list, as a real switch does, whatever order the two lines were typed in. This changes saved projects that relied on the old behaviour: add the native VLAN to the list. CDP, LLDP, LACP and the single spanning tree of `stp` and `rstp` still cross; PVST runs no tree for a VLAN, VLAN 1 included, on a trunk that does not carry it. A network that relied on the old behaviour says so when it is opened. The Linux and OpenWrt exports and the `show` commands agree.
- Fixed: the cable of a port that has speed or duplex set can be deleted on a device without a hardware model. OSPF link state requests fit the link's MTU.
- Fixed: pasting a configuration back into a device no longer adds access list, firewall or NAT entries a second time or prints errors, and a trunk keeps its native VLAN. `ip dhcp conflict logging` is accepted.
- Fixed: OSPF, RIP, OSPFv3, RIPng and VRRP now run on a router's 802.1Q subinterfaces (router-on-a-stick), and every protocol follows the cable of the physical port and a `shutdown` of the subinterface.
- Fixed: a BGP session across a switch comes back after one end's cable was out, also after several short pulls. OSPFv3 goes on after a live edit or reload of its router. GRE and ESP headers copy the priority (DSCP) of the packet inside.
- Power switches. Turn any device off and on in Studio or with `power off` and `power on`. A router or switch starts again from its saved configuration, and Studio warns before unsaved changes are lost. A project opens with everything it held.
- Password recovery: `break` while a device starts, the configuration register on routers, `flash:config.old` on switches, and the first-start setup question. New lab: [Recover a router whose passwords are lost](docs/labs/net-23-password-recovery.md).
- DNS servers answer AAAA, CNAME, MX, NS, PTR and TXT records, `nslookup` takes a type, and mail for another domain follows its MX record.
- Simulation filters the frame list by device, address and protocol together, and the project keeps the filters.
- IPv6 static routes on routers may name a next hop that another route reaches. Fixed: `show running-config` includes `radius user NAME privilege N`. A port set to static power that the budget cannot hold says so at once.
- Network monitoring: SNMP version 2c with traps (`snmp-server`, `snmpget`, `snmpwalk`), a monitoring server with per-interface rates, errors and a graph, NetFlow version 9 top talkers, steady test traffic (`traffic`), interface counters in `show interfaces`, and saving captures for Wireshark (Save capture, `opr-cli --pcap`). SNMP version 3 is not simulated. Try the [monitoring lab](docs/labs/net-20-network-monitoring.md).
- Every port keeps its MAC address in the project. Adding or removing a device or a port no longer changes the others when the project is opened again, so sticky port security and MAC sign-in keep working. Older projects keep the addresses they had
- Fixed: pasting a Layer 3 switch's configuration back no longer answers "already a routed port"
- Fixed: Studio waits long enough for OSPF's routes before the first scripted action
- Fixed: the OpenWrt export sends a one-to-one static NAT host's own traffic from its outside address, and `--render linux` says when it leaves out IPsec and GRE
- A firewall on PCs and servers, a load balancer and a web filter. The **Firewall** tab (or `firewall` at the command prompt) turns it on, sets what happens to incoming traffic and keeps ordered rules with packet counts; replies to the computer's own traffic always pass. A server can share web requests among several web servers with health checks and sticky clients (**Services**, Load balancer), or be a web proxy that blocks sites and categories by time of day, shows a block page and logs requests (Web filter). PCs take a proxy address and have `browse`. A new practice check opens a web page. HTTPS is not simulated. Try the [web services lab](docs/labs/net-22-web-services.md).
- Cable types, connectors and distance. A cable can name its category, shielding, plenum jacket, fiber type, connector, transceivers and length, and there are twinax, coax and rollover cables. A run over its limit, a connector that does not fit, or single-mode against multimode leaves the link down with the reason. Set them under **Type and length** on a cable's card. A new practice check looks at the cable between two devices, so a lab is not passed by leaving its length or type out. New lab: [Choose the right cable for four runs](docs/labs/net-18-cables-and-connectors.md).
- Fixed: a layer 2 switch shows its gateway as `ip default-gateway`, the way it is typed, so a saved configuration brings it back. Its Config tab has a default gateway instead of static routes.
- IPsec site-to-site VPNs on routers: IKEv1 and IKEv2 with pre-shared keys, transform sets, crypto access lists, crypto maps and `tunnel protection` on a GRE tunnel, with `show crypto ...` and `debug crypto ...`. Access lists can now match `gre` and `esp`, and `no permit ...` works on a list with sequence numbers. Nothing is really encrypted: the negotiation and the ESP packets are a teaching model, with the ESP data plane compared against Linux xfrm (`validate/ipsec`). Labs: [build a VPN](docs/labs/ensa-15-ipsec-vpn.md) and [repair one](docs/labs/ensa-16-ipsec-faults.md).
- IPsec recovery and polish: clearing tells the peer, an unanswered negotiation is given up so traffic starts a new one, `crypto isakmp keepalive` and the IKEv2 `dpd` command notice a silent peer, and associations are renewed before they expire. Captures and the inspector show nothing from inside encrypted packets. Access lists take the `isakmp` and `non500-isakmp` port names, `show access-lists` says what uses a list, and a crypto map or NAT may be set on a port without an address. A route learned by OSPF now takes over when a static route to the same network goes out.
- GRE tunnels. `interface tunnel 0` with a source, destination, key, keepalive and MTU; static routes, OSPF, EIGRP and RIP run over it, a large packet is fragmented or refused, and a tunnel whose destination is routed back into itself goes down and says so. Studio's inspector shows the outer header, the GRE header and the packet inside. Validated against Linux GRE (`validate/gre`). Try the [guided lab](docs/labs/ensa-14-gre-tunnel.md).
- A static route now returns when its next hop is reachable again on a router that runs OSPF (it was lost for good after a cable came out and went back). IPv6 and `ip address dhcp` on a tunnel are refused with a message, and tunnel settings on a host or server are ignored.
- Fixed: 802.1X frames on a half-duplex or fiber cable stopped the simulation; if the simulation ever hits an error it now says so and offers a restart. 802.1X is refused on routed ports, multi-host lets only the first device sign in, an unauthorized device gets no data traffic behind a phone, and VLAN interfaces follow the ports 802.1X opens and closes. PVST and Rapid PVST forget the addresses on a link that goes down. Layer 2 switches no longer route: a project that used an S8 or S24 to route opens with a warning that says so, keeps its settings, and needs an L3-24 switch or a router. The Desktop can set an address on a cabled PC that has none.
- IP phones place calls (teaching model). A router runs the call manager (`telephony-service`, `ephone-dn`, `ephone`, `show ephone`), DHCP option 150 tells phones where it is, and phones ring, answer, decline and hang up from the **Phone** tab or with `call`, `answer`, `hangup`. Voice travels between the phones marked DSCP EF, at 5 packets a second (a tenth of real G.711), with delay, jitter and loss reported after the call. No sound and no priority queueing. Try the [IP phone lab](docs/labs/net-19-ip-phones.md). A phone's MAC address is now stored in the project, so it no longer changes when devices are added, renamed or removed; phones in projects saved earlier keep the address they had.
- Text notes and boxes on the Studio map, saved in projects and share links, with undo and redo. Try the [documentation lab](docs/labs/net-17-document-a-network.md). The older example labs are now listed by task as well.
- PCs and servers show their IPv6 addresses and gateway in `ipconfig`, and take `ipv6config`, `netstat` (`-a`, `-n`) and `tracert` to IPv6 addresses. A DNS server can answer a name with an IPv6 address. IP Configuration in Studio sets IPv6 automatically or by hand.
- Practice checks: a project can list things that should work, and **Check my work** tries them on a copy of the network and says what is not done yet and what was seen, with hints. Teachers write them in Studio; `opr-cli FILE --check` runs them from a terminal. The generated course labs come with checks for each task that leaves something to check. A check that something must fail counts only when a rule stops the traffic. Nothing is graded.
- Hubs and repeaters. A hub repeats every frame to every port at half duplex, frames sent at the same moment collide and are sent again, and `show interfaces` counts it. A duplex mismatch now loses frames under load, as on real equipment.
- Layer 3 switches run OSPF, EIGRP and RIP over VLAN interfaces and routed ports, back each other up with HSRP and VRRP, and serve DHCP, with the same commands and show output as routers. Layer 2 switch models refuse these commands. A VLAN interface goes down when no port in its VLAN is up. Try the [guided lab](docs/labs/srwe-20-layer3-switch-gateways.md). Fixed: HSRP and VRRP over a fiber or rate-limited cable stopped the simulation.
- Switches and routers behave more like real ones. A port joining or leaving a port-channel goes down and up again; adding or removing a mirroring session no longer restarts the switch; DHCP snooping and ARP inspection trust are set on the port-channel, and trust or port security on a member port is refused. `ip ospf` interface settings and `ip default-gateway` can be typed first, OSPFv3 runs on link-local addresses alone, and Studio's port details name the port-channel.
- Wired 802.1X. A switch port set to `authentication port-control auto` passes nothing but EAPOL until a RADIUS server accepts the device: PCs and phones sign in with an account (`dot1x supplicant`), printers are let in by MAC address (`mab`), and the server can choose the VLAN. Host modes single-host, multi-host and multi-domain, re-authentication, guest, auth-fail and critical VLANs, `show authentication sessions`, `show dot1x` and `debug dot1x`. Try the [port authentication lab](docs/labs/net-15-port-authentication.md).
- Device logins can be checked by a server: `aaa authentication login` and `enable` method lists, exec authorization and accounting, with RADIUS (UDP 1812 and 1813) or TACACS+ (TCP 49) on the wire. The next method is tried only when a server does not answer, never when it refuses. Server devices gain a TACACS+ service and an accounting log in the Services tab. Try the [server logins lab](docs/labs/net-14-server-logins.md).
- Power over Ethernet. New PoE switch models (S8-PoE, S24-PoE, L3-24-PoE) power IP phones and access points, with `power inline`, `show power inline`, a power budget and a device that is off when it has no power. Phones and access points placed from now on need power from the cable or their own supply; saved projects are unchanged. Try the [guided lab](docs/labs/srwe-19-poe-and-vlans.md).
- Studio no longer reports a loop for a healthy port-channel, ports keep their own addresses when they move to another bundle, and quick EIGRP edits settle.
- `interface port-channel 1` configures a bundle as on real switches: VLAN settings and shutdown set there apply to its members, a member that differs is suspended, and the VLAN, trunk and spanning-tree views name the port-channel. Changing configuration with a bundle up no longer fails with an internal error. The [EtherChannel lab](docs/labs/srwe-08-etherchannel.md) now carries two VLANs and has you unplug a cable.
- More commands are accepted as typed on real equipment: `ip ospf cost` and the other `ip ospf` interface settings, `vlan 10,20`, `ipv6 unicast-routing`, `ipv6 address ... link-local`, `banner login` and banners over several lines, `show ip route ospf`, `show ip ospf interface brief`, `show ip ospf neighbor detail`, `show interfaces description`, `show privilege` and `show protocols`. Refused settings are explained in plain words, and `debug ip icmp` shows the source address of sent packets.
- Routing and gateway edits now apply without restarting the process: OSPF, EIGRP, RIP and BGP network, neighbor, passive, cost, priority and redistribution changes keep unrelated neighbors up, and HSRP and VRRP keep their role through a priority change. Fixed: EIGRP routers lost every route after an edit, emptied VLANs kept a spanning tree, and a link-local static route was refused on an interface with an automatic address.
- IPv6 static and default routes now accept a link-local next hop with an exit interface and optional administrative distance. Configure them in Studio or the CLI, inspect them with `show ipv6 route`, and export them to Linux or FRR. Try the [guided lab](docs/labs/srwe-18-ipv6-link-local.md).
- Static routes, access lists, VLANs and interface descriptions now apply on running devices. Editing them keeps unrelated neighbors, learned addresses, timers and connections.
- Console ping sends five requests on routers and switches and four on PCs. The summary shows the success rate. Device uptime starts at boot.
- Studio completes unique commands with Tab. Shift+Tab leaves the field. Zoom and Fit stay clear of playback on short laptop screens.
- Studio warns before leaving an unsaved project. Student guides omit solution links, and Studio builds exclude teacher answer files.
- Studio names and filters OSPFv3 packets and BGP messages. The Frame Inspector shows their fields, and the device panel shows OSPFv3 neighbors, interface elections, costs and routes.
- IPv6 frames with an unrecognized protocol now show its name instead of an undefined ICMPv6 type.

## 0.9.0-beta (2026-12-14)

First public beta, with installers for Windows, macOS and Linux. It includes everything below.

### Firewall device, zones, intrusion detection and a port scanner

- New `FW` device (four Gigabit ports, firewall icon in Studio) and a `firewall` spec key on routers. Put each interface in a zone (`zone inside`), write what may pass from one zone to another (`policy outside to dmz permit tcp any 10.2.0.10:80`) and everything else is dropped without a reply. By default the firewall remembers permitted connections (TCP, UDP, ICMP echo), so replies and ICMP errors come back by themselves; `firewall stateless` judges every packet alone. Drops reach the syslog as `%FIREWALL-6-DROP`. `show firewall policy`, `show firewall sessions`, `clear firewall sessions`, each with `| json`.
- Intrusion detection: `ids` raises an alert when one source touches many ports of a host (port scan) or many hosts (sweep) within a window (`ids threshold`, `ids window`); `ids mode block` also drops that source for `ids block-time` seconds. `show ids alerts`, `clear ids alerts`, `%IDS-4-ALERT` in the log. A teaching model: Linux has no equivalent to compare with.
- Port scanner for PCs and servers: a Port Scanner tool on the Studio Desktop, `portscan HOST [PORTS]` on the command line and in the Command Prompt, and a `scan` action. It tries a TCP connection to every port and reports open, closed and filtered.
- Zones, policy and connection tracking are compared with Linux nftables and conntrack, stateful and stateless, frame for frame, including a port scan (`validate/firewall`, `validate/docker/run.sh firewall`, in CI).
- New labs `net-11-dmz-stateful-firewall` and `net-12-detect-port-scan` (new course code NET).
### Labs follow the PA 11.0901 task list

- The proposed Pennsylvania CIP 11.0901 Computer Networking task list is in `docs/tasks/pa-11.0901.json`: 92 tasks, each with a stable slug (task numbers change between revisions) and a scope of sim, partial or outside the simulator.
- Every lab names the tasks it teaches, the student guide shows them under "Task list", and `docs/labs/task-coverage.md` lists, per section, the labs for each task. A test fails when a lab names an unknown task or a sim task has no lab.
- Ten new labs for course `NET`: ports and services, routing table and path selection, Telnet and SSH, the OSI layers in one request, peer to peer and client and server, a rogue DHCP server with a false gateway claim, MAC address limits, and three troubleshooting labs that start broken (address, VLAN and DNS, and WAN faults). The generator accepts a `start` configuration, so a lab can begin with faults; a test requires at least one failing check per listed fault.
- Studio: the Lab list can be grouped by task-list section as well as by course and topic.

### IPv6 routing, filters and address configuration

- Assign IPv6 addresses to switch VLAN interfaces and routed ports. Switches show IPv6 routes, neighbors and addresses in the CLI. Studio shows the addresses and neighbors in the device panel.
- Configure named IPv6 access lists with `ipv6 access-list` and apply them with `ipv6 traffic-filter`. The rules match IPv6 addresses or prefixes, TCP and UDP ports, and ICMPv6 types. Rules run in sequence order and count matches. Neighbor and router discovery pass through the filters.
- Use stateful DHCPv6 for addresses and DNS settings, or stateless DHCPv6 for DNS settings alongside SLAAC. Router advertisements announce which service is available. `show ipv6 dhcp` displays leases and DNS settings, and Studio decodes the exchanges. The client gets its default route from the router advertisement.
- HSRP groups on VLAN subinterfaces follow the physical link. A standby uses the hold time announced by its active peer.

### CCNA labs for HSRP, NAT pools and OSPFv3

- New guided labs `srwe-17-hsrp`, `ensa-11-dynamic-nat-pool` and `ensa-12-ospfv3`. `show ipv6 ospf neighbor`, `show ipv6 ospf interface`, and OSPFv3 routes (code O) in `show ipv6 route`.

### OSPFv3 commands in IOS form

- OSPFv3 is configured as on real routers: `ipv6 router ospf PID` with `router-id` and `passive-interface`, and on each interface `ipv6 ospf PID area 0` plus `ipv6 ospf cost|priority|hello-interval|dead-interval|retransmit-interval`. The interface command starts the process if it is not running. The earlier `router ospf6` and `ospf6 ...` commands are gone. New spec key `ospf6.processId` (only one process is modelled; area 0 only).

### Fully specified and floating static routes

- `ip route NETWORK MASK INTERFACE NEXTHOP [DISTANCE]` (also with a prefix) names the next hop and the interface it is reached through; the route is used only while that interface has a link. A higher distance makes a floating backup route that takes over when the primary goes away (spec: `[prefix, nextHop, distance or null, exitInterface]`). The engine's routing tables are compared with FRRouting zebra and staticd, with a cable cut and restored, by the new `static-floating` network in `validate/frr-static`.

### OSPF interface costs like real routers

- OSPF now derives an interface's cost from its bandwidth against a 100 Mb/s reference unless the spec sets one: Fast and Gigabit Ethernet cost 1, a serial line (1.544 Mb/s, whatever its clock rate) costs 65. `auto-cost reference-bandwidth MBPS` changes the reference, `no auto-cost reference-bandwidth` returns to 100, and the new interface command `bandwidth KBPS` (spec key `bandwidth`, kilobits per second) sets the speed OSPF assumes for one interface. A reference bandwidth of 0 keeps the old fixed cost of 10 on every interface; the validation networks use it. The default is compared with FRRouting ospfd by the new `ospf-defaultcost` network in `validate/ospf`.

### HSRP

- HSRP version 1 and 2 on routers: `standby GROUP ip|priority|preempt [delay minimum N]|timers|track IFACE [decrement N]|name`, `standby version 2`, `show standby [brief]` (also `| json`). The active router answers ARP for the virtual address with the virtual MAC (`0000.0c07.acGG`, or `0000.0c9f.fGGG` for version 2), hellos go to 224.0.0.2 or 224.0.0.102 over UDP 1985, a standby router with preempt takes over from a lower priority active router (optionally after a delay), and tracking an interface lowers the priority while it has no link. Studio shows HSRP groups in the device panel and decodes HSRP hellos in the Frame Inspector. New lab: `hsrp-gateway`. This is a teaching model: Linux has no HSRP, so it is covered by unit tests and the lab, not a validator. Not modelled: authentication, HSRP for IPv6, several virtual addresses per group.

### Services

- TCP carries several exchanges over one connection. Queued writes retain their order through retransmission and close. The Linux dialog validator compares reply lines, segment order in each direction, and cable frame counts.
- FTP adds accounts, file listings, downloads and uploads in active and passive mode. Studio has an FTP service panel and a PC FTP tool. The Linux validator compares reply codes and transfers with vsftpd and ftplib.
- The Mail service and PC Email app model local SMTP delivery and POP3 retrieval. The new ITN file transfer and email lab covers all three protocols.
- `clock set` sets the UTC clock. `show clock` and datetime logs follow the NTP-adjusted time. The ENSA time and logging lab now checks synchronization, and the services validator compares a clock adjustment with NTPsec.

### BGP and EIGRP

- BGP-4 for IPv4 (eBGP and iBGP over the engine's TCP, network statements, AS path, local preference and MED path selection, next-hop-self) with the `router bgp` commands, `show ip bgp` (also `summary` and `neighbors`), `clear ip bgp`, B routes in `show ip route`, and the lab BGP: the shorter AS path wins. The FRRouting comparison runs in CI (`validate/bgp/`).
- BGP validation replays measured peer activation and cable event times and checks KEEPALIVE timing instead of counting KEEPALIVEs. The engine reconnects when a missing next hop becomes reachable. BGP uses the existing TCP close and retransmission behavior. BGP accepts then closes connections from neighbors that are not enabled yet, announces again when the best path moves to another neighbor, and keeps iBGP sessions through a cable cut until the hold timer expires. All seven TCP validator scenarios produce the same simulator output as main.
- Added an ENSA lab for establishing an eBGP session, advertising connected LANs and checking the learned routes.
- EIGRP for IPv4, classic and named mode (`router eigrp NAME`, `address-family`, `af-interface`, `topology base`): `router eigrp ASN`, `network` with a wildcard, `passive-interface`, `no auto-summary`, `metric weights`, `variance`, `maximum-paths`, interface `bandwidth` and hello/hold timers, `show ip eigrp neighbors | topology | interfaces`, D routes, `redistribute` of static, connected, OSPF, RIP and BGP routes (external, distance 170, `D EX`) and `default-metric`; OSPF can redistribute EIGRP, RIP and BGP routes too. DUAL with feasible successors and query/reply, and the labs EIGRP: a backup path ready before the failure and Redistribution between EIGRP and OSPF. It is a teaching model: FRRouting's eigrpd is partial, so only convergence results are compared (`validate/eigrp/`); the rest is unit-tested.

### Fixes found writing the CCNA labs

- Shutting down a switch port drops the carrier on both ends like a cut cable: the neighbour's spanning tree loses the port and an LACP member shows down on the peer (before, BPDUs and LACPDUs still crossed). The syslog message a router sends carries the router's own date and time, the same as its local log. New console command `ntp query ADDRESS`; the NTP lab uses it instead of a Studio action.

### CCNA lab set and beta readiness

- 35 labs in the order of the three CCNA courses (ITN, SRWE, ENSA), each with a start project (`<id>.opr`, devices cabled, nothing configured), a student guide with numbered tasks and a "check your work" list, and an answer file (`answer.cfg`). They are defined in `tools/ccna-labs/` and generated by `node tools/gen-ccna-labs.mjs`; `cli/test/ccna-labs.test.js` applies every answer through the device consoles and checks the pings and show output the guide lists, and that the checks fail before the answer. Studio's Lab list groups them by course and topic. The plan, with labs still to do, is `docs/ccna-lab-plan.md`.
- A router with a hardware model (`R2`, `R4`) accepts VLAN subinterfaces from the console (`interface g0/0.10`, `encapsulation dot1q 10`), so router on a stick works with real port names.
- README has a Beta section (what works, known gaps, how to report problems); `docs/release-notes-beta.md` is the draft release notes. Desktop packaging: `npm --prefix desktop run dist` builds macOS, Windows and Linux installers; Windows also gets a zip and Linux an x64 and arm64 AppImage.
### Wireless

- Corrected the home router and access point window headers, separated the home router's LAN port labels from its address, and removed Services and Desktop from access point windows.
- Lightweight APs join a controller at a configured IPv4 address and stop serving its WLANs after three missed echo replies. The **Join a lightweight access point** lab shows join, loss, and recovery.
- The controller's Wireless tab configures up to 16 WLANs, their security and VLAN assignments. The SRWE lab verifies that Staff and Guest receive addresses and reach gateways on different VLANs.
- WPA2-Enterprise uses per-user credentials. The controller exchanges RADIUS PAP packets with a server configured under Services. The Enterprise lab demonstrates an accepted and a rejected login. The wired VLAN and RADIUS comparisons are wired into CI and await a Docker run.

- Added open and WPA2-PSK wireless networks, DHCP and IP traffic over the AP bridge, optional VLAN tagging, and 802.11 frames in Studio. Hosts with wireless adapters have a Wireless tool on the Desktop. The WPA2 lab demonstrates a successful connection and a wrong passphrase.
- New CCNA lab srwe-15-wireless-lan (SRWE: join a laptop to a WPA2 wireless network), built through tools/ccna-labs with a start project and an answer.
- Access points have a Wireless tab in their device window for SSID, channel, WPA2 passphrase and VLAN, and list the stations that have chosen their network. Their Physical tab has a front panel with the Ethernet socket and a radio light with the station count.
- New lab Access point on a VLAN: an AP carries the Staff network on VLAN 20 over a trunk, with DHCP from a router-on-a-stick.
- **+ Home router** adds a home wireless router as one device (Internet and LAN1 to LAN4 sockets, radio, front panel; built from a router, a LAN switch and an access point that Studio draws as one) with a Setup page for the Internet connection, local network and wireless network. New lab Home wireless router.

### Remote login from a PC, and local AAA

- A PC's Command Prompt (Desktop tab) accepts `telnet IP`, `ssh -l USER IP` and `ssh USER@IP`. The sign-in runs over TCP as in the CLI, then the router's CLI opens in the same window; Back to Command Prompt leaves it.
- `aaa new-model` and `aaa authentication login default local` make every configured console and vty line sign in with a local `username` account (teaching model: one default method, local only; no method lists, RADIUS or TACACS+).

### Web pages drawn in the Web Browser

- A page that contains HTML tags is drawn in the PC's Web Browser (in a frame that runs no scripts); plain text still shows as text. A server's HTTP pages in the Services tab have an Edit button and a larger text box, so `index.html`-style pages can be written and changed there.

### NTP client on routers and switches

- `ntp server A.B.C.D` makes a router or switch ask that server for the time (a real NTP client packet on UDP 123, a few seconds after start and every 64 seconds). `show ntp status` and `show ntp associations` report whether the clock follows a server and what each server answered. The first valid answer synchronizes the device (teaching model: a real client waits for several agreeing answers). Routers and switches already sent syslog messages with `logging host`. The ENSA lab on NTP and syslog suggests trying it.

### TFTP and flash files

- Hosts and servers can serve and receive files over TFTP. Studio’s Services tab can turn the service on or off and add, view or remove files.
- Routers and switches can back up and restore configurations and transfer files between flash and a TFTP server. Flash contents stay with the project. The new TFTP lab covers the copy commands and packet exchange.

### CLI help wording

- Help text for show version, show terminal, cable settings, DHCP snooping, logging, RIP holdoff, NAT pool, secondary address and SSH no longer mentions the engine, source files or build; opr-cli file, device and --render errors say what could not be done. Command syntax is unchanged.

### Desktop terminal and error text

- The desktop Terminal header and README now say what happens: the terminal works on a copy of the current Studio network, changes there (including write memory) are discarded when the window closes, and the project is edited in Studio. File and terminal errors start with what could not be done.

### Studio files menu and lab guides

- The Export menu is now **Network and actions files** with **Download network (JSON)**, **Download network (YAML)** and **Download actions (JSON)** beside the two open commands. The replace dialog says what is lost. The bottleneck lab's queue experiment is a numbered list, and the voice VLAN, serial WAN and lab index texts name the limits of the model once in plain words.

### Studio frame inspector and device panel

- The frame inspector shows its layers as ruled sections instead of boxes, with plainer headings (Layers, Why it was sent), a clear message when a frame's details were not retained, and **Inspect frame** and **Follow playback** labels. The Device panel says **No entries** for empty tables and what to do when nothing is selected.

### Studio device window

- The device name and model sit in the window header only; the boxed summary and the boxed Phone section are plain rows with rule lines. The Phone note says once that the phone cannot make calls, the selected port's status is a labelled row instead of a pill, the always-green SYS light is gone, a router has no disabled Desktop tab, and Config, Services and Desktop sections stack at phone width.

### Project files use `.opr`; file associations; no auto-update

- Studio's Save project downloads `<name>.opr` and the desktop Save / Save As default to `.opr` (same JSON as before). Open accepts `.opr`, the older `.opr-project.json` and plain spec JSON/YAML (with a sibling `.actions.json`).
- Desktop: `.opr` (only) is registered as a file type for macOS, Windows (NSIS) and Linux (deb mime type). Double-clicking a `.opr` file opens it (macOS `open-file` before and after ready, argv on first launch, `second-instance`) through the normal Open path, so the unsaved-changes prompt applies. electron-builder no longer generates update metadata (`publish: null`); there is no updater code.

### Phase 3c: DHCP option 82 rules and console abort cleanup

- Option 82 drop rule follows Cisco's documentation: with snooping on, a client message that arrives on an untrusted port already carrying option 82 is dropped whether or not this switch inserts option 82; only `ip dhcp snooping information option allow-untrusted` accepts it. The two settings are independent (spec `option82`, `option82AllowUntrusted`; `no ip dhcp snooping information option` no longer clears allow-untrusted; each prints on its own line; `show ip dhcp snooping` always says whether option 82 on an untrusted port is allowed). Specs with neither key, including the Linux-validated dhcp-snooping scenario, are unchanged.
- `ip dhcp relay information trusted` on a router interface (spec `services.dhcpRelayTrusted`), next to the global `trust-all`.
- `examples/dhcp-snooping` runs with option 82 on, as a real switch does by default; commands.txt, lab README and docs/labs updated.
- Ctrl-Shift-6 or Studio's Stop removes the cancelled in-flight probe from the actions list instead of leaving an action that finishes silently; its frames are not put under a removed action.

### Phase 2c: a running ping or traceroute holds the console

- While a ping or traceroute is streaming (Studio Simulation, standalone interactive CLI) the console is busy: typed lines are not run or echoed and the prompt returns when it ends. Ctrl-Shift-6 (Ctrl-^) aborts it with a partial summary and returns the prompt; Studio also has a Stop button.

### Phase 2b: live topology edits, console ping that does not block, action start times

- Adding or removing a cable or a device, or changing a cable, no longer restarts the network (engine `liveshape.js`); the device that changed keeps running, everything else keeps its state.
- In Simulation mode the console `ping` / `traceroute` print per-reply lines as the learner steps Forward, then the summary. Realtime unchanged.
- Actions may carry `at` (network seconds); Studio shows and edits it (Start times).

### Phase 2: one live network for both modes, console logging and debug

- Studio keeps ONE running engine network per project. Realtime: the network runs in scaled real time (speed slider; 1x is real time, plus
  +10 s / +60 s fast forward), timers fire, MAC and ARP tables age naturally and are not flushed between actions, startup traffic (DHCP, spanning
  tree, ARP) is on the timeline. Simulation: the same network is paused; Forward at the newest frame moves it one event, Auto-play steps at an
  interval, injected PDUs and actions run on it. Switching modes keeps the network, its time and its history. Configuration edits (forms, console,
  Desktop) apply to the running network; only a change in the shape of the network rebuilds it. The event list is a ring buffer of 10,000
  frames and says how many older frames were dropped; the inspector explains what the sender and the receiver do at each OSI layer
  (`engine/src/layers.js`: Ethernet, ARP, IPv4, ICMP, UDP, TCP, DHCP, DNS, spanning tree and more). `simulate()` and the validated `run` path are untouched.
- Engine: `Clock` (`engine/src/clock.js`, wall-clock driver with a work budget), `Network.stepEvent`, `LogBus` (`engine/src/logbus.js`),
  and `applySpec` now applies interface `shutdown`, management/logging and note-only (`about`, `descriptions`) changes in place instead of restarting the device.
- Console logging on routers and switches: link and line-protocol changes, OSPF and RIP neighbour changes, spanning-tree state, topology and root
  changes, port-security violations, err-disable and recovery, DHCP trouble, restarts and configuration changes (`Configured from console`), with
  severities. `logging console [level]`, `no logging console`, `logging buffered [size] [level]`, `logging host`, `logging trap`, `service timestamps log`,
  `show logging`, `clear logging`, `terminal monitor`, `logging synchronous` (prompt redraw in `opr-cli`). New spec key `management.logging`.
- `debug ip icmp | ip packet | ip ospf adj | ip ospf events | ip rip | ip dhcp server events | spanning-tree events | arp`, `no debug ...`, `undebug all`,
  `show debugging` (teaching model); `opr-cli` interactive runs the network in real time (`--speed`, `--no-clock`).

- Labs open cold. A project starts at t = 0 with the devices just powered on (spanning tree listening and learning, OSPF and RIP adjacencies,
  LLDP and DHCP come up on screen) instead of settled first; the scripted actions are scheduled on the live network, the first at the time the network
  needs to settle (`convergeTime`), each next one after the previous has ended. `Live.build(spec, actions, cut, {warm: true})` keeps the old
  settled-first behaviour for tests and callers that want it.
- Simulation mode keeps an injected PDU in flight. Add PDU (ping, udp, tcp, http to an address) puts the PDU on the paused network instead of
  running it to completion: each Forward moves the whole live network one step, the PDU advances hop by hop among spanning-tree, routing and
  ARP traffic, the map shows where it is, and its result is recorded when it ends. Engine: `engine/src/pdu.js` (`startPdu`, `canPause`), a `later`
  option on `ping`, `udpRequest` and `tcpRequest` (the blocking path is unchanged: all validated traces are identical).

### CLI: a console that tells the truth, and a configuration that round-trips

- The standalone CLI keeps one running simulation: traffic, ARP/MAC/NAT tables, frame counters and the clock accumulate across
  commands; a configuration change swaps only the devices that changed (`applySpec`, `engine/src/live.js`) and carries their
  learned state over; a rebuild (devices or cables changed) is announced. Runtime API and the Studio host contract: `docs/cli-design.md`.
- `shutdown` is a saved administrative state (spec keys `shutdown`, `descriptions`, `vlanIds`) on SVIs, port-channels and router, host
  and server interfaces, separate from an unplugged cable; subinterfaces follow their parent.
- `write`, `write erase`, `copy startup-config running-config`; `erase startup-config` + `reload` boots with no settings; multi-word
  `description`, VLAN names and LLDP text; bare `vlan N` persists, `no vlan N` is refused while ports use it.
- Running-config replay keeps OSPF areas (256 is 0.0.1.0), RIP/RIPng split horizon and partial timers (`timers update|timeout|garbage|holdoff`),
  RSTP auto-edge, fractional VRRP intervals, NAT selector forms. `cli/test/roundtrip-nested.test.js` compares the replayed engine spec.
- Output: subinterfaces are up with their parent, `show vlan` follows the engine's trunk membership, serial `show interfaces` on fixed
  models, IPv6 addresses (`show ipv6 interface brief`), traceroute says what each hop did, frame counts per interface.
- New or no longer silent: `ping ... repeat/size/source`, `wait`, `clear ip nat translation *` / `arp` / `mac address-table dynamic` /
  `counters`, `router ospf N`, `ip ospf N area A`, `passive-interface default`, `encapsulation dot1q N`, `ip default-gateway` on switches.
  Refused with a reason: `switchport nonegotiate`, shape/delay/loss on subinterfaces, SVIs and port-channels.
- Engine: router-advertisement lifetimes expire SLAAC addresses and default routers.
### DHCP and DNS end to end (teaching model; the first DHCP exchange stays validated against dnsmasq and udhcpc)

- An interface in DHCP mode starts its client by itself when the network comes up and when carrier returns; the `dhcp` action still works and, when a run scripts it, no client starts on its own (so the validated exchanges are unchanged).
- Leases: the client keeps lease time, router and DNS server, renews at T1, rebinds at T2, drops the address at expiry, and supports release and NAK; the server expires bindings, honours a lease per pool and keeps pool names.
- A router serves one pool per directly attached LAN (chosen by the receiving interface, or giaddr when relayed), can serve one LAN and relay another, and relays to several helper addresses per interface; a Layer 3 switch can relay on SVIs and take an SVI address from DHCP.
- Name resolution: node key `nameServer` (`ip name-server`), and ping, traceroute, tcp and `nslookup` by host name send a real DNS query first; the fake lookup delay is gone.
- CLI: `ipconfig [/all|/renew|/release]`, `nslookup`, `tracert`, `show ip dhcp pool`, `show ip dhcp binding` details, `clear ip dhcp binding`, `show hosts`. New labs `dhcp-two-lans` and `dhcp-dns-web`.

### Studio: the three fix branches together

- Shut-down cables are drawn from the saved `shutdown` setting (`shutdownLinks(spec)`), apart from unplugged cables; "Bring up" undoes the shutdown in the spec. The VLAN-interface shutdown button works again.
- The Desktop shows the DHCP lease (server, time left) and the DNS servers from the engine state; Renew, Release, Details and name lookups use the CLI's `ipconfig` and `nslookup`. The console's old fake lookup delay is gone.
- The network at rest follows the same rule as the run: a lab that scripts `dhcp` actions has no automatic DHCP client.

### Phase 3: VLAN database, DTP, voice VLAN, CDP (teaching models; branch parity/p3-vlan-dtp)

- **VLAN database drives forwarding.** New switch key `vlanDb` (`engine/src/vlandb.js`): when present it is authoritative. VLAN 1 and 1002-1005 always exist, 1006-4094 are allowed, a missing, suspended (`state suspend`) or shut down VLAN forwards nothing, access ports in it stay assigned but inactive, a trunk's allowed list or native VLAN does not create a VLAN, an SVI follows its VLAN. Specs without the key keep the implied database (every VLAN a port names exists), so the Linux-validated scenarios are unchanged. CLI: `no vlan N` no longer refuses when ports use the VLAN (the refusal text is gone); `state active|suspend`, `shutdown`, unique names of at most 32 characters, `show vlan [brief|id N]` with Status and inactive ports, `show interfaces status` says `inactive`. The first database-only command (`no vlan`, `state`, `shutdown`, `vlan 1`) makes a switch's database explicit; a hardware-model switch starts explicit.
- **DTP.** Per-port `mode` (access, trunk, dynamic-auto, dynamic-desirable), `nonegotiate` in `vlans[port]` (`engine/src/dtp.js`): own frame type to 01:00:0c:cc:cc:cc, four frames a second apart after link-up then every 30 s, 90 s hold, the real outcome matrix (one engine test per pair), a switch consumes the frames. Ports without `mode` stay static and silent (they only answer a dynamic neighbour). CLI: `switchport mode dynamic auto|desirable`, `switchport nonegotiate` (it used to be refused), `show interfaces trunk` (administrative mode, encapsulation, status, native, allowed, allowed-and-active, spanning-tree forwarding), `show interfaces switchport [IF]` / `show interfaces IF switchport`, `show dtp [interface IF]`. Hardware-model switch ports default to dynamic auto (`switchportDefault` in `engine/src/models.js`). VTP and PAgP are not implemented.
- **Voice VLAN.** `vlans[port].voice` / `switchport voice vlan N`: tagged voice frames are accepted on the access port and sent tagged, data stays untagged. Tested with a host that sends tagged frames (there is no IP phone device).
- **CDP.** Spec key `cdp`; own frame type, 60 s / 180 s, neighbour table; `cdp run`, `no cdp run`, `cdp enable`, `cdp timer`, `cdp holdtime`, `show cdp`, `show cdp neighbors [detail]`, `show cdp interface`, `show cdp traffic`, `clear cdp table|counters`. Off unless asked for, except on devices with a hardware model. Hosts do not send it.
- **Follow-up (owner's answers).** (1) A switch that does not run CDP (`no cdp run`, or a plain bridge) now forwards CDP frames like any multicast instead of consuming them; a switch running CDP still consumes them (`no cdp enable` on one port only silences that port). A plain bridge with no VLAN awareness has no DTP and forwards DTP the same way; every VLAN-aware switch consumes it. CDP is off on plain devices by default, so the Linux-validated scenarios have identical frames. (2) A trunk with no `switchport trunk allowed vlan` now allows all VLANs (1-4094), including the older static `switchport mode trunk` path that used to default to VLAN 1 only; the default list is not printed in `show running-config`, and the Linux and OpenWrt renderings of a trunk with no list say every VLAN, native VLAN 1. The Linux-validated specs list their VLANs explicitly and are unchanged. (3) **IP phone** (`"model": "IP-PHONE"`, teaching model, `engine/src/phone.js`): an internal three-port switch (uplink, PC port, the phone), learns its voice VLAN from the switch's CDP (the switch now advertises `switchport voice vlan` in the CDP frame; `show cdp neighbors detail` prints `Voice VLAN:`), gets its address by DHCP in that VLAN, sends CDP itself (so `show cdp neighbors` lists it with capabilities H P), passes the PC's traffic untagged. It registers no calls; it models the network side only. `show phone`; Studio palette button, own icon and a status panel in the device window; lab `examples/voice-vlan` with a student guide.
- A handler may now return `{out}`, a line the console prints after the command (used for "Access VLAN 30 does not exist: creating it"). Studio reads the new port entries, draws and filters CDP and DTP frames.

### Engine: switching (validated vs Linux bridges and tools)

- Spanning tree with real BPDUs, VLANs and trunks (#11); tie-breaks on parallel cables and equal-cost paths (#15).
- Topology change notices: TCN BPDUs, the TC flag and fast MAC aging (#69, validator plateaus #86). The 1 s hold timer is
  rounded to whole jiffies seconds as the kernel's `round_jiffies` does; the validator measures the kernel's jiffies phase
  and runs on that schedule (#188, #217, #228).
- RSTP (802.1w), checked against mstpd in CI (#122).
- MAC address aging against the bridge `ageing_time` (#58).
- LACP link aggregation (802.3ad port-channels) against kernel bonds (#78).
- LLDP against lldpd: neighbor tables, LLDPDU contents and exact per-cable counts (#82, #87).
- Port security against nftables (#132). Storm control (broadcast policer) against `tc police` (#141).
- SPAN port mirroring against `tc mirred` (#144).
- DHCP snooping (server messages dropped on untrusted ports) against nftables bridge rules with dnsmasq and udhcpc (#164).
- Inter-VLAN routing: router on a stick and Layer 3 switch SVIs (#55).
- BPDU guard and root guard per port, against the kernel bridge port flags `guard` and `root_block`; CLI `spanning-tree bpdu-guard` and `root-guard` (#272).

### Engine: links

- Storm math inside the engine, including steady per-cable storm rates and shaped link capacity (#6, #18, #19).
- Link capacity, queues and drops against `tbf` (#13). Shaped cables also carry spanning-tree, LACP, LLDP and IPv6 frames, sized as Linux sizes them (#184).
- Link delay and deterministic loss against `tc netem` (#135). Random loss can't be matched frame for frame, so the engine rejects it.
  Cable delay and loss patterns are set from the CLI (`delay`, `loss pattern`) and round-trip in the running-config (#175).

### Engine: routing and services

- Routers, clients and servers (ARP, ICMP, static routes) frame for frame against Linux. A cable that is down takes its
  connected route and the static routes through it out of the table, as zebra does, and they return with the cable (#365).
- DHCP against dnsmasq and udhcpc (#17); DHCP relay (#38).
- TCP against Linux sockets: handshake, data, close (#30); segments and data retransmission over a lossy hop (#133); the receive window: a full receiver stalls the sender, which probes until a window update (#176); on close the FIN waits behind queued data and is retransmitted like data, and after a timeout the unacknowledged segments are resent as ACKs return (#311).
- HTTP GET (HTTP/1.0 server and client) over the engine's TCP (#168).
- TCP fast retransmit and an out-of-order queue: after three duplicate ACKs the sender resends the missing segment at once, against Linux (case `tcp-fastrx`; Linux is pinned to SACK and RACK off for that case only) (#324).
- Syslog: a UDP 514 receiver and a `syslog` action, against util-linux `logger` (#173).
- NTP: a UDP 123 server (`service ntp STRATUM`, `show ntp`) and an `ntp` query action, against the real `ntpdate` client; NTP timestamps (wall clock vs simulated time) are not compared (#185).
- IPv4 access lists against nftables (#74). NAT (overload, static 1:1, port forwarding) against nftables, with the translation table compared to conntrack (#79, #83).
- RIPv2 against FRRouting ripd (#70).
- OSPFv2 against FRRouting ospfd: point-to-point and broadcast, DR election, passive interfaces, timers (#59, #71, #75, #77); several areas with ABRs, type 3 summary LSAs and inter-area routes (#90). Flushed (MaxAge) LSAs leave on one shared
  remover timer as in ospfd, which fixed an intermittent mismatch when a router returns (#213). The ABR re-checks its
  summaries on a 5 s timer as ospfd does (summaries of its own attached networks go out at once), which targets the
  intermittent "R4 back" mismatch (#295).
  Redistribution: an ASBR announces static and connected routes as type 5 externals (E1 and E2), with type 4 ASBR summaries
  across areas (#230). SPF runs are throttled: a 50 ms delay, and a hold that doubles while changes keep coming (#261).
  Area ranges: an ABR summarizes an area's routes inside a prefix into one type 3 LSA (or hides them with `not-advertise`) and installs a
  discard route for the range; CLI `area A range PREFIX [not-advertise]` (#288).
- VRRP v2 first-hop redundancy on routers against keepalived: master election, preemption on and off, takeover when the master fails, ping to the virtual address, advertisements counted exactly on every cable; CLI `vrrp` commands and `show vrrp` (#180). A Linux-only race reply (the old master answering the new master's gratuitous ARP) is left out and counted in the results (#216).
- IPv6 basics against Linux: global addresses, neighbor discovery, ICMPv6 echo, static routes (#155).
- IPv6 router advertisements and SLAAC against radvd and the kernel's `accept_ra`: solicitations, advertisements, EUI-64 addresses and the default route via the router's link-local address (#307).
- IPv6 duplicate address detection: probes from `::`, the defending advertisement and a failed duplicate, compared frame for frame with the kernel (spec key `dad`, CLI `ipv6 dad`) (#327).
- RIPng (IPv6 RIP) on routers against FRRouting ripngd: routing tables, the last update and newly poisoned routes on every cable, requests, split horizon and timers; CLI `ipv6 ripng` commands (#198).

### Spec format

- Spec format v1 with a JSON Schema and a checker (#3, #21, #26, #28).
- YAML input for specs and actions, using the same schema (#93); documented in `docs/spec-format.md` (#364).
- Hardware models: node key `model` (S8, S24, L3-24, R2, R4, PC, LAPTOP, SERVER) gives a device all its fixed ports at load time, cabled or not, with industry-standard names; an uncabled port is notconnect. One table in `engine/src/models.js`. A teaching model; nodes without a model are unchanged. Lab `switch-hardware`.

### Device CLI (`cli/`, `opr-cli`)

- Our own device CLI: modes, `?` and Tab help, `| json` on show commands, an OpenConfig-shaped model and a running-config round trip (#46, #84).
- Commands for VLANs, inter-VLAN routing, LLDP, RIP, OSPF (including areas), VRRP, NAT, ACLs, port security, storm control, DHCP snooping, SPAN, HTTP pages, IPv6 and MAC aging (#62, #64, #65, #68, #109, #114, #116, #152, and the feature PRs above).
- Backends: engine, Linux (devices configured only by the CLI match the engine frame for frame, #56; the IPv6 cases too, `IPV6_RENDER=cli`, #329), FRR (rendered `frr.conf` runs in real ospfd/ripd/ripngd, a CLI-rendered `keepalived.conf` runs in real keepalived for every VRRP case (#236), and static routes in zebra + staticd with kernel tables compared to the engine, also across a cable cut and restore, #68, #134, #225, #240, #365) and OpenWrt (rendered UCI applied by real `uci` in the OpenWrt rootfs container, #156; IPv6 addresses and static routes, #259; DHCP pools and NAT zones, masquerade and static redirects, #275).
- Generated CLI reference with a freshness check (#54).
- The engine's `--text` report has a plain line for every action, including VRRP state and LLDP neighbours (#206).
- Every node key of the spec format has a CLI command, checked by a test over a fixture that uses each key (#175).
- `show ipv6 route`, `show ipv6 neighbors` and `show ipv6 ripng`, each with `| json` (#212).
- `redistribute connected|static [metric N] [metric-type 1|2]` under `router ospf`; the FRR rendering runs in real ospfd for the redistribution cases (`OSPF_RENDER=cli`, #233).
- The running-config round trip now also covers the `.net` validator specs (OSPF, VRRP); it found and fixed two running-config bugs (#286).
- ACLs are not rendered for OpenWrt: rendered as fw4 rules and run through `fw4 print` in the OpenWrt container, they did not match the engine's stateless ACLs, so they stay out; `docs/cli-design.md` records why (#300).
- `opr-cli --render openwrt` names each configured part it does not render (ACLs, routing protocols, spanning tree and other switch features) on stderr, so nothing is dropped silently (#304).

### Studio (browser)

- Studio: a "lose one segment" (dropOnce) control, the lost frame marked in playback and fast retransmits counted in the TCP connections table (#351).
- Map, playback, panels, storm badge and cable cut (#35); consoles that use the real CLI, in tabs (#50, #125).
- Topology editor with palette, cable and delete tools, and edits checked by the spec validator (#89).
- Save and reopen as JSON or YAML, with autosave (#105, #121).
- Protocol panels for RIP/OSPF, NAT, ACL hits, LLDP, LACP and MAC aging (#98); playback filters and an event list (#131).
- Keyboard access, labels, reduced motion and a phone-width layout (#139).
- IPv6 panels and filters, DHCP snooping ports and drops, lossy cables, HTTP request lines and OSPF areas (#177).
- A Services section in the device panel: stored syslog messages and the NTP server's stratum and answered queries (#189).
- A VRRP table in the device panel and VRRP frames in playback and filters (#205).
- A RIPng routes table in the device panel; RIPng messages named in playback with their own filter (#234).
- The Studio smoke test plays every example lab and checks that every frame is described, has a filter, and that every device panel opens (#210).
- A TCP connections table in the device panel (#248).
- IPv6 router advertisements and SLAAC in the Studio: RA/RS frames described and filterable, and the built addresses and default gateway in the device panel (#308).
- The CLI console waits for SLAAC to finish before `ping` and `show`, so a fresh console on a host shows its built address (#337).
- Opening an example lab shows its student guide beside the map, with buttons that run the guide's commands in the right device console (#221).
- The guide box shows the lab's full guide, and a "checked against real Linux" box names what each feature in the open lab was compared with (#278).
- A guard column in the spanning-tree table (BPDU guard, root guard) and OSPF area-range discard routes in the device panel (#274, #277).
- The Studio user guide covers the new box and the guard column, with fresh screenshots (#294).
- Hardware models in the Studio: a model menu per device kind in the palette (S24 and R2 by default, Generic for the old ports) and a front panel with a link light on every port in the device window's Physical tab; `studio/src/ports.js` lists a device's ports.

### Labs and docs

- Example lab networks in `examples/`, each with actions, `commands.txt` and a student guide, plus a test that runs every guide's console commands (#31, #34, #101).
- New labs with student guides: a VRRP gateway pair and a services lab (syslog, NTP) (#203); a RIPng chain (#235); spanning-tree guards (#272); LLDP neighbors and SPAN port mirroring (#285); OSPF with three areas and IPv6 basics (#289).
- New lab with a student guide: IPv6 autoconfiguration (router advertisements, SLAAC, EUI-64 addresses) (#338).
- New labs with student guides: OSPF external routes (an ASBR redistributes a connected LAN and a static route; E1 vs E2) (#343) and TCP loss recovery (fast retransmit vs the timer) (#353). The ipv6-autoconfig guide now says what router-lifetime 0 does, checked against a run (#341).
- `docs/STATUS.md` refreshed: stale not-modeled and netem lines corrected (#334).
- README quick start (#142); validation on a Mac via Docker (#2); mismatches reported as GitHub annotations (#40).
- A release check in CI runs the README quick start commands and checks the npm package contents, without publishing (#218).
- The CLI package depends on the engine package and works when installed from its tarball; the release check installs both tarballs and runs them (#239).
- The engine and CLI tarballs carry LICENSE and NOTICE and declare Node >=18; the release check also runs the renders and the spec check from the installed copy (#306).
- Release QA from a fresh clone: README quick start, all 30 lab guides and all 30 examples run cleanly; one broken link fixed (#302). Every guide's "what to expect" text checked against real output, two guides corrected (#303).
- A Studio user guide with real screenshots (`docs/studio-guide.md`, #238); the Studio tour screenshots regenerated from current main (#345).
- CI runs every validator step even after an earlier one fails, so one mismatch no longer hides the rest; the job still fails (#242).
- The OSPF validator lists the MaxAge LSAs ospfd still holds when packet types differ, to diagnose mismatches (#244).
- The OSPF validator writes LSA origination times, held MaxAge LSAs and ospfd's LSA debug log on every run; CI uploads all validator results as an artifact (#283).
- The OSPF validator prints ospfd's LSA origination debug lines for the ospf-p2p and ospf-areas cases, to diagnose timing differences (diagnosis only, nothing is compared) (#321).
- The OSPF log says an external LSA origination is AS-wide instead of "in area null" (#347). `engine --text` describes the dropOnce action (#342).
- A README for every validator directory: what is compared and what is not (#270, #273).
- Licensed under Apache-2.0 (#42).

### Switching core, part 2 (teaching model: follows the published standards and documented behaviour, not compared frame for frame with real equipment)

- PVST+ and Rapid PVST+ (`engine/src/pvst.js`): `spanning-tree mode pvst|rapid-pvst`, one tree per VLAN with its own root, `spanning-tree vlan N priority|root primary|root secondary`, per-VLAN `cost` / `port-priority`, PortFast defaults, BPDU guard (err-disable cause `bpduguard`), root guard, `show spanning-tree [vlan N] [detail]`, `summary`, `root`. The classic `stp` and Linux-validated `rstp` modes are unchanged; hardware-model switches boot in PVST+.
- Spanning tree over an EtherChannel (STP, RSTP, PVST+): the bundle is one tree port, its cost follows the bundle.
- LACP passive mode (`channel-group N mode passive`), `show etherchannel summary` with flags, `show lacp neighbor`.
- DHCP snooping binding table, DHCP rate limit, Dynamic ARP Inspection and IP Source Guard (`engine/src/l2guard.js`), with `show ip dhcp snooping binding`, `show ip arp inspection`, `show ip verify source`.
- BPDU guard and root guard also under `rstp`; new err-disable causes `bpduguard`, `dhcp-rate-limit`, `arp-inspection`.

### Phase 3 follow-ups (branch `parity/p3b-followups`)

- Studio names the generic switch honestly: "Linux virtual switch" in the palette's switch model menu and in the device window, with the line that it behaves like the Linux kernel bridge (the virtual switch in Linux virtualisation and cloud hosts) and its switching is checked frame-for-frame against real Linux. The Catalyst-style S24 is still what "+ Switch" adds. Engine behaviour of generic switches is untouched.
- Dynamic ARP inspection static entries (teaching model): `arp access-list NAME` with `permit|deny ip host A|any mac host M|any`, `ip arp inspection filter NAME vlan N [static]`, `show arp access-list`; spec `dhcpSnooping.arpInspection.acls` and `.filters` (schema, round trip, all-keys fixture, docs). A permit entry passes ARP on an untrusted port with no binding; `static` makes the list the only check.
- `show ip dhcp snooping` shows the snooped VLANs, trusted/untrusted and rate limit per interface, the option 82 line (insertion is not modelled: it says disabled) and the binding count; the old facts and JSON keys are unchanged.
- Spec: a trunk with no allowed list is written as `"trunk": "all"` instead of a 4094-element array. The engine, the Linux and OpenWrt renderers, Studio's VLAN editor and the schema read it; explicit lists keep working.
- The generic switch is called "Linux virtual switch" in Studio (exact text, not title-cased).
- DHCP option 82 (teaching model): `ip dhcp snooping information option` (on by default with snooping from the CLI), `no ...`, `... allow-untrusted`; spec `dhcpSnooping.option82` / `option82AllowUntrusted`; the switch adds circuit ID and remote ID, drops client messages that already carry it on untrusted ports, and removes it from replies. Routers drop option 82 with giaddr 0.0.0.0 unless `ip dhcp relay information trust-all` (`services.dhcpRelayTrustAll`). `show ip dhcp snooping` reports it. Specs without `option82` (older specs, the Linux-validated scenario) are unchanged.
- An ARP access list that a VLAN's `ip arp inspection filter` still names can be deleted; the filter stays and matches nothing.

### Studio workflow

- **Open actions…** now starts a new live run with the imported script and reports how many actions were loaded.
- Added one-file Studio project save and open, with JSON and YAML spec import and an optional native desktop bridge.
- Studio now confirms replacements of unsaved projects, clears share links when switching projects, and keeps five timestamped autosaves per project with migration of the legacy autosave.
- Added Undo delete for devices and cables, with Ctrl+Z and Command+Z shortcuts.

### Studio quick ping and test playback

- Added **Send test packet** beside the mode controls with IPv4 and IPv6 destinations.
- A ping blocked by starting ports can show the expected wait and offer a one-click retry.
- **Follow this test** badges its frames and skips unrelated traffic on Forward. **Only this test** filters the timeline and event list.

### Studio teaching accuracy (WP11)

- The frame inspector shows OSPF and VRRP as layer 3 payloads carried directly in IP (protocol 89 / 112) instead of "Application", and ICMP/ICMPv6 as layer 3 "carried in an IP packet" instead of layer 4. TCP and UDP keep layer 4.

### Studio first-run and wording clean-up (WP12)

- The lab picker groups labs by topic (First steps, Switching and VLANs, Spanning tree, Routing, IPv6, Security and services, Traffic and TCP; unlisted labs fall under Other).
- The student guide folds the terminal "Run it" recipe into an optional section so it opens on the task.
- The protocol legend lists only protocols present in the run.
- "Reset to the start" / "Back to the start" are now "First recorded frame" (it moves the frame cursor only).
- The empty Device card describes what clicking a cable really does (opens its card, with Unplug and Replug); the Device card shows the hostname the map shows, with the node id beside the kind when they differ.

### Studio keyboard accessibility

- Use Ctrl+Space or the Complete button for command completion in the floating console and device CLI. Tab and Shift+Tab follow the normal focus order, including the Simulation controls. Escape closes the window and returns focus to its opener.
- Press Enter or Space on a device palette button to place it at the next free position, focus it on the map, and announce its name. Open Topology devices and ports to inspect links and connect free ports with the keyboard.
- Use the keyboard to select action and event rows, expand or collapse Simulation groups, and open the frame inspector from a packet token. Simulation supports arrow-key navigation across the full recorded list, with named table cells and buttons.
- Studio floating windows manage focus: the frame inspector and port picker take focus when they open and return it when they close; device-window and console tabs are proper tabs linked to their panels with one tab stop and Arrow/Home/End keys; the Realtime/Simulation switch is a radiogroup you move through with the arrow keys.
- Studio layout for laptops and phones: the playback bar (mode switch, controls, quick ping) stays on screen at 1280x720 and 1366x768; phones fold the project buttons into a Project menu and no longer scroll sideways; front-panel ports and cables have 24 px targets; the Simulation list height has + and - buttons and arrow keys.
- Studio contrast and messages: a two-tone focus ring, port-state colours with 3:1 contrast and a cross or bar mark inside the port light, readable protocol badge text, an alert error strip, inline invalid-field messages for refused edits, and quieter live regions during auto-play.

### Desktop app (branch `parity/desktop`)

- New `desktop/` package: an Electron app around Studio, working offline. Native File menu (New, Open, Save, Save As, Open Recent) using Studio's one-file `.opr-project.json` project (Open also takes a plain spec JSON/YAML with the `.actions.json` beside it), Edit/View/Window/Help menus, single-instance lock, remembered window bounds, external links open in the system browser, a Terminal window (xterm.js running the real CLI engine session), contextIsolation + sandbox + restrictive CSP.
- `npm run desktop:dev` and `npm run desktop:build`; electron-builder targets macOS dmg (arm64, x64), Windows NSIS (x64), Linux AppImage and deb. Unsigned by default; signing and notarization through environment variables are wired but off. Own icon (original artwork).
- `.github/workflows/desktop.yml`: builds the installers on a `v*` tag and uploads them as workflow artifacts (no release).
- Studio: a small bridge (`studio/src/desktop.js`) so Save project / Open project and the File menu use real files in the desktop app; the web build is unchanged.
- CLI: Ctrl-Z in `opr-cli` on a TTY works again on current Node versions.

### Studio toolbar and section labels

- The topology toolbar uses dividers between controls and a filled button for the selected cable. Keyboard placement instructions are attached to the device buttons.
- The map starts higher on phones and laptops. The lab description is in the student guide when one is available, and dividers separate sections beside the map.
- Studio headings and labels use sentence case, including Simulation table headings and port and phone status.

### Studio loop notices and comparison details

- Studio shows a notice for loops and broadcast storms and puts the storm model's metrics in the tooltip. Storm notices use the computed doubling time.
- The phone window shows its state as text, and **Follow newest** names the playback action.
- Labs summarise Linux comparisons in a line with details on request. Count to infinity explains which scenario has no real-router comparison, and the generic switch description is shorter.

### Studio lab guides

- Lab guides describe Studio controls, device consoles, and what to look for in Actions and Simulation. Terminal recipes remain in the Markdown guides and are hidden in Studio.

### Studio file controls and help text

- The **Export** menu groups individual network and actions files. **New**, **Open project…**, **Save project**, and **Share link** stay together.
- Studio explains missing earlier frames outside the numbered actions, keeps field paths in file errors, and uses shorter instructions for packet sending, the inspector, cables, and the console.

### CLI help and messages

- Debug and output-filter help describe what each command does. Terminal settings say they apply to the current session.
- CLI errors explain when the session cannot run a command. `show logging` reports its message count directly, and CDP, DTP, and per-VLAN spanning tree help describe where the models differ.

### Desktop guide and terminal copy

- Desktop Help displays formatted guides offline, including screenshots in the Studio guide. The Studio guide hides developer and terminal recipes.
- Network file errors identify the field that needs attention. The separate terminal explains that changes made there are not saved to the project.

### Documentation

- Simplified the project and Studio introductions. Updated the browser quick start and documented the current file, playback, console and lab guide controls.

### Studio map on phones

- The device palette folds into **Add device** on narrow screens, leaving more room for the map. **Fit** uses the available space, and keyboard focus brings offscreen devices and cables into view without changing their saved positions.

### Studio actions and playback

- Actions and Realtime events use ruled rows with written outcomes and keyboard focus. On narrow screens, the Simulation table shows the frame, time, route and protocol, with the full description in **Current step**.
- Playback shows one notice when earlier frames expire. The Frame Inspector shows the selected frame and retained count, and actual packet loss is marked **Lost on arrival**.

### Phase 4a: routing core (branch `parity/p4a-routing`)

- ACL sequence numbers and match counters: every rule of a numbered or named list has a sequence number (10, 20, 30, ... unless set; spec key `seq`). In `ip access-list [extended] NAME`: `NN permit|deny ...` inserts at that number, `no NN` deletes by number, `ip access-list resequence NAME START STEP` renumbers (all of this in our own rule syntax: prefixes and `:PORT`). `show access-lists` prints the sequence number and "(N matches)" per rule; `clear access-list counters [NAME]` zeroes them. The running configuration writes numbers only when they differ from 10, 20, 30, ... The engine's per-rule match counts are compared with nftables counters by `validate/acl` after every action. A log line for a denied packet now names the sequence number ("denied by rule 10"). Not done: wildcard (`host`, `eq`) rule syntax inside `ip access-list extended`, `ip access-list standard`.
- Routed switch ports on a Layer 3 switch: `no switchport` on a physical port makes it a routed interface (an addressed port outside the bridge with its own MAC: `ip address`, connected route, static routes, `ip access-group`, `show ip interface brief`, ping/traceroute through it); `switchport` returns it (its IP settings and ACL binding are removed; the port starts clean in each role, which differs from real gear that keeps the other role's settings stored but inactive). Spec: an `ifaces` key naming a cabled port on a switch. `ip routing` / `no ip routing` governs forwarding between routed ports and VLAN interfaces. Routing protocols (OSPF/RIP) on a switch are not modelled. Validated against Linux with a new `routed` network in `validate/intervlan` (7 actions, results and frames match).
- Dynamic NAT with pools: `ip nat pool NAME START END netmask M|prefix-length N`, `ip nat inside source list ACL pool NAME [overload]` and their `no` forms (spec `nat.pools` and `nat.dynamic`). Overload pools share the first pool address by port; plain pools give each inside host its own pool address (first free, host mapping idle for 24 h is released), and when the pool is empty the sender gets ICMP host unreachable and `show ip nat statistics` counts a miss. `show ip nat translations` shows the host mappings with their remaining time, `show ip nat statistics` the pools (addresses, in use, misses, rules), `clear ip nat translation *` frees them. The overload-pool translation is validated against nftables `snat to FIRST-LAST` (`validate/nat`, network `nat-pool-lab`, 7 actions); pool exhaustion and the 24 h mappings are a teaching model (Linux has no allocator). Found, not changed: a ping to a non-existent outside host through NAT overload makes Linux send an ICMP host unreachable back to the inside host after its ARP tries and the engine sends fewer frames (ARP-failure path of NAT, also with plain overload); not part of the validated actions.
