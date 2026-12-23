# CCNA and task-list lab plan

The lab set follows the order of the three CCNA courses, and a fourth set (course `NET`) teaches the tasks of the Pennsylvania 11.0901 Computer Networking task list that no CCNA lab covers. Each lab is one file in `tools/ccna-labs/`, named `itn-NN-…`, `srwe-NN-…`, `ensa-NN-…` or `net-NN-…`. `node tools/gen-ccna-labs.mjs` turns the files into the start project, the answer file and the student guide, and `cli/test/ccna-labs.test.js` applies every answer and checks the results the guide lists. To add a lab, copy a finished file, change it, and run `node tools/ccna-labs/try.mjs <id>` until it exits 0.

Every lab names the tasks it teaches in `covers: [slug, …]` (one to four slugs from `docs/tasks/pa-11.0901.json`; the task wording matters, not the number). `docs/labs/task-coverage.md` is generated from them. A troubleshooting lab sets `start` (the faulty configuration, typed through the device consoles) and `faults` (one line per fault); its answer is then the fixes, and the test needs at least as many failing checks as faults.

Rules for a lab: the start network is cabled and has no configuration (except in a troubleshooting lab, which starts with the faults); the guide names the work, and the answer holds the commands; every check in the guide is a command whose result the test verifies; no text is copied from vendor course material.

## Teacher materials

Each generated lab keeps its solution in `examples/<lab-id>/answer.cfg`. Give students the start project and guide. Keep the solution for checking work.

## Done

| Course | Topic | Lab |
|---|---|---|
| ITN | Device basics | itn-01-first-config, itn-02-ssh-access |
| ITN | Addressing | itn-03-ipv4-addressing, itn-04-subnetting, itn-06-ipv6-addressing, itn-07-ipv6-slaac |
| ITN | Ethernet and ARP | itn-05-arp-and-mac |
| ITN | Testing and services | itn-08-ping-and-traceroute, itn-09-dns-and-dhcp-client |
| ITN | Application layer | itn-10-file-transfer-and-email |
| SRWE | Switching | srwe-01-switch-basics, srwe-02-vlans, srwe-03-trunks |
| SRWE | Inter-VLAN routing | srwe-04-router-on-a-stick, srwe-05-svi-intervlan |
| SRWE | Spanning tree and EtherChannel | srwe-06-stp-root, srwe-07-rapid-pvst, srwe-08-etherchannel |
| SRWE | Discovery, DHCP, static routes | srwe-09-cdp-lldp, srwe-10-dhcpv4-server, srwe-11-dhcpv4-relay, srwe-12-static-and-default-routes |
| SRWE | Switch security | srwe-13-port-security, srwe-14-dhcp-snooping |
| SRWE | Wireless LANs | srwe-15-wireless-lan, srwe-16-wlc-wlans |
| SRWE | First-hop redundancy | srwe-17-hsrp |
| SRWE | Power over Ethernet | srwe-19-poe-and-vlans |
| ENSA | OSPF | ensa-01-ospf-single-area, ensa-02-ospf-tuning, ensa-09-wan-serial-and-ospf, ensa-12-ospfv3 |
| ENSA | ACLs and NAT | ensa-03-standard-acl, ensa-04-extended-acl, ensa-05-static-nat, ensa-06-pat-overload, ensa-11-dynamic-nat-pool |
| ENSA | Management | ensa-07-ntp-and-syslog, ensa-08-device-hardening, ensa-10-tftp-backup |
| ENSA | WAN routing extension | ensa-13-ebgp-basics |
| NET | Ports, models, topologies | net-01-ports-and-services, net-10-osi-layers, net-09-peer-and-client-server |
| NET | Routing and remote management | net-06-routing-table-and-path, net-05-telnet-and-ssh, net-14-server-logins, net-15-port-authentication |
| NET | Attacks and defences | net-07-rogue-dhcp-and-arp, net-08-mac-flooding |
| NET | Firewalls and intrusion detection | net-11-dmz-stateful-firewall, net-12-detect-port-scan |
| NET | Troubleshooting (broken start) | net-02-fix-address-faults, net-03-fix-vlan-and-dns-faults, net-04-fix-wan-faults |
| NET | Wireless and phone faults (broken start) | net-28-clinic-wifi-faults, net-30-phone-faults |
| NET | Documentation audit (broken start) | net-29-check-the-records |
| NET | Host and network firewalls (broken start) | net-31-office-server-firewalls |

EIGRP configuration is covered in Cisco’s [CCNP ENARSI course](https://www.cisco.com/site/us/en/learn/training-certifications/training/courses/enarsi.html). For practice beyond the CCNA lab set, use [EIGRP failover](labs/eigrp-failover.md) and [EIGRP and OSPF redistribution](labs/eigrp-ospf-border.md).

## To do

These need features that other tracks are still building, or that the simulator does not have.

- TODO ensa: network programmability and REST labs. Not planned for the simulator.
