# OpenPacketRouter beta release notes (draft)

*Draft. Nothing is published: no tag and no GitHub release exists yet. The owner decides when it ships.*

OpenPacketRouter is a free network simulator for teaching, under Apache-2.0. You build a network of switches, routers, hosts and servers, configure each device from its console, and watch the frames cross the cables. This is the first public beta.

## Download

Builds are unsigned. The first start needs one extra step on macOS and Windows (see [desktop/README.md](../desktop/README.md)).

| System | File |
|---|---|
| macOS, Apple silicon | `OpenPacketRouter-0.1.0-arm64.dmg` |
| macOS, Intel | `OpenPacketRouter-0.1.0-x64.dmg` |
| Windows 64-bit | `OpenPacketRouter Setup 0.1.0.exe` (installer) or `OpenPacketRouter-0.1.0-win.zip` (no install) |
| Linux 64-bit | `OpenPacketRouter-0.1.0.AppImage`, or `openpacketrouter-desktop_0.1.0_amd64.deb` |
| Linux ARM | `OpenPacketRouter-0.1.0-arm64.AppImage` |

You can also run Studio in a browser from the repository: `npm ci --prefix studio && npm run studio`.

## What is in the beta

- **Studio and desktop app.** Draw a topology, open a console on any device, run the network live or step frame by frame, cut cables, save and reopen `.opr` project files. The desktop app works offline.
- **CCNA lab set.** 40 labs in the order of the three CCNA courses: Introduction to Networks, Switching, Routing and Wireless Essentials, and Enterprise Networking, Security and Automation, plus two network-security labs (a DMZ with a stateful firewall, and detecting a port scan). Each has a start project with every device cabled and nothing configured, a guide with numbered tasks and a "check your work" list, and an answer file. A test applies every answer and checks the pings and show output the guide lists. They are in Studio's Lab list, grouped by course and topic, and in [docs/labs/](labs/README.md). The earlier feature demos are still there under their own topics.
- **Hardware port names.** Switch and router models (`S8`, `S24`, `L3-24`, `R2`, `R4`) have real port names such as `GigabitEthernet0/1`. Router-on-a-stick subinterfaces such as `GigabitEthernet0/0.10` can be created on them from the console.
- **Wireless.** Open and WPA2-personal networks: access points (SSID, channel, VLAN), wireless PCs and laptops with a Wireless tool, a home wireless router, and 802.11 frames you can follow in Simulation (beacons, authentication, association, the four-message handshake). A wrong passphrase fails as it does on real gear. A wireless LAN controller manages VLAN assignments and open, WPA2-personal, and WPA2-Enterprise WLANs on lightweight access points. Studio includes labs for AP join, WLAN VLAN assignments, and RADIUS authentication.
- **Switching.** VLANs and trunks, STP, RSTP, PVST+ and Rapid PVST+, EtherChannel (LACP), port security, DHCP snooping, dynamic ARP inspection, storm control, SPAN, CDP and LLDP.
- **Routing and services.** Static and default routes, router-on-a-stick and layer 3 switch inter-VLAN routing, RIP, RIPng, OSPFv2 (several areas), OSPFv3, IPv4 BGP and EIGRP, VRRP, HSRP, routed switch ports, DHCP and relay, DHCPv6 (stateful and stateless), DNS, NAT and PAT (including address pools), IPv4 and IPv6 access lists with hit counters, a zone firewall with a DMZ (stateful or stateless, with a port-scan detector) and a port scanner on PCs, NTP clock synchronization, syslog, SSH, TFTP configuration copies, active and passive FTP, SMTP and POP3 email, IPv6 addressing and autoconfiguration.
- **Checked against real software.** Most protocols are compared frame for frame with Linux, FRRouting and other open-source tools in CI. Where there is nothing to compare with (Cisco-only behaviour such as DTP, PVST+ and port security), the guides say so.

## Known gaps

- BGP route reflectors and EIGRP unequal-cost forwarding are still open. The firewall's intrusion detector is a teaching model with no Linux equivalent to compare with, and the firewall judges addresses, ports and connection state but never application payloads. HSRP is a teaching model with no Linux equivalent to compare with, and has no IPv6 version yet.
- Wireless is a teaching model. It abstracts CAPWAP join and the protected EAP method. Data traffic is unencrypted. The radio model omits interference and roaming. The Docker validation kernel lacks the wireless module needed for comparison with hostapd and wpa_supplicant.
- Builds are unsigned and there is no auto-update; install a newer build over the old one.
- Random link loss and some IPv6 router advertisement timing are not modelled. [docs/STATUS.md](STATUS.md) has the full list.

## Report a problem

Open an issue at <https://github.com/MrPerryAI/OpenPacketRouter/issues>. Say what you did, what you expected and what happened, and attach the `.opr` file when a network behaves wrongly.
